/*
 * Admin / system routes — diagnostics, DB backup & restore, secret rotation.
 *
 * All endpoints require a logged-in admin (strict — not reception).
 *
 * Mounted under /api/admin in server.js.
 */

const express = require('express');
const fs = require('fs');
const path = require('path');
const os = require('os');
const multer = require('multer');
const { requireAuth, requireStrictAdmin } = require('../middleware');
const { getDb } = require('../db');
const { DATA_DIR, DB_PATH, STORAGE_DIR } = require('../paths');
const { rotateSecret, SECRET_FILE } = require('../installSecret');

const router = express.Router();
router.use(requireAuth, requireStrictAdmin);

// ---------------------------------------------------------------------------
// GET /api/admin/diagnostics
//   Returns a snapshot of what's running and where data lives.
// ---------------------------------------------------------------------------
router.get('/diagnostics', (_req, res) => {
  const safeStat = (p) => {
    try { const s = fs.statSync(p); return { exists: true, size: s.size, mtime: s.mtime }; }
    catch { return { exists: false }; }
  };

  const db = getDb();
  let counts = {};
  try {
    counts = {
      users:    db.prepare('SELECT COUNT(*) AS c FROM users').get().c,
      tasks:    db.prepare('SELECT COUNT(*) AS c FROM tasks').get().c,
      payments: db.prepare('SELECT COUNT(*) AS c FROM payments').get().c,
      sessions: db.prepare('SELECT COUNT(*) AS c FROM sessions').get().c,
    };
  } catch (e) {
    counts = { error: e.message };
  }

  const mode = process.env.TRANSLATION_CENTER_SERVICE_MODE === '1' ? 'service' : 'standalone';

  const memUsage = process.memoryUsage();

  res.json({
    server: {
      mode,
      hostname: os.hostname(),
      platform: process.platform,
      arch: process.arch,
      nodeVersion: process.version,
      uptimeSeconds: Math.round(process.uptime()),
      pid: process.pid,
      memoryMB: Math.round(memUsage.rss / 1024 / 1024),
    },
    paths: {
      dataDir: DATA_DIR,
      dbPath: DB_PATH,
      storageDir: STORAGE_DIR,
      installSecretFile: SECRET_FILE,
    },
    files: {
      database:    safeStat(DB_PATH),
      databaseWal: safeStat(`${DB_PATH}-wal`),
      databaseShm: safeStat(`${DB_PATH}-shm`),
      installSecret: safeStat(SECRET_FILE),
    },
    counts,
    timestamp: new Date().toISOString(),
  });
});

// ---------------------------------------------------------------------------
// GET /api/admin/backup
//   Streams a consistent SQLite snapshot to the client as a download.
//   Uses better-sqlite3's online backup so the service does not need to stop.
// ---------------------------------------------------------------------------
router.get('/backup', async (_req, res) => {
  try {
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    const tmpDir = path.join(DATA_DIR, 'tmp');
    fs.mkdirSync(tmpDir, { recursive: true });
    const tmpFile = path.join(tmpDir, `backup-${stamp}.db`);

    const db = getDb();
    // better-sqlite3: db.backup(destination) returns a Promise.
    await db.backup(tmpFile);

    res.setHeader('Content-Type', 'application/octet-stream');
    res.setHeader('Content-Disposition', `attachment; filename="translation-center-backup-${stamp}.db"`);
    const stream = fs.createReadStream(tmpFile);
    stream.pipe(res);
    stream.on('close', () => {
      // Best-effort cleanup
      try { fs.unlinkSync(tmpFile); } catch {}
    });
    stream.on('error', (err) => {
      console.error('[admin/backup] stream error', err);
      try { fs.unlinkSync(tmpFile); } catch {}
    });
  } catch (err) {
    console.error('[admin/backup] failed', err);
    if (!res.headersSent) {
      res.status(500).json({ error: 'backup_failed', message: err.message });
    }
  }
});

