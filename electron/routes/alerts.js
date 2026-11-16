const router = require('express').Router();
const { getDb } = require('../db');
const { canAccessTask, requireAuth } = require('../middleware');
const { getTaskDeadlineUrgency } = require('../deadlineUrgency');

router.use(requireAuth);

router.get('/', (req, res) => {
  const db = getDb();
  const overdueOnly = req.query.type === 'overdue';
  const alerts = db.prepare(`
    SELECT a.*, t.client_name, t.status as task_status, t.assigned_to, t.deadline
    FROM alerts a LEFT JOIN tasks t ON a.task_id = t.id
    WHERE a.resolved=0 ${overdueOnly ? "AND a.alert_type='overdue'" : ''}
    ORDER BY a.created_at DESC
  `).all();
  const now = new Date();
  res.json(alerts.flatMap(({ assigned_to, deadline, ...alert }) => {
    const task = { id: alert.task_id, assigned_to, deadline, status: alert.task_status };
    if (!alert.task_status || !canAccessTask(req.user, task)) return [];
    if (alert.alert_type !== 'overdue') return [alert];
    const urgency = getTaskDeadlineUrgency(task, now);
    return urgency ? [{ ...alert, urgency }] : [];
  }));
});

// resolve-all MUST come before /:id/resolve — otherwise Express matches 'resolve-all' as an :id
router.patch('/resolve-all', (_req, res) => {
  getDb().prepare("UPDATE alerts SET resolved=1 WHERE resolved=0").run();
  res.json({ ok: true });
});

router.patch('/:id/resolve', (req, res) => {
  getDb().prepare('UPDATE alerts SET resolved=1 WHERE id=?').run(req.params.id);
  res.json({ ok: true });
});

module.exports = router;
