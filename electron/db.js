const Database = require('better-sqlite3');
const path = require('path');
const fs = require('fs');
const bcrypt = require('bcryptjs');
const {
  DATA_DIR,
  DB_PATH,
  STORAGE_DIR,
  LEGACY_DATA_DIR,
  LEGACY_DB_PATH,
  LEGACY_STORAGE_DIR,
} = require('./paths');

let db;

function copyDirectory(sourceDir, targetDir) {
  if (!fs.existsSync(sourceDir)) return;
  fs.mkdirSync(targetDir, { recursive: true });
  fs.cpSync(sourceDir, targetDir, { recursive: true, force: true });
}

function countRows(dbPath, tableName) {
  if (!fs.existsSync(dbPath)) return 0;
  const tempDb = new Database(dbPath, { readonly: true, fileMustExist: true });
  try {
    const row = tempDb.prepare(`SELECT COUNT(*) as c FROM ${tableName}`).get();
    return row?.c || 0;
  } catch (_) {
    return 0;
  } finally {
    tempDb.close();
  }
}

function backupPath(targetPath) {
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  return `${targetPath}.backup-${stamp}`;
}

function removeIfExists(targetPath) {
  if (fs.existsSync(targetPath)) {
    fs.rmSync(targetPath, { recursive: true, force: true });
  }
}

function migrateLegacyDataIfNeeded() {
  if (path.resolve(DATA_DIR) === path.resolve(LEGACY_DATA_DIR)) return;
  if (!fs.existsSync(LEGACY_DB_PATH)) return;

  fs.mkdirSync(DATA_DIR, { recursive: true });

  const legacyTaskCount = countRows(LEGACY_DB_PATH, 'tasks');
  const currentTaskCount = countRows(DB_PATH, 'tasks');

  if (legacyTaskCount === 0 || legacyTaskCount <= currentTaskCount) return;

  if (fs.existsSync(DB_PATH)) {
    fs.copyFileSync(DB_PATH, backupPath(DB_PATH));
  }
  if (fs.existsSync(`${DB_PATH}-wal`)) {
    fs.copyFileSync(`${DB_PATH}-wal`, backupPath(`${DB_PATH}-wal`));
  }
  if (fs.existsSync(`${DB_PATH}-shm`)) {
    fs.copyFileSync(`${DB_PATH}-shm`, backupPath(`${DB_PATH}-shm`));
  }
  if (fs.existsSync(STORAGE_DIR)) {
    copyDirectory(STORAGE_DIR, backupPath(STORAGE_DIR));
  }

  removeIfExists(DB_PATH);
  removeIfExists(`${DB_PATH}-wal`);
  removeIfExists(`${DB_PATH}-shm`);

  fs.copyFileSync(LEGACY_DB_PATH, DB_PATH);

  if (fs.existsSync(LEGACY_STORAGE_DIR)) {
    removeIfExists(STORAGE_DIR);
    copyDirectory(LEGACY_STORAGE_DIR, STORAGE_DIR);
  }

  console.log(`Migrated legacy data from ${LEGACY_DATA_DIR} to ${DATA_DIR}`);
}

function getDb() {
  if (!db) db = new Database(DB_PATH);
  return db;
}

