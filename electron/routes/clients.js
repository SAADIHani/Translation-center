const path = require('path');
const fs = require('fs');
const multer = require('multer');
const router = require('express').Router();
const { getDb } = require('../db');
const { requireAuth, requireStrictAdmin } = require('../middleware');
const {
  attachTranslationPairs,
  ensureClientMasterDocument,
  getDataAbsolutePath,
  getReferencedTaskFilePaths,
  rebuildClientMasterDocument,
  taskFilePathKey,
  upsertClient,
} = require('../taskHelpers');
const { DATA_DIR } = require('../paths');
const { taskForRole } = require('../financePermissions');

router.use(requireAuth);

function canManageClients(user) {
  return ['admin', 'reception', 'senior'].includes(user?.role);
}

function ensureTempDir() {
  const tmpDir = path.join(DATA_DIR, 'tmp');
  fs.mkdirSync(tmpDir, { recursive: true });
  return tmpDir;
}

const upload = multer({
  dest: ensureTempDir(),
  limits: { fileSize: 25 * 1024 * 1024 },
  fileFilter: (_req, file, cb) => {
    const ext = path.extname(file.originalname || '').toLowerCase();
    if (!['.doc', '.docx'].includes(ext)) return cb(new Error('Unsupported master document type'));
    cb(null, true);
  },
});

router.get('/', (req, res) => {
  if (!canManageClients(req.user)) {
    return res.status(403).json({ error: 'Forbidden' });
  }

  const db = getDb();
  const clients = db.prepare(`
    SELECT c.*,
      COUNT(t.id) as tasks_count,
      MAX(COALESCE(t.completed_at, t.updated_at, t.created_at)) as last_activity_at
    FROM clients c
    LEFT JOIN tasks t ON t.client_id = c.id
    GROUP BY c.id
    ORDER BY c.full_name COLLATE NOCASE ASC
  `).all();
  res.json(clients);
});

router.get('/:id', (req, res) => {
  if (!canManageClients(req.user)) {
    return res.status(403).json({ error: 'Forbidden' });
  }

  const db = getDb();
  const client = db.prepare(`
    SELECT c.*,
      COUNT(t.id) as tasks_count
    FROM clients c
    LEFT JOIN tasks t ON t.client_id = c.id
    WHERE c.id=?
    GROUP BY c.id
  `).get(req.params.id);
  if (!client) return res.status(404).json({ error: 'Client not found' });

  const tasks = attachTranslationPairs(db, db.prepare(`
    SELECT t.*,
      u.name as assigned_to_name
    FROM tasks t
    LEFT JOIN users u ON t.assigned_to = u.id
    WHERE t.client_id=?
    ORDER BY t.created_at DESC, t.id DESC
  `).all(client.id));

  res.json({ ...client, tasks: tasks.map(task => taskForRole(task, req.user.role)) });
});

router.post('/', (req, res) => {
  if (!canManageClients(req.user)) {
    return res.status(403).json({ error: 'Forbidden' });
  }

  try {
    const db = getDb();
    const client = upsertClient(db, req.body || {});
    res.json({ id: client.id, client });
  } catch (error) {
    res.status(400).json({ error: error.message });
  }
});

router.put('/:id', (req, res) => {
  if (!canManageClients(req.user)) {
    return res.status(403).json({ error: 'Forbidden' });
  }

  try {
    const db = getDb();
    const existing = db.prepare('SELECT * FROM clients WHERE id=?').get(req.params.id);
    if (!existing) return res.status(404).json({ error: 'Client not found' });

    const client = upsertClient(db, {
      id: req.params.id,
      full_name: req.body?.full_name,
      phone: req.body?.phone,
      ...(req.body?.phone2 !== undefined ? { phone2: req.body.phone2 } : {}),
      email: req.body?.email,
      is_blacklisted: req.body?.is_blacklisted,
      blacklist_note: req.body?.blacklist_note,
    });

    db.prepare(`
      UPDATE tasks
      SET client_name=?, client_phone=?, client_phone2=?, client_email=?, updated_at=?
      WHERE client_id=?
    `).run(client.full_name, client.phone, client.phone2, client.email, new Date().toISOString(), client.id);

    res.json({ ok: true, client });
  } catch (error) {
    res.status(400).json({ error: error.message });
  }
});

