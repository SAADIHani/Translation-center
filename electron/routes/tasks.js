const router = require('express').Router();
const multer = require('multer');
const path = require('path');
const fs = require('fs');
const { getDb } = require('../db');
const { requireAuth } = require('../middleware');
const { DATA_DIR, STORAGE_DIR } = require('../paths');

router.use(requireAuth);

const ALLOWED_EXTENSIONS = new Set(['.docx', '.doc', '.pdf', '.txt', '.odt', '.html', '.htm']);

function ensureTempDir() {
  const tmpDir = path.join(DATA_DIR, 'tmp');
  fs.mkdirSync(tmpDir, { recursive: true });
  return tmpDir;
}

// multer — save to tmp, move after task created
const upload = multer({
  dest: ensureTempDir(),
  limits: { fileSize: 25 * 1024 * 1024 },
  fileFilter: (_req, file, cb) => {
    const ext = path.extname(file.originalname || '').toLowerCase();
    if (!ALLOWED_EXTENSIONS.has(ext)) return cb(new Error('Unsupported file type'));
    cb(null, true);
  },
});

function sanitize(str) {
  return str.toLowerCase().replace(/[^a-z0-9_\-]/g, '_').replace(/_+/g, '_').slice(0, 60);
}

function taskSelectSql(extraWhere = '') {
  return `
    SELECT t.*,
      u1.name as assigned_to_name,
      u2.name as validated_by_name,
      u3.name as created_by_name,
      p.name as assigned_post_name,
      COALESCE(pay.total_paid, 0) as payments_total,
      CASE
        WHEN COALESCE(pay.total_paid, 0) > 0 THEN COALESCE(pay.total_paid, 0)
        ELSE COALESCE(t.advance_amount, 0)
      END as credited_paid,
      CASE
        WHEN t.total_price > CASE
          WHEN COALESCE(pay.total_paid, 0) > 0 THEN COALESCE(pay.total_paid, 0)
          ELSE COALESCE(t.advance_amount, 0)
        END THEN t.total_price - CASE
          WHEN COALESCE(pay.total_paid, 0) > 0 THEN COALESCE(pay.total_paid, 0)
          ELSE COALESCE(t.advance_amount, 0)
        END
        ELSE 0
      END as remaining_amount
    FROM tasks t
    LEFT JOIN users u1 ON t.assigned_to = u1.id
    LEFT JOIN users u2 ON t.validated_by = u2.id
    LEFT JOIN users u3 ON t.created_by = u3.id
    LEFT JOIN posts p ON u1.post_id = p.id
    LEFT JOIN (
      SELECT task_id, SUM(amount) as total_paid
      FROM payments
      GROUP BY task_id
    ) pay ON pay.task_id = t.id
    WHERE 1=1 ${extraWhere}
  `;
}

// GET /api/tasks
router.get('/', (req, res) => {
  const db = getDb();
  const { status } = req.query;
  const role = req.user.role;
  const userId = req.user.id;

  let sql = taskSelectSql();
  const params = [];

  // Translators: only their own tasks, only relevant statuses
  if (role === 'translator') {
    sql += ` AND t.assigned_to = ?
             AND t.status IN ('assigned','in_progress','validating','validated','returned','cancelled')`;
    params.push(userId);
  }

  // Seniors: only tasks they are related to (validated_by = them OR unclaimed in_review)
  if (role === 'senior') {
    sql += ` AND (t.validated_by = ? OR (t.status = 'in_review' AND (t.validated_by IS NULL OR t.validated_by = ?)))
             AND t.status IN ('in_review','validating','validated','returned','cancelled')`;
    params.push(userId, userId);
  }

  // Admin and reception: see all tasks (no extra filter)

  if (status) { sql += ' AND t.status=?'; params.push(status); }
  sql += ' ORDER BY t.created_at DESC';
  res.json(db.prepare(sql).all(...params));
});

