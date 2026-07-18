function normalizePayload(payload) {
  if (payload instanceof Error) {
    return {
      message: payload.message,
      stack: payload.stack,
      code: payload.code,
      status: payload.status,
    };
  }

  if (payload && typeof payload === 'object') {
    try {
      return JSON.parse(JSON.stringify(payload));
    } catch {
      return { value: String(payload) };
    }
  }

  return payload;
}

export function serializeError(error) {
  return normalizePayload(error);
}

export function debugLog(level = 'info', scope = 'renderer', payload = {}) {
  const entry = {
    scope,
    payload: normalizePayload(payload),
    href: typeof window !== 'undefined' ? window.location.href : '',
    origin: typeof window !== 'undefined' ? window.location.origin : '',
    pathname: typeof window !== 'undefined' ? window.location.pathname : '',
    hash: typeof window !== 'undefined' ? window.location.hash : '',
  };

  try {
    window.electronAPI?.logRenderer?.(level, scope, entry);
  } catch {}

  const method =
    level === 'error'
      ? console.error
      : level === 'warn'
        ? console.warn
        : console.info;

  try {
    method(`[${scope}]`, entry);
  } catch {}
}
