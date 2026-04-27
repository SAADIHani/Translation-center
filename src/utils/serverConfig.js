const STORAGE_KEY = 'tc_serverBaseUrl';
const SECRET_KEY = 'tc_installSecret';

let runtimeInfoCache = null;

function getFallbackBaseUrl() {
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
  } catch {
    runtimeInfoCache = null;
  }
  return runtimeInfoCache;
}

export function isServiceManagedRuntime() {
  return Boolean(runtimeInfoCache?.serviceManagedMode);
}

export function normalizeServerBaseUrl(url) {
  if (isServiceManagedRuntime()) {
    return getServiceManagedBaseUrl();
  }
  const trimmed = (url || '').trim().replace(/\/+$/, '');
  return trimmed || getFallbackBaseUrl();
}

export function getServerBaseUrl() {
  if (isServiceManagedRuntime()) {
    return getServiceManagedBaseUrl();
  }
  try {
    return normalizeServerBaseUrl(localStorage.getItem(STORAGE_KEY));
  } catch {
    return getFallbackBaseUrl();
  }
}

export function setServerBaseUrl(url) {
  if (isServiceManagedRuntime()) return;
  localStorage.setItem(STORAGE_KEY, normalizeServerBaseUrl(url));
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

// Loopback detection: when the UI is loaded from the same machine as the
// server (typical for the "Both" install mode), no install secret is needed.
export function isLoopbackTarget() {
  try {
    const u = new URL(getServerBaseUrl());
    return u.hostname === 'localhost' || u.hostname === '127.0.0.1' || u.hostname === '[::1]';
  } catch {
    return true;
  }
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