// GET /api/tasks/validation-queue — all in_review tasks (not locked to someone else)
router.get('/validation-queue', (req, res) => {
  const db = getDb();
  const userId = req.user.id;
  const tasks = db.prepare(`
    SELECT t.*,
      u1.name as assigned_to_name,
      u3.name as created_by_name
    FROM tasks t
    LEFT JOIN users u1 ON t.assigned_to = u1.id
    LEFT JOIN users u3 ON t.created_by = u3.id
    WHERE t.status IN ('in_review','validating')
    AND (t.validated_by IS NULL OR t.validated_by = ?)
    ORDER BY t.created_at DESC
  `).all(userId);
  res.json(tasks);
});

// GET /api/tasks/:id
router.get('/:id', (req, res) => {
  const db = getDb();
  const task = db.prepare(taskSelectSql(' AND t.id=?')).get(req.params.id);
  if (!task) return res.status(404).json({ error: 'Not found' });

  const files = db.prepare('SELECT * FROM task_files WHERE task_id=?').all(task.id);
  const payments = db.prepare(`
    SELECT p.*, u.name as confirmed_by_name
    FROM payments p
    LEFT JOIN users u ON p.confirmed_by = u.id
    WHERE p.task_id=?
    ORDER BY p.confirmed_at DESC
  `).all(task.id);
  const history = db.prepare(`
    SELECT h.*, u.name as changed_by_name FROM task_history h
    LEFT JOIN users u ON h.changed_by = u.id
    WHERE h.task_id=? ORDER BY h.changed_at DESC
  `).all(task.id);
  const feedbacks = db.prepare(`
    SELECT f.*, u.name as from_name FROM feedback f
    LEFT JOIN users u ON f.from_user_id = u.id
    WHERE f.task_id=? ORDER BY f.created_at DESC
  `).all(task.id);

  res.json({ ...task, files, history, feedbacks, payments });
});

// POST /api/tasks — create task with file upload
router.post('/', upload.single('file'), (req, res) => {
  const { client_name, source_language, target_language, deadline, notes, total_price, advance_amount } = req.body;
  if (!client_name || !source_language || !target_language || !deadline || total_price === undefined || total_price === null || total_price === '') {
    return res.status(400).json({ error: 'Missing required fields' });
  }
  if (parseFloat(total_price) <= 0) {
    return res.status(400).json({ error: 'Total price is required' });
  }

  const db = getDb();
  const now = new Date().toISOString();

  // Insert task first to get ID
  const result = db.prepare(`
    INSERT INTO tasks (client_name, source_language, target_language, deadline, notes, total_price, advance_amount, status, created_by, created_at, updated_at)
    VALUES (?,?,?,?,?,?,?, 'received',?,?,?)
  `).run(client_name, source_language, target_language, deadline, notes || '', parseFloat(total_price) || 0, parseFloat(advance_amount) || 0, req.user.id, now, now);

  const taskId = result.lastInsertRowid;
  const paddedId = String(taskId).padStart(4, '0');
  const folderName = `${paddedId}_${sanitize(client_name)}_${sanitize(source_language)}_${sanitize(target_language)}`;
  const clientFolder = path.join(STORAGE_DIR, sanitize(client_name));
  const taskFolder = path.join(clientFolder, folderName);
  const originalFolder = path.join(taskFolder, 'original');
  const newFolder = path.join(taskFolder, 'new');

  fs.mkdirSync(originalFolder, { recursive: true });
  fs.mkdirSync(newFolder, { recursive: true });

  const storagePath = path.join('storage', sanitize(client_name), folderName);
  db.prepare('UPDATE tasks SET storage_path=? WHERE id=?').run(storagePath, taskId);

  // Move uploaded file
  if (req.file) {
    const ext = path.extname(req.file.originalname) || '.docx';
    const safeName = sanitize(path.basename(req.file.originalname, ext)) + ext;
    const destPath = path.join(originalFolder, safeName);
    fs.renameSync(req.file.path, destPath);

    db.prepare(`
      INSERT INTO task_files (task_id, file_type, file_name, file_path, uploaded_by, uploaded_at)
      VALUES (?,?,?,?,?,?)
    `).run(taskId, 'original', safeName, path.join(storagePath, 'original', safeName), req.user.id, now);
  }

  db.prepare('INSERT INTO task_history (task_id, changed_by, old_status, new_status, note, changed_at) VALUES (?,?,?,?,?,?)')
    .run(taskId, req.user.id, null, 'received', 'Task created', now);

  req.io.emit('task_created', { taskId, clientName: client_name });
  res.json({ id: taskId });
});

