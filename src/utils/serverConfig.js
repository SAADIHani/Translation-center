const STORAGE_KEY = 'tc_serverBaseUrl';
const SECRET_KEY = 'tc_installSecret';

function getFallbackBaseUrl() {
  return window.location.origin.startsWith('http') ? window.location.origin : 'http://localhost:3001';
}

export function normalizeServerBaseUrl(url) {
  const trimmed = (url || '').trim().replace(/\/+$/, '');
  return trimmed || getFallbackBaseUrl();
}

export function getServerBaseUrl() {
  try {
    return normalizeServerBaseUrl(localStorage.getItem(STORAGE_KEY));
  } catch {
    return getFallbackBaseUrl();
  }
}

export function setServerBaseUrl(url) {
  localStorage.setItem(STORAGE_KEY, normalizeServerBaseUrl(url));
}

export function getInstallSecret() {
  try { return localStorage.getItem(SECRET_KEY) || ''; } catch { return ''; }
}

export function setInstallSecret(secret) {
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
