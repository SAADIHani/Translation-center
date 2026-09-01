const router = require('express').Router();
const { getDb } = require('../db');
const { requireAuth, requireStrictAdmin } = require('../middleware');
const { attachTranslationPairs, capitalizeFirstText } = require('../taskHelpers');

router.use(requireAuth);

function canAccessCaisse(user) {
  return ['admin', 'reception', 'senior'].includes(user?.role);
}

router.use((req, res, next) => {
  if (!canAccessCaisse(req.user)) {
    return res.status(403).json({ error: 'Forbidden' });
  }
  next();
});

// ── GET /api/caisse/summary ─────────────────────────────────────────────────
router.get('/summary', (req, res) => {
  try {
    const db = getDb();

    const totalReceived = db.prepare(
      "SELECT COALESCE(SUM(amount),0) as v FROM payments"
    ).get().v;

    const totalRefunded = db.prepare(
      "SELECT COALESCE(SUM(amount),0) as v FROM refunds"
    ).get().v;

    const totalExpenses = db.prepare(
      "SELECT COALESCE(SUM(amount),0) as v FROM expenses"
    ).get().v;

    const expensesByCategory = db.prepare(`
      SELECT category, COALESCE(SUM(amount),0) as total, COUNT(*) as count
      FROM expenses GROUP BY category ORDER BY total DESC
    `).all();

    const recentMovements = db.prepare(`
      SELECT 'payment' as type, p.amount, p.confirmed_at as date,
             t.client_name as label, u.name as by_name, NULL as note, NULL as category
      FROM payments p
      LEFT JOIN tasks t ON p.task_id = t.id
      LEFT JOIN users u ON p.confirmed_by = u.id
      UNION ALL
      SELECT 'refund' as type, -r.amount as amount, r.refunded_at as date,
             t.client_name as label, u.name as by_name, r.reason as note, NULL as category
      FROM refunds r
      LEFT JOIN tasks t ON r.task_id = t.id
      LEFT JOIN users u ON r.refunded_by = u.id
      UNION ALL
      SELECT 'expense' as type, -e.amount as amount, e.created_at as date,
             e.label, u.name as by_name, e.note, e.category
      FROM expenses e
      LEFT JOIN users u ON e.recorded_by = u.id
      ORDER BY date DESC
      LIMIT 50
    `).all();

    res.json({
      totalReceived,
      totalRefunded,
      totalExpenses,
      netBalance: totalReceived - totalRefunded - totalExpenses,
      expensesByCategory,
      recentMovements,
    });
  } catch (err) {
    console.error('[caisse/summary]', err);
    res.status(500).json({ error: err.message });
  }
});

