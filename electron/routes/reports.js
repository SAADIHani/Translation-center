const router = require('express').Router();
const path = require('path');
const { getDb } = require('../db');
const { requireAuth } = require('../middleware');
const { attachTranslationPairs } = require('../taskHelpers');

router.use(requireAuth);

// GET /api/reports/overview
router.get('/overview', (req, res) => {
  const db = getDb();
  const { from, to } = req.query;
  const fromStart = from || '2000-01-01';
  const toEnd = to ? to + 'T23:59:59' : '2099-12-31T23:59:59';
  const statuses = ['received','advance_paid','assigned','in_progress','in_review','validating','validated','completed','returned','cancelled'];
  const counts = {};
  statuses.forEach(s => {
    counts[s] = db.prepare("SELECT COUNT(*) as c FROM tasks WHERE status=? AND created_at BETWEEN ? AND ?").get(s, fromStart, toEnd).c;
  });

  const totalPayments = db.prepare("SELECT COALESCE(SUM(amount),0) as total FROM payments WHERE confirmed_at BETWEEN ? AND ?").get(fromStart, toEnd).total;
  const totalTasks = db.prepare("SELECT COUNT(*) as c FROM tasks WHERE created_at BETWEEN ? AND ?").get(fromStart, toEnd).c;
  const overdueTasks = db.prepare("SELECT COUNT(*) as c FROM tasks WHERE datetime(deadline) < datetime('now') AND status NOT IN ('completed','cancelled') AND created_at BETWEEN ? AND ?").get(fromStart, toEnd).c;
  const avgTurnaround = db.prepare(`
    SELECT AVG(CAST((julianday(updated_at) - julianday(created_at)) * 24 AS REAL)) as avg_hours
    FROM tasks WHERE status='validated' AND created_at BETWEEN ? AND ?
  `).get(fromStart, toEnd).avg_hours;

  res.json({ counts, totalPayments, totalTasks, overdueTasks, avgTurnaround });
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
  res.json(tasks);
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
  const db = getDb();
  const { from, to } = req.query;
  const fromStart = from || '2000-01-01';
  const toEnd = to ? to + 'T23:59:59' : '2099-12-31T23:59:59';
  const data = db.prepare(`
    SELECT u.name, u.id,
      COUNT(CASE WHEN t.status='validated' THEN 1 END) as validated,
      COUNT(CASE WHEN t.status='returned' THEN 1 END) as returned,
      COUNT(*) as total,
      AVG(CASE WHEN t.status='validated'
        THEN CAST((julianday(t.updated_at) - julianday(t.created_at)) * 24 AS REAL)
        END) as avg_hours
    FROM users u
    LEFT JOIN tasks t ON t.assigned_to = u.id
    WHERE u.role='translator'
    GROUP BY u.id
  `).all();
  const filtered = data.map(row => {
    const counts = db.prepare(`
      SELECT
        COUNT(CASE WHEN status='validated' THEN 1 END) as validated,
        COUNT(CASE WHEN status='returned' THEN 1 END) as returned,
        COUNT(*) as total,
        AVG(CASE WHEN status='validated' THEN CAST((julianday(updated_at) - julianday(created_at)) * 24 AS REAL) END) as avg_hours
      FROM tasks WHERE assigned_to=? AND created_at BETWEEN ? AND ?
    `).get(row.id, fromStart, toEnd);
    return { ...row, ...counts };
  });
  res.json(filtered);
});

// GET /api/reports/senior-productivity
router.get('/senior-productivity', (req, res) => {
  const db = getDb();
  const { from, to } = req.query;
  const fromStart = from || '2000-01-01';
  const toEnd = to ? to + 'T23:59:59' : '2099-12-31T23:59:59';
  const data = db.prepare(`
    SELECT u.name, u.id, COUNT(t.id) as validated
    FROM users u
    LEFT JOIN tasks t ON t.validated_by = u.id AND t.status='validated' AND t.created_at BETWEEN ? AND ?
    WHERE u.role='senior'
    GROUP BY u.id
  `).all(fromStart, toEnd);
  res.json(data);
});