async function initDb() {
  migrateLegacyDataIfNeeded();

  // Ensure the data directory exists (important on first run after install)
  fs.mkdirSync(path.dirname(DB_PATH), { recursive: true });
  fs.mkdirSync(STORAGE_DIR, { recursive: true });

  db = new Database(DB_PATH);
  db.pragma('journal_mode = WAL');
  db.pragma('busy_timeout = 5000');

  db.exec(`
    CREATE TABLE IF NOT EXISTS users (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      email TEXT UNIQUE NOT NULL,
      password_hash TEXT NOT NULL,
      role TEXT NOT NULL CHECK(role IN ('admin','reception','translator','senior')),
      post_id INTEGER,
      preferred_language TEXT DEFAULT 'en',
      is_active INTEGER DEFAULT 1,
      created_at TEXT DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS posts (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      type TEXT NOT NULL CHECK(type IN ('reception','translator','senior')),
      is_active INTEGER DEFAULT 1
    );

    CREATE TABLE IF NOT EXISTS tasks (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      client_name TEXT NOT NULL,
      source_language TEXT NOT NULL,
      target_language TEXT NOT NULL,
      deadline TEXT NOT NULL,
      notes TEXT,
      total_price REAL DEFAULT 0,
      advance_amount REAL DEFAULT 0,
      advance_confirmed INTEGER DEFAULT 0,
      status TEXT DEFAULT 'received'
        CHECK(status IN ('received','advance_paid','assigned','in_progress','in_review','validating','validated','completed','returned','cancelled')),
      assigned_to INTEGER,
      validated_by INTEGER,
      created_by INTEGER,
      storage_path TEXT,
      cancel_reason TEXT,
      created_at TEXT DEFAULT (datetime('now')),
      updated_at TEXT DEFAULT (datetime('now')),
      FOREIGN KEY(assigned_to) REFERENCES users(id),
      FOREIGN KEY(validated_by) REFERENCES users(id),
      FOREIGN KEY(created_by) REFERENCES users(id)
    );

    CREATE TABLE IF NOT EXISTS task_files (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      task_id INTEGER NOT NULL,
      file_type TEXT NOT NULL CHECK(file_type IN ('original','translated')),
      file_name TEXT NOT NULL,
      file_path TEXT NOT NULL,
      uploaded_by INTEGER,
      uploaded_at TEXT DEFAULT (datetime('now')),
      FOREIGN KEY(task_id) REFERENCES tasks(id)
    );

    CREATE TABLE IF NOT EXISTS task_history (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      task_id INTEGER NOT NULL,
      changed_by INTEGER,
      old_status TEXT,
      new_status TEXT,
      note TEXT,
      changed_at TEXT DEFAULT (datetime('now')),
      FOREIGN KEY(task_id) REFERENCES tasks(id)
    );

    CREATE TABLE IF NOT EXISTS feedback (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      task_id INTEGER NOT NULL,
      from_user_id INTEGER,
      message TEXT NOT NULL,
      created_at TEXT DEFAULT (datetime('now')),
      FOREIGN KEY(task_id) REFERENCES tasks(id)
    );

    CREATE TABLE IF NOT EXISTS payments (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      task_id INTEGER NOT NULL,
      amount REAL NOT NULL,
      payment_type TEXT DEFAULT 'advance',
      note TEXT,
      confirmed_by INTEGER,
      confirmed_at TEXT DEFAULT (datetime('now')),
      FOREIGN KEY(task_id) REFERENCES tasks(id)
    );

    CREATE TABLE IF NOT EXISTS alerts (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      task_id INTEGER,
      alert_type TEXT NOT NULL CHECK(alert_type IN ('overdue','feedback','assignment')),
      seen_by TEXT DEFAULT '[]',
      resolved INTEGER DEFAULT 0,
      created_at TEXT DEFAULT (datetime('now')),
      FOREIGN KEY(task_id) REFERENCES tasks(id)
    );

    CREATE TABLE IF NOT EXISTS sessions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL,
      token_hash TEXT UNIQUE NOT NULL,
      expires_at TEXT,
      last_seen_at TEXT DEFAULT (datetime('now')),
      created_at TEXT DEFAULT (datetime('now')),
      FOREIGN KEY(user_id) REFERENCES users(id)
    );

    CREATE TABLE IF NOT EXISTS expenses (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      label TEXT NOT NULL,
      amount REAL NOT NULL,
      category TEXT NOT NULL DEFAULT 'other'
        CHECK(category IN ('consumable','salary','rent','utility','equipment','other')),
      note TEXT,
      recorded_by INTEGER,
      created_at TEXT DEFAULT (datetime('now')),
      FOREIGN KEY(recorded_by) REFERENCES users(id)
    );

    CREATE TABLE IF NOT EXISTS refunds (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      task_id INTEGER NOT NULL,
      amount REAL NOT NULL,
      reason TEXT NOT NULL,
      refunded_by INTEGER,
      refunded_at TEXT DEFAULT (datetime('now')),
      FOREIGN KEY(task_id) REFERENCES tasks(id),
      FOREIGN KEY(refunded_by) REFERENCES users(id)
    );
  `);

  // Run migrations for columns added after initial schema creation
  runMigrations(db);

  // Seed default posts
  const postCount = db.prepare('SELECT COUNT(*) as c FROM posts').get();
  if (postCount.c === 0) {
    const insertPost = db.prepare('INSERT INTO posts (name, type) VALUES (?, ?)');
    insertPost.run('Reception', 'reception');
    insertPost.run('Translation A', 'translator');
    insertPost.run('Translation B', 'translator');
    insertPost.run('Translation C', 'translator');
    insertPost.run('Validation A', 'senior');
    insertPost.run('Validation B', 'senior');
  }

  // Seed default admin
  const adminCount = db.prepare("SELECT COUNT(*) as c FROM users WHERE role='admin'").get();
  if (adminCount.c === 0) {
    const hash = await bcrypt.hash('admin123', 10);
    db.prepare(`
      INSERT INTO users (name, email, password_hash, role, post_id, preferred_language)
      VALUES (?, ?, ?, 'admin', 1, 'en')
    `).run('Admin', 'admin@tc.local', hash);
    console.log('Default admin created: admin@tc.local / admin123');
  }

  console.log('Database initialized.');
}

