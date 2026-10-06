const router = require('express').Router();
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const multer = require('multer');
const { DATA_DIR, STORAGE_DIR } = require('../paths');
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

const invoiceDir = path.join(STORAGE_DIR, 'expense-invoices');
fs.mkdirSync(invoiceDir, { recursive: true });
fs.mkdirSync(path.join(DATA_DIR, 'tmp'), { recursive: true });
const parseInvoiceUpload = multer({
  dest: path.join(DATA_DIR, 'tmp'),
  limits: { fileSize: 25 * 1024 * 1024, files: 20 },
  fileFilter: (_req, file, cb) => {
    if (!['.pdf','.jpg','.jpeg','.png','.tif','.tiff','.bmp','.webp'].includes(path.extname(file.originalname).toLowerCase())) return cb(new Error('Invoices must be PDFs or images'));
    cb(null, true);
  },
}).array('files', 20);
const invoiceUpload = (req, res, next) => parseInvoiceUpload(req, res, error => {
  if (!error) return next();
  cleanupUploads(req);
  res.status(400).json({ error: error.message });
});

function cleanupUploads(req) {
  for (const file of req.files || []) { try { fs.unlinkSync(file.path); } catch (_) {} }
  for (const filePath of req.savedInvoicePaths || []) { try { fs.unlinkSync(filePath); } catch (_) {} }
}

function saveInvoices(db, req, expenseId) {
  for (const file of req.files || []) {
    const filename = `${crypto.randomUUID()}${path.extname(file.originalname).toLowerCase()}`;
    const dest = path.join(invoiceDir, filename);
    fs.renameSync(file.path, dest);
    req.savedInvoicePaths = [...(req.savedInvoicePaths || []), dest];
    try {
      db.prepare('INSERT INTO expense_files (expense_id,file_name,file_path,uploaded_by,uploaded_at) VALUES (?,?,?,?,?)')
        .run(expenseId, path.basename(file.originalname), filename, req.user.id, new Date().toISOString());
    } catch (error) { fs.unlinkSync(dest); throw error; }
  }
}

router.get('/expenses/:id/files/:fileId', (req, res) => {
  const file = getDb().prepare('SELECT * FROM expense_files WHERE expense_id=? AND id=?').get(req.params.id, req.params.fileId);
  if (!file) return res.status(404).json({ error: 'Invoice not found' });
  res.download(path.join(invoiceDir, path.basename(file.file_path)), file.file_name);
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
    `).all().map(expense => ({ ...expense, files: db.prepare('SELECT * FROM expense_files WHERE expense_id=? ORDER BY id').all(expense.id) })));
  } catch (err) {
    console.error('[caisse/expenses]', err);
    res.status(500).json({ error: err.message });
  }
});

// ── POST /api/caisse/expenses — admin, reception, senior ────────────────────
router.post('/expenses', invoiceUpload, (req, res) => {
  try {
    const { amount, category } = req.body;
    const label = capitalizeFirstText(String(req.body?.label || '').trim());
    const note = capitalizeFirstText(String(req.body?.note || '').trim());
    if (!label || !Number.isFinite(Number(amount)) || Number(amount) <= 0) { cleanupUploads(req); return res.status(400).json({ error: 'Valid label and positive amount required' }); }

    const db = getDb();
    const now = new Date().toISOString();
    const expenseId = db.transaction(() => {
    const result = db.prepare(`
      INSERT INTO expenses (label, amount, category, note, recorded_by, created_at)
      VALUES (?, ?, ?, ?, ?, ?)
    `).run(label, parseFloat(amount), category || 'other', note || null, req.user.id, now);

    saveInvoices(db, req, result.lastInsertRowid);
    return result.lastInsertRowid;
    })();
    req.io.emit('expense_added', { id: expenseId, amount: parseFloat(amount) });
    res.json({ id: expenseId });
  } catch (err) {
    cleanupUploads(req);
    console.error('[caisse/expenses POST]', err);
    res.status(500).json({ error: err.message });
  }
});

// ── PUT /api/caisse/expenses/:id — admin only ────────────────────────────────
router.put('/expenses/:id', requireStrictAdmin, invoiceUpload, (req, res) => {
  try {
    const { amount, category } = req.body;
    const label = capitalizeFirstText(String(req.body?.label || '').trim());
    const note = capitalizeFirstText(String(req.body?.note || '').trim());
    if (!label || !Number.isFinite(Number(amount)) || Number(amount) <= 0) { cleanupUploads(req); return res.status(400).json({ error: 'Valid label and positive amount required' }); }

    const db = getDb();
    const existing = db.prepare('SELECT * FROM expenses WHERE id=?').get(req.params.id);
    if (!existing) { cleanupUploads(req); return res.status(404).json({ error: 'Expense not found' }); }
    const removedIds = JSON.parse(req.body.removed_file_ids || '[]');
    if (!Array.isArray(removedIds) || removedIds.some(id => !Number.isSafeInteger(id))) { cleanupUploads(req); return res.status(400).json({ error: 'Invalid invoice IDs' }); }

    const removedFiles = [];
    db.transaction(() => {
    db.prepare(`
      UPDATE expenses
      SET label=?, amount=?, category=?, note=?
      WHERE id=?
    `).run(label, parseFloat(amount), category || 'other', note || null, req.params.id);

    saveInvoices(db, req, Number(req.params.id));
    for (const id of removedIds) {
      const file = db.prepare('SELECT * FROM expense_files WHERE id=? AND expense_id=?').get(id, req.params.id);
      if (file) {
        db.prepare('DELETE FROM expense_files WHERE id=?').run(id);
        removedFiles.push(file);
      }
    }
    })();
    for (const file of removedFiles) { try { fs.unlinkSync(path.join(invoiceDir, path.basename(file.file_path))); } catch (_) {} }
    req.io.emit('expense_added', { id: Number(req.params.id), amount: parseFloat(amount), updated: true });
    res.json({ ok: true });
  } catch (err) {
    cleanupUploads(req);
    console.error('[caisse/expenses PUT]', err);
    res.status(500).json({ error: err.message });
  }
});

// ── DELETE /api/caisse/expenses/:id — admin only ────────────────────────────
router.delete('/expenses/:id', requireStrictAdmin, (req, res) => {
  try {
    const db = getDb();
    const files = db.prepare('SELECT * FROM expense_files WHERE expense_id=?').all(req.params.id);
    db.transaction(() => {
      db.prepare('DELETE FROM expense_files WHERE expense_id=?').run(req.params.id);
      db.prepare('DELETE FROM expenses WHERE id=?').run(req.params.id);
    })();
    for (const file of files) { try { fs.unlinkSync(path.join(invoiceDir, path.basename(file.file_path))); } catch (_) {} }
    req.io.emit('expense_added', { id: Number(req.params.id), deleted: true });
    res.json({ ok: true });
  } catch (err) {
    console.error('[caisse/expenses DELETE]', err);
    res.status(500).json({ error: err.message });
  }
});

module.exports = router;
