const STOPPED_DEADLINE_STATUSES = ['validated', 'completed', 'cancelled'];

function getTaskDeadlineUrgency(task, now = new Date()) {
  if (!task?.deadline || STOPPED_DEADLINE_STATUSES.includes(task.status)) return null;

  // Pickup dates are local dates, and date-only legacy values are due at the
  // end of that day, just like new dates saved by the app.
  const rawDeadline = String(task.deadline);
  const deadline = new Date(/^\d{4}-\d{2}-\d{2}$/.test(rawDeadline) ? `${rawDeadline}T23:59:59` : rawDeadline);
  if (Number.isNaN(deadline.getTime())) return null;
  if (deadline < now) return 'overdue';

  const warningThrough = new Date(now);
  warningThrough.setDate(warningThrough.getDate() + 2);
  warningThrough.setHours(23, 59, 59, 999);
  return deadline <= warningThrough ? 'due_soon' : null;
}

module.exports = { getTaskDeadlineUrgency };
