// Run against the installed Electron SQLite runtime and an isolated temporary database.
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
const fs = require('fs');
const os = require('os');
const express = require('express');
const crypto = require('crypto');
const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'tradexa-workflow-'));
process.env.TRANSLATION_CENTER_DATA_DIR = temp;
process.env.TRANSLATION_CENTER_STORAGE_DIR = path.join(temp, 'storage');
// Prevent the migration helper from importing any real application data.
const paths = require('../electron/paths');
paths.LEGACY_DATA_DIR = temp;
paths.LEGACY_DB_PATH = paths.DB_PATH;
paths.LEGACY_STORAGE_DIR = paths.STORAGE_DIR;
const { initDb, getDb, ensureTaskSchemaUpToDate } = require('../electron/db');
let server;

async function main() {
  const { isValidPhoneNumber, normalizePhoneNumber } = require('../shared/phone');
  for (const number of ['0551234567', '0661234567', '0771234567', '+213551234567', '00213551234567', '+33 6 12 34 56 78', '+1 (415) 555-1234']) assert.ok(isValidPhoneNumber(number), number);
  for (const number of ['055123456', '0451234567', '+2130551234567', '+213451234567', '33612345678', '+0123456789', '+1234567890123456', 'abc']) assert.ok(!isValidPhoneNumber(number), number);
  assert.equal(normalizePhoneNumber('00 33 (6) 12-34-56-78'), '+33612345678');
  const searchUtils = await import(`data:text/javascript;base64,${fs.readFileSync(path.join(__dirname, '../src/utils/taskSearch.js')).toString('base64')}`);
  const fixture = { id: 42, client_name: 'Dif Mohamed', file_search_text: 'Acte de naissance.pdf', client_phone2: '+33612345678' };
  assert.ok(searchUtils.matchesTaskSearch(fixture, 'mohamed'));
  assert.ok(searchUtils.matchesTaskSearch(fixture, 'Mohamed Dif'));
  assert.ok(searchUtils.matchesTaskSearch(fixture, 'naissance'));
  assert.ok(searchUtils.matchesTaskSearch(fixture, '#0042'));
  assert.ok(!searchUtils.matchesTaskSearch(fixture, 'unknown'));
  const sampleTasks = [{ id: 1, client_name: 'Zaki', created_at: '2026-01-01' }, { id: 2, client_name: 'Amira', created_at: '2026-02-01' }];
  assert.equal(searchUtils.sortTasks(sampleTasks, 'name_asc')[0].id, 2);
  assert.equal(searchUtils.sortTasks(sampleTasks, 'name_desc')[0].id, 1);
  assert.equal(searchUtils.sortTasks(sampleTasks, 'date_asc')[0].id, 1);
  assert.equal(searchUtils.sortTasks(sampleTasks, 'date_desc')[0].id, 2);
  const frontendPhone = await import(`data:text/javascript;base64,${fs.readFileSync(path.join(__dirname, '../src/utils/phone.js')).toString('base64')}`);
  for (const input of ['0551234567', '+2130551234567', '00 33 (6) 12-34-56-78', '+1234567890123456']) assert.equal(frontendPhone.isValidPhoneNumber(input), isValidPhoneNumber(input));
  await initDb();
  const db = getDb();
  db.pragma('foreign_keys = ON');
  const users = {};
  for (const role of ['admin', 'reception', 'translator', 'senior']) {
    const existing = role === 'admin' ? db.prepare("SELECT id FROM users WHERE role='admin'").get() : null;
    const id = existing?.id || db.prepare('INSERT INTO users (name,email,password_hash,role) VALUES (?,?,?,?)')
      .run(`${role} test`, `${role}@smoke.local`, 'unused', role).lastInsertRowid;
    const token = crypto.randomBytes(24).toString('hex');
    db.prepare('INSERT INTO sessions (user_id,token_hash,expires_at) VALUES (?,?,?)').run(id, crypto.createHash('sha256').update(token).digest('hex'), '2099-01-01');
    users[role] = { id, token };
  }
  const app = express();
  const events = [];
  app.use(express.json());
  app.use((req, _res, next) => { req.io = { emit: (...args) => events.push(args) }; next(); });
  app.use('/tasks', require('../electron/routes/tasks'));
  app.use('/clients', require('../electron/routes/clients'));
  app.use('/reports', require('../electron/routes/reports'));
  app.use('/caisse', require('../electron/routes/caisse'));
  app.use('/payments', require('../electron/routes/payments'));
  app.use((error, _req, res, _next) => res.status(500).json({ error: error.message }));
  server = await new Promise(resolve => { const instance = app.listen(0, '127.0.0.1', () => resolve(instance)); });
  const base = `http://127.0.0.1:${server.address().port}`;
  async function call(role, method, url, data, status = 200) {
    const headers = { Authorization: `Bearer ${users[role].token}` };
    if (data && !(data instanceof FormData)) headers['Content-Type'] = 'application/json';
    const response = await fetch(base + url, { method, headers, body: data ? data instanceof FormData ? data : JSON.stringify(data) : undefined });
    const result = await response.json();
    assert.equal(response.status, status, `${method} ${url}: ${JSON.stringify(result)}`);
    return result;
  }
  const companyId = db.prepare('INSERT INTO delivery_companies (name) VALUES (?)').run('Test delivery').lastInsertRowid;
  const taskData = {
    client_name: 'Dif Mohamed', client_phone: '0551234567', client_phone2: '+33 6 12 34 56 78',
    total_price: '2000', delivery_fee: '1000', document_count: '1', brought_by: 'Mohamed',
    completion_recipient_type: 'delivery_company', completion_delivery_company_id: companyId,
    translation_pairs: JSON.stringify([{ source_language: 'French', target_language: 'English' }]),
  };
  async function createTask(overrides = {}, status = 200) {
    const form = new FormData();
    for (const [key, value] of Object.entries({ ...taskData, ...overrides })) form.append(key, value);
    form.append('files', new Blob(['%PDF-1.4\npage one']), 'birth-front.pdf');
    form.append('files', new Blob(['%PDF-1.4\npage two']), 'birth-back.pdf');
    return call('reception', 'POST', '/tasks', form, status);
  }
  await createTask({ document_count: '1.5' }, 400);
  await createTask({ delivery_fee: '-1' }, 400);
  await createTask({ total_price: 'Infinity' }, 400);
  await createTask({ client_phone2: 'bad' }, 400);
  const { id } = await createTask();
  let detail = await call('reception', 'GET', `/tasks/${id}`);
  assert.equal(detail.total_price, 3000);
  assert.equal(detail.delivery_fee, 1000);
  assert.equal(detail.document_count, 1);
  assert.equal(detail.files.length, 2);
  assert.equal(detail.client_phone2, '+33612345678');
  assert.match((await call('reception', 'GET', '/tasks'))[0].file_search_text, /birth/);
  await call('translator', 'GET', `/tasks/${id}`, null, 403);
  await call('translator', 'GET', '/reports/translator-productivity', null, 403);
  await call('translator', 'GET', '/tasks/validation-queue', null, 403);
  await call('reception', 'PATCH', `/tasks/${id}/confirm-payment`, { amount: 500 });
  detail = await call('reception', 'GET', `/tasks/${id}`);
  await call('reception', 'PATCH', `/tasks/${id}/undo`, { action_id: detail.undo_action.id });
  detail = await call('reception', 'GET', `/tasks/${id}`);
  assert.equal(detail.status, 'received');
  assert.equal(detail.payments.length, 0);
  assert.equal(detail.advance_confirmed, 0);
  await call('reception', 'PATCH', `/tasks/${id}/confirm-payment`, { amount: 500 });
  await call('reception', 'PATCH', `/tasks/${id}/assign`, { user_id: users.translator.id });
  await call('translator', 'PATCH', `/tasks/${id}/start`, {});
  // Productivity uses task creation dates, matching the task list's date filter.
  db.prepare("UPDATE tasks SET created_at='2020-01-01T12:00:00.000Z' WHERE id=?").run(id);
  await call('translator', 'PATCH', `/tasks/${id}/submit`, {});
  detail = await call('translator', 'GET', `/tasks/${id}`);
  assert.ok((await call('translator', 'GET', '/tasks')).some(task => task.id === id && task.status === 'in_review'));
  const submittedUndoId = detail.undo_action.id;
  const today = new Date().toLocaleDateString('en-CA');
  let workers = await call('admin', 'GET', `/reports/translator-productivity?from=${today}&to=${today}`);
  assert.equal(workers.find(worker => worker.id === users.translator.id).documents, 0);
  workers = await call('admin', 'GET', '/reports/translator-productivity?from=2020-01-01&to=2020-01-01');
  assert.equal(workers.find(worker => worker.id === users.translator.id).documents, 1);
  await call('translator', 'PATCH', `/tasks/${id}/undo`, { action_id: submittedUndoId });
  assert.equal(db.prepare('SELECT COUNT(*) AS count FROM task_work_records WHERE task_id=?').get(id).count, 0);
  await call('translator', 'PATCH', `/tasks/${id}/submit`, {});
  await call('senior', 'PATCH', `/tasks/${id}/claim`, {});
  await call('translator', 'PATCH', `/tasks/${id}/undo`, { action_id: submittedUndoId }, 409);
  await call('senior', 'PATCH', `/tasks/${id}/approve`, {});
  detail = await call('senior', 'GET', `/tasks/${id}`);
  await call('senior', 'PATCH', `/tasks/${id}/undo`, { action_id: detail.undo_action.id });
  assert.equal(db.prepare("SELECT COUNT(*) AS count FROM task_work_records WHERE work_type='review'").get().count, 0);
  await call('senior', 'PATCH', `/tasks/${id}/return`, { feedback: 'Fix wording' });
  detail = await call('senior', 'GET', `/tasks/${id}`);
  await call('senior', 'PATCH', `/tasks/${id}/undo`, { action_id: detail.undo_action.id });
  assert.equal((await call('senior', 'GET', `/tasks/${id}`)).feedbacks.length, 0);
  await call('senior', 'PATCH', `/tasks/${id}/approve`, {});
  await call('reception', 'PATCH', `/tasks/${id}/complete`, { recipient_type: 'delivery_company', delivery_company_id: companyId });
  detail = await call('reception', 'GET', `/tasks/${id}`);
  assert.equal(detail.remaining_amount, 0);
  assert.equal(detail.payments_total, 3000);
  assert.equal(detail.status, 'completed');
  assert.ok((await call('translator', 'GET', '/tasks')).some(task => task.id === id));
  workers = await call('admin', 'GET', `/reports/senior-productivity?from=${today}&to=${today}`);
  assert.equal(workers.find(worker => worker.id === users.senior.id).documents, 0);
  workers = await call('admin', 'GET', '/reports/senior-productivity?from=2020-01-01&to=2020-01-01');
  assert.equal(workers.find(worker => worker.id === users.senior.id).documents, 1);
  await call('reception', 'PATCH', `/tasks/${id}/undo`, { action_id: detail.undo_action.id });
  detail = await call('reception', 'GET', `/tasks/${id}`);
  assert.equal(detail.status, 'validated');
  assert.equal(detail.payments_total, 500);
  assert.equal(detail.remaining_amount, 2500);
  assert.equal(detail.completed_at, null);
  await call('reception', 'PATCH', `/tasks/${id}/cancel`, { reason: 'Mistake' });
  detail = await call('reception', 'GET', `/tasks/${id}`);
  assert.equal(db.prepare('SELECT COUNT(*) AS count FROM refunds').get().count, 1);
  await call('reception', 'PATCH', `/tasks/${id}/undo`, { action_id: detail.undo_action.id });
  assert.equal(db.prepare('SELECT COUNT(*) AS count FROM refunds').get().count, 0);
  // Senior translation is included, independent of their review work.
  const seniorTask = await createTask({ client_name: 'Other Client', client_phone: '', client_phone2: '', document_count: '3' });
  await call('reception', 'PATCH', `/tasks/${seniorTask.id}/confirm-payment`, { amount: 100 });
  await call('reception', 'PATCH', `/tasks/${seniorTask.id}/assign`, { user_id: users.senior.id });
  await call('senior', 'PATCH', `/tasks/${seniorTask.id}/start`, {});
  await call('senior', 'PATCH', `/tasks/${seniorTask.id}/submit`, {});
  workers = await call('admin', 'GET', `/reports/translator-productivity?from=${today}&to=${today}`);
  assert.equal(workers.find(worker => worker.id === users.senior.id).documents, 3);
  workers = await call('admin', 'GET', `/reports/senior-productivity?from=${today}&to=${today}`);
  assert.equal(workers.find(worker => worker.id === users.senior.id).documents, 3);
  assert.equal(workers.find(worker => worker.id === users.senior.id).own_documents, 3);
  const beforeUndo = (await call('senior', 'GET', `/tasks/${seniorTask.id}`)).undo_action.id;
  db.prepare('UPDATE tasks SET notes=? WHERE id=?').run('Concurrent edit', seniorTask.id);
  await call('senior', 'PATCH', `/tasks/${seniorTask.id}/undo`, { action_id: beforeUndo }, 409);
  // A database failure halfway through submission must roll back the workflow action.
  const failedTask = await createTask({ client_name: 'Rollback Test', client_phone: '', client_phone2: '' });
  await call('reception', 'PATCH', `/tasks/${failedTask.id}/confirm-payment`, { amount: 100 });
  await call('reception', 'PATCH', `/tasks/${failedTask.id}/assign`, { user_id: users.translator.id });
  await call('translator', 'PATCH', `/tasks/${failedTask.id}/start`, {});
  const priorUndo = (await call('translator', 'GET', `/tasks/${failedTask.id}`)).undo_action.id;
  db.exec(`CREATE TRIGGER reject_work_record BEFORE INSERT ON task_work_records WHEN NEW.task_id=${failedTask.id}
    BEGIN SELECT RAISE(ABORT, 'Injected failure'); END`);
  await call('translator', 'PATCH', `/tasks/${failedTask.id}/submit`, {}, 500);
  const failedDetail = await call('translator', 'GET', `/tasks/${failedTask.id}`);
  assert.equal(failedDetail.status, 'in_progress');
  assert.equal(failedDetail.undo_action.id, priorUndo);
  assert.equal(failedDetail.history.filter(row => row.new_status === 'in_review').length, 0);
  db.exec('DROP TRIGGER reject_work_record');
  // Invoice persistence, protected downloads, replacement, removal, invalid uploads.
  const invoice = new FormData();
  invoice.append('label', 'Paper'); invoice.append('amount', '200');
  invoice.append('files', new Blob(['%PDF invoice']), 'invoice.pdf');
  const expense = await call('reception', 'POST', '/caisse/expenses', invoice);
  let receipts = (await call('reception', 'GET', '/caisse/expenses')).find(row => row.id === expense.id).files;
  assert.equal(receipts.length, 1);
  const downloadUrl = `/caisse/expenses/${expense.id}/files/${receipts[0].id}`;
  const downloaded = await fetch(base + downloadUrl, { headers: { Authorization: `Bearer ${users.reception.token}` } });
  assert.equal(await downloaded.text(), '%PDF invoice');
  await call('translator', 'GET', downloadUrl, null, 403);
  const invalid = new FormData(); invalid.append('label', 'Invalid'); invalid.append('amount', '200');
  invalid.append('files', new Blob(['bad']), 'bad.exe');
  await call('reception', 'POST', '/caisse/expenses', invalid, 400);
  const update = new FormData(); update.append('label', 'Paper updated'); update.append('amount', '250');
  update.append('removed_file_ids', JSON.stringify([receipts[0].id])); update.append('files', new Blob(['scan']), 'scan.jpg');
  await call('admin', 'PUT', `/caisse/expenses/${expense.id}`, update);
  receipts = (await call('admin', 'GET', '/caisse/expenses'))[0].files;
  assert.equal(receipts.length, 1); assert.equal(receipts[0].file_name, 'scan.jpg');
  await call('admin', 'DELETE', `/caisse/expenses/${expense.id}`);
  assert.equal(fs.readdirSync(path.join(paths.STORAGE_DIR, 'expense-invoices')).length, 0);
  // Editing keeps translation and delivery amounts separate without double counting.
  await call('reception', 'PUT', `/tasks/${id}`, { ...taskData, total_price: '2500', delivery_fee: '800', document_count: '2' });
  detail = await call('reception', 'GET', `/tasks/${id}`);
  assert.equal(detail.total_price, 3300); assert.equal(detail.delivery_fee, 800); assert.equal(detail.document_count, 2);
  await call('reception', 'PUT', `/clients/${detail.client_id}`, { full_name: 'Dif Mohamed', phone: '+1 415 555 1234', phone2: '0661234567' });
  assert.equal((await call('reception', 'GET', `/tasks/${id}`)).client_phone2, '0661234567');
  const binaryHeaders = { Authorization: `Bearer ${users.admin.token}` };
  const excel = await fetch(base + '/reports/export?format=excel', { headers: binaryHeaders });
  assert.equal(excel.status, 200);
  const ExcelJS = require('exceljs'); const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(Buffer.from(await excel.arrayBuffer()));
  assert.ok(workbook.getWorksheet('Tasks').getRow(1).values.includes('Documents'));
  assert.ok(workbook.getWorksheet('Translation Work'));
  assert.ok(workbook.getWorksheet('Senior Translator Report'));
  for (const [sheetName, endpoint] of [['Translation Work', 'translator-productivity'], ['Senior Translator Report', 'senior-productivity']]) {
    const reportRows = await call('admin', 'GET', `/reports/${endpoint}`);
    const sheet = workbook.getWorksheet(sheetName);
    assert.equal(sheet.rowCount - 1, reportRows.length);
    reportRows.forEach((worker, index) => {
      const exported = sheet.getRow(index + 2);
      assert.equal(exported.getCell(1).value, worker.name);
      assert.equal(exported.getCell(3).value, worker.total);
      assert.equal(exported.getCell(4).value, worker.documents);
      if (endpoint === 'senior-productivity') {
        assert.equal(exported.getCell(5).value, worker.own_documents);
        const others = worker.contributors.filter(contributor => !contributor.is_own);
        for (const contributor of others) {
          assert.ok(exported.getCell(6).value.includes(`${contributor.name || 'Unassigned'}: ${contributor.documents}`));
        }
        if (!others.length) assert.equal(exported.getCell(6).value, '—');
      }
    });
  }
  const pdf = await fetch(base + '/reports/export?format=pdf', { headers: binaryHeaders });
  assert.equal(pdf.status, 200);
  assert.equal(Buffer.from(await pdf.arrayBuffer()).subarray(0, 4).toString(), '%PDF');
  await require('./translation-sync-smoke')({ call, createTask, users, events });
  await require('./finance-permissions-smoke')({ call, createTask, users, base, events });
  // Legacy table rebuild preserves new fields and every related FK.
  const schema = db.prepare("SELECT sql FROM sqlite_master WHERE name='tasks'").get().sql;
  db.pragma('foreign_keys = OFF');
  db.transaction(() => {
    db.exec(schema.replace('CREATE TABLE tasks', 'CREATE TABLE tasks_legacy').replace("'email'", "'legacy_email'"));
    db.exec('INSERT INTO tasks_legacy SELECT * FROM tasks');
    db.exec('DROP TABLE tasks');
    db.exec('ALTER TABLE tasks_legacy RENAME TO tasks');
  })();
  db.pragma('foreign_keys = ON');
  assert.ok(ensureTaskSchemaUpToDate(db));
  detail = db.prepare('SELECT * FROM tasks WHERE id=?').get(id);
  assert.equal(detail.document_count, 2); assert.equal(detail.delivery_fee, 800); assert.equal(detail.client_phone2, '0661234567');
  assert.deepEqual(db.pragma('foreign_key_check'), []);
  // Upgrades leave unrecorded document counts unknown and never recreate undone work.
  const legacyId = db.prepare(`INSERT INTO tasks (client_name,source_language,target_language,assigned_to,status,created_at)
    VALUES ('Legacy Client','French','English',?,'in_review','2020-01-01')`).run(users.translator.id).lastInsertRowid;
  db.prepare("INSERT INTO task_history (task_id,changed_by,old_status,new_status,changed_at) VALUES (?,?,'in_progress','in_review',?)")
    .run(legacyId, users.translator.id, new Date().toISOString());
  // Remove one submission and record it as undone to check restart backfill behavior.
  db.prepare("DELETE FROM task_work_records WHERE task_id=? AND work_type='translation'").run(seniorTask.id);
  db.close();
  await initDb();
  const upgraded = getDb();
  assert.equal(upgraded.prepare('SELECT document_count FROM tasks WHERE id=?').get(legacyId).document_count, null);
  assert.equal(upgraded.prepare('SELECT document_count FROM task_work_records WHERE task_id=?').get(legacyId).document_count, null);
  assert.equal(upgraded.prepare('SELECT COUNT(*) as count FROM task_work_records WHERE task_id=?').get(seniorTask.id).count, 0);
  assert.equal(upgraded.prepare('SELECT delivery_fee FROM tasks WHERE id=?').get(id).delivery_fee, 800);
  assert.deepEqual(upgraded.pragma('foreign_key_check'), []);
  console.log('PASS: phone validation; role access; retained work history; actual monthly document counts; workflow undo and conflicts; delivery accounting; invoice upload/download/edit/delete; search and sorting; PDF/Excel exports; migration preservation and restart backfill.');
}

main().catch(error => { console.error(error); process.exitCode = 1; }).finally(async () => {
  if (server) await new Promise(resolve => server.close(resolve));
  try { getDb().close(); } catch (_) {}
  fs.rmSync(temp, { recursive: true, force: true });
});
