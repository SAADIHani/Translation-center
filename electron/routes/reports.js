const router = require('express').Router();
const { getDb } = require('../db');
const { requireAuth } = require('../middleware');
const { getTaskDeadlineUrgency } = require('../deadlineUrgency');
const { attachTranslationPairs } = require('../taskHelpers');
const { productivity } = require('../productivity');
const { canAccessFinance, taskForRole } = require('../financePermissions');
const {
  WORKER_ROLES, reportPeriod, deliveryPeriod, reportWorkers, workerReport, unpaidClients, deliveryTasks,
} = require('../reportDetails');
const { roles, statuses, formatMoney, simpleDate, periodTitle, languagePairs, startPdf, printSummary, printTable } = require('../reportPdf');

router.use(requireAuth);

function sendReportError(res, error) {
  if (res.headersSent) return res.destroy(error);
  if (!error.status) console.error('[reports]', error);
  return res.status(error.status || 500).json({ error: error.status ? error.message : 'Impossible de préparer le rapport.' });
}

router.get('/workers', (req, res) => {
  if (!WORKER_ROLES.includes(req.user.role)) return res.sendStatus(403);
  res.set('Cache-Control', 'private, no-store');
  return res.json(reportWorkers(getDb(), req.user));
});

router.get('/workers/:id/pdf', (req, res) => {
  if (!WORKER_ROLES.includes(req.user.role)) return res.sendStatus(403);
  if (req.user.role === 'translator' && String(req.user.id) !== req.params.id) return res.sendStatus(403);
  try {
    const period = reportPeriod(req.query);
    const db = getDb();
    const worker = db.prepare("SELECT id,name,role FROM users WHERE id=? AND role IN ('admin','senior','translator')").get(req.params.id);
    if (!worker) return res.sendStatus(404);
    if (req.query.section && !['translation', 'correction'].includes(req.query.section)) {
      return res.status(400).json({ error: 'Section de rapport inconnue.' });
    }
    const { tasks, ownTranslations, corrections } = workerReport(db, worker, period);
    const section = req.query.section;
    const reportRows = worker.role !== 'senior' ? tasks
      : section === 'translation' ? ownTranslations
        : section === 'correction' ? corrections : [...ownTranslations, ...corrections];
    const uniqueTasks = [...new Map(reportRows.map((task) => [task.id, task])).values()];
    const total = uniqueTasks.length;
    const documents = uniqueTasks.reduce((sum, task) => sum + Number(task.document_count || 0), 0);
    const uncountedTasks = uniqueTasks.filter((task) => task.document_count == null).length;
    const pdf = startPdf(res, `rapport-individuel-${worker.id}.pdf`, 'Rapport individuel de travail', periodTitle(period));
    printSummary(pdf, [
      `${worker.name} — ${roles[worker.role]}`,
      `Tâches réalisées : ${total}  |  Documents réalisés : ${documents}`,
      ...(uncountedTasks ? [`Tâches sans nombre de documents renseigné : ${uncountedTasks}`] : []),
      'Période basée sur la date de soumission ou de validation. Une tâche compte une seule fois.',
    ]);
    const sections = worker.role === 'senior'
      ? [
        ...(!section || section === 'translation' ? [['Traductions personnelles', ownTranslations]] : []),
        ...(!section || section === 'correction' ? [['Corrections des traductions des autres', corrections]] : []),
      ]
      : [['Travaux réalisés', tasks]];
    for (const [title, rows] of sections) {
      printSummary(pdf, [
        `${title} : ${rows.length} tâches — ${rows.reduce((sum, row) => sum + Number(row.document_count || 0), 0)} documents`,
      ]);
      printTable(pdf, [
        ['N°', 5], ['Client', 16], ['Création', 10], ['Date du travail', 11],
        ['Langues', 17], ['Documents', 22], ['Nombre', 8], ['Statut actuel', 12],
      ], rows.map((task) => [task.id, task.client_name, simpleDate(task.created_at), simpleDate(task.done_on || task.done_at),
        languagePairs(task), task.documents, task.document_count, statuses[task.status] || task.status]));
      pdf.doc.moveDown();
    }
    return pdf.doc.end();
  } catch (error) { return sendReportError(res, error); }
});

