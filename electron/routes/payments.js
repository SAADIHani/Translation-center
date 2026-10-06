const router = require('express').Router();
const { getDb } = require('../db');
const { requireAuth } = require('../middleware');
const { attachTranslationPairs } = require('../taskHelpers');

router.use(requireAuth);
router.use((req, res, next) => {
  if (!['admin', 'reception', 'senior'].includes(req.user?.role)) {
    return res.status(403).json({ error: 'Forbidden' });
  }
  next();
});

router.get('/', (_req, res) => {
  const db = getDb();
  const payments = db.prepare(`
    SELECT
      p.*,
      u.name  AS confirmed_by_name,
      t.client_name,
      t.status AS task_status,
      t.total_price,
      COALESCE(tp.total_paid, 0) as payments_total,
      CASE WHEN COALESCE(tp.total_paid, 0) > 0 THEN COALESCE(tp.total_paid, 0) ELSE COALESCE(t.advance_amount, 0) END as credited_paid,
      CASE WHEN t.total_price > CASE WHEN COALESCE(tp.total_paid, 0) > 0 THEN COALESCE(tp.total_paid, 0) ELSE COALESCE(t.advance_amount, 0) END THEN t.total_price - CASE WHEN COALESCE(tp.total_paid, 0) > 0 THEN COALESCE(tp.total_paid, 0) ELSE COALESCE(t.advance_amount, 0) END ELSE 0 END as remaining_amount,
      t.created_at AS task_created_at,
      t.source_language,
      t.target_language,
      a.name AS assigned_to_name
    FROM payments p
    LEFT JOIN users u  ON p.confirmed_by  = u.id
    LEFT JOIN tasks t  ON p.task_id       = t.id
    LEFT JOIN users a  ON t.assigned_to   = a.id
      LEFT JOIN (
      SELECT task_id, SUM(amount) as total_paid
      FROM payments GROUP BY task_id
    ) tp ON tp.task_id = t.id
    ORDER BY p.confirmed_at DESC
  `).all();
  const taskPairs = new Map(
    attachTranslationPairs(db, payments.map((payment) => ({
      id: payment.task_id,
      source_language: payment.source_language,
      target_language: payment.target_language,
    }))).map((task) => [task.id, task.language_pairs_summary]),
  );

  res.json(payments.map((payment) => ({
    ...payment,
    language_pairs_summary: taskPairs.get(payment.task_id) || `${payment.source_language} → ${payment.target_language}`,
  })));
});

router.get('/by-task/:taskId', (req, res) => {
  res.json(getDb().prepare('SELECT * FROM payments WHERE task_id=?').all(req.params.taskId));
});

module.exports = router;