// PUT /api/tasks/:id — edit task basic info
router.put('/:id', (req, res) => {
  const { client_name, source_language, target_language, deadline, notes, total_price, advance_amount } = req.body;
  if (!client_name || !source_language || !target_language || !deadline || total_price === undefined || total_price === null || total_price === '') {
    return res.status(400).json({ error: 'Missing required fields' });
  }
  if (parseFloat(total_price) <= 0) {
    return res.status(400).json({ error: 'Total price is required' });
  }

  const db = getDb();
  const task = db.prepare('SELECT * FROM tasks WHERE id=?').get(req.params.id);
  if (!task) return res.status(404).json({ error: 'Not found' });

  const now = new Date().toISOString();
  db.prepare(`
    UPDATE tasks
    SET client_name=?, source_language=?, target_language=?, deadline=?, notes=?, total_price=?, advance_amount=?, updated_at=?
    WHERE id=?
  `).run(
    client_name,
    source_language,
    target_language,
    deadline,
    notes || '',
    parseFloat(total_price),
    parseFloat(advance_amount) || 0,
    now,
    task.id,
  );

  db.prepare('INSERT INTO task_history (task_id, changed_by, old_status, new_status, note, changed_at) VALUES (?,?,?,?,?,?)')
    .run(task.id, req.user.id, task.status, task.status, 'Task details updated', now);

  req.io.emit('task_updated', { taskId: task.id, status: task.status });
  res.json({ ok: true });
});

// PATCH /api/tasks/:id/confirm-payment
router.patch('/:id/confirm-payment', (req, res) => {
  const { amount, note } = req.body;
  const db = getDb();
  const task = db.prepare('SELECT * FROM tasks WHERE id=?').get(req.params.id);
  if (!task) return res.status(404).json({ error: 'Not found' });
  if (task.status !== 'received') return res.status(400).json({ error: 'Task not in received state' });

  const now = new Date().toISOString();
  db.prepare('UPDATE tasks SET advance_amount=?, advance_confirmed=1, status=?, updated_at=? WHERE id=?')
    .run(parseFloat(amount) || task.advance_amount, 'advance_paid', now, task.id);

  db.prepare('INSERT INTO payments (task_id, amount, payment_type, note, confirmed_by, confirmed_at) VALUES (?,?,?,?,?,?)')
    .run(task.id, parseFloat(amount) || task.advance_amount, 'advance', note || 'Advance payment', req.user.id, now);

  db.prepare('INSERT INTO task_history (task_id, changed_by, old_status, new_status, note, changed_at) VALUES (?,?,?,?,?,?)')
    .run(task.id, req.user.id, 'received', 'advance_paid', `Advance payment confirmed: ${amount}`, now);

  req.io.emit('task_updated', { taskId: task.id, status: 'advance_paid' });
  res.json({ ok: true });
});

router.patch('/:id/add-payment', (req, res) => {
  const { amount, note } = req.body;
  const db = getDb();
  const task = db.prepare('SELECT * FROM tasks WHERE id=?').get(req.params.id);
  if (!task) return res.status(404).json({ error: 'Not found' });
  if (!amount || parseFloat(amount) <= 0) return res.status(400).json({ error: 'Valid payment amount required' });

  const now = new Date().toISOString();
  db.prepare('INSERT INTO payments (task_id, amount, payment_type, note, confirmed_by, confirmed_at) VALUES (?,?,?,?,?,?)')
    .run(task.id, parseFloat(amount), 'other', note || 'Additional payment', req.user.id, now);

  db.prepare('INSERT INTO task_history (task_id, changed_by, old_status, new_status, note, changed_at) VALUES (?,?,?,?,?,?)')
    .run(task.id, req.user.id, task.status, task.status, `Additional payment recorded: ${amount}`, now);

  req.io.emit('task_updated', { taskId: task.id, status: task.status });
  res.json({ ok: true });
});