router.use((req, res, next) => {
  if (!['admin', 'senior'].includes(req.user.role)) return res.status(403).json({ error: 'Forbidden' });
  next();
});

router.get('/unpaid-clients', (req, res) => {
  if (!canAccessFinance(req.user.role)) return res.sendStatus(403);
  try {
    const clients = unpaidClients(getDb());
    if (req.query.format !== 'pdf') {
      res.set('Cache-Control', 'private, no-store');
      return res.json(clients);
    }
    const pdf = startPdf(res, 'clients-restant-a-payer.pdf', 'Clients avec un solde à payer', 'Soldes au jour de l’export — tâches annulées exclues');
    printSummary(pdf, [
      `Clients : ${clients.length}  |  Total restant : ${formatMoney(clients.reduce((total, client) => total + client.remaining, 0))}`,
    ]);
    printTable(pdf, [
      ['Client', 20], ['Téléphone(s)', 19], ['N° de tâche', 17],
      ['Montant dû', 14], ['Montant payé', 14], ['Reste à payer', 16],
    ], clients.map((client) => [client.clientName, [client.phone, client.phone2].filter(Boolean).join(' / '),
      client.taskIds.join(', '), formatMoney(client.fee), formatMoney(client.paid), formatMoney(client.remaining)]));
    return pdf.doc.end();
  } catch (error) { return sendReportError(res, error); }
});

router.get('/delivery', (req, res) => {
  if (!canAccessFinance(req.user.role)) return res.sendStatus(403);
  try {
    const month = deliveryPeriod(req.query);
    const tasks = deliveryTasks(getDb(), month);
    if (req.query.format !== 'pdf') {
      res.set('Cache-Control', 'private, no-store');
      return res.json(tasks);
    }
    const pdf = startPdf(res, `livraisons-${month}.pdf`, 'Rapport mensuel des livraisons', `Mois : ${month}`);
    printSummary(pdf, [
      `À envoyer : ${tasks.filter(task => task.delivery_status === 'planned').length}  |  Remises au transporteur : ${tasks.filter(task => task.delivery_status === 'sent').length}`,
      'La date prévue est la date de retrait, ou la date de création à défaut.',
    ]);
    printTable(pdf, [
      ['N°', 4], ['Client', 12], ['Transporteur', 10], ['Création', 9], ['Date de livraison', 9], ['Livraison', 10],
      ['Langues', 11], ['Documents', 16], ['Nombre', 5], ['Frais livraison', 8], ['Payé', 8], ['Restant', 8],
    ], tasks.map((task) => [task.id, task.client_name, task.company, simpleDate(task.created_at), simpleDate(task.delivery_date),
      task.delivery_status === 'sent' ? 'Remise au transporteur' : 'À envoyer',
      languagePairs(task), task.documents, task.document_count, formatMoney(task.delivery_fee), formatMoney(task.paid), formatMoney(task.remaining)]));
    return pdf.doc.end();
  } catch (error) { return sendReportError(res, error); }
});