router.delete('/:id', (req, res) => {
  if (!canManageClients(req.user)) {
    return res.status(403).json({ error: 'Forbidden' });
  }

  const db = getDb();
  const client = db.prepare('SELECT * FROM clients WHERE id=?').get(req.params.id);
  if (!client) return res.status(404).json({ error: 'Client not found' });

  db.prepare('UPDATE tasks SET client_id=NULL, updated_at=? WHERE client_id=?')
    .run(new Date().toISOString(), client.id);
  db.prepare('DELETE FROM clients WHERE id=?').run(client.id);

  if (client.master_document_path && !getReferencedTaskFilePaths(db).has(taskFilePathKey(client.master_document_path))) {
    const absPath = getDataAbsolutePath(client.master_document_path);
    if (fs.existsSync(absPath)) {
      try { fs.unlinkSync(absPath); } catch (_) {}
    }
  }

  res.json({ ok: true });
});

router.get('/:id/master-document', (req, res) => {
  if (!canManageClients(req.user) && !['translator'].includes(req.user?.role)) {
    return res.status(403).json({ error: 'Forbidden' });
  }

  const db = getDb();
  const client = db.prepare('SELECT * FROM clients WHERE id=?').get(req.params.id);
  if (!client) return res.status(404).json({ error: 'Client not found' });

  async function sendDocument() {
    const masterDocument = await ensureClientMasterDocument(db, client.id);
    if (!masterDocument?.absPath || !fs.existsSync(masterDocument.absPath)) {
      return res.status(404).json({ error: 'Master document not available' });
    }
    return res.sendFile(masterDocument.absPath);
  }

  sendDocument().catch((error) => {
    console.error('[clients] master document error:', error);
    res.status(500).json({ error: error.message });
  });
});

router.post('/:id/upload-master-document', upload.single('file'), async (req, res) => {
  if (!canManageClients(req.user) && req.user?.role !== 'translator') {
    return res.status(403).json({ error: 'Forbidden' });
  }

  const db = getDb();
  const client = db.prepare('SELECT * FROM clients WHERE id=?').get(req.params.id);
  if (!client) return res.status(404).json({ error: 'Client not found' });
  if (!req.file) return res.status(400).json({ error: 'Missing file' });

  try {
    const masterDocument = await ensureClientMasterDocument(db, client.id);
    if (!masterDocument?.absPath) throw new Error('Master document is not available');

    fs.copyFileSync(req.file.path, masterDocument.absPath);
    try { fs.unlinkSync(req.file.path); } catch (_) {}

    db.prepare('UPDATE clients SET master_document_path=?, updated_at=? WHERE id=?')
      .run(masterDocument.filePath, new Date().toISOString(), client.id);

    res.json({
      ok: true,
      filePath: masterDocument.filePath,
      fileName: masterDocument.fileName,
    });
  } catch (error) {
    try {
      if (req.file?.path && fs.existsSync(req.file.path)) fs.unlinkSync(req.file.path);
    } catch (_) {}
    console.error('[clients] master document upload failed:', error);
    res.status(500).json({ error: error.message });
  }
});

router.post('/:id/rebuild-master-document', requireStrictAdmin, (req, res) => {
  const db = getDb();
  rebuildClientMasterDocument(db, req.params.id)
    .then((result) => {
      if (!result) return res.status(404).json({ error: 'Client not found' });
      res.json(result);
    })
    .catch((error) => {
      console.error('[clients] manual rebuild failed:', error);
      res.status(500).json({ error: error.message });
    });
});

module.exports = router;