// PATCH /api/tasks/:id/assign
router.patch('/:id/assign', (req, res) => {
  const { user_id } = req.body;
  const db = getDb();
  const task = db.prepare('SELECT * FROM tasks WHERE id=?').get(req.params.id);
  if (!task) return res.status(404).json({ error: 'Not found' });
  if (!task.advance_confirmed) return res.status(400).json({ error: 'Payment not confirmed' });
  if (task.status !== 'advance_paid') return res.status(400).json({ error: 'Task not ready to assign' });

  const now = new Date().toISOString();
  db.prepare('UPDATE tasks SET assigned_to=?, status=?, updated_at=? WHERE id=?')
    .run(user_id, 'assigned', now, task.id);

  db.prepare('INSERT INTO task_history (task_id, changed_by, old_status, new_status, note, changed_at) VALUES (?,?,?,?,?,?)')
    .run(task.id, req.user.id, 'advance_paid', 'assigned', `Assigned to user ${user_id}`, now);

  // alert for translator
  db.prepare('INSERT INTO alerts (task_id, alert_type, resolved, created_at) VALUES (?,?,0,?)')
    .run(task.id, 'assignment', now);

  req.io.emit('task_assigned', { taskId: task.id, assignedTo: user_id });
  res.json({ ok: true });
});

// PATCH /api/tasks/:id/start
router.patch('/:id/start', (req, res) => {
  const db = getDb();
  const task = db.prepare('SELECT * FROM tasks WHERE id=?').get(req.params.id);
  if (!task) return res.status(404).json({ error: 'Not found' });

  const now = new Date().toISOString();
  db.prepare('UPDATE tasks SET status=?, updated_at=? WHERE id=?').run('in_progress', now, task.id);
  db.prepare('INSERT INTO task_history (task_id, changed_by, old_status, new_status, note, changed_at) VALUES (?,?,?,?,?,?)')
    .run(task.id, req.user.id, 'assigned', 'in_progress', 'Translator started work', now);

  req.io.emit('task_updated', { taskId: task.id, status: 'in_progress' });
  res.json({ ok: true });
});

// PATCH /api/tasks/:id/rework — translator resumes a returned task
router.patch('/:id/rework', (req, res) => {
  const db = getDb();
  const task = db.prepare('SELECT * FROM tasks WHERE id=?').get(req.params.id);
  if (!task) return res.status(404).json({ error: 'Not found' });
  if (task.status !== 'returned') return res.status(400).json({ error: 'Task is not in returned state' });

  const now = new Date().toISOString();
  db.prepare('UPDATE tasks SET status=?, updated_at=? WHERE id=?').run('in_progress', now, task.id);
  db.prepare('INSERT INTO task_history (task_id, changed_by, old_status, new_status, note, changed_at) VALUES (?,?,?,?,?,?)')
    .run(task.id, req.user.id, 'returned', 'in_progress', 'Translator resumed work after feedback', now);

  req.io.emit('task_updated', { taskId: task.id, status: 'in_progress' });
  res.json({ ok: true });
});

// PATCH /api/tasks/:id/submit — translator submits for review
router.patch('/:id/submit', (req, res) => {
  const db = getDb();
  const task = db.prepare('SELECT * FROM tasks WHERE id=?').get(req.params.id);
  if (!task) return res.status(404).json({ error: 'Not found' });

  const now = new Date().toISOString();
  db.prepare('UPDATE tasks SET status=?, updated_at=? WHERE id=?').run('in_review', now, task.id);
  db.prepare('INSERT INTO task_history (task_id, changed_by, old_status, new_status, note, changed_at) VALUES (?,?,?,?,?,?)')
    .run(task.id, req.user.id, task.status, 'in_review', 'Submitted for review', now);

  req.io.emit('task_submitted', { taskId: task.id });
  res.json({ ok: true });
});