// GET /api/reports/overview
router.get('/overview', (req, res) => {
  const db = getDb();
  const { from, to } = req.query;
  const fromStart = from || '2000-01-01';
  const toEnd = to ? to + 'T23:59:59' : '2099-12-31T23:59:59';
  const statuses = ['received','advance_paid','assigned','in_progress','paused','in_review','validating','validated','completed','returned','cancelled'];
  const counts = {};
  statuses.forEach(s => {
    counts[s] = db.prepare("SELECT COUNT(*) as c FROM tasks WHERE status=? AND created_at BETWEEN ? AND ?").get(s, fromStart, toEnd).c;
  });

  const totalTasks = db.prepare("SELECT COUNT(*) as c FROM tasks WHERE created_at BETWEEN ? AND ?").get(fromStart, toEnd).c;
  const deadlineTasks = db.prepare(`
    SELECT deadline, status FROM tasks WHERE deadline IS NOT NULL
    AND status NOT IN ('validated','completed','cancelled') AND created_at BETWEEN ? AND ?
  `).all(fromStart, toEnd);
  const now = new Date();
  const overdueTasks = deadlineTasks.filter((task) => getTaskDeadlineUrgency(task, now) === 'overdue').length;
  const avgTurnaround = db.prepare(`
    SELECT AVG(CAST((julianday(updated_at) - julianday(created_at)) * 24 AS REAL)) as avg_hours
    FROM tasks WHERE status='validated' AND created_at BETWEEN ? AND ?
  `).get(fromStart, toEnd).avg_hours;

  if (!canAccessFinance(req.user.role)) {
    return res.json({ counts, totalTasks, overdueTasks, avgTurnaround });
  }
  const totalPayments = db.prepare("SELECT COALESCE(SUM(amount),0) as total FROM payments WHERE confirmed_at BETWEEN ? AND ?").get(fromStart, toEnd).total;

  const fees = db.prepare(`SELECT COALESCE(SUM(total_price - COALESCE(delivery_fee,0)),0) as translation_fees,
    COALESCE(SUM(delivery_fee),0) as delivery_fees FROM tasks
    WHERE created_at BETWEEN ? AND ? AND status <> 'cancelled'`).get(fromStart, toEnd);
  res.json({ counts, totalPayments, totalTasks, overdueTasks, avgTurnaround, ...fees });
});

// GET /api/reports/by-period?from=&to=
router.get('/by-period', (req, res) => {
  const { from, to } = req.query;
  const db = getDb();
  // Append T23:59:59 to 'to' so the full end day is included
  const toEnd = to ? to + 'T23:59:59' : '2099-12-31T23:59:59';
  const tasks = db.prepare(`
    SELECT DATE(created_at) as date, COUNT(*) as count, SUM(advance_amount) as payments
    FROM tasks WHERE created_at BETWEEN ? AND ?
    GROUP BY DATE(created_at) ORDER BY date
  `).all(from || '2000-01-01', toEnd);
  res.json(canAccessFinance(req.user.role) ? tasks : tasks.map(({ date, count }) => ({ date, count })));
});

// GET /api/reports/by-language
router.get('/by-language', (req, res) => {
  const db = getDb();
  const { from, to } = req.query;
  const fromStart = from || '2000-01-01';
  const toEnd = to ? to + 'T23:59:59' : '2099-12-31T23:59:59';
  const data = db.prepare(`
    SELECT p.source_language, p.target_language, COUNT(*) as count
    FROM task_translation_pairs p
    INNER JOIN tasks t ON t.id = p.task_id
    WHERE t.created_at BETWEEN ? AND ?
    GROUP BY p.source_language, p.target_language
    ORDER BY count DESC
  `).all(fromStart, toEnd);
  res.json(data);
});

// GET /api/reports/translator-productivity
router.get('/translator-productivity', (req, res) => {
  res.json(productivity(getDb(), 'translation', req.query.from, req.query.to));
});

router.get('/senior-productivity', (req, res) => {
  res.json(productivity(getDb(), 'review', req.query.from, req.query.to));
});

