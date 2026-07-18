import { debugLog } from './debugLog';

const STORAGE_KEY = 'tc_serverBaseUrl';
const SECRET_KEY = 'tc_installSecret';
const DEFAULT_REMOTE_PORT = '3001';

let runtimeInfoCache = null;

function stripTrailingSlash(value) {
  return String(value || '').trim().replace(/\/+$/, '');
}

function hasExplicitScheme(value) {
  return /^[a-z][a-z0-9+.-]*:\/\//i.test(String(value || '').trim());
}

function isIpv4Host(hostname) {
  const parts = String(hostname || '').split('.');
  if (parts.length !== 4) return false;
  return parts.every((part) => /^\d+$/.test(part) && Number(part) >= 0 && Number(part) <= 255);
}

function isIpLiteralHost(hostname) {
  const host = String(hostname || '');
  return isIpv4Host(host) || host.includes(':') || host.startsWith('[');
}

function isLoopbackHost(hostname) {
  const host = String(hostname || '').toLowerCase();
  return host === 'localhost' || host === '127.0.0.1' || host === '::1' || host === '[::1]';
}

function isPrivateIpv4Host(hostname) {
  if (!isIpv4Host(hostname)) return false;
  const [a, b] = String(hostname).split('.').map(Number);
  return a === 10 ||
    a === 127 ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) ||
    (a === 169 && b === 254);
}

function isLocalHostname(hostname) {
  const host = String(hostname || '').toLowerCase();
  return Boolean(host) && (!host.includes('.') || host.endsWith('.local'));
}

function shouldForcePlainHttp(hostname) {
  return isLoopbackHost(hostname) || isPrivateIpv4Host(hostname) || isIpLiteralHost(hostname) || isLocalHostname(hostname);
}

function getFallbackBaseUrl() {
  const appUrl = runtimeInfoCache?.appUrl;
  if (appUrl && /^https?:\/\//.test(appUrl)) return appUrl;
  return window.location.origin.startsWith('http') ? window.location.origin : 'http://localhost:3001';
}

function getServiceManagedBaseUrl() {
  const appUrl = runtimeInfoCache?.appUrl;
  return appUrl && /^https?:\/\//.test(appUrl) ? appUrl : 'http://127.0.0.1:3001';
}

export async function loadRuntimeInfo() {
  if (runtimeInfoCache !== null) return runtimeInfoCache;
  try {
    runtimeInfoCache = await window.electronAPI?.getRuntimeInfo?.() || null;
    debugLog('info', 'server-config:runtime-info', {
      runtimeInfo: runtimeInfoCache,
    });
  } catch {
    runtimeInfoCache = null;
    debugLog('warn', 'server-config:runtime-info', {
      runtimeInfo: null,
      reason: 'electronAPI-getRuntimeInfo-failed',
    });
  }
  return runtimeInfoCache;
}

export function isServiceManagedRuntime() {
  return Boolean(runtimeInfoCache?.serviceManagedMode);
}

export function getRuntimeInstallMode() {
  return String(runtimeInfoCache?.installMode || '').toLowerCase();
}

export function isClientInstallRuntime() {
  return Boolean(
    runtimeInfoCache?.isPackaged &&
    getRuntimeInstallMode() === 'client'
  );
}

export function isEmbeddedServerRuntime() {
  return Boolean(runtimeInfoCache?.embeddedServerMode);
}

export function getStoredServerBaseUrl() {
  try {
    return stripTrailingSlash(localStorage.getItem(STORAGE_KEY) || '');
  } catch {
    return '';
  }
}

export function prepareServerBaseUrl(url) {
  const raw = stripTrailingSlash(url);
  if (!raw) {
    debugLog('warn', 'server-config:prepare-url', {
      input: url,
      outcome: 'empty',
    });
    return { ok: false, reason: 'empty', normalized: '', forcedHttp: false, autoPrefixed: false, host: '' };
  }

  const autoPrefixed = !hasExplicitScheme(raw);
  const candidate = autoPrefixed ? `http://${raw}` : raw;

  let parsed;
  try {
    parsed = new URL(candidate);
  } catch {
    debugLog('warn', 'server-config:prepare-url', {
      input: url,
      candidate,
      outcome: 'invalid',
    });
    return { ok: false, reason: 'invalid', normalized: '', forcedHttp: false, autoPrefixed, host: '' };
  }

  if (!['http:', 'https:'].includes(parsed.protocol)) {
    debugLog('warn', 'server-config:prepare-url', {
      input: url,
      candidate,
      outcome: 'unsupported-scheme',
      protocol: parsed.protocol,
    });
    return { ok: false, reason: 'scheme', normalized: '', forcedHttp: false, autoPrefixed, host: parsed.hostname };
  }

  const forcedHttp = parsed.protocol === 'https:' && shouldForcePlainHttp(parsed.hostname);
  if (forcedHttp) parsed.protocol = 'http:';
  if (!parsed.port) parsed.port = DEFAULT_REMOTE_PORT;
  parsed.pathname = '';
  parsed.search = '';
  parsed.hash = '';

  const result = {
    ok: true,
    reason: '',
    normalized: stripTrailingSlash(parsed.toString()),
    forcedHttp,
    autoPrefixed,
    host: parsed.hostname,
  };

  debugLog('info', 'server-config:prepare-url', {
    input: url,
    candidate,
    result,
  });

  return result;
}

export function normalizeServerBaseUrl(url) {
  if (isServiceManagedRuntime()) {
    return getServiceManagedBaseUrl();
  }
  if (!isClientInstallRuntime()) {
    return getFallbackBaseUrl();
  }
  const prepared = prepareServerBaseUrl(url);
  return prepared.ok ? prepared.normalized : getFallbackBaseUrl();
}

export function getServerBaseUrl() {
  if (isServiceManagedRuntime()) {
    return getServiceManagedBaseUrl();
  }
  try {
    return normalizeServerBaseUrl(getStoredServerBaseUrl());
  } catch {
    return getFallbackBaseUrl();
  }
}

export function setServerBaseUrl(url) {
  if (isServiceManagedRuntime() || !isClientInstallRuntime()) return;
  const prepared = prepareServerBaseUrl(url);
  if (!prepared.ok) return;
  localStorage.setItem(STORAGE_KEY, prepared.normalized);
  debugLog('info', 'server-config:set-base-url', {
    saved: prepared.normalized,
  });
}

export function getInstallSecret() {
  try { return localStorage.getItem(SECRET_KEY) || ''; } catch { return ''; }
}

export function setInstallSecret(secret) {
  if (isServiceManagedRuntime()) return;
  try { localStorage.setItem(SECRET_KEY, String(secret || '').trim()); } catch {}
}

export function clearServerConfig() {
  try {
    localStorage.removeItem(STORAGE_KEY);
    localStorage.removeItem(SECRET_KEY);
  } catch {}
}

export function isLoopbackUrl(url) {
  const prepared = prepareServerBaseUrl(url);
  return prepared.ok ? isLoopbackHost(prepared.host) : false;
}

// Loopback detection: when the selected backend target is the same machine as
// the UI host, no install secret is needed.
export function isLoopbackTarget() {
  return isLoopbackUrl(getServerBaseUrl());
}

export function getApiBaseUrl() {
  const base = getServerBaseUrl();
  return base.endsWith('/api') ? base : `${base}/api`;
}

export function getFilesBaseUrl() {
  return `${getApiBaseUrl()}/files`;
}

export function getSocketBaseUrl() {
  const base = getServerBaseUrl();
  return base.endsWith('/api') ? base.replace(/\/api$/, '') : base;
}