// PATCH /api/tasks/:id/claim — senior claims task from queue
router.patch('/:id/claim', (req, res) => {
  const db = getDb();
  const task = db.prepare('SELECT * FROM tasks WHERE id=?').get(req.params.id);
  if (!task) return res.status(404).json({ error: 'Not found' });
  if (task.status !== 'in_review') return res.status(400).json({ error: 'Task not in review queue' });
  if (task.validated_by && task.validated_by !== req.user.id) {
    return res.status(400).json({ error: 'Task already claimed by another senior' });
  }

  const now = new Date().toISOString();
  db.prepare('UPDATE tasks SET status=?, validated_by=?, updated_at=? WHERE id=?')
    .run('validating', req.user.id, now, task.id);
  db.prepare('INSERT INTO task_history (task_id, changed_by, old_status, new_status, note, changed_at) VALUES (?,?,?,?,?,?)')
    .run(task.id, req.user.id, 'in_review', 'validating', `Claimed by senior ${req.user.id}`, now);

  req.io.emit('task_claimed', { taskId: task.id, seniorId: req.user.id });
  res.json({ ok: true });
});

// PATCH /api/tasks/:id/approve — senior approves
router.patch('/:id/approve', (req, res) => {
  const db = getDb();
  const task = db.prepare('SELECT * FROM tasks WHERE id=?').get(req.params.id);
  if (!task) return res.status(404).json({ error: 'Not found' });

  const now = new Date().toISOString();
  db.prepare('UPDATE tasks SET status=?, validated_by=?, updated_at=? WHERE id=?')
    .run('validated', req.user.id, now, task.id);
  db.prepare('INSERT INTO task_history (task_id, changed_by, old_status, new_status, note, changed_at) VALUES (?,?,?,?,?,?)')
    .run(task.id, req.user.id, task.status, 'validated', 'Approved by senior translator', now);

  req.io.emit('task_validated', { taskId: task.id });
  res.json({ ok: true });
});

// PATCH /api/tasks/:id/complete — admin/reception marks final completion after full payment
router.patch('/:id/complete', (req, res) => {
  const db = getDb();
  const task = db.prepare(taskSelectSql(' AND t.id=?')).get(req.params.id);
  if (!task) return res.status(404).json({ error: 'Not found' });
  if (task.status !== 'validated') return res.status(400).json({ error: 'Task must be validated first' });

  const now = new Date().toISOString();
  if ((task.remaining_amount || 0) > 0) {
    db.prepare('INSERT INTO payments (task_id, amount, payment_type, note, confirmed_by, confirmed_at) VALUES (?,?,?,?,?,?)')
      .run(task.id, task.remaining_amount, 'other', 'Automatic final payment on completion', req.user.id, now);

    db.prepare('INSERT INTO task_history (task_id, changed_by, old_status, new_status, note, changed_at) VALUES (?,?,?,?,?,?)')
      .run(task.id, req.user.id, task.status, task.status, `Remaining payment recorded automatically: ${task.remaining_amount}`, now);
  }

  db.prepare('UPDATE tasks SET status=?, updated_at=? WHERE id=?').run('completed', now, task.id);
  db.prepare('INSERT INTO task_history (task_id, changed_by, old_status, new_status, note, changed_at) VALUES (?,?,?,?,?,?)')
    .run(task.id, req.user.id, 'validated', 'completed', 'Task marked as completed after full payment', now);

  req.io.emit('task_updated', { taskId: task.id, status: 'completed' });
  res.json({ ok: true });
});

