const { attachTranslationPairs } = require('./taskHelpers');

const WORKER_ROLES = ['admin', 'senior', 'translator'];
const taskDocumentNames = `(
  SELECT GROUP_CONCAT(labels.label, ' / ') FROM (
    SELECT CASE
      WHEN NULLIF(f.document_type_name,'') IS NULL THEN COALESCE(NULLIF(f.original_name,''), f.file_name)
      ELSE f.document_type_name || ' (' || COALESCE(NULLIF(f.original_name,''), f.file_name) || ')'
    END AS label
    FROM task_files f WHERE f.task_id=t.id AND f.file_type='original'
    ORDER BY label COLLATE NOCASE, f.id
  ) labels
)`;

function dateValue(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
  const date = new Date(value + 'T00:00:00Z');
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value ? value : null;
}

function reportPeriod(query) {
  const from = dateValue(query.from);
  const to = dateValue(query.to);
  if ((query.from && !from) || (query.to && !to) || (from && to && from > to)) {
    throw Object.assign(new Error('Vérifiez les dates de début et de fin.'), { status: 400 });
  }
  return { from, to };
}

function reportWorkers(db, user) {
  return db.prepare(`
    SELECT id, name, role
    FROM users WHERE role IN ('admin','senior','translator')
    ${user.role === 'translator' ? 'AND id=?' : ''}
    ORDER BY name COLLATE NOCASE, id
  `).all(...(user.role === 'translator' ? [user.id] : []));
}

function workerReport(db, worker, { from, to }) {
  const records = db.prepare(`
    SELECT t.id, t.client_name, t.created_at, t.status, t.source_language, t.target_language,
      w.work_type, w.document_count, w.done_at, date(w.done_at, 'localtime') AS done_on,
      ${taskDocumentNames} AS documents
    FROM task_work_records w
    INNER JOIN tasks t ON t.id=w.task_id
    WHERE w.user_id=? AND date(w.done_at, 'localtime') BETWEEN ? AND ?
    ORDER BY w.done_at DESC, t.id DESC, w.work_type
  `).all(worker.id, from || '0001-01-01', to || '9999-12-31');

  const byTask = new Map();
  for (const record of records) {
    const existing = byTask.get(record.id);
    if (existing) {
      existing.work_types.push(record.work_type);
      if (existing.document_count == null) existing.document_count = record.document_count;
      continue;
    }
    byTask.set(record.id, { ...record, work_types: [record.work_type] });
  }
  const tasks = attachTranslationPairs(db, [...byTask.values()]);
  const ownTranslations = attachTranslationPairs(db, records.filter((row) => row.work_type === 'translation'));
  const hasOwnTranslation = db.prepare("SELECT 1 FROM task_work_records WHERE task_id=? AND user_id=? AND work_type='translation'");
  const corrections = attachTranslationPairs(db, records.filter((row) => row.work_type === 'review'
    && !hasOwnTranslation.get(row.id, worker.id)));
  return {
    worker,
    tasks,
    ownTranslations,
    corrections,
    total: tasks.length,
    documents: tasks.reduce((sum, task) => sum + Number(task.document_count || 0), 0),
    uncountedTasks: tasks.filter(({ document_count }) => document_count == null).length,
  };
}

function unpaidClients(db) {
  const rows = db.prepare(`
    WITH balances AS (
      SELECT t.id, t.client_id, COALESCE(c.full_name,t.client_name) AS client_name,
        COALESCE(NULLIF(c.phone,''),t.client_phone) AS phone,
        COALESCE(NULLIF(c.phone2,''),t.client_phone2) AS phone2,
        COALESCE(t.total_price,0) AS fee,
        COALESCE((SELECT SUM(p.amount) FROM payments p WHERE p.task_id=t.id),
          CASE WHEN t.advance_confirmed=1 THEN t.advance_amount END, 0) AS paid
      FROM tasks t LEFT JOIN clients c ON c.id=t.client_id
      WHERE t.status <> 'cancelled'
    )
    SELECT *, ROUND(fee-paid, 2) AS remaining FROM balances
    WHERE ROUND(fee-paid, 2) > 0 ORDER BY client_name COLLATE NOCASE, id
  `).all();
  const clients = new Map();
  for (const row of rows) {
    const key = row.client_id ?? JSON.stringify([row.client_name, row.phone, row.phone2]);
    if (!clients.has(key)) {
      clients.set(key, {
        id: row.id, clientName: row.client_name, phone: row.phone, phone2: row.phone2,
        taskIds: [], fee: 0, paid: 0, remaining: 0,
      });
    }
    const report = clients.get(key);
    report.taskIds.push(row.id);
    report.fee += row.fee;
    report.paid += row.paid;
    report.remaining += row.remaining;
  }
  return [...clients.values()];
}

function deliveryPeriod(query) {
  const month = query.month;
  if (typeof month !== 'string' || !/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) {
    throw Object.assign(new Error('Sélectionnez un mois de livraison valide.'), { status: 400 });
  }
  return month;
}

function deliveryTasks(db, month) {
  return attachTranslationPairs(db, db.prepare(`
    WITH deliveries AS (
      SELECT t.id, t.client_name, t.status, t.source_language, t.target_language,
        t.document_count, t.created_at, t.deadline, t.completed_at, t.delivery_fee, t.total_price,
        COALESCE((SELECT SUM(p.amount) FROM payments p WHERE p.task_id=t.id),
          CASE WHEN t.advance_confirmed=1 THEN t.advance_amount END, 0) AS paid,
        MAX(0, COALESCE(t.total_price, 0) - COALESCE((SELECT SUM(p.amount) FROM payments p WHERE p.task_id=t.id),
          CASE WHEN t.advance_confirmed=1 THEN t.advance_amount END, 0)) AS remaining,
        dc.name AS company,
        CASE WHEN t.status='completed' THEN 'sent' ELSE 'planned' END AS delivery_status,
        CASE WHEN t.status='completed' THEN DATE(t.completed_at, 'localtime')
          ELSE COALESCE(DATE(t.deadline),DATE(t.created_at, 'localtime')) END AS delivery_date,
        ${taskDocumentNames} AS documents
      FROM tasks t
      LEFT JOIN delivery_companies dc ON dc.id=t.completion_delivery_company_id
      WHERE t.status <> 'cancelled'
        AND t.completion_recipient_type='delivery_company'
    )
    SELECT * FROM deliveries WHERE substr(delivery_date,1,7)=?
    ORDER BY delivery_date, id
  `).all(month));
}

module.exports = { WORKER_ROLES, reportPeriod, deliveryPeriod, reportWorkers, workerReport, unpaidClients, deliveryTasks };
