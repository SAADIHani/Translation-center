const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

module.exports = async function testFinancePermissions({ call, createTask, users, base, events }) {
  const { canAccessFinance } = require('../electron/financePermissions');
  const { getDb } = require('../electron/db');
  const frontend = await import(`data:text/javascript;base64,${fs.readFileSync(path.join(__dirname, '../src/utils/permissions.js')).toString('base64')}`);
  for (const role of ['admin', 'reception', 'senior', 'translator', undefined]) {
    assert.equal(frontend.canAccessFinance(role), canAccessFinance(role));
    assert.equal(frontend.canAccessCaisse(role), canAccessFinance(role));
    assert.equal(frontend.canCreateTasks(role), canAccessFinance(role));
  }
  assert.equal(frontend.canAccessReports('senior'), true);
  assert.equal(frontend.canUseValidationQueue('senior'), true);
  const { id } = await createTask({ client_name: 'Finance Privacy', total_price: '9187', delivery_fee: '413', client_phone: '', client_phone2: '' });
  const db = getDb();
  const original = db.prepare('SELECT * FROM tasks WHERE id=?').get(id);
  for (const [method, url, data] of [
    ['POST', '/tasks', {}],
    ['PUT', `/tasks/${id}`, { total_price: 1 }],
    ['PATCH', `/tasks/${id}/confirm-payment`, { amount: 1 }],
    ['PATCH', `/tasks/${id}/add-payment`, { amount: 1 }],
    ['PATCH', `/tasks/${id}/payments/1`, { amount: 1 }],
    ['DELETE', `/tasks/${id}/payments/1`],
    ['PATCH', `/tasks/${id}/complete`, { recipient_type: 'email' }],
    ['PATCH', `/tasks/${id}/cancel`, { reason: 'Refund attempt' }],
    ['POST', '/caisse/expenses', { label: 'Forbidden expense', amount: 100 }],
    ['GET', '/caisse/summary'], ['GET', '/caisse/payments'],
    ['GET', '/caisse/expenses'], ['GET', '/caisse/refunds'],
    ['GET', '/caisse/expenses/1/files/1'],
    ['GET', '/payments'], ['GET', `/payments/by-task/${id}`],
  ]) await call('senior', method, url, data, 403);
  assert.deepEqual(db.prepare('SELECT * FROM tasks WHERE id=?').get(id), original);
  assert.equal(db.prepare('SELECT COUNT(*) AS count FROM payments WHERE task_id=?').get(id).count, 0);

  await call('reception', 'PATCH', `/tasks/${id}/confirm-payment`, { amount: 271 });
  function assertPrivate(task) {
    assert.ok(task);
    for (const key of ['total_price', 'delivery_fee', 'translation_fee', 'advance_amount', 'advance_confirmed', 'payments_total', 'credited_paid', 'remaining_amount', 'payments']) {
      assert.equal(Object.hasOwn(task, key), false, `Sensitive field exposed: ${key}`);
    }
    assert.ok(!(task.history || []).some(row => /271/.test(row.note || '')), 'Payment amount leaked in history');
  }
  const detail = await call('senior', 'GET', `/tasks/${id}`);
  assertPrivate(detail);
  assertPrivate((await call('senior', 'GET', '/tasks')).find(task => task.id === id));
  const client = await call('senior', 'GET', `/clients/${detail.client_id}`);
  assertPrivate(client.tasks.find(task => task.id === id));
  for (const role of ['admin', 'reception']) {
    const task = await call(role, 'GET', `/tasks/${id}`);
    assert.equal(task.total_price, 9600);
    assert.equal(task.payments_total, 271);
    assert.ok(task.payments.length);
    await call(role, 'GET', '/caisse/summary');
    await call(role, 'GET', `/payments/by-task/${id}`);
  }

  // Old finance operations performed before this restriction cannot be undone
  // by a senior, even if that senior originally performed the operation.
  db.prepare('UPDATE task_undo SET actor_id=? WHERE task_id=?').run(users.senior.id, id);
  const legacyUndo = db.prepare('SELECT id FROM task_undo WHERE task_id=? ORDER BY id DESC LIMIT 1').get(id);
  assert.equal((await call('senior', 'GET', `/tasks/${id}`)).undo_action, null);
  await call('senior', 'PATCH', `/tasks/${id}/undo`, { action_id: legacyUndo.id }, 409);
  assert.equal(db.prepare('SELECT COUNT(*) AS count FROM payments WHERE task_id=?').get(id).count, 1);

  // Preserve assignment, translation, review and operational reports.
  await call('senior', 'PATCH', `/tasks/${id}/assign`, { user_id: users.senior.id });
  await call('senior', 'PATCH', `/tasks/${id}/start`, {});
  await call('senior', 'PATCH', `/tasks/${id}/submit`, {});
  assertPrivate((await call('senior', 'GET', '/tasks/validation-queue')).find(task => task.id === id));
  await call('senior', 'PATCH', `/tasks/${id}/claim`, {});
  await call('senior', 'PATCH', `/tasks/${id}/approve`, {});
  await call('senior', 'GET', '/reports/translator-productivity');
  await call('senior', 'GET', '/reports/senior-productivity');
  const overview = await call('senior', 'GET', '/reports/overview');
  for (const field of ['totalPayments', 'translation_fees', 'delivery_fees']) assert.equal(Object.hasOwn(overview, field), false);
  assert.ok(overview.totalTasks > 0);
  const periods = await call('senior', 'GET', '/reports/by-period');
  assert.ok(periods.length);
  assert.ok(periods.every(row => !Object.hasOwn(row, 'payments')));
  assert.ok(Object.hasOwn(await call('admin', 'GET', '/reports/overview'), 'totalPayments'));
  for (const [event, payload] of events) {
    if (event === 'expense_added') assert.equal(Object.hasOwn(payload, 'amount'), false, 'Expense amount leaked over sockets');
  }

  const ExcelJS = require('exceljs');
  const response = await fetch(base + '/reports/export?format=excel', { headers: { Authorization: `Bearer ${users.senior.token}` } });
  assert.equal(response.status, 200);
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(Buffer.from(await response.arrayBuffer()));
  const headings = workbook.getWorksheet('Tasks').getRow(1).values.join(' ');
  assert.ok(!/fee|paid|due|price/i.test(headings));
  const values = [];
  workbook.eachSheet(sheet => sheet.eachRow(row => values.push(row.values)));
  assert.ok(!/9600|9187|Total Payments|Translation Fee|Delivery Fee/.test(JSON.stringify(values)));
  assert.ok(workbook.getWorksheet('Senior Translator Report'));
  const pdf = await fetch(base + '/reports/export?format=pdf', { headers: { Authorization: `Bearer ${users.senior.token}` } });
  assert.equal(pdf.status, 200);
  assert.equal(Buffer.from(await pdf.arrayBuffer()).subarray(0, 4).toString(), '%PDF');
  console.log('PASS senior finance restrictions: screens, API reads/writes, task/client/history redaction, legacy undo, reports and exports; translation/review preserved.');
};
