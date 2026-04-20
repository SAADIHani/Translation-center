const STORAGE_KEY = 'tc_serverBaseUrl';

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