// Run safe ALTER TABLE migrations for columns added after initial schema
function runMigrations(db) {
  const migrations = [
    "ALTER TABLE tasks ADD COLUMN cancel_reason TEXT",
    "ALTER TABLE tasks ADD COLUMN total_price REAL DEFAULT 0",
    "ALTER TABLE payments ADD COLUMN payment_type TEXT DEFAULT 'advance'",
    "ALTER TABLE payments ADD COLUMN note TEXT",
    "ALTER TABLE sessions ADD COLUMN expires_at TEXT",
    "ALTER TABLE sessions ADD COLUMN last_seen_at TEXT DEFAULT (datetime('now'))",
  ];
  for (const sql of migrations) {
    try { db.exec(sql); } catch (_) { /* column already exists — ignore */ }
  }

  try { db.exec("ALTER TABLE sessions RENAME COLUMN token TO token_hash"); } catch (_) {}

  // If the sessions table is still in an old shape, rebuild it safely.
  try {
    const cols = db.prepare("PRAGMA table_info(sessions)").all();
    const names = new Set(cols.map(c => c.name));
    const needsRebuild = !names.has('token_hash') || !names.has('expires_at') || !names.has('last_seen_at');
    if (needsRebuild) {
      db.exec(`
        CREATE TABLE IF NOT EXISTS sessions_new (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          user_id INTEGER NOT NULL,
          token_hash TEXT UNIQUE NOT NULL,
          expires_at TEXT,
          last_seen_at TEXT DEFAULT (datetime('now')),
          created_at TEXT DEFAULT (datetime('now')),
          FOREIGN KEY(user_id) REFERENCES users(id)
        );
      `);

      const hasTokenHash = names.has('token_hash');
      const hasToken = names.has('token');
      const tokenCol = hasTokenHash ? 'token_hash' : hasToken ? 'token' : null;
      const expiresCol = names.has('expires_at') ? 'expires_at' : 'NULL';
      const lastSeenCol = names.has('last_seen_at') ? 'last_seen_at' : "datetime('now')";
      const createdCol = names.has('created_at') ? 'created_at' : "datetime('now')";

      if (tokenCol) {
        db.exec(`
          INSERT OR IGNORE INTO sessions_new (id, user_id, token_hash, expires_at, last_seen_at, created_at)
          SELECT id, user_id, ${tokenCol}, ${expiresCol}, ${lastSeenCol}, ${createdCol}
          FROM sessions;
        `);
      }

      db.exec('DROP TABLE sessions');
      db.exec('ALTER TABLE sessions_new RENAME TO sessions');
    }
  } catch (_) {}
}

module.exports = { initDb, getDb };
