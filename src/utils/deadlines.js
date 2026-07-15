export function getTodayDateInputValue() {
  const now = new Date();
  now.setMinutes(now.getMinutes() - now.getTimezoneOffset());
  return now.toISOString().slice(0, 10);
}

export function formatDeadlineForDateInput(deadlineValue) {
  if (!deadlineValue) return '';
  const rawValue = String(deadlineValue);
  if (/^\d{4}-\d{2}-\d{2}$/.test(rawValue)) return rawValue;

  const parsed = new Date(deadlineValue);
  if (Number.isNaN(parsed.getTime())) return rawValue.slice(0, 10);

  return new Date(parsed.getTime() - parsed.getTimezoneOffset() * 60000)
    .toISOString()
    .slice(0, 10);
}

export function formatDeadlineForStorage(dateValue) {
  if (!dateValue) return '';
  return /^\d{4}-\d{2}-\d{2}$/.test(dateValue) ? `${dateValue}T23:59:59` : dateValue;
}

export function formatDeadlineForDisplay(deadlineValue) {
  if (!deadlineValue) return '—';
  const parsed = new Date(deadlineValue);
  if (Number.isNaN(parsed.getTime())) return String(deadlineValue);
  return parsed.toLocaleDateString();
}