// ---------------------------------------------------------------------------
// POST /api/admin/restore
//   Replaces the live database with the uploaded SQLite file.
//   Multipart/form-data: field "file".
//
//   The current DB is renamed (kept as <db>.before-restore-<ts>) so a manual
//   rollback is possible. After restore the process exits (1) so the service
//   wrapper restarts it cleanly with the new DB; in standalone mode the user
//   simply restarts the app.
// ---------------------------------------------------------------------------
const upload = multer({
  dest: path.join(DATA_DIR, 'tmp'),
  limits: { fileSize: 500 * 1024 * 1024 }, // 500 MB cap
});

router.post('/restore', upload.single('file'), (req, res) => {
  if (!req.file) return res.status(400).json({ error: 'no_file' });
  const uploadedPath = req.file.path;

  // Quick sanity check: SQLite files start with "SQLite format 3\0"
  let header;
  try {
    const fd = fs.openSync(uploadedPath, 'r');
    const buf = Buffer.alloc(16);
    fs.readSync(fd, buf, 0, 16, 0);
    fs.closeSync(fd);
    header = buf.toString('utf8');
  } catch {
    try { fs.unlinkSync(uploadedPath); } catch {}
    return res.status(400).json({ error: 'unreadable_file' });
  }
  if (!header.startsWith('SQLite format 3')) {
    try { fs.unlinkSync(uploadedPath); } catch {}
    return res.status(400).json({ error: 'not_a_sqlite_file' });
  }

  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const stash = `${DB_PATH}.before-restore-${stamp}`;

  try {
    // Close the DB so we can move the file on Windows.
    const db = getDb();
    try { db.close(); } catch {}

    // Move current DB (and WAL/SHM) aside.
    if (fs.existsSync(DB_PATH))         fs.renameSync(DB_PATH, stash);
    if (fs.existsSync(`${DB_PATH}-wal`)) try { fs.unlinkSync(`${DB_PATH}-wal`); } catch {}
    if (fs.existsSync(`${DB_PATH}-shm`)) try { fs.unlinkSync(`${DB_PATH}-shm`); } catch {}

    // Move uploaded file into place.
    fs.renameSync(uploadedPath, DB_PATH);

    res.json({
      ok: true,
      message: 'Database restored. Server will restart in 1 second.',
      previousDbStashedAt: stash,
    });

    // Give the response time to flush, then exit so the service wrapper
    // restarts us with the new DB and clean migration pass.
    setTimeout(() => {
      console.warn('[admin/restore] exiting to apply restored database');
      process.exit(1);
    }, 1000);
  } catch (err) {
    console.error('[admin/restore] failed', err);
    // Try to roll back if we already moved things.
    try {
      if (!fs.existsSync(DB_PATH) && fs.existsSync(stash)) fs.renameSync(stash, DB_PATH);
    } catch {}
    try { if (fs.existsSync(uploadedPath)) fs.unlinkSync(uploadedPath); } catch {}
    if (!res.headersSent) res.status(500).json({ error: 'restore_failed', message: err.message });
  }
});

// ---------------------------------------------------------------------------
// POST /api/admin/rotate-secret
//   Generates a new install secret, persists it, and returns it once.
//   After this, every client must reconnect with the new secret.
// ---------------------------------------------------------------------------
router.post('/rotate-secret', (_req, res) => {
  try {
    const next = rotateSecret();
    res.json({ ok: true, secret: next });
  } catch (err) {
    console.error('[admin/rotate-secret] failed', err);
    res.status(500).json({ error: 'rotate_failed', message: err.message });
  }
});

// ---------------------------------------------------------------------------
// GET /api/admin/install-secret
//   Returns the current install secret (admin only). Useful for the UI to
//   show it on the server PC instead of asking the user to read a file.
// ---------------------------------------------------------------------------
router.get('/install-secret', (_req, res) => {
  try {
    const { getOrCreateSecret } = require('../installSecret');
    res.json({ secret: getOrCreateSecret() });
  } catch (err) {
    res.status(500).json({ error: 'read_failed', message: err.message });
  }
});

module.exports = router;