// ── GET /api/caisse/payments ────────────────────────────────────────────────
router.get('/payments', (req, res) => {
  try {
    const db = getDb();
    const payments = db.prepare(`
      SELECT p.*,
        u.name  AS confirmed_by_name,
        t.client_name,
        t.status AS task_status,
        t.total_price,
        COALESCE(tp.total_paid, 0) as payments_total,
        CASE WHEN COALESCE(tp.total_paid, 0) > 0 THEN COALESCE(tp.total_paid, 0) ELSE COALESCE(t.advance_amount, 0) END as credited_paid,
        CASE WHEN t.total_price > CASE WHEN COALESCE(tp.total_paid, 0) > 0 THEN COALESCE(tp.total_paid, 0) ELSE COALESCE(t.advance_amount, 0) END THEN t.total_price - CASE WHEN COALESCE(tp.total_paid, 0) > 0 THEN COALESCE(tp.total_paid, 0) ELSE COALESCE(t.advance_amount, 0) END ELSE 0 END as remaining_amount,
        t.source_language,
        t.target_language,
        t.created_at AS task_created_at,
        a.name AS assigned_to_name
      FROM payments p
      LEFT JOIN users u ON p.confirmed_by = u.id
      LEFT JOIN tasks t ON p.task_id = t.id
      LEFT JOIN users a ON t.assigned_to = a.id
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
  } catch (err) {
    console.error('[caisse/payments]', err);
    res.status(500).json({ error: err.message });
  }
});

// ── GET /api/caisse/refunds ─────────────────────────────────────────────────
router.get('/refunds', (req, res) => {
  try {
    const db = getDb();
    const refunds = db.prepare(`
      SELECT r.*,
        t.client_name,
        t.status AS task_status,
        t.source_language,
        t.target_language,
        u.name AS refunded_by_name
      FROM refunds r
      LEFT JOIN tasks t ON r.task_id = t.id
      LEFT JOIN users u ON r.refunded_by = u.id
      ORDER BY r.refunded_at DESC
    `).all();

    const taskPairs = new Map(
      attachTranslationPairs(db, refunds.map((refund) => ({
        id: refund.task_id,
        source_language: refund.source_language,
        target_language: refund.target_language,
      }))).map((task) => [task.id, task.language_pairs_summary]),
    );

    res.json(refunds.map((refund) => ({
      ...refund,
      language_pairs_summary: taskPairs.get(refund.task_id) || `${refund.source_language} → ${refund.target_language}`,
    })));
  } catch (err) {
    console.error('[caisse/refunds]', err);
    res.status(500).json({ error: err.message });
  }
});

// ── GET /api/caisse/expenses ────────────────────────────────────────────────
router.get('/expenses', (req, res) => {
  try {
    const db = getDb();
    res.json(db.prepare(`
      SELECT e.*, u.name AS recorded_by_name
      FROM expenses e
      LEFT JOIN users u ON e.recorded_by = u.id
      ORDER BY e.created_at DESC
    `).all());
  } catch (err) {
    console.error('[caisse/expenses]', err);
    res.status(500).json({ error: err.message });
  }
});

// ── POST /api/caisse/expenses — admin, reception, senior ────────────────────
router.post('/expenses', (req, res) => {
  try {
    const { amount, category } = req.body;
    const label = capitalizeFirstText(String(req.body?.label || '').trim());
    const note = capitalizeFirstText(String(req.body?.note || '').trim());
    if (!label || !amount) return res.status(400).json({ error: 'label and amount required' });

    const db = getDb();
    const now = new Date().toISOString();
    const result = db.prepare(`
      INSERT INTO expenses (label, amount, category, note, recorded_by, created_at)
      VALUES (?, ?, ?, ?, ?, ?)
    `).run(label, parseFloat(amount), category || 'other', note || null, req.user.id, now);

    req.io.emit('expense_added', { id: result.lastInsertRowid, amount: parseFloat(amount) });
    res.json({ id: result.lastInsertRowid });
  } catch (err) {
    console.error('[caisse/expenses POST]', err);
    res.status(500).json({ error: err.message });
  }
});

// ── PUT /api/caisse/expenses/:id — admin only ────────────────────────────────
router.put('/expenses/:id', requireStrictAdmin, (req, res) => {
  try {
    const { amount, category } = req.body;
    const label = capitalizeFirstText(String(req.body?.label || '').trim());
    const note = capitalizeFirstText(String(req.body?.note || '').trim());
    if (!label || !amount) return res.status(400).json({ error: 'label and amount required' });

    const db = getDb();
    const existing = db.prepare('SELECT * FROM expenses WHERE id=?').get(req.params.id);
    if (!existing) return res.status(404).json({ error: 'Expense not found' });

    db.prepare(`
      UPDATE expenses
      SET label=?, amount=?, category=?, note=?
      WHERE id=?
    `).run(label, parseFloat(amount), category || 'other', note || null, req.params.id);

    req.io.emit('expense_added', { id: Number(req.params.id), amount: parseFloat(amount), updated: true });
    res.json({ ok: true });
  } catch (err) {
    console.error('[caisse/expenses PUT]', err);
    res.status(500).json({ error: err.message });
  }
});

// ── DELETE /api/caisse/expenses/:id — admin only ────────────────────────────
router.delete('/expenses/:id', requireStrictAdmin, (req, res) => {
  try {
    getDb().prepare('DELETE FROM expenses WHERE id=?').run(req.params.id);
    res.json({ ok: true });
  } catch (err) {
    console.error('[caisse/expenses DELETE]', err);
    res.status(500).json({ error: err.message });
  }
});

module.exports = router;