// GET /api/reports/export?format=pdf|excel&from=&to=
router.get('/export', async (req, res) => {
  const { format, from, to } = req.query;
  const db = getDb();

  const tasks = attachTranslationPairs(db, db.prepare(`
    SELECT t.id, t.client_name, t.source_language, t.target_language,
           t.status, t.advance_amount, t.advance_confirmed,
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
  `).all(from || '2000-01-01', (to || '2099-12-31') + 'T23:59:59'));

  const overview = {
    total: tasks.length,
    validated: tasks.filter(t => t.status === 'validated').length,
    totalPayments: tasks.reduce((s, t) => s + (t.credited_paid || 0), 0),
  };

  if (format === 'excel') {
    try {
      const ExcelJS = require('exceljs');
      const wb = new ExcelJS.Workbook();
      wb.creator = 'Translation Center';

      // Overview sheet
      const overviewSheet = wb.addWorksheet('Overview');
      overviewSheet.addRow(['Translation Center Report']);
      overviewSheet.addRow([`Period: ${from || 'All'} to ${to || 'All'}`]);
      overviewSheet.addRow([]);
      overviewSheet.addRow(['Total Tasks', overview.total]);
      overviewSheet.addRow(['Validated', overview.validated]);
      overviewSheet.addRow(['Total Payments (DA)', overview.totalPayments]);

      // Tasks sheet
      const sheet = wb.addWorksheet('Tasks');
      sheet.columns = [
        { header: 'ID', key: 'id', width: 8 },
        { header: 'Client', key: 'client_name', width: 20 },
        { header: 'Language Pairs', key: 'language_pairs_summary', width: 28 },
        { header: 'Status', key: 'status', width: 14 },
        { header: 'Total Paid (DA)', key: 'credited_paid', width: 16 },
        { header: 'Assigned To', key: 'assigned_to_name', width: 18 },
        { header: 'Validated By', key: 'validated_by_name', width: 18 },
        { header: 'Deadline', key: 'deadline', width: 20 },
        { header: 'Created', key: 'created_at', width: 20 },
      ];
      sheet.getRow(1).font = { bold: true };
      tasks.forEach(t => sheet.addRow(t));

      res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
      res.setHeader('Content-Disposition', `attachment; filename="report_${from}_${to}.xlsx"`);
      await wb.xlsx.write(res);
      res.end();
    } catch (err) {
      console.error('Excel export error:', err);
      res.status(500).json({ error: 'Excel export failed' });
    }

  } else if (format === 'pdf') {
    try {
      const PDFDocument = require('pdfkit');
      const doc = new PDFDocument({ margin: 40, size: 'A4', layout: 'landscape' });
      res.setHeader('Content-Type', 'application/pdf');
      res.setHeader('Content-Disposition', `attachment; filename="report_${from}_${to}.pdf"`);
      doc.pipe(res);

      // Title
      doc.fontSize(18).font('Helvetica-Bold').text('Translation Center Report', { align: 'center' });
      doc.moveDown(0.3);
      doc.fontSize(11).font('Helvetica').text(`Period: ${from || 'All'} — ${to || 'All'}`, { align: 'center' });
      doc.moveDown(1);

      // Summary
      doc.fontSize(13).font('Helvetica-Bold').text('Summary');
      doc.moveDown(0.3);
      doc.fontSize(11).font('Helvetica');
      doc.text(`Total Tasks: ${overview.total}`);
      doc.text(`Validated: ${overview.validated}`);
      doc.text(`Total Payments: ${overview.totalPayments.toLocaleString()} DA`);
      doc.moveDown(1);

      // Table header
      doc.fontSize(12).font('Helvetica-Bold').text('Tasks');
      doc.moveDown(0.5);

      const cols = [40, 130, 140, 80, 90, 100, 100, 100, 100];
      const headers = ['#', 'Client', 'Languages', 'Status', 'Total Paid', 'Assigned', 'Validated By', 'Deadline', 'Created'];
      let x = doc.page.margins.left;
      const headerY = doc.y;

      doc.fontSize(9).font('Helvetica-Bold');
      headers.forEach((h, i) => {
        doc.text(h, x, headerY, { width: cols[i], lineBreak: false });
        x += cols[i];
      });
      doc.moveDown(0.5);
      doc.moveTo(doc.page.margins.left, doc.y).lineTo(doc.page.width - doc.page.margins.right, doc.y).stroke();
      doc.moveDown(0.3);

      doc.fontSize(8).font('Helvetica');
      tasks.slice(0, 80).forEach(task => {
        if (doc.y > doc.page.height - 80) { doc.addPage(); }
        x = doc.page.margins.left;
        const rowY = doc.y;
        const row = [
          String(task.id).padStart(4, '0'),
          task.client_name,
          task.language_pairs_summary || `${task.source_language} → ${task.target_language}`,
          task.status,
          `${(task.credited_paid || 0).toLocaleString()} DA`,
          task.assigned_to_name || '—',
          task.validated_by_name || '—',
          task.deadline ? new Date(task.deadline).toLocaleDateString() : '—',
          task.created_at ? new Date(task.created_at).toLocaleDateString() : '—',
        ];
        row.forEach((cell, i) => {
          doc.text(String(cell), x, rowY, { width: cols[i] - 4, lineBreak: false, ellipsis: true });
          x += cols[i];
        });
        doc.moveDown(0.8);
      });

      doc.end();
    } catch (err) {
      console.error('PDF export error:', err);
      if (!res.headersSent) res.status(500).json({ error: 'PDF export failed' });
    }
  } else {
    res.status(400).json({ error: 'Invalid format. Use pdf or excel' });
  }
});

module.exports = router;
