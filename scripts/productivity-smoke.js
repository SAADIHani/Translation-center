// Use the installed Electron SQLite runtime, without touching application data.
const path = require('path');
if (!process.versions.electron) {
  const result = require('child_process').spawnSync(process.execPath,
    [path.join(__dirname, 'run-electron.js'), __filename], {
      cwd: path.resolve(__dirname, '..'), stdio: 'inherit',
      env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
    });
  process.exit(result.status ?? 1);
}

const assert = require('node:assert/strict');
const Database = require('better-sqlite3');
const { productivity } = require('../electron/productivity');
const db = new Database(':memory:');
try {
  db.exec(`
    CREATE TABLE users (id INTEGER PRIMARY KEY, name TEXT, role TEXT);
    CREATE TABLE tasks (id INTEGER PRIMARY KEY, assigned_to INTEGER, validated_by INTEGER,
      status TEXT, document_count INTEGER, created_at TEXT);
    CREATE TABLE task_work_records (id INTEGER PRIMARY KEY, task_id INTEGER, user_id INTEGER,
      work_type TEXT, document_count INTEGER, done_at TEXT, UNIQUE(task_id,user_id,work_type));
    INSERT INTO users VALUES (1,'Lydia','senior'), (2,'Abdellah','translator'),
      (3,'Nora','translator'), (4,'Other Senior','senior'), (5,'No Work','translator'),
      (6,'Admin','admin'), (7,'Reception','reception');
  `);
  const from = '2026-06-01';
  const to = '2026-06-30';
  const insert = db.prepare(`INSERT INTO tasks
    (assigned_to,validated_by,status,document_count,created_at) VALUES (?,?,?,?,?)`);
  const task = (owner, reviewer, status, documents, created = '2026-06-10T12:00:00Z') =>
    Number(insert.run(owner, reviewer, status, documents, created).lastInsertRowid);
  const record = (id, user, type, documents = 999, done = '2026-07-15T12:00:00Z') =>
    db.prepare(`INSERT INTO task_work_records (task_id,user_id,work_type,document_count,done_at)
      VALUES (?,?,?,?,?)`).run(id, user, type, documents, done);
  const rows = type => productivity(db, type, from, to);
  const lydia = type => rows(type).find(row => row.id === 1);

  // Lydia's own 30, plus Abdellah's 15 and Nora's 20 reviewed by Lydia.
  task(1, null, 'in_review', 8); // Legacy task without a submission record still counts.
  task(1, null, 'validating', 7);
  const selfReviewed = task(1, 1, 'validated', 5);
  record(selfReviewed, 1, 'translation');
  record(selfReviewed, 1, 'review'); // Two types of work must count as one task.
  task(1, 4, 'completed', 10);
  task(2, 1, 'validating', 15); // Claimed reviews count before approval.
  const nora = task(3, 1, 'validated', 20);
  record(nora, 3, 'translation');
  record(nora, 1, 'review');
  task(3, 4, 'completed', 50); // Work handled by another senior stays with that senior.
  for (const status of ['received', 'advance_paid', 'assigned', 'in_progress', 'returned', 'cancelled']) {
    const id = task(1, 1, status, 1000);
    record(id, 1, 'translation');
    record(id, 1, 'review');
  }
  assert.equal(lydia('translation').documents, 30);
  assert.equal(lydia('translation').total, 4);
  assert.equal(lydia('translation').validated, 2);
  assert.equal(lydia('review').documents, 65);
  assert.equal(lydia('review').total, 6);
  assert.equal(lydia('review').own_documents, 30);
  assert.equal(lydia('review').reviewed_documents, 35);
  assert.deepEqual(lydia('review').contributors, [
    { id: 1, name: 'Lydia', is_own: true, total: 4, documents: 30, uncounted_tasks: 0 },
    { id: 2, name: 'Abdellah', is_own: false, total: 1, documents: 15, uncounted_tasks: 0 },
    { id: 3, name: 'Nora', is_own: false, total: 1, documents: 20, uncounted_tasks: 0 },
  ]);
  for (const row of rows('review')) {
    assert.equal(row.contributors[0].is_own, true);
    assert.equal(row.contributors.reduce((sum, person) => sum + person.documents, 0), row.documents);
    assert.equal(row.contributors.reduce((sum, person) => sum + person.total, 0), row.total);
  }
  assert.deepEqual(rows('review').find(row => row.id === 6).contributors, [
    { id: 6, name: 'Admin', is_own: true, total: 0, documents: 0, uncounted_tasks: 0 },
  ]);
  assert.ok(rows('review').every(row => ['senior', 'admin'].includes(row.role)));
  assert.equal(rows('translation').find(row => row.id === 5).total, 0);
  assert.equal(rows('translation').find(row => row.id === 5).uncounted_tasks, 0);
  assert.ok(!rows('translation').some(row => row.id === 7));

  // Counts follow task creation dates and current values, not historical snapshots.
  const oldTask = task(1, 1, 'completed', 100, '2026-05-15T12:00:00Z');
  record(oldTask, 1, 'translation', 100, '2026-06-15T12:00:00Z');
  assert.equal(lydia('translation').documents, 30);
  assert.equal(lydia('review').documents, 65);
  db.prepare('UPDATE tasks SET document_count=25 WHERE id=?').run(nora);
  assert.equal(lydia('review').documents, 70);
  const unknown = task(1, null, 'in_review', null);
  assert.equal(lydia('translation').uncounted_tasks, 1);
  assert.equal(lydia('review').uncounted_tasks, 1);
  assert.equal(lydia('review').contributors[0].uncounted_tasks, 1);
  assert.equal(lydia('review').documents, 70);
  db.prepare('DELETE FROM tasks WHERE id=?').run(unknown);

  const start = new Date(2026, 5, 1, 0, 0, 0).toISOString();
  const end = new Date(2026, 5, 30, 23, 59, 59).toISOString();
  task(1, null, 'in_review', 2, start);
  task(1, null, 'completed', 3, end);
  task(1, null, 'completed', 100, new Date(2026, 6, 1, 0, 0, 0).toISOString());
  assert.equal(lydia('translation').documents, 35);
  assert.equal(lydia('review').documents, 75);
  // A former contributor's record cannot inflate the current assignee's list.
  db.prepare('UPDATE tasks SET assigned_to=2 WHERE id=?').run(selfReviewed);
  assert.equal(lydia('translation').documents, 30);
  assert.equal(lydia('review').documents, 75); // Lydia remains its reviewer, counted once.
  assert.equal(lydia('review').contributors.find(person => person.id === 2).documents, 20);
  db.prepare("INSERT INTO users VALUES (8, 'Nora', 'translator')").run();
  task(8, 1, 'validated', 2);
  const unassigned = task(null, 1, 'completed', null);
  assert.equal(lydia('review').contributors.filter(person => person.name === 'Nora').length, 2);
  assert.deepEqual(lydia('review').contributors.find(person => person.id === null), {
    id: null, name: null, is_own: false, total: 1, documents: 0, uncounted_tasks: 1,
  });
  db.prepare('DELETE FROM tasks WHERE id=?').run(unassigned);
  console.log('PASS: all four statuses; Lydia 30 + 15 + 20 = 65; self-review deduplication; current task owners and document counts; creation dates and local day boundaries; missing counts; zero-work users and role filters.');
} finally {
  db.close();
}
