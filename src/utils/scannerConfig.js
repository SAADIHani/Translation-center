const SCANNER_STORAGE_KEY = 'tc_preferred_scanner_v1';

export function getPreferredScanner() {
  if (typeof window === 'undefined') return null;

  try {
    const parsed = JSON.parse(window.localStorage.getItem(SCANNER_STORAGE_KEY) || 'null');
    if (!parsed || typeof parsed !== 'object' || !parsed.id) return null;
    return {
      id: String(parsed.id),
      name: String(parsed.name || ''),
    };
  } catch {
    return null;
  }
}

export function setPreferredScanner(scanner) {
  if (typeof window === 'undefined') return;

  if (!scanner?.id) {
    clearPreferredScanner();
    return;
  }

  const payload = {
    id: String(scanner.id),
    name: String(scanner.name || ''),
  };

  try {
    window.localStorage.setItem(SCANNER_STORAGE_KEY, JSON.stringify(payload));
  } catch {}
}

export function clearPreferredScanner() {
  if (typeof window === 'undefined') return;

  try {
    window.localStorage.removeItem(SCANNER_STORAGE_KEY);
  } catch {}
}