// PATCH /api/tasks/:id/return — senior returns with feedback
router.patch('/:id/return', (req, res) => {
  const { feedback } = req.body;
  if (!feedback) return res.status(400).json({ error: 'Feedback message required' });

  const db = getDb();
  const task = db.prepare('SELECT * FROM tasks WHERE id=?').get(req.params.id);
  if (!task) return res.status(404).json({ error: 'Not found' });

  const now = new Date().toISOString();
  db.prepare('UPDATE tasks SET status=?, validated_by=NULL, updated_at=? WHERE id=?')
    .run('returned', now, task.id);
  db.prepare('INSERT INTO task_history (task_id, changed_by, old_status, new_status, note, changed_at) VALUES (?,?,?,?,?,?)')
    .run(task.id, req.user.id, task.status, 'returned', `Returned: ${feedback}`, now);
  db.prepare('INSERT INTO feedback (task_id, from_user_id, message, created_at) VALUES (?,?,?,?)')
    .run(task.id, req.user.id, feedback, now);
  db.prepare('INSERT INTO alerts (task_id, alert_type, resolved, created_at) VALUES (?,?,0,?)')
    .run(task.id, 'feedback', now);

  req.io.emit('task_returned', { taskId: task.id, feedback });
  res.json({ ok: true });
});

// POST /api/tasks/:id/upload-translation — translator uploads/saves translated file
router.post('/:id/upload-translation', upload.single('file'), (req, res) => {
  const db = getDb();
  const task = db.prepare('SELECT * FROM tasks WHERE id=?').get(req.params.id);
  if (!task || !req.file) return res.status(400).json({ error: 'Missing task or file' });

  const now = new Date().toISOString();
  const newFolder = path.join(DATA_DIR, task.storage_path, 'new');
  fs.mkdirSync(newFolder, { recursive: true });

  const ext = path.extname(req.file.originalname) || '.docx';
  const safeName = `translated${ext}`;
  const destPath = path.join(newFolder, safeName);
  fs.renameSync(req.file.path, destPath);

  const filePath = path.join(task.storage_path, 'new', safeName);

  // update or insert translated file record
  const existing = db.prepare("SELECT id FROM task_files WHERE task_id=? AND file_type='translated'").get(task.id);
  if (existing) {
    db.prepare('UPDATE task_files SET file_name=?, file_path=?, uploaded_at=? WHERE id=?')
      .run(safeName, filePath, now, existing.id);
  } else {
    db.prepare('INSERT INTO task_files (task_id, file_type, file_name, file_path, uploaded_by, uploaded_at) VALUES (?,?,?,?,?,?)')
      .run(task.id, 'translated', safeName, filePath, req.user.id, now);
  }

  res.json({ ok: true, path: filePath });
});

