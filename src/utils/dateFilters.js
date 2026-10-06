export const DATE_PRESETS = ['all', 'today', 'yesterday', 'week', 'month', 'year', 'custom'];

export function formatDateInput(date) {
  return new Date(date.getTime() - date.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
}

export function getPresetRange(preset) {
  if (preset === 'all') return { from: '', to: '' };
  const now = new Date();
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());

  if (preset === 'today') {
    const v = formatDateInput(today);
    return { from: v, to: v };
  }
  if (preset === 'yesterday') {
    const d = new Date(today);
    d.setDate(d.getDate() - 1);
    const v = formatDateInput(d);
    return { from: v, to: v };
  }
  if (preset === 'week') {
    const d = new Date(today);
    d.setDate(d.getDate() - 6);
    return { from: formatDateInput(d), to: formatDateInput(today) };
  }
  if (preset === 'month') {
    const d = new Date(today.getFullYear(), today.getMonth(), 1);
    return { from: formatDateInput(d), to: formatDateInput(today) };
  }
  if (preset === 'year') {
    const d = new Date(today.getFullYear(), 0, 1);
    return { from: formatDateInput(d), to: formatDateInput(today) };
  }
  return { from: formatDateInput(today), to: formatDateInput(today) };
}

export function isWithinDateRange(value, from, to) {
  if (!value) return false;
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return false;

  const start = from ? new Date(`${from}T00:00:00`) : null;
  const end = to ? new Date(`${to}T23:59:59`) : null;

  if (start && date < start) return false;
  if (end && date > end) return false;
  return true;
}

export function paginate(items, page, pageSize) {
  const totalPages = Math.max(1, Math.ceil(items.length / pageSize));
  const currentPage = Math.min(page, totalPages);
  const start = (currentPage - 1) * pageSize;
  return {
    pageItems: items.slice(start, start + pageSize),
    totalPages,
    currentPage,
  };
}