// GET /api/reports/export?format=pdf|excel&from=&to=
router.get('/export', async (req, res) => {
  const { format } = req.query;
  let period;
  try { period = reportPeriod(req.query); } catch (error) { return sendReportError(res, error); }
  const { from, to } = period;
  const db = getDb();
  const canViewFinancials = canAccessFinance(req.user.role);

  const tasks = attachTranslationPairs(db, db.prepare(`
    SELECT t.id, t.client_name, t.source_language, t.target_language,
           t.status, t.advance_amount, t.advance_confirmed, t.document_count, t.delivery_fee,
           t.total_price - COALESCE(t.delivery_fee,0) as translation_fee, t.total_price,
           t.deadline, t.created_at,
           u1.name as assigned_to_name,
           u2.name as validated_by_name,
           COALESCE(pay.total_paid, 0) as payments_total,
           CASE
             WHEN COALESCE(pay.total_paid, 0) > 0 THEN COALESCE(pay.total_paid, 0)
             ELSE COALESCE(t.advance_amount, 0)
           END as credited_paid
    FROM tasks t
    LEFT JOIN users u1 ON t.assigned_to = u1.id
    LEFT JOIN users u2 ON t.validated_by = u2.id
    LEFT JOIN (
      SELECT task_id, SUM(amount) as total_paid
      FROM payments
      GROUP BY task_id
    ) pay ON pay.task_id = t.id
    WHERE t.created_at BETWEEN ? AND ?
    ORDER BY t.created_at DESC
  `).all(from || '2000-01-01', (to || '2099-12-31') + 'T23:59:59')).map(task => taskForRole(task, req.user.role));

  const overview = {
    total: tasks.length,
    validated: tasks.filter(t => ['validated', 'completed'].includes(t.status)).length,
    totalPayments: tasks.reduce((s, t) => s + (t.credited_paid || 0), 0),
  };

  if (format === 'excel') {
    try {
      const ExcelJS = require('exceljs');
      const wb = new ExcelJS.Workbook();
      wb.creator = 'Tradexa';

      // Overview sheet
      const overviewSheet = wb.addWorksheet('Vue d’ensemble');
      overviewSheet.addRow(['Rapport Tradexa']);
      overviewSheet.addRow([periodTitle(period)]);
      overviewSheet.addRow([]);
      overviewSheet.addRow(['Nombre de tâches', overview.total]);
      overviewSheet.addRow(['Validées ou terminées', overview.validated]);
      if (canViewFinancials) overviewSheet.addRow(['Total encaissé (DA)', overview.totalPayments]);

      // Tasks sheet
      const sheet = wb.addWorksheet('Tâches');
      sheet.columns = [
        { header: 'ID', key: 'id', width: 8 },
        { header: 'Client', key: 'client_name', width: 20 },
        { header: 'Paires de langues', key: 'language_pairs_summary', width: 28 },
        { header: 'Statut', key: 'status', width: 14 },
        { header: 'Documents', key: 'document_count', width: 14 },
        ...(canViewFinancials ? [
          { header: 'Frais de traduction (DA)', key: 'translation_fee', width: 22 },
          { header: 'Frais de livraison (DA)', key: 'delivery_fee', width: 20 },
          { header: 'Total dû (DA)', key: 'total_price', width: 20 },
          { header: 'Total encaissé (DA)', key: 'credited_paid', width: 16 },
        ] : []),
        { header: 'Attribuée à', key: 'assigned_to_name', width: 18 },
        { header: 'Validée par', key: 'validated_by_name', width: 18 },
        { header: 'Date de retrait', key: 'deadline', width: 20 },
        { header: 'Date de création', key: 'created_at', width: 20 },
      ];
      sheet.getRow(1).font = { bold: true };
      tasks.forEach(task => sheet.addRow({
        ...task,
        language_pairs_summary: languagePairs(task),
        status: statuses[task.status] || task.status,
        deadline: simpleDate(task.deadline),
        created_at: simpleDate(task.created_at),
      }));
      for (const [title, type] of [['Travaux de traduction', 'translation'], ['Rapport des seniors', 'review']]) {
        const workers = wb.addWorksheet(title);
        workers.columns = [
          { header: 'Nom', key: 'name', width: 24 },
          { header: 'Rôle', key: 'role', width: 16 },
          { header: 'Tâches réalisées', key: 'total', width: 16 },
          { header: 'Documents réalisés', key: 'documents', width: 18 },
          ...(type === 'review' ? [
            { header: 'Documents traduits en propre', key: 'own_documents', width: 28 },
            { header: 'Documents par traducteur', key: 'contributor_details', width: 34 },
          ] : []),
          { header: 'Tâches sans nombre de documents', key: 'uncounted_tasks', width: 32 },
        ];
        workers.getRow(1).font = { bold: true };
        productivity(db, type, from, to).forEach(row => {
          const exported = workers.addRow({
            ...row,
            role: roles[row.role] || row.role,
            contributor_details: row.contributors?.filter(contributor => !contributor.is_own)
              .map(contributor => `${contributor.name || 'Non attribué'}: ${contributor.documents}${contributor.uncounted_tasks ? ` (${contributor.uncounted_tasks} tâche(s) sans nombre)` : ''}`).join('\n') || '—',
          });
          if (type === 'review') exported.getCell('contributor_details').alignment = { vertical: 'top', wrapText: true };
        });
      }

      res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
      res.setHeader('Content-Disposition', `attachment; filename="rapport-${from || 'debut'}-${to || 'fin'}.xlsx"`);
      res.setHeader('Cache-Control', 'private, no-store');
      await wb.xlsx.write(res);
      res.end();
    } catch (err) {
      return sendReportError(res, err);
    }

  } else if (format === 'pdf') {
    try {
      const pdf = startPdf(res, `rapport-${from || 'debut'}-${to || 'fin'}.pdf`, 'Rapport Tradexa', periodTitle({ from, to }));
      printSummary(pdf, [
        `Tâches : ${overview.total}  |  Validées ou terminées : ${overview.validated}`,
        ...(canViewFinancials ? [
          `Total encaissé : ${formatMoney(overview.totalPayments)}`,
          `Frais de traduction : ${formatMoney(tasks.reduce((sum, task) => sum + Number(task.translation_fee || 0), 0))}`,
          `Frais de livraison : ${formatMoney(tasks.reduce((sum, task) => sum + Number(task.delivery_fee || 0), 0))}`,
        ] : []),
      ]);
      printTable(pdf, [
        ['N°', 5], ['Client', 15], ['Langues', 16], ['Statut', 11], ['Documents', 8],
        ...(canViewFinancials ? [['Encaissé', 11]] : []),
        ['Attribuée à', 13], ['Validée par', 13], ['Retrait', 10], ['Création', 10],
      ], tasks.map(task => [task.id, task.client_name, languagePairs(task), statuses[task.status] || task.status,
        task.document_count, ...(canViewFinancials ? [formatMoney(task.credited_paid)] : []),
        task.assigned_to_name, task.validated_by_name, simpleDate(task.deadline), simpleDate(task.created_at)]));
      for (const [title, type] of [['Productivité des traducteurs', 'translation'], ['Rapport des traducteurs seniors', 'review']]) {
        const { doc, fonts } = pdf;
        doc.addPage().font(fonts.bold).fontSize(15).text(title).moveDown();
        printTable(pdf, [
          ['Nom', 25], ['Rôle', 20], ['Tâches réalisées', 15], ['Documents réalisés', 17],
          ['Tâches sans nombre de documents', 20], ...(type === 'review' ? [['Détail par traducteur', 35]] : []),
        ], productivity(db, type, from, to).map(row => [row.name, roles[row.role] || row.role, row.total, row.documents,
          row.uncounted_tasks, ...(type === 'review'
            ? [row.contributors.map(contributor => `${contributor.is_own ? 'Travail personnel' : contributor.name || 'Non attribué'} : ${contributor.documents}`).join(' / ')]
            : [])]));
      }
      return pdf.doc.end();
    } catch (error) { return sendReportError(res, error); }
  } else {
    res.status(400).json({ error: 'Format non valide. Utilisez PDF ou Excel.' });
  }
});

module.exports = router;
