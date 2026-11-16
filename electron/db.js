const Database = require('better-sqlite3');
const path = require('path');
const fs = require('fs');
const bcrypt = require('bcryptjs');
const { normalizeLanguage } = require('./taskHelpers');
const {
  DOCUMENT_TYPE_SEED_ROWS,
} = require('./documentCatalog');
const {
  DATA_DIR,
  DB_PATH,
  STORAGE_DIR,
  INTERNAL_STORAGE_DIR,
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

function directoryHasFiles(targetPath) {
  try {
    return fs.existsSync(targetPath) && fs.readdirSync(targetPath).length > 0;
  } catch (_) {
    return false;
  }
}

function migrateStorageDirectoryIfNeeded() {
  const normalizedStorageDir = path.resolve(STORAGE_DIR);
  const candidateDirs = [
    INTERNAL_STORAGE_DIR,
    LEGACY_STORAGE_DIR,
  ]
    .filter(Boolean)
    .map((entry) => path.resolve(entry))
    .filter((entry, index, all) => all.indexOf(entry) === index && entry !== normalizedStorageDir);

  fs.mkdirSync(STORAGE_DIR, { recursive: true });
  if (directoryHasFiles(STORAGE_DIR)) return;

  const sourceDir = candidateDirs.find((entry) => directoryHasFiles(entry));
  if (!sourceDir) return;

  copyDirectory(sourceDir, STORAGE_DIR);
  console.log(`Migrated storage files from ${sourceDir} to ${STORAGE_DIR}`);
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

function rebuildTasksTable(database, columnNames = new Set()) {
  const taskAlias = 'legacy_tasks';
  const taskCol = (name, fallback = 'NULL') => (columnNames.has(name) ? `${taskAlias}.${name}` : fallback);
  const safeForeignKey = (name, table) => (
    !columnNames.has(name)
      ? 'NULL'
      : `(CASE
            WHEN ${taskAlias}.${name} IS NULL THEN NULL
            WHEN EXISTS (SELECT 1 FROM ${table} WHERE id = ${taskAlias}.${name}) THEN ${taskAlias}.${name}
            ELSE NULL
          END)`
  );
  const previousForeignKeyState = database.pragma('foreign_keys', { simple: true });
  let rebuildStarted = false;

  try {
    database.pragma('foreign_keys = OFF');
    database.exec('SAVEPOINT rebuild_tasks');
    rebuildStarted = true;
    const previousSequence = database.prepare("SELECT seq FROM sqlite_sequence WHERE name='tasks'").get()?.seq;
    database.exec('DROP TABLE IF EXISTS tasks_new');
    database.exec(`
      CREATE TABLE tasks_new (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        client_name TEXT NOT NULL,
        client_id INTEGER,
        client_phone TEXT,
        client_phone2 TEXT,
        document_count INTEGER,
        delivery_fee REAL DEFAULT 0,
        client_email TEXT,
        source_language TEXT NOT NULL,
        target_language TEXT NOT NULL,
        deadline TEXT,
        brought_by TEXT,
        notes TEXT,
        total_price REAL DEFAULT 0,
        advance_amount REAL DEFAULT 0,
        advance_confirmed INTEGER DEFAULT 0,
        status TEXT DEFAULT 'received'
          CHECK(status IN ('received','advance_paid','assigned','in_progress','paused','in_review','validating','validated','completed','returned','cancelled')),
        assigned_to INTEGER,
        validated_by INTEGER,
        created_by INTEGER,
        storage_path TEXT,
        cancel_reason TEXT,
        completion_recipient_type TEXT CHECK(completion_recipient_type IN ('client','delivery_company','email')),
        completion_recipient_name TEXT,
        completion_delivery_company_id INTEGER,
        completed_at TEXT,
        created_at TEXT DEFAULT (datetime('now')),
        updated_at TEXT DEFAULT (datetime('now')),
        FOREIGN KEY(client_id) REFERENCES clients(id),
        FOREIGN KEY(assigned_to) REFERENCES users(id),
        FOREIGN KEY(validated_by) REFERENCES users(id),
        FOREIGN KEY(created_by) REFERENCES users(id),
        FOREIGN KEY(completion_delivery_company_id) REFERENCES delivery_companies(id)
      );
    `);

    database.exec(`
      INSERT INTO tasks_new (
        id,
        client_name,
        client_id,
        client_phone,
        client_phone2,
        document_count,
        delivery_fee,
        client_email,
        source_language,
        target_language,
        deadline,
        brought_by,
        notes,
        total_price,
        advance_amount,
        advance_confirmed,
        status,
        assigned_to,
        validated_by,
        created_by,
        storage_path,
        cancel_reason,
        completion_recipient_type,
        completion_recipient_name,
        completion_delivery_company_id,
        completed_at,
        created_at,
        updated_at
      )
      SELECT
        ${taskCol('id')},
        ${taskCol('client_name', "''")},
        ${safeForeignKey('client_id', 'clients')},
        ${taskCol('client_phone')},
        ${taskCol('client_phone2')},
        ${taskCol('document_count')},
        ${taskCol('delivery_fee', '0')},
        ${taskCol('client_email')},
        ${taskCol('source_language', "''")},
        ${taskCol('target_language', "''")},
        ${taskCol('deadline')},
        ${taskCol('brought_by', "''")},
        ${taskCol('notes')},
        ${taskCol('total_price', '0')},
        ${taskCol('advance_amount', '0')},
        ${taskCol('advance_confirmed', '0')},
        ${taskCol('status', "'received'")},
        ${safeForeignKey('assigned_to', 'users')},
        ${safeForeignKey('validated_by', 'users')},
        ${safeForeignKey('created_by', 'users')},
        ${taskCol('storage_path')},
        ${taskCol('cancel_reason')},
        ${taskCol('completion_recipient_type')},
        ${taskCol('completion_recipient_name')},
        ${safeForeignKey('completion_delivery_company_id', 'delivery_companies')},
        ${taskCol('completed_at')},
        ${taskCol('created_at', "datetime('now')")},
        ${taskCol('updated_at', "datetime('now')")}
      FROM tasks ${taskAlias};
    `);

    database.exec('DROP TABLE tasks');
    database.exec('ALTER TABLE tasks_new RENAME TO tasks');
    if (previousSequence !== undefined) {
      database.prepare("UPDATE sqlite_sequence SET seq=MAX(seq, ?) WHERE name='tasks'").run(previousSequence);
      if (!database.prepare("SELECT 1 FROM sqlite_sequence WHERE name='tasks'").get()) {
        database.prepare("INSERT INTO sqlite_sequence (name, seq) VALUES ('tasks', ?)").run(previousSequence);
      }
    }
    database.exec('RELEASE rebuild_tasks');
  } catch (error) {
    if (rebuildStarted) database.exec('ROLLBACK TO rebuild_tasks; RELEASE rebuild_tasks');
    throw error;
  } finally {
    database.pragma(`foreign_keys = ${previousForeignKeyState ? 'ON' : 'OFF'}`);
  }
}

function ensureTaskSchemaUpToDate(database = getDb()) {
  const taskTable = database.prepare("SELECT sql FROM sqlite_master WHERE type='table' AND name='tasks'").get();
  const taskSql = String(taskTable?.sql || '');
  if (!taskSql) return false;

  const cols = database.prepare('PRAGMA table_info(tasks)').all();
  const names = new Set(cols.map((column) => column.name));
  const requiredSqlFragments = [
    "'paused'",
    "'validating'",
    "'validated'",
    "'completed'",
    "'returned'",
    "'cancelled'",
    'FOREIGN KEY(client_id)',
    'FOREIGN KEY(validated_by)',
    'FOREIGN KEY(created_by)',
    'FOREIGN KEY(completion_delivery_company_id)',
    "'email'",
  ];
  const requiredColumns = [
    'client_id',
    'validated_by',
    'created_by',
    'completion_recipient_type',
    'completion_recipient_name',
    'completion_delivery_company_id',
    'completed_at',
  ];
  const deadlineColumn = cols.find((column) => column.name === 'deadline');
  const needsDeadlineNullable = Boolean(deadlineColumn && Number(deadlineColumn.notnull || 0) !== 0);
  const needsRebuild = needsDeadlineNullable
    || requiredSqlFragments.some((fragment) => !taskSql.includes(fragment))
    || requiredColumns.some((name) => !names.has(name));

  if (!needsRebuild) return false;

  rebuildTasksTable(database, names);
  return true;
}

async function initDb() {
  migrateLegacyDataIfNeeded();
  migrateStorageDirectoryIfNeeded();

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
      theme_preference TEXT DEFAULT 'light' CHECK(theme_preference IN ('light','dark')),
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
      client_id INTEGER,
      client_phone TEXT,
      client_email TEXT,
      source_language TEXT NOT NULL,
      target_language TEXT NOT NULL,
      deadline TEXT,
      brought_by TEXT,
      notes TEXT,
      total_price REAL DEFAULT 0,
      advance_amount REAL DEFAULT 0,
      advance_confirmed INTEGER DEFAULT 0,
      status TEXT DEFAULT 'received'
        CHECK(status IN ('received','advance_paid','assigned','in_progress','paused','in_review','validating','validated','completed','returned','cancelled')),
      assigned_to INTEGER,
      validated_by INTEGER,
      created_by INTEGER,
      storage_path TEXT,
      cancel_reason TEXT,
      completion_recipient_type TEXT CHECK(completion_recipient_type IN ('client','delivery_company','email')),
      completion_recipient_name TEXT,
      completion_delivery_company_id INTEGER,
      completed_at TEXT,
      created_at TEXT DEFAULT (datetime('now')),
      updated_at TEXT DEFAULT (datetime('now')),
      FOREIGN KEY(client_id) REFERENCES clients(id),
      FOREIGN KEY(assigned_to) REFERENCES users(id),
      FOREIGN KEY(validated_by) REFERENCES users(id),
      FOREIGN KEY(created_by) REFERENCES users(id),
      FOREIGN KEY(completion_delivery_company_id) REFERENCES delivery_companies(id)
    );

    CREATE TABLE IF NOT EXISTS clients (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      full_name TEXT NOT NULL,
      phone TEXT,
      email TEXT,
      is_blacklisted INTEGER DEFAULT 0,
      blacklist_note TEXT,
      master_document_path TEXT,
      created_at TEXT DEFAULT (datetime('now')),
      updated_at TEXT DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS task_translation_pairs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      task_id INTEGER NOT NULL,
      source_language TEXT NOT NULL,
      target_language TEXT NOT NULL,
      sort_order INTEGER DEFAULT 0,
      FOREIGN KEY(task_id) REFERENCES tasks(id)
    );

    CREATE TABLE IF NOT EXISTS task_validation_notes (
      task_id INTEGER PRIMARY KEY,
      note TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      updated_by INTEGER,
      FOREIGN KEY(task_id) REFERENCES tasks(id) ON DELETE CASCADE,
      FOREIGN KEY(updated_by) REFERENCES users(id) ON DELETE SET NULL
    );

    CREATE TABLE IF NOT EXISTS delivery_companies (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL UNIQUE,
      created_at TEXT DEFAULT (datetime('now')),
      updated_at TEXT DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS task_files (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      task_id INTEGER NOT NULL,
      file_type TEXT NOT NULL CHECK(file_type IN ('original','translated')),
      file_name TEXT NOT NULL,
      file_path TEXT NOT NULL,
      original_upload_id TEXT,
      document_type_id INTEGER,
      document_type_name TEXT,
      document_type_category_key TEXT,
      document_type_category_label TEXT,
      uploaded_by INTEGER,
      uploaded_at TEXT DEFAULT (datetime('now')),
      FOREIGN KEY(task_id) REFERENCES tasks(id)
    );

    CREATE TABLE IF NOT EXISTS document_types (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      category_key TEXT NOT NULL,
      category_label TEXT NOT NULL,
      name TEXT NOT NULL,
      sort_order INTEGER DEFAULT 0,
      created_at TEXT DEFAULT (datetime('now')),
      updated_at TEXT DEFAULT (datetime('now'))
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

  const deliveryCompanyCount = db.prepare('SELECT COUNT(*) as c FROM delivery_companies').get();
  if (deliveryCompanyCount.c === 0) {
    const insertDeliveryCompany = db.prepare('INSERT INTO delivery_companies (name, created_at, updated_at) VALUES (?, ?, ?)');
    const now = new Date().toISOString();
    insertDeliveryCompany.run('YALIDINE', now, now);
    insertDeliveryCompany.run('EMS', now, now);
  }

  const documentTypeCount = db.prepare('SELECT COUNT(*) as c FROM document_types').get();
  if (documentTypeCount.c === 0) {
    const insertDocumentType = db.prepare(`
      INSERT INTO document_types (category_key, category_label, name, sort_order, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?)
    `);
    const now = new Date().toISOString();
    DOCUMENT_TYPE_SEED_ROWS.forEach((entry) => {
      insertDocumentType.run(
        entry.category_key,
        entry.category_label,
        entry.name,
        entry.sort_order,
        now,
        now,
      );
    });
  }

  // Seed default admin
  const adminCount = db.prepare("SELECT COUNT(*) as c FROM users WHERE role='admin'").get();
  if (adminCount.c === 0) {
    const hash = await bcrypt.hash('admin123', 10);
    db.prepare(`
      INSERT INTO users (name, email, password_hash, role, preferred_language)
      VALUES (?, ?, ?, 'admin', 'en')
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
    "ALTER TABLE tasks ADD COLUMN client_id INTEGER",
    "ALTER TABLE tasks ADD COLUMN client_phone TEXT",
    "ALTER TABLE tasks ADD COLUMN client_email TEXT",
    "ALTER TABLE tasks ADD COLUMN brought_by TEXT",
    "ALTER TABLE tasks ADD COLUMN completion_recipient_type TEXT",
    "ALTER TABLE tasks ADD COLUMN completion_recipient_name TEXT",
    "ALTER TABLE tasks ADD COLUMN completion_delivery_company_id INTEGER",
    "ALTER TABLE tasks ADD COLUMN completed_at TEXT",
    "ALTER TABLE payments ADD COLUMN payment_type TEXT DEFAULT 'advance'",
    "ALTER TABLE payments ADD COLUMN note TEXT",
    "ALTER TABLE sessions ADD COLUMN expires_at TEXT",
    "ALTER TABLE sessions ADD COLUMN last_seen_at TEXT DEFAULT (datetime('now'))",
    "ALTER TABLE users ADD COLUMN theme_preference TEXT DEFAULT 'light'",
    "ALTER TABLE task_files ADD COLUMN document_type_id INTEGER",
    "ALTER TABLE task_files ADD COLUMN document_type_name TEXT",
    "ALTER TABLE task_files ADD COLUMN document_type_category_key TEXT",
    "ALTER TABLE task_files ADD COLUMN document_type_category_label TEXT",
    "ALTER TABLE clients ADD COLUMN is_blacklisted INTEGER DEFAULT 0",
    "ALTER TABLE clients ADD COLUMN blacklist_note TEXT",
  ];
  for (const sql of migrations) {
    try { db.exec(sql); } catch (_) { /* column already exists — ignore */ }
  }

  db.exec(`
    CREATE TABLE IF NOT EXISTS clients (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      full_name TEXT NOT NULL,
      phone TEXT,
      email TEXT,
      is_blacklisted INTEGER DEFAULT 0,
      blacklist_note TEXT,
      master_document_path TEXT,
      created_at TEXT DEFAULT (datetime('now')),
      updated_at TEXT DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS task_translation_pairs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      task_id INTEGER NOT NULL,
      source_language TEXT NOT NULL,
      target_language TEXT NOT NULL,
      sort_order INTEGER DEFAULT 0,
      FOREIGN KEY(task_id) REFERENCES tasks(id)
    );

    CREATE TABLE IF NOT EXISTS delivery_companies (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL UNIQUE,
      created_at TEXT DEFAULT (datetime('now')),
      updated_at TEXT DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS document_types (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      category_key TEXT NOT NULL,
      category_label TEXT NOT NULL,
      name TEXT NOT NULL,
      sort_order INTEGER DEFAULT 0,
      created_at TEXT DEFAULT (datetime('now')),
      updated_at TEXT DEFAULT (datetime('now'))
    );
  `);

  try { db.exec("ALTER TABLE sessions RENAME COLUMN token TO token_hash"); } catch (_) {}

  // Older installs may still be missing newer task statuses or completion
  // metadata fields. SQLite cannot alter CHECK constraints in place, so
  // rebuild the table when its schema falls behind.
  try {
    ensureTaskSchemaUpToDate(db);
  } catch (error) {
    console.error('[db] tasks rebuild failed:', error);
  }

  for (const sql of [
    'ALTER TABLE task_files ADD COLUMN original_name TEXT',
    'ALTER TABLE task_files ADD COLUMN original_upload_id TEXT',
    'ALTER TABLE clients ADD COLUMN phone2 TEXT',
    'ALTER TABLE tasks ADD COLUMN client_phone2 TEXT',
    'ALTER TABLE tasks ADD COLUMN document_count INTEGER',
    'ALTER TABLE tasks ADD COLUMN delivery_fee REAL DEFAULT 0',
  ]) {
    const match = sql.match(/ALTER TABLE (\w+) ADD COLUMN (\w+)/);
    if (!db.prepare(`PRAGMA table_info(${match[1]})`).all().some(c => c.name === match[2])) db.exec(sql);
  }
  db.exec(`
    CREATE UNIQUE INDEX IF NOT EXISTS task_files_original_upload_id
      ON task_files(task_id, original_upload_id) WHERE original_upload_id IS NOT NULL;
    CREATE TABLE IF NOT EXISTS task_work_records (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      task_id INTEGER NOT NULL REFERENCES tasks(id),
      user_id INTEGER NOT NULL REFERENCES users(id),
      work_type TEXT NOT NULL CHECK(work_type IN ('translation','review')),
      document_count INTEGER,
      done_at TEXT NOT NULL,
      UNIQUE(task_id, user_id, work_type)
    );
    CREATE TABLE IF NOT EXISTS task_undo (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      task_id INTEGER NOT NULL REFERENCES tasks(id),
      actor_id INTEGER NOT NULL REFERENCES users(id),
      action TEXT NOT NULL,
      before_json TEXT NOT NULL,
      after_json TEXT NOT NULL,
      created_at TEXT NOT NULL,
      undone_at TEXT
    );
    CREATE INDEX IF NOT EXISTS task_work_period ON task_work_records(work_type, done_at, user_id);
    CREATE INDEX IF NOT EXISTS task_files_by_task_kind ON task_files(task_id, file_type);
    CREATE INDEX IF NOT EXISTS task_alerts_by_task_kind ON alerts(task_id, alert_type, created_at);
    CREATE INDEX IF NOT EXISTS task_undo_task ON task_undo(task_id, id);
    CREATE TABLE IF NOT EXISTS expense_files (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      expense_id INTEGER NOT NULL REFERENCES expenses(id),
      file_name TEXT NOT NULL,
      file_path TEXT NOT NULL,
      uploaded_by INTEGER REFERENCES users(id),
      uploaded_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS expense_files_expense ON expense_files(expense_id, id);
    INSERT OR IGNORE INTO task_work_records (task_id, user_id, work_type, document_count, done_at)
    SELECT h.task_id, h.changed_by,
      CASE WHEN h.new_status='in_review' THEN 'translation' ELSE 'review' END,
      t.document_count, MAX(h.changed_at)
    FROM task_history h JOIN tasks t ON t.id=h.task_id JOIN users u ON u.id=h.changed_by
    WHERE h.old_status <> h.new_status AND h.new_status IN ('in_review','validated')
      AND NOT EXISTS (SELECT 1 FROM task_undo a WHERE a.task_id=h.task_id)
    GROUP BY h.task_id, h.changed_by, CASE WHEN h.new_status='in_review' THEN 'translation' ELSE 'review' END;
  `);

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

  try {
    const now = new Date().toISOString();
    const tasksWithoutPairs = db.prepare(`
      SELECT id, source_language, target_language
      FROM tasks
      WHERE id NOT IN (SELECT DISTINCT task_id FROM task_translation_pairs)
    `).all();

    const insertPair = db.prepare(`
      INSERT INTO task_translation_pairs (task_id, source_language, target_language, sort_order)
      VALUES (?, ?, ?, 0)
    `);

    tasksWithoutPairs.forEach((task) => {
      const sourceLanguage = normalizeLanguage(task.source_language) || task.source_language;
      const targetLanguage = normalizeLanguage(task.target_language) || task.target_language;
      if (sourceLanguage && targetLanguage && sourceLanguage !== targetLanguage) {
        insertPair.run(task.id, sourceLanguage, targetLanguage);
      }
    });

    const tasksWithoutClients = db.prepare(`
      SELECT id, client_name, client_phone, client_email, created_at
      FROM tasks
      WHERE client_id IS NULL AND trim(COALESCE(client_name, '')) <> ''
      ORDER BY created_at ASC, id ASC
    `).all();

    const findClientByName = db.prepare('SELECT * FROM clients WHERE lower(full_name)=lower(?) LIMIT 1');
    const insertClient = db.prepare(`
      INSERT INTO clients (full_name, phone, email, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?)
    `);
    const updateTaskClient = db.prepare(`
      UPDATE tasks
      SET client_id=?, client_phone=COALESCE(NULLIF(client_phone, ''), ?), client_email=COALESCE(NULLIF(client_email, ''), ?)
      WHERE id=?
    `);

    tasksWithoutClients.forEach((task) => {
      let client = findClientByName.get(task.client_name);
      if (!client) {
        const result = insertClient.run(
          task.client_name,
          task.client_phone || null,
          task.client_email || null,
          task.created_at || now,
          task.created_at || now,
        );
        client = db.prepare('SELECT * FROM clients WHERE id=?').get(result.lastInsertRowid);
      }
      if (client) {
        updateTaskClient.run(client.id, client.phone || null, client.email || null, task.id);
      }
    });
  } catch (error) {
    console.error('[db] post-migration backfill failed:', error);
  }

  try {
    db.prepare(`
      UPDATE tasks
      SET storage_path = REPLACE(storage_path, '\\', '/')
      WHERE storage_path IS NOT NULL AND instr(storage_path, '\\') > 0
    `).run();
    db.prepare(`
      UPDATE task_files
      SET file_path = REPLACE(file_path, '\\', '/')
      WHERE file_path IS NOT NULL AND instr(file_path, '\\') > 0
    `).run();
    db.prepare(`
      UPDATE clients
      SET master_document_path = REPLACE(master_document_path, '\\', '/')
      WHERE master_document_path IS NOT NULL AND instr(master_document_path, '\\') > 0
    `).run();
  } catch (error) {
    console.error('[db] storage path normalization failed:', error);
  }

  try {
    const documentTypeCount = db.prepare('SELECT COUNT(*) as c FROM document_types').get();
    if ((documentTypeCount?.c || 0) === 0) {
      const insertDocumentType = db.prepare(`
        INSERT INTO document_types (category_key, category_label, name, sort_order, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?)
      `);
      const now = new Date().toISOString();
      DOCUMENT_TYPE_SEED_ROWS.forEach((entry) => {
        insertDocumentType.run(
          entry.category_key,
          entry.category_label,
          entry.name,
          entry.sort_order,
          now,
          now,
        );
      });
    }
  } catch (error) {
    console.error('[db] document type seed failed:', error);
  }
}

module.exports = { initDb, getDb, ensureTaskSchemaUpToDate };
