export function normalizeTheme(theme) {
  return theme === 'dark' ? 'dark' : 'light';
}

export function getStoredTheme() {
  try {
    return normalizeTheme(localStorage.getItem('tc_theme'));
  } catch {
    return 'light';
  }
}

export function applyTheme(theme) {
  const nextTheme = normalizeTheme(theme);

  if (typeof document !== 'undefined') {
    document.documentElement.setAttribute('data-theme', nextTheme);
    document.documentElement.style.colorScheme = nextTheme;
  }

  try {
    localStorage.setItem('tc_theme', nextTheme);
  } catch {}

  return nextTheme;
}

export function applyStoredTheme() {
  return applyTheme(getStoredTheme());
}