// POST /api/tasks/:id/prepare-translation
// Copies the original document into /new/ as translated.<ext> if missing.
router.post('/:id/prepare-translation', (req, res) => {
  const db = getDb();
  const task = db.prepare('SELECT * FROM tasks WHERE id=?').get(req.params.id);
  if (!task) return res.status(404).json({ error: 'Not found' });

  const newFolder = path.join(DATA_DIR, task.storage_path, 'new');
  fs.mkdirSync(newFolder, { recursive: true });

  // If a translated file already exists, just return its absolute path
  const existing = db.prepare("SELECT * FROM task_files WHERE task_id=? AND file_type='translated'").get(task.id);
  if (existing) {
    const absPath = path.join(DATA_DIR, existing.file_path);
    return res.json({ ok: true, absPath, filePath: existing.file_path, fileName: existing.file_name });
  }

  try {
    const original = db.prepare("SELECT * FROM task_files WHERE task_id=? AND file_type='original'").get(task.id);
    if (!original) return res.status(404).json({ error: 'No original file' });

    const ext = path.extname(original.file_name || '') || '.docx';
    const safeName = `translated${ext}`;
    const destPath = path.join(newFolder, safeName);
    const originalAbsPath = path.join(DATA_DIR, original.file_path);
    fs.copyFileSync(originalAbsPath, destPath);

    const now = new Date().toISOString();
    const filePath = path.join(task.storage_path, 'new', safeName);
    db.prepare('INSERT INTO task_files (task_id, file_type, file_name, file_path, uploaded_by, uploaded_at) VALUES (?,?,?,?,?,?)')
      .run(task.id, 'translated', safeName, filePath, req.user.id, now);

    res.json({ ok: true, absPath: destPath, filePath, fileName: safeName });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// PATCH /api/tasks/:id/cancel — admin or reception only
// Body: { reason: string }
// If advance was already paid, automatically creates a refund record.
router.patch('/:id/cancel', (req, res) => {
  if (req.user.role !== 'admin' && req.user.role !== 'reception') {
    return res.status(403).json({ error: 'Admin or reception only' });
  }
  const { reason } = req.body;
  if (!reason || !reason.trim()) {
    return res.status(400).json({ error: 'A cancellation reason is required' });
  }

  const db = getDb();
  const task = db.prepare('SELECT * FROM tasks WHERE id=?').get(req.params.id);
  if (!task) return res.status(404).json({ error: 'Not found' });
  if (['completed', 'cancelled'].includes(task.status)) {
    return res.status(400).json({ error: 'Task already completed or cancelled' });
  }

  const now = new Date().toISOString();

  db.prepare('UPDATE tasks SET status=?, cancel_reason=?, updated_at=? WHERE id=?')
    .run('cancelled', reason.trim(), now, task.id);

  db.prepare('INSERT INTO task_history (task_id, changed_by, old_status, new_status, note, changed_at) VALUES (?,?,?,?,?,?)')
    .run(task.id, req.user.id, task.status, 'cancelled', `Cancelled: ${reason.trim()}`, now);

  // If advance payment was confirmed, create a refund record automatically
  let refundCreated = false;
  if (task.advance_confirmed && task.advance_amount > 0) {
    db.prepare(`
      INSERT INTO refunds (task_id, amount, reason, refunded_by, refunded_at)
      VALUES (?, ?, ?, ?, ?)
    `).run(task.id, task.advance_amount, reason.trim(), req.user.id, now);
    refundCreated = true;
  }

  req.io.emit('task_updated', { taskId: task.id, status: 'cancelled' });
  res.json({ ok: true, refundCreated, refundAmount: refundCreated ? task.advance_amount : 0 });
});

// GET /api/tasks/:id/translation-abspath
// Returns the absolute disk path of the current translated file (for Electron shell.openPath)
router.get('/:id/translation-abspath', (req, res) => {
  const db = getDb();
  const task = db.prepare('SELECT * FROM tasks WHERE id=?').get(req.params.id);
  if (!task) return res.status(404).json({ error: 'Not found' });

  const file = db.prepare("SELECT * FROM task_files WHERE task_id=? AND file_type='translated'").get(task.id);
  if (!file) return res.status(404).json({ error: 'No translation file' });

  const absPath = path.join(DATA_DIR, file.file_path);
  res.json({ absPath, filePath: file.file_path, fileName: file.file_name });
});

// GET /api/tasks/:id/new-folder-abspath
// Returns the absolute path to the /new/ folder for this task (for shell.openPath folder)
router.get('/:id/new-folder-abspath', (req, res) => {
  const db = getDb();
  const task = db.prepare('SELECT * FROM tasks WHERE id=?').get(req.params.id);
  if (!task || !task.storage_path) return res.status(404).json({ error: 'Not found' });

  const absFolderPath = path.join(DATA_DIR, task.storage_path, 'new');
  // Ensure the folder exists
  fs.mkdirSync(absFolderPath, { recursive: true });
  res.json({ absFolderPath });
});

// GET /api/tasks/:id/original-abspath
// Returns the absolute disk path of the original file (for Electron shell.openPath)
router.get('/:id/original-abspath', (req, res) => {
  const db = getDb();
  const task = db.prepare('SELECT * FROM tasks WHERE id=?').get(req.params.id);
  if (!task) return res.status(404).json({ error: 'Not found' });

  const file = db.prepare("SELECT * FROM task_files WHERE task_id=? AND file_type='original'").get(task.id);
  if (!file) return res.status(404).json({ error: 'No original file' });

  const absPath = path.join(DATA_DIR, file.file_path);
  res.json({ absPath, filePath: file.file_path, fileName: file.file_name });
});

console.log('[tasks.js] Routes loaded. POST /:id/prepare-translation is registered.');
module.exports = router;
