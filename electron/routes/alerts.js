const router = require('express').Router();
const { getDb } = require('../db');
const { requireAuth } = require('../middleware');

router.use(requireAuth);

router.get('/', (req, res) => {
  const db = getDb();
  const alerts = db.prepare(`
    SELECT a.*, t.client_name, t.status as task_status
    FROM alerts a LEFT JOIN tasks t ON a.task_id = t.id
    WHERE a.resolved=0 ORDER BY a.created_at DESC
  `).all();
  res.json(alerts);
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
