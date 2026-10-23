const router = require('express').Router();
const bcrypt = require('bcryptjs');
const multer = require('multer');
const path = require('path');
const fs = require('fs');
const { getDb, ensureTaskSchemaUpToDate } = require('../db');
const { requireAuth, requireFinance } = require('../middleware');
const { taskForRole } = require('../financePermissions');
const { DATA_DIR } = require('../paths');
const {
  attachTranslationPairs,
  capitalizeFirstText,
  getClientTranslationFileDefaults,
  getClientWorkspaceDefaults,
  buildDocParagraphs,
  computeFileHash,
  extractFileText,
  getDataAbsolutePath,
  getTaskOriginalsFolderDefaults,
  joinRelativeStoragePath,
  parseTranslationPairs,
  replaceTaskTranslationPairs,
  summarizeTranslationPairs,
  upsertClient,
  writeWordFile,
} = require('../taskHelpers');

const { canAccessTask } = require('../middleware');
const { captureUndo, getUndoAction, undoTaskAction } = require('../taskUndo');

router.use(requireAuth);
router.use((req, res, next) => {
  const id = req.path.match(/^\/(\d+)(?:\/|$)/)?.[1];
  if (id) {
    const task = getDb().prepare('SELECT * FROM tasks WHERE id=?').get(id);
    if (task && !canAccessTask(req.user, task)) return res.status(403).json({ error: 'Forbidden' });
  }
  captureUndo(getDb(), req, res, next);
});

const ALLOWED_EXTENSIONS = new Set(['.docx', '.doc', '.rtf', '.pdf', '.txt', '.odt', '.html', '.htm', '.jpg', '.jpeg', '.png', '.tif', '.tiff', '.bmp', '.webp']);

function ensureTempDir() {
  const tmpDir = path.join(DATA_DIR, 'tmp');
  fs.mkdirSync(tmpDir, { recursive: true });
  return tmpDir;
}

// multer — save to tmp, move after task created
const upload = multer({
  dest: ensureTempDir(),
  limits: { fileSize: 25 * 1024 * 1024 },
  fileFilter: (_req, file, cb) => {
    const ext = path.extname(file.originalname || '').toLowerCase();
    if (!ALLOWED_EXTENSIONS.has(ext)) return cb(new Error('Unsupported file type'));
    cb(null, true);
  },
});

function sanitize(str) {
  return str.toLowerCase().replace(/[^a-z0-9_\-]/g, '_').replace(/_+/g, '_').slice(0, 60);
}

function makeSafeFileName(originalName, takenNames = new Set()) {
  const ext = path.extname(originalName || '').toLowerCase() || '.doc';
  const baseName = sanitize(path.basename(originalName || 'document', ext)) || 'document';
  let fileName = `${baseName}${ext}`;
  let index = 1;
  while (takenNames.has(fileName)) {
    fileName = `${baseName}_${index}${ext}`;
    index += 1;
  }
  takenNames.add(fileName);
  return fileName;
}

function getUploadedOriginalFiles(req) {
  if (!req.files) return [];
  if (Array.isArray(req.files)) return req.files;
  return [...(req.files.files || []), ...(req.files.file || [])];
}

function parseDocumentEntries(rawValue) {
  if (!rawValue) return [];
  let parsed;
  try {
    parsed = JSON.parse(rawValue);
  } catch (_) {
    throw new Error('Document entries payload is invalid');
  }
  if (!Array.isArray(parsed)) {
    throw new Error('Document entries payload is invalid');
  }
  return parsed.map((entry) => ({
    document_type_id: entry?.document_type_id ? Number(entry.document_type_id) : null,
  }));
}

function resolveDocumentEntries(db, rawValue, uploadedFileCount) {
  const entries = parseDocumentEntries(rawValue);
  if (entries.length === 0) {
    return Array.from({ length: uploadedFileCount }, () => null);
  }
  if (entries.length !== uploadedFileCount) {
    throw new Error('Each uploaded file must have a selected document');
  }

  const findDocumentType = db.prepare(`
    SELECT id, category_key, category_label, name
    FROM document_types
    WHERE id = ?
  `);

  return entries.map((entry) => {
    if (!Number.isInteger(entry.document_type_id) || entry.document_type_id <= 0) {
      throw new Error('Each uploaded file must have a selected document');
    }
    const documentType = findDocumentType.get(entry.document_type_id);
    if (!documentType) {
      throw new Error('The selected document no longer exists. Refresh the page and try again.');
    }
    return documentType;
  });
}

function insertOriginalTaskFile(db, {
  taskId,
  storagePath,
  fileName,
  originalName,
  uploadedBy,
  uploadedAt,
  documentType,
}) {
  db.prepare(`
    INSERT INTO task_files (
      task_id, file_type, file_name, file_path, original_name,
      document_type_id, document_type_name, document_type_category_key, document_type_category_label,
      uploaded_by, uploaded_at
    )
    VALUES (?,?,?,?,?,?,?,?,?,?,?)
  `).run(
    taskId,
    'original',
    fileName,
    storagePath,
    originalName || fileName,
    documentType?.id || null,
    documentType?.name || null,
    documentType?.category_key || null,
    documentType?.category_label || null,
    uploadedBy,
    uploadedAt,
  );
}

function isWordFile(fileName) {
  return ['.doc', '.docx'].includes(path.extname(fileName || '').toLowerCase());
}

function replaceFileIfExists(absPath) {
  if (fs.existsSync(absPath)) {
    fs.unlinkSync(absPath);
  }
}

function buildTranslationFilePayload({ absPath, filePath, fileName, uploadedAt }) {
  return {
    ok: true,
    absPath,
    filePath,
    fileName,
    uploadedAt: uploadedAt || (fs.existsSync(absPath) ? fs.statSync(absPath).mtime.toISOString() : null),
    fileHash: fs.existsSync(absPath) ? computeFileHash(absPath) : null,
  };
}

function buildTaskFilePayload(file) {
  const absPath = file?.file_path ? getDataAbsolutePath(file.file_path) : '';
  if (!absPath || !fs.existsSync(absPath)) {
    return {
      ...file,
      file_exists: false,
      file_hash: null,
      file_size: 0,
      file_modified_at: null,
    };
  }

  const stats = fs.statSync(absPath);
  return {
    ...file,
    file_exists: true,
    file_hash: computeFileHash(absPath),
    file_size: stats.size,
    file_modified_at: stats.mtime.toISOString(),
  };
}

function taskSelectSql(extraWhere = '') {
  return `
    SELECT t.*,
      u1.name as assigned_to_name,
      u2.name as validated_by_name,
      u3.name as created_by_name,
      c.full_name as client_full_name,
      c.phone as client_directory_phone,
      c.phone2 as client_directory_phone2,
      (SELECT group_concat(file_name || ' ' || COALESCE(original_name, '') || ' ' || COALESCE(document_type_name, ''), ' ') FROM task_files WHERE task_id=t.id) as file_search_text,
      c.email as client_directory_email,
      dc.name as delivery_company_name,
      COALESCE(pay.total_paid, 0) as payments_total,
      CASE
        WHEN COALESCE(pay.total_paid, 0) > 0 THEN COALESCE(pay.total_paid, 0)
        ELSE COALESCE(t.advance_amount, 0)
      END as credited_paid,
      CASE
        WHEN t.total_price > CASE
          WHEN COALESCE(pay.total_paid, 0) > 0 THEN COALESCE(pay.total_paid, 0)
          ELSE COALESCE(t.advance_amount, 0)
        END THEN t.total_price - CASE
          WHEN COALESCE(pay.total_paid, 0) > 0 THEN COALESCE(pay.total_paid, 0)
          ELSE COALESCE(t.advance_amount, 0)
        END
        ELSE 0
      END as remaining_amount
    FROM tasks t
    LEFT JOIN users u1 ON t.assigned_to = u1.id
    LEFT JOIN users u2 ON t.validated_by = u2.id
    LEFT JOIN users u3 ON t.created_by = u3.id
    LEFT JOIN clients c ON t.client_id = c.id
    LEFT JOIN delivery_companies dc ON t.completion_delivery_company_id = dc.id
    LEFT JOIN (
      SELECT task_id, SUM(amount) as total_paid
      FROM payments
      GROUP BY task_id
    ) pay ON pay.task_id = t.id
    WHERE 1=1 ${extraWhere}
  `;
}

function isAssignableTaskWorker(user) {
  return ['translator', 'senior', 'admin'].includes(user?.role);
}

function canWorkAssignedTask(user, task) {
  return isAssignableTaskWorker(user) && Number(task?.assigned_to) === Number(user?.id);
}

function canPerformTaskWorkAction(user, task) {
  return user?.role === 'admin' || canWorkAssignedTask(user, task);
}

function canUseReceptionTaskActions(user) {
  return ['admin', 'reception', 'senior'].includes(user?.role);
}

function getActingWorkerId(user, task) {
  return user?.role === 'admin' ? user.id : task?.assigned_to;
}

const REASSIGNABLE_TASK_STATUSES = new Set(['advance_paid', 'assigned', 'in_progress', 'returned']);

function getWorkerRoleLabel(role) {
  if (role === 'senior') return 'Senior translator';
  if (role === 'admin') return 'Admin';
  return 'Translator';
}

function pruneEmptyDirectories(startPath, stopPath) {
  const resolvedStop = path.resolve(stopPath);
  let currentPath = path.resolve(startPath || '');

  while (currentPath.startsWith(resolvedStop) && currentPath !== resolvedStop) {
    if (!fs.existsSync(currentPath)) {
      currentPath = path.dirname(currentPath);
      continue;
    }

    let entries = [];
    try {
      entries = fs.readdirSync(currentPath);
    } catch (_) {
      break;
    }

    if (entries.length > 0) break;
    try {
      fs.rmdirSync(currentPath);
    } catch (_) {
      break;
    }
    currentPath = path.dirname(currentPath);
  }
}

function deleteTaskFilesFromDisk(db, taskId) {
  const files = db.prepare('SELECT file_path FROM task_files WHERE task_id=?').all(taskId);
  const storageRoot = getDataAbsolutePath('storage');
  const countOtherReferences = db.prepare('SELECT COUNT(*) as c FROM task_files WHERE file_path=? AND task_id<>?');

  files.forEach((file) => {
    const filePath = String(file?.file_path || '').trim();
    if (!filePath) return;

    const otherRefs = countOtherReferences.get(filePath, taskId);
    if ((otherRefs?.c || 0) > 0) return;

    const absPath = getDataAbsolutePath(filePath);
    if (!fs.existsSync(absPath)) return;

    try {
      fs.unlinkSync(absPath);
    } catch (_) {
      return;
    }

    pruneEmptyDirectories(path.dirname(absPath), storageRoot);
  });
}

function formatMoneyAmount(amount) {
  return Number(amount || 0).toLocaleString('en-US', {
    minimumFractionDigits: 0,
    maximumFractionDigits: 2,
  });
}

function getTaskPaymentSnapshot(db, taskId) {
  const payments = db.prepare(`
    SELECT id, amount, payment_type, note, confirmed_by, confirmed_at
    FROM payments
    WHERE task_id = ?
    ORDER BY confirmed_at ASC, id ASC
  `).all(taskId);

  const totalPaid = payments.reduce((sum, payment) => sum + Number(payment.amount || 0), 0);
  const advancePayment = payments.find((payment) => payment.payment_type === 'advance') || null;

  return {
    payments,
    totalPaid,
    advancePayment,
    advanceAmount: advancePayment ? Number(advancePayment.amount || 0) : 0,
  };
}

function syncTaskPaymentState(db, task, now) {
  const snapshot = getTaskPaymentSnapshot(db, task.id);
  let nextStatus = task.status;
  let nextAdvanceConfirmed = Number(task.advance_confirmed) ? 1 : 0;

  if (task.status === 'received' || task.status === 'advance_paid') {
    if (snapshot.totalPaid > 0) {
      nextStatus = 'advance_paid';
      nextAdvanceConfirmed = 1;
    } else {
      nextStatus = 'received';
      nextAdvanceConfirmed = 0;
    }
  } else if (snapshot.totalPaid > 0) {
    nextAdvanceConfirmed = 1;
  }

  db.prepare(`
    UPDATE tasks
    SET advance_amount = ?, advance_confirmed = ?, status = ?, updated_at = ?
    WHERE id = ?
  `).run(
    snapshot.advanceAmount,
    nextAdvanceConfirmed,
    nextStatus,
    now,
    task.id,
  );

  return {
    ...snapshot,
    nextStatus,
    nextAdvanceConfirmed,
    statusChanged: nextStatus !== task.status,
  };
}

// GET /api/tasks
router.get('/', (req, res) => {
  const db = getDb();
  const { status } = req.query;
  const role = req.user.role;
  const userId = req.user.id;

  let sql = taskSelectSql();
  const params = [];

  // Assigned tasks and submitted work remain visible throughout the workflow.
  if (role === 'translator') {
    sql += ` AND (t.assigned_to = ? OR EXISTS (SELECT 1 FROM task_work_records w WHERE w.task_id=t.id AND w.user_id=? AND w.work_type='translation'))`;
    params.push(userId, userId);
  }

  // Admin, reception, and senior: see all tasks (no extra filter)

  if (status) { sql += ' AND t.status=?'; params.push(status); }
  sql += ' ORDER BY t.created_at DESC';
  const tasks = attachTranslationPairs(db, db.prepare(sql).all(...params));
  res.json(tasks.map(task => taskForRole(task, req.user.role)));
});

// GET /api/tasks/validation-queue — all in_review tasks (not locked to someone else)
router.get('/validation-queue', (req, res) => {
  const db = getDb();
  if (!canUseReceptionTaskActions(req.user)) return res.status(403).json({ error: 'Forbidden' });
  const userId = req.user.id;
  const tasks = attachTranslationPairs(db, db.prepare(`
    SELECT t.*,
      (SELECT group_concat(file_name || ' ' || COALESCE(original_name, '') || ' ' || COALESCE(document_type_name, ''), ' ') FROM task_files WHERE task_id=t.id) as file_search_text,
      u1.name as assigned_to_name,
      u3.name as created_by_name
    FROM tasks t
    LEFT JOIN users u1 ON t.assigned_to = u1.id
    LEFT JOIN users u3 ON t.created_by = u3.id
    WHERE t.status IN ('in_review','validating')
    AND (t.validated_by IS NULL OR t.validated_by = ?)
    ORDER BY t.created_at DESC
  `).all(userId));
  res.json(tasks.map(task => taskForRole(task, req.user.role)));
});

// GET /api/tasks/:id
router.get('/:id', (req, res) => {
  const db = getDb();
  const rawTask = db.prepare(taskSelectSql(' AND t.id=?')).get(req.params.id);
  if (!rawTask) return res.status(404).json({ error: 'Not found' });
  const task = attachTranslationPairs(db, [rawTask])[0];

  const files = db.prepare('SELECT * FROM task_files WHERE task_id=? ORDER BY file_type ASC, uploaded_at ASC, id ASC').all(task.id)
    .map(buildTaskFilePayload);
  const payments = db.prepare(`
    SELECT p.*, u.name as confirmed_by_name
    FROM payments p
    LEFT JOIN users u ON p.confirmed_by = u.id
    WHERE p.task_id=?
    ORDER BY p.confirmed_at DESC
  `).all(task.id);
  const history = db.prepare(`
    SELECT h.*, u.name as changed_by_name FROM task_history h
    LEFT JOIN users u ON h.changed_by = u.id
    WHERE h.task_id=? ORDER BY h.changed_at DESC
  `).all(task.id);
  const feedbacks = db.prepare(`
    SELECT f.*, u.name as from_name FROM feedback f
    LEFT JOIN users u ON f.from_user_id = u.id
    WHERE f.task_id=? ORDER BY f.created_at DESC
  `).all(task.id);

  const client = task.client_id
    ? db.prepare('SELECT * FROM clients WHERE id=?').get(task.client_id)
    : null;

  res.json(taskForRole({ ...task, client, files, history, feedbacks, payments, undo_action: getUndoAction(db, task.id, req.user) }, req.user.role));
});

router.patch('/:id/undo', (req, res) => {
  try {
    const status = undoTaskAction(getDb(), Number(req.params.id), req.user, req.body?.action_id);
    req.io.emit('task_updated', { taskId: Number(req.params.id), status });
    res.json({ ok: true });
  } catch (error) {
    res.status(error.status || 500).json({ error: error.message });
  }
});

// POST /api/tasks — create task with optional file upload
router.post('/', requireFinance, upload.fields([{ name: 'files', maxCount: 20 }, { name: 'file', maxCount: 1 }]), (req, res) => {
  res.on('finish', () => {
    if (res.statusCode >= 400) {
      for (const file of getUploadedOriginalFiles(req)) { try { fs.unlinkSync(file.path); } catch (_) {} }
    }
  });
  if (!canUseReceptionTaskActions(req.user)) {
    return res.status(403).json({ error: 'Admin, reception, or senior only' });
  }

  try {
    const {
      client_id,
      client_name,
      client_phone,
      client_email,
      deadline,
      brought_by,
      notes,
      total_price,
      advance_amount,
      translation_pairs,
    } = req.body || {};

    if (total_price === undefined || total_price === null || total_price === '') {
      return res.status(400).json({ error: 'Missing required fields' });
    }
    if (parseFloat(total_price) <= 0) {
      return res.status(400).json({ error: 'Total price is required' });
    }

    const db = getDb();
    const documentCount = req.body.document_count === undefined ? null : Number(req.body.document_count);
    const deliveryFee = Number(req.body.delivery_fee || 0);
    const translationPrice = Number(total_price);
    if (!Number.isFinite(translationPrice) || translationPrice <= 0 || !Number.isFinite(deliveryFee) || deliveryFee < 0
      || (documentCount !== null && (!Number.isSafeInteger(documentCount) || documentCount < 1))) {
      return res.status(400).json({ error: 'Valid translation price, delivery fee and document count are required' });
    }
    const translationPairs = parseTranslationPairs(translation_pairs);
    const normalizedDeadline = deadline ? String(deadline).trim() : null;
    const normalizedBroughtBy = capitalizeFirstText(String(brought_by || '').trim());
    const normalizedNotes = String(notes || '').trim();
    const uploadedFiles = getUploadedOriginalFiles(req);
    const documentEntries = resolveDocumentEntries(db, req.body?.document_entries, uploadedFiles.length);
    const client = upsertClient(db, {
      id: client_id || null,
      full_name: client_name,
      phone: client_phone,
      ...(req.body.client_phone2 !== undefined ? { phone2: req.body.client_phone2 } : {}),
      email: client_email,
    });
    const now = new Date().toISOString();
    const firstPair = translationPairs[0];
    const completionRecipientType = String(req.body?.completion_recipient_type || '').trim();
    const completionRecipientName = capitalizeFirstText(String(req.body?.completion_recipient_name || '').trim());
    const completionDeliveryCompanyId = req.body?.completion_delivery_company_id
      ? Number(req.body.completion_delivery_company_id)
      : null;
    let savedCompletionRecipientType = null;
    let savedCompletionRecipientName = null;
    let savedCompletionDeliveryCompanyId = null;

    if (completionRecipientType) {
      if (!['client', 'delivery_company', 'email'].includes(completionRecipientType)) {
        return res.status(400).json({ error: 'Recipient type is invalid' });
      }

      if (completionRecipientType === 'delivery_company') {
        const deliveryCompany = completionDeliveryCompanyId
          ? db.prepare('SELECT * FROM delivery_companies WHERE id=?').get(completionDeliveryCompanyId)
          : null;
        if (!deliveryCompany) {
          return res.status(400).json({ error: 'Delivery company is required' });
        }
        savedCompletionRecipientType = 'delivery_company';
        savedCompletionDeliveryCompanyId = completionDeliveryCompanyId;
      } else if (completionRecipientType === 'email') {
        savedCompletionRecipientType = 'email';
      } else {
        savedCompletionRecipientType = 'client';
        savedCompletionRecipientName = completionRecipientName || client.full_name;
      }
    }

    const result = db.prepare(`
      INSERT INTO tasks (
        client_name, client_id, client_phone, client_email, client_phone2, document_count, delivery_fee,
        source_language, target_language, deadline, brought_by, notes,
        total_price, advance_amount, status, created_by, created_at, updated_at,
        completion_recipient_type, completion_recipient_name, completion_delivery_company_id
      )
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,0,'received',?,?,?,?,?,?)
    `).run(
      client.full_name,
      client.id,
      client.phone,
      client.email,
      client.phone2,
      documentCount,
      deliveryFee,
      firstPair.source_language,
      firstPair.target_language,
      normalizedDeadline,
      normalizedBroughtBy,
      normalizedNotes,
      translationPrice + deliveryFee,
      req.user.id,
      now,
      now,
      savedCompletionRecipientType,
      savedCompletionRecipientName,
      savedCompletionDeliveryCompanyId,
    );

    const taskId = result.lastInsertRowid;
    replaceTaskTranslationPairs(db, taskId, translationPairs);

    const clientWorkspace = getClientWorkspaceDefaults(client);
    const originalFolder = getTaskOriginalsFolderDefaults(client, taskId);
    fs.mkdirSync(clientWorkspace.clientDir, { recursive: true });
    fs.mkdirSync(originalFolder.absPath, { recursive: true });

    const storagePath = clientWorkspace.storagePath;
    db.prepare('UPDATE tasks SET storage_path=? WHERE id=?').run(storagePath, taskId);

    if (uploadedFiles.length > 0) {
      const takenNames = new Set();
      uploadedFiles.forEach((file, index) => {
        const safeName = makeSafeFileName(file.originalname, takenNames);
        const destPath = path.join(originalFolder.absPath, safeName);
        fs.renameSync(file.path, destPath);

        insertOriginalTaskFile(db, {
          taskId,
          storagePath: joinRelativeStoragePath(originalFolder.filePath, safeName),
          fileName: safeName,
          originalName: file.originalname,
          uploadedBy: req.user.id,
          uploadedAt: now,
          documentType: documentEntries[index],
        });
      });
    }

    db.prepare('INSERT INTO task_history (task_id, changed_by, old_status, new_status, note, changed_at) VALUES (?,?,?,?,?,?)')
      .run(taskId, req.user.id, null, 'received', `Task created (${summarizeTranslationPairs(translationPairs)})`, now);

    req.io.emit('task_created', { taskId, clientName: client.full_name });
    res.json({ id: taskId });
  } catch (error) {
    res.status(400).json({ error: error.message });
  }
});

// PUT /api/tasks/:id — edit task basic info
router.put('/:id', requireFinance, (req, res) => {
  if (!canUseReceptionTaskActions(req.user)) {
    return res.status(403).json({ error: 'Admin, reception, or senior only' });
  }

  try {
    const {
      client_id,
      client_name,
      client_phone,
      client_email,
      deadline,
      brought_by,
      notes,
      total_price,
      advance_amount,
      translation_pairs,
    } = req.body || {};
    if (total_price === undefined || total_price === null || total_price === '') {
      return res.status(400).json({ error: 'Missing required fields' });
    }
    if (parseFloat(total_price) <= 0) {
      return res.status(400).json({ error: 'Total price is required' });
    }

    const db = getDb();
    const task = db.prepare('SELECT * FROM tasks WHERE id=?').get(req.params.id);
    if (!task) return res.status(404).json({ error: 'Not found' });

    const documentCount = req.body.document_count === undefined ? null : Number(req.body.document_count);
    const deliveryFee = Number(req.body.delivery_fee || 0);
    const translationPrice = Number(total_price);
    if (!Number.isFinite(translationPrice) || translationPrice <= 0 || !Number.isFinite(deliveryFee) || deliveryFee < 0
      || (documentCount !== null && (!Number.isSafeInteger(documentCount) || documentCount < 1))) {
      return res.status(400).json({ error: 'Valid translation price, delivery fee and document count are required' });
    }
    const translationPairs = parseTranslationPairs(translation_pairs);
    const normalizedDeadline = deadline ? String(deadline).trim() : null;
    const normalizedBroughtBy = capitalizeFirstText(String(brought_by || '').trim());
    const normalizedNotes = String(notes || '').trim();
    const client = upsertClient(db, {
      id: client_id || task.client_id || null,
      full_name: client_name,
      phone: client_phone,
      ...(req.body.client_phone2 !== undefined ? { phone2: req.body.client_phone2 } : {}),
      email: client_email,
    });
    const now = new Date().toISOString();
    const firstPair = translationPairs[0];

    db.prepare(`
      UPDATE tasks
      SET client_name=?, client_id=?, client_phone=?, client_email=?, client_phone2=?, document_count=?, delivery_fee=?,
          source_language=?, target_language=?, deadline=?, brought_by=?, notes=?,
          total_price=?, advance_amount=?, updated_at=?
      WHERE id=?
    `).run(
      client.full_name,
      client.id,
      client.phone,
      client.email,
      client.phone2,
      documentCount === null ? task.document_count : documentCount,
      req.body.delivery_fee === undefined ? task.delivery_fee : deliveryFee,
      firstPair.source_language,
      firstPair.target_language,
      normalizedDeadline,
      normalizedBroughtBy,
      normalizedNotes,
      translationPrice + (req.body.delivery_fee === undefined ? Number(task.delivery_fee || 0) : deliveryFee),
      advance_amount === undefined || advance_amount === null || advance_amount === ''
        ? task.advance_amount
        : (parseFloat(advance_amount) || 0),
      now,
      task.id,
    );

    replaceTaskTranslationPairs(db, task.id, translationPairs);

    db.prepare('INSERT INTO task_history (task_id, changed_by, old_status, new_status, note, changed_at) VALUES (?,?,?,?,?,?)')
      .run(task.id, req.user.id, task.status, task.status, `Task details updated (${summarizeTranslationPairs(translationPairs)})`, now);

    req.io.emit('task_updated', { taskId: task.id, status: task.status });
    res.json({ ok: true });
  } catch (error) {
    res.status(400).json({ error: error.message });
  }
});

router.post('/:id/upload-originals', upload.fields([{ name: 'files', maxCount: 20 }, { name: 'file', maxCount: 1 }]), (req, res) => {
  if (!canUseReceptionTaskActions(req.user)) {
    return res.status(403).json({ error: 'Admin, reception, or senior only' });
  }

  try {
    const db = getDb();
    const task = db.prepare('SELECT * FROM tasks WHERE id=?').get(req.params.id);
    if (!task) return res.status(404).json({ error: 'Not found' });

    const uploadedFiles = getUploadedOriginalFiles(req);
    if (uploadedFiles.length === 0) {
      return res.status(400).json({ error: 'No files uploaded' });
    }

    const documentEntries = resolveDocumentEntries(db, req.body?.document_entries, uploadedFiles.length);
    const originalFolder = getTaskOriginalsFolderDefaults(task, task.id);
    fs.mkdirSync(originalFolder.absPath, { recursive: true });

    const takenNames = new Set(
      db.prepare("SELECT file_name FROM task_files WHERE task_id=? AND file_type='original'").all(task.id).map((file) => file.file_name),
    );
    const now = new Date().toISOString();

    uploadedFiles.forEach((file, index) => {
      const safeName = makeSafeFileName(file.originalname, takenNames);
      const destPath = path.join(originalFolder.absPath, safeName);
      fs.renameSync(file.path, destPath);

      insertOriginalTaskFile(db, {
        taskId: task.id,
        storagePath: joinRelativeStoragePath(originalFolder.filePath, safeName),
        fileName: safeName,
        originalName: file.originalname,
        uploadedBy: req.user.id,
        uploadedAt: now,
        documentType: documentEntries[index],
      });
    });

    db.prepare('UPDATE tasks SET updated_at=? WHERE id=?').run(now, task.id);
    db.prepare('INSERT INTO task_history (task_id, changed_by, old_status, new_status, note, changed_at) VALUES (?,?,?,?,?,?)')
      .run(task.id, req.user.id, task.status, task.status, `${uploadedFiles.length} original file(s) uploaded`, now);

    req.io.emit('task_updated', { taskId: task.id, status: task.status });
    res.json({ ok: true, count: uploadedFiles.length });
  } catch (error) {
    res.status(400).json({ error: error.message });
  }
});

router.patch('/:id/files/:fileId', (req, res) => {
  if (!canUseReceptionTaskActions(req.user)) {
    return res.status(403).json({ error: 'Admin, reception, or senior only' });
  }

  const documentTypeId = req.body?.document_type_id ? Number(req.body.document_type_id) : null;
  if (!Number.isInteger(documentTypeId) || documentTypeId <= 0) {
    return res.status(400).json({ error: 'A valid document type is required' });
  }

  const db = getDb();
  const task = db.prepare('SELECT * FROM tasks WHERE id=?').get(req.params.id);
  if (!task) return res.status(404).json({ error: 'Not found' });

  const file = db.prepare('SELECT * FROM task_files WHERE id=? AND task_id=?').get(req.params.fileId, task.id);
  if (!file) return res.status(404).json({ error: 'File not found' });
  if (file.file_type !== 'original') {
    return res.status(400).json({ error: 'Only original document metadata can be edited here' });
  }

  const documentType = db.prepare('SELECT id, category_key, category_label, name FROM document_types WHERE id=?').get(documentTypeId);
  if (!documentType) {
    return res.status(400).json({ error: 'The selected document no longer exists. Refresh the page and try again.' });
  }

  const now = new Date().toISOString();
  db.prepare('UPDATE task_files SET document_type_id=?, document_type_name=?, document_type_category_key=?, document_type_category_label=? WHERE id=?')
    .run(documentType.id, documentType.name, documentType.category_key, documentType.category_label, file.id);
  db.prepare('UPDATE tasks SET updated_at=? WHERE id=?').run(now, task.id);
  db.prepare('INSERT INTO task_history (task_id, changed_by, old_status, new_status, note, changed_at) VALUES (?,?,?,?,?,?)')
    .run(task.id, req.user.id, task.status, task.status, 'Original document metadata updated', now);

  req.io.emit('task_updated', { taskId: task.id, status: task.status });
  res.json({ ok: true });
});

router.delete('/:id/files/:fileId', (req, res) => {
  if (!canUseReceptionTaskActions(req.user)) {
    return res.status(403).json({ error: 'Admin, reception, or senior only' });
  }

  const db = getDb();
  const task = db.prepare('SELECT * FROM tasks WHERE id=?').get(req.params.id);
  if (!task) return res.status(404).json({ error: 'Not found' });

  const file = db.prepare('SELECT * FROM task_files WHERE id=? AND task_id=?').get(req.params.fileId, task.id);
  if (!file) return res.status(404).json({ error: 'File not found' });
  if (file.file_type !== 'original') {
    return res.status(400).json({ error: 'Only original documents can be deleted here' });
  }

  const now = new Date().toISOString();
  const storageRoot = getDataAbsolutePath('storage');
  const references = db.prepare('SELECT COUNT(*) as c FROM task_files WHERE file_path=? AND id<>?').get(file.file_path, file.id);
  if ((references?.c || 0) === 0 && file.file_path) {
    const absPath = getDataAbsolutePath(file.file_path);
    if (fs.existsSync(absPath)) {
      try {
        fs.unlinkSync(absPath);
        pruneEmptyDirectories(path.dirname(absPath), storageRoot);
      } catch (error) {
        return res.status(500).json({ error: error.message });
      }
    }
  }

  db.prepare('DELETE FROM task_files WHERE id=?').run(file.id);
  db.prepare('UPDATE tasks SET updated_at=? WHERE id=?').run(now, task.id);
  db.prepare('INSERT INTO task_history (task_id, changed_by, old_status, new_status, note, changed_at) VALUES (?,?,?,?,?,?)')
    .run(task.id, req.user.id, task.status, task.status, 'Original document deleted: ' + file.file_name, now);

  req.io.emit('task_updated', { taskId: task.id, status: task.status });
  res.json({ ok: true });
});

// PATCH /api/tasks/:id/confirm-payment
router.patch('/:id/confirm-payment', requireFinance, (req, res) => {
  if (!canUseReceptionTaskActions(req.user)) {
    return res.status(403).json({ error: 'Admin, reception, or senior only' });
  }

  const { amount, note } = req.body;
  const db = getDb();
  const task = db.prepare('SELECT * FROM tasks WHERE id=?').get(req.params.id);
  if (!task) return res.status(404).json({ error: 'Not found' });
  if (task.status !== 'received') return res.status(400).json({ error: 'Task not in received state' });

  const now = new Date().toISOString();
  db.prepare('UPDATE tasks SET advance_amount=?, advance_confirmed=1, status=?, updated_at=? WHERE id=?')
    .run(parseFloat(amount) || task.advance_amount, 'advance_paid', now, task.id);

  db.prepare('INSERT INTO payments (task_id, amount, payment_type, note, confirmed_by, confirmed_at) VALUES (?,?,?,?,?,?)')
    .run(task.id, parseFloat(amount) || task.advance_amount, 'advance', note || 'Advance payment', req.user.id, now);

  db.prepare('INSERT INTO task_history (task_id, changed_by, old_status, new_status, note, changed_at) VALUES (?,?,?,?,?,?)')
    .run(task.id, req.user.id, 'received', 'advance_paid', `Advance payment confirmed: ${amount}`, now);

  req.io.emit('task_updated', { taskId: task.id, status: 'advance_paid' });
  res.json({ ok: true });
});

router.patch('/:id/add-payment', requireFinance, (req, res) => {
  if (!canUseReceptionTaskActions(req.user)) {
    return res.status(403).json({ error: 'Admin, reception, or senior only' });
  }

  const { amount, note } = req.body;
  const db = getDb();
  const task = db.prepare('SELECT * FROM tasks WHERE id=?').get(req.params.id);
  if (!task) return res.status(404).json({ error: 'Not found' });
  if (!amount || parseFloat(amount) <= 0) return res.status(400).json({ error: 'Valid payment amount required' });

  const now = new Date().toISOString();
  db.prepare('INSERT INTO payments (task_id, amount, payment_type, note, confirmed_by, confirmed_at) VALUES (?,?,?,?,?,?)')
    .run(task.id, parseFloat(amount), 'other', note || 'Additional payment', req.user.id, now);

  db.prepare('INSERT INTO task_history (task_id, changed_by, old_status, new_status, note, changed_at) VALUES (?,?,?,?,?,?)')
    .run(task.id, req.user.id, task.status, task.status, `Additional payment recorded: ${amount}`, now);

  req.io.emit('task_updated', { taskId: task.id, status: task.status });
  res.json({ ok: true });
});

router.patch('/:id/payments/:paymentId', requireFinance, (req, res) => {
  if (!canUseReceptionTaskActions(req.user)) {
    return res.status(403).json({ error: 'Admin, reception, or senior only' });
  }

  const amount = parseFloat(req.body?.amount);
  const note = String(req.body?.note || '').trim();
  if (!amount || amount <= 0) {
    return res.status(400).json({ error: 'Valid payment amount required' });
  }

  const db = getDb();
  const task = db.prepare('SELECT * FROM tasks WHERE id=?').get(req.params.id);
  if (!task) return res.status(404).json({ error: 'Not found' });
  if (['completed', 'cancelled'].includes(task.status)) {
    return res.status(400).json({ error: 'Payments can no longer be edited for this task' });
  }

  const payment = db.prepare('SELECT * FROM payments WHERE id=? AND task_id=?').get(req.params.paymentId, task.id);
  if (!payment) return res.status(404).json({ error: 'Payment not found' });

  const now = new Date().toISOString();
  db.prepare('UPDATE payments SET amount=?, note=? WHERE id=?')
    .run(amount, note || payment.note || null, payment.id);

  const sync = syncTaskPaymentState(db, task, now);
  const historyNote = sync.statusChanged
    ? `Payment updated from ${formatMoneyAmount(payment.amount)} to ${formatMoneyAmount(amount)} and task moved to ${sync.nextStatus}`
    : `Payment updated from ${formatMoneyAmount(payment.amount)} to ${formatMoneyAmount(amount)}`;

  db.prepare('INSERT INTO task_history (task_id, changed_by, old_status, new_status, note, changed_at) VALUES (?,?,?,?,?,?)')
    .run(task.id, req.user.id, task.status, sync.nextStatus, historyNote, now);

  req.io.emit('task_updated', { taskId: task.id, status: sync.nextStatus });
  res.json({ ok: true });
});

router.delete('/:id/payments/:paymentId', requireFinance, (req, res) => {
  if (!canUseReceptionTaskActions(req.user)) {
    return res.status(403).json({ error: 'Admin, reception, or senior only' });
  }

  const db = getDb();
  const task = db.prepare('SELECT * FROM tasks WHERE id=?').get(req.params.id);
  if (!task) return res.status(404).json({ error: 'Not found' });
  if (['completed', 'cancelled'].includes(task.status)) {
    return res.status(400).json({ error: 'Payments can no longer be deleted for this task' });
  }

  const payment = db.prepare('SELECT * FROM payments WHERE id=? AND task_id=?').get(req.params.paymentId, task.id);
  if (!payment) return res.status(404).json({ error: 'Payment not found' });

  const now = new Date().toISOString();
  db.prepare('DELETE FROM payments WHERE id=?').run(payment.id);

  const sync = syncTaskPaymentState(db, task, now);
  const historyNote = sync.statusChanged
    ? `Payment deleted (${formatMoneyAmount(payment.amount)}) and task moved to ${sync.nextStatus}`
    : `Payment deleted (${formatMoneyAmount(payment.amount)})`;

  db.prepare('INSERT INTO task_history (task_id, changed_by, old_status, new_status, note, changed_at) VALUES (?,?,?,?,?,?)')
    .run(task.id, req.user.id, task.status, sync.nextStatus, historyNote, now);

  req.io.emit('task_updated', { taskId: task.id, status: sync.nextStatus });
  res.json({ ok: true });
});

// PATCH /api/tasks/:id/assign
router.patch('/:id/assign', (req, res) => {
  if (!canUseReceptionTaskActions(req.user)) {
    return res.status(403).json({ error: 'Admin, reception, or senior only' });
  }

  const { user_id } = req.body;
  const db = getDb();
  const task = db.prepare('SELECT * FROM tasks WHERE id=?').get(req.params.id);
  if (!task) return res.status(404).json({ error: 'Not found' });
  if (!task.advance_confirmed) return res.status(400).json({ error: 'Payment not confirmed' });
  if (!REASSIGNABLE_TASK_STATUSES.has(task.status)) {
    return res.status(400).json({ error: 'Task assignee cannot be changed right now' });
  }
  const assignee = db.prepare('SELECT id, role, is_active FROM users WHERE id=?').get(user_id);
  if (!assignee || !assignee.is_active) {
    return res.status(400).json({ error: 'Selected worker is unavailable' });
  }
  if (!isAssignableTaskWorker(assignee)) {
    return res.status(400).json({ error: 'Task can only be assigned to a translator, senior translator, or admin' });
  }

  const now = new Date().toISOString();
  const nextStatus = task.status === 'advance_paid' ? 'assigned' : task.status;
  db.prepare('UPDATE tasks SET assigned_to=?, status=?, updated_at=? WHERE id=?')
    .run(user_id, nextStatus, now, task.id);

  db.prepare('INSERT INTO task_history (task_id, changed_by, old_status, new_status, note, changed_at) VALUES (?,?,?,?,?,?)')
    .run(
      task.id,
      req.user.id,
      task.status,
      nextStatus,
      task.assigned_to
        ? `Reassigned from user ${task.assigned_to} to user ${user_id}`
        : `Assigned to user ${user_id}`,
      now,
    );

  // Alert the assigned worker
  db.prepare('INSERT INTO alerts (task_id, alert_type, resolved, created_at) VALUES (?,?,0,?)')
    .run(task.id, 'assignment', now);

  req.io.emit('task_assigned', { taskId: task.id, assignedTo: user_id });
  res.json({ ok: true });
});

// PATCH /api/tasks/:id/start
router.patch('/:id/start', (req, res) => {
  const db = getDb();
  const task = db.prepare('SELECT * FROM tasks WHERE id=?').get(req.params.id);
  if (!task) return res.status(404).json({ error: 'Not found' });
  if (task.status !== 'assigned') return res.status(400).json({ error: 'Task is not ready to start' });
  if (!canPerformTaskWorkAction(req.user, task)) return res.status(403).json({ error: 'Only the assigned worker or an admin can start this task' });

  const now = new Date().toISOString();
  const actingWorkerId = getActingWorkerId(req.user, task);
  db.prepare('UPDATE tasks SET status=?, assigned_to=?, updated_at=? WHERE id=?').run('in_progress', actingWorkerId, now, task.id);
  db.prepare('INSERT INTO task_history (task_id, changed_by, old_status, new_status, note, changed_at) VALUES (?,?,?,?,?,?)')
    .run(
      task.id,
      req.user.id,
      'assigned',
      'in_progress',
      req.user.role === 'admin'
        ? (Number(task.assigned_to) === Number(req.user.id) ? 'Admin started work' : 'Admin took over task and started work')
        : `${getWorkerRoleLabel(req.user.role)} started work`,
      now,
    );

  req.io.emit('task_updated', { taskId: task.id, status: 'in_progress' });
  res.json({ ok: true });
});

// PATCH /api/tasks/:id/rework — assigned worker resumes a returned task
router.patch('/:id/rework', (req, res) => {
  const db = getDb();
  const task = db.prepare('SELECT * FROM tasks WHERE id=?').get(req.params.id);
  if (!task) return res.status(404).json({ error: 'Not found' });
  if (task.status !== 'returned') return res.status(400).json({ error: 'Task is not in returned state' });
  if (!canPerformTaskWorkAction(req.user, task)) return res.status(403).json({ error: 'Only the assigned worker or an admin can resume this task' });

  const now = new Date().toISOString();
  const actingWorkerId = getActingWorkerId(req.user, task);
  db.prepare('UPDATE tasks SET status=?, assigned_to=?, updated_at=? WHERE id=?').run('in_progress', actingWorkerId, now, task.id);
  db.prepare('INSERT INTO task_history (task_id, changed_by, old_status, new_status, note, changed_at) VALUES (?,?,?,?,?,?)')
    .run(
      task.id,
      req.user.id,
      'returned',
      'in_progress',
      req.user.role === 'admin'
        ? (Number(task.assigned_to) === Number(req.user.id) ? 'Admin resumed work after feedback' : 'Admin took over task and resumed work after feedback')
        : `${getWorkerRoleLabel(req.user.role)} resumed work after feedback`,
      now,
    );

  req.io.emit('task_updated', { taskId: task.id, status: 'in_progress' });
  res.json({ ok: true });
});

// PATCH /api/tasks/:id/submit — assigned worker submits for review
router.patch('/:id/submit', (req, res) => {
  const db = getDb();
  const task = db.prepare('SELECT * FROM tasks WHERE id=?').get(req.params.id);
  if (!task) return res.status(404).json({ error: 'Not found' });
  const adminCanSubmitDirectly = req.user.role === 'admin' && ['assigned', 'in_progress', 'returned'].includes(task.status);
  if (!adminCanSubmitDirectly && task.status !== 'in_progress') {
    return res.status(400).json({ error: 'Task is not in progress' });
  }
  if (!canPerformTaskWorkAction(req.user, task)) return res.status(403).json({ error: 'Only the assigned worker or an admin can submit this task' });

  const now = new Date().toISOString();
  const actingWorkerId = getActingWorkerId(req.user, task);
  db.prepare('UPDATE tasks SET status=?, assigned_to=?, updated_at=? WHERE id=?').run('in_review', actingWorkerId, now, task.id);
  db.prepare('INSERT INTO task_history (task_id, changed_by, old_status, new_status, note, changed_at) VALUES (?,?,?,?,?,?)')
    .run(
      task.id,
      req.user.id,
      task.status,
      'in_review',
      req.user.role === 'admin'
        ? (Number(task.assigned_to) === Number(req.user.id) ? 'Submitted for review by admin' : 'Admin took over task and submitted it for review')
        : 'Submitted for review',
      now,
    );

  db.prepare(`INSERT INTO task_work_records (task_id, user_id, work_type, document_count, done_at)
    VALUES (?,?,?,?,?) ON CONFLICT(task_id,user_id,work_type) DO UPDATE SET document_count=excluded.document_count, done_at=excluded.done_at`)
    .run(task.id, actingWorkerId, 'translation', task.document_count, now);

  req.io.emit('task_submitted', { taskId: task.id });
  res.json({ ok: true });
});

// PATCH /api/tasks/:id/claim — senior claims task from queue
router.patch('/:id/claim', (req, res) => {
  if (!canUseReceptionTaskActions(req.user)) return res.status(403).json({ error: 'Forbidden' });
  const db = getDb();
  const task = db.prepare('SELECT * FROM tasks WHERE id=?').get(req.params.id);
  if (!task) return res.status(404).json({ error: 'Not found' });
  if (task.status !== 'in_review') return res.status(400).json({ error: 'Task not in review queue' });
  if (task.validated_by && task.validated_by !== req.user.id) {
    return res.status(400).json({ error: 'Task already claimed by another senior' });
  }

  const now = new Date().toISOString();
  db.prepare('UPDATE tasks SET status=?, validated_by=?, updated_at=? WHERE id=?')
    .run('validating', req.user.id, now, task.id);
  db.prepare('INSERT INTO task_history (task_id, changed_by, old_status, new_status, note, changed_at) VALUES (?,?,?,?,?,?)')
    .run(task.id, req.user.id, 'in_review', 'validating', `Claimed by senior ${req.user.id}`, now);

  req.io.emit('task_claimed', { taskId: task.id, seniorId: req.user.id });
  res.json({ ok: true });
});

// PATCH /api/tasks/:id/approve — senior or admin approves
router.patch('/:id/approve', (req, res) => {
  const db = getDb();
  const task = db.prepare('SELECT * FROM tasks WHERE id=?').get(req.params.id);
  if (!task) return res.status(404).json({ error: 'Not found' });
  if (task.status !== 'validating') return res.status(400).json({ error: 'Task is not being reviewed' });
  if (req.user.role !== 'admin' && Number(task.validated_by) !== Number(req.user.id)) {
    return res.status(403).json({ error: 'Only the assigned reviewer or an admin can approve this task' });
  }

  const now = new Date().toISOString();
  db.prepare('UPDATE tasks SET status=?, validated_by=?, updated_at=? WHERE id=?')
    .run('validated', req.user.id, now, task.id);
  db.prepare('INSERT INTO task_history (task_id, changed_by, old_status, new_status, note, changed_at) VALUES (?,?,?,?,?,?)')
    .run(
      task.id,
      req.user.id,
      task.status,
      'validated',
      req.user.role === 'admin' ? 'Approved by admin' : 'Approved by senior translator',
      now,
    );

  db.prepare(`INSERT INTO task_work_records (task_id, user_id, work_type, document_count, done_at)
    VALUES (?,?,?,?,?) ON CONFLICT(task_id,user_id,work_type) DO UPDATE SET document_count=excluded.document_count, done_at=excluded.done_at`)
    .run(task.id, req.user.id, 'review', task.document_count, now);

  req.io.emit('task_validated', { taskId: task.id });
  res.json({ ok: true });
});

// PATCH /api/tasks/:id/complete — admin/reception marks final completion after full payment
router.patch('/:id/complete', requireFinance, async (req, res) => {
  if (!canUseReceptionTaskActions(req.user)) {
    return res.status(403).json({ error: 'Admin, reception, or senior only' });
  }

  try {
    const db = getDb();
    ensureTaskSchemaUpToDate(db);
    const task = db.prepare(taskSelectSql(' AND t.id=?')).get(req.params.id);
    if (!task) return res.status(404).json({ error: 'Not found' });
    if (task.status !== 'validated') return res.status(400).json({ error: 'Task must be validated first' });

    const recipientType = String(req.body?.recipient_type || '').trim();
    const recipientName = String(req.body?.recipient_name || '').trim();
    const deliveryCompanyId = req.body?.delivery_company_id ? Number(req.body.delivery_company_id) : null;
    const deliveryCompany = recipientType === 'delivery_company' && deliveryCompanyId
      ? db.prepare('SELECT * FROM delivery_companies WHERE id=?').get(deliveryCompanyId)
      : null;

    if (!['client', 'delivery_company', 'email'].includes(recipientType)) {
      return res.status(400).json({ error: 'Recipient type is required' });
    }
    if (recipientType === 'client' && !recipientName) {
      return res.status(400).json({ error: 'Collector name is required' });
    }
    if (recipientType === 'delivery_company' && !deliveryCompany) {
      return res.status(400).json({ error: 'Delivery company is required' });
    }

    const now = new Date().toISOString();
    if ((task.remaining_amount || 0) > 0) {
      db.prepare('INSERT INTO payments (task_id, amount, payment_type, note, confirmed_by, confirmed_at) VALUES (?,?,?,?,?,?)')
        .run(task.id, task.remaining_amount, 'other', 'Automatic final payment on completion', req.user.id, now);

      db.prepare('INSERT INTO task_history (task_id, changed_by, old_status, new_status, note, changed_at) VALUES (?,?,?,?,?,?)')
        .run(task.id, req.user.id, task.status, task.status, `Remaining payment recorded automatically: ${task.remaining_amount}`, now);
    }

    db.prepare(`
      UPDATE tasks
      SET status=?, updated_at=?, completed_at=?, completion_recipient_type=?,
          completion_recipient_name=?, completion_delivery_company_id=?
      WHERE id=?
    `).run(
      'completed',
      now,
      now,
      recipientType,
      recipientType === 'client' ? recipientName : null,
      recipientType === 'delivery_company' ? deliveryCompanyId : null,
      task.id,
    );
    db.prepare('INSERT INTO task_history (task_id, changed_by, old_status, new_status, note, changed_at) VALUES (?,?,?,?,?,?)')
      .run(
        task.id,
        req.user.id,
        'validated',
        'completed',
        recipientType === 'client'
          ? 'Task completed and collected by ' + recipientName
          : recipientType === 'delivery_company'
            ? 'Task completed and handed to ' + deliveryCompany.name
            : 'Task completed and sent by email',
        now,
      );

    req.io.emit('task_updated', { taskId: task.id, status: 'completed' });
    res.json({ ok: true });
  } catch (error) {
    console.error('[tasks] complete failed:', error);
    res.status(500).json({ error: error.message });
  }
});

// PATCH /api/tasks/:id/return — senior or admin returns with feedback
router.patch('/:id/return', (req, res) => {
  const { feedback } = req.body;
  if (!feedback) return res.status(400).json({ error: 'Feedback message required' });

  const db = getDb();
  const task = db.prepare('SELECT * FROM tasks WHERE id=?').get(req.params.id);
  if (!task) return res.status(404).json({ error: 'Not found' });
  if (task.status !== 'validating') return res.status(400).json({ error: 'Task is not being reviewed' });
  if (req.user.role !== 'admin' && Number(task.validated_by) !== Number(req.user.id)) {
    return res.status(403).json({ error: 'Only the assigned reviewer or an admin can return this task' });
  }

  const now = new Date().toISOString();
  db.prepare('UPDATE tasks SET status=?, validated_by=NULL, updated_at=? WHERE id=?')
    .run('returned', now, task.id);
  db.prepare('INSERT INTO task_history (task_id, changed_by, old_status, new_status, note, changed_at) VALUES (?,?,?,?,?,?)')
    .run(task.id, req.user.id, task.status, 'returned', `Returned: ${feedback}`, now);
  db.prepare('INSERT INTO feedback (task_id, from_user_id, message, created_at) VALUES (?,?,?,?)')
    .run(task.id, req.user.id, feedback, now);
  db.prepare('INSERT INTO alerts (task_id, alert_type, resolved, created_at) VALUES (?,?,0,?)')
    .run(task.id, 'feedback', now);

  req.io.emit('task_returned', { taskId: task.id, feedback, assignedTo: task.assigned_to });
  res.json({ ok: true });
});

// POST /api/tasks/:id/upload-translation — translator uploads/saves translated file
router.post('/:id/upload-translation', upload.single('file'), (req, res) => {
  const db = getDb();
  const task = db.prepare('SELECT * FROM tasks WHERE id=?').get(req.params.id);
  if (!task || !req.file) {
    console.warn('[tasks:upload-translation] missing-task-or-file', {
      taskId: req.params.id,
      hasTask: Boolean(task),
      hasFile: Boolean(req.file),
      originalName: req.file?.originalname || '',
    });
    return res.status(400).json({ error: 'Missing task or file' });
  }

  const now = new Date().toISOString();
  const ext = path.extname(req.file.originalname) || '.docx';
  const translationFile = getClientTranslationFileDefaults(task, ext);
  fs.mkdirSync(translationFile.clientDir, { recursive: true });

  const safeName = translationFile.fileName;
  const destPath = translationFile.absPath;
  replaceFileIfExists(destPath);
  fs.renameSync(req.file.path, destPath);

  const filePath = translationFile.filePath;
  console.info('[tasks:upload-translation] saving', {
    taskId: task.id,
    incomingName: req.file.originalname,
    safeName,
    filePath,
    destination: destPath,
  });

  // update or insert translated file record
  const existing = db.prepare("SELECT * FROM task_files WHERE task_id=? AND file_type='translated'").get(task.id);
  if (existing) {
    if (existing.file_path && existing.file_path !== filePath) {
      const existingAbsPath = getDataAbsolutePath(existing.file_path);
      if (existingAbsPath !== destPath && fs.existsSync(existingAbsPath)) {
        try { fs.unlinkSync(existingAbsPath); } catch (_) {}
      }
    }
    db.prepare('UPDATE task_files SET file_name=?, file_path=?, uploaded_at=? WHERE id=?')
      .run(safeName, filePath, now, existing.id);
  } else {
    db.prepare('INSERT INTO task_files (task_id, file_type, file_name, file_path, uploaded_by, uploaded_at) VALUES (?,?,?,?,?,?)')
      .run(task.id, 'translated', safeName, filePath, req.user.id, now);
  }

  console.info('[tasks:upload-translation] saved', {
    taskId: task.id,
    filePath,
  });
  req.io.emit('task_updated', { taskId: task.id, status: task.status });
  res.json({
    ok: true,
    path: filePath,
    fileName: safeName,
    uploadedAt: now,
    fileHash: computeFileHash(destPath),
  });
});

// POST /api/tasks/:id/prepare-translation
// Reuses the client's shared translation file, or creates it from the first original.
router.post('/:id/prepare-translation', async (req, res) => {
  const db = getDb();
  const task = db.prepare('SELECT * FROM tasks WHERE id=?').get(req.params.id);
  if (!task) return res.status(404).json({ error: 'Not found' });

  // If a Word translated file already exists, just return it. Older builds may
  // have created translated.pdf/txt/etc.; replace those with a Word work file.
  let currentTranslatedFile = db.prepare("SELECT * FROM task_files WHERE task_id=? AND file_type='translated'").get(task.id);

  try {
    const originalFiles = db.prepare(`
      SELECT *
      FROM task_files
      WHERE task_id=? AND file_type='original'
      ORDER BY uploaded_at ASC, id ASC
    `).all(task.id);
    if (originalFiles.length === 0) return res.status(404).json({ error: 'No original file' });

    const translationPairs = attachTranslationPairs(db, [task])[0]?.translation_pairs || [];
    const original = originalFiles[0];
    const originalExt = path.extname(original.file_name || '').toLowerCase();
    const canCopyOriginal = originalFiles.length === 1 && translationPairs.length <= 1 && originalExt === '.docx';
    const ext = '.docx';
    const translationFile = getClientTranslationFileDefaults(task, ext);
    const safeName = translationFile.fileName;
    const destPath = translationFile.absPath;
    const filePath = translationFile.filePath;
    const now = new Date().toISOString();
    fs.mkdirSync(translationFile.clientDir, { recursive: true });

    if (currentTranslatedFile && isWordFile(currentTranslatedFile.file_name)) {
      const existingAbsPath = getDataAbsolutePath(currentTranslatedFile.file_path);
      if (!fs.existsSync(existingAbsPath)) {
        db.prepare('DELETE FROM task_files WHERE id=?').run(currentTranslatedFile.id);
        currentTranslatedFile = null;
      } else if (path.extname(currentTranslatedFile.file_name || '').toLowerCase() === '.docx') {
        return res.json(buildTranslationFilePayload({
          absPath: existingAbsPath,
          filePath: currentTranslatedFile.file_path,
          fileName: currentTranslatedFile.file_name,
          uploadedAt: currentTranslatedFile.uploaded_at || now,
        }));
      } else {
        if (!fs.existsSync(destPath)) {
          const existingText = await extractFileText(existingAbsPath, currentTranslatedFile.file_name);
          await writeWordFile(destPath, buildDocParagraphs(existingText));
        }
        db.prepare('UPDATE task_files SET file_name=?, file_path=?, uploaded_at=? WHERE id=?')
          .run(safeName, filePath, now, currentTranslatedFile.id);
        return res.json(buildTranslationFilePayload({
          absPath: destPath,
          filePath,
          fileName: safeName,
          uploadedAt: now,
        }));
      }
    }

    if (!currentTranslatedFile && fs.existsSync(destPath)) {
      db.prepare('INSERT INTO task_files (task_id, file_type, file_name, file_path, uploaded_by, uploaded_at) VALUES (?,?,?,?,?,?)')
        .run(task.id, 'translated', safeName, filePath, req.user.id, now);
      return res.json(buildTranslationFilePayload({
        absPath: destPath,
        filePath,
        fileName: safeName,
        uploadedAt: now,
      }));
    }

    if (!fs.existsSync(destPath)) {
      if (canCopyOriginal) {
        const originalAbsPath = getDataAbsolutePath(original.file_path);
        fs.copyFileSync(originalAbsPath, destPath);
      } else {
        await writeWordFile(destPath);
      }
    }

    if (currentTranslatedFile) {
      if (currentTranslatedFile.file_path && currentTranslatedFile.file_path !== filePath) {
        const existingAbsPath = getDataAbsolutePath(currentTranslatedFile.file_path);
        if (existingAbsPath !== destPath && fs.existsSync(existingAbsPath)) {
          try { fs.unlinkSync(existingAbsPath); } catch (_) {}
        }
      }
      db.prepare('UPDATE task_files SET file_name=?, file_path=?, uploaded_at=? WHERE id=?')
        .run(safeName, filePath, now, currentTranslatedFile.id);
    } else {
      db.prepare('INSERT INTO task_files (task_id, file_type, file_name, file_path, uploaded_by, uploaded_at) VALUES (?,?,?,?,?,?)')
        .run(task.id, 'translated', safeName, filePath, req.user.id, now);
    }

    res.json(buildTranslationFilePayload({
      absPath: destPath,
      filePath,
      fileName: safeName,
      uploadedAt: now,
    }));
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// PATCH /api/tasks/:id/cancel — admin or reception only
// Body: { reason: string }
// If advance was already paid, automatically creates a refund record.
router.patch('/:id/cancel', requireFinance, (req, res) => {
  if (!canUseReceptionTaskActions(req.user)) {
    return res.status(403).json({ error: 'Admin, reception, or senior only' });
  }
  const { reason } = req.body;
  if (!reason || !reason.trim()) {
    return res.status(400).json({ error: 'A cancellation reason is required' });
  }

  const db = getDb();
  const task = db.prepare('SELECT * FROM tasks WHERE id=?').get(req.params.id);
  if (!task) return res.status(404).json({ error: 'Not found' });
  if (['completed', 'cancelled'].includes(task.status)) {
    return res.status(400).json({ error: 'Task already completed or cancelled' });
  }

  const now = new Date().toISOString();

  db.prepare('UPDATE tasks SET status=?, cancel_reason=?, updated_at=? WHERE id=?')
    .run('cancelled', reason.trim(), now, task.id);

  db.prepare('INSERT INTO task_history (task_id, changed_by, old_status, new_status, note, changed_at) VALUES (?,?,?,?,?,?)')
    .run(task.id, req.user.id, task.status, 'cancelled', `Cancelled: ${reason.trim()}`, now);

  // If advance payment was confirmed, create a refund record automatically
  let refundCreated = false;
  if (task.advance_confirmed && task.advance_amount > 0) {
    db.prepare(`
      INSERT INTO refunds (task_id, amount, reason, refunded_by, refunded_at)
      VALUES (?, ?, ?, ?, ?)
    `).run(task.id, task.advance_amount, reason.trim(), req.user.id, now);
    refundCreated = true;
  }

  req.io.emit('task_updated', { taskId: task.id, status: 'cancelled' });
  res.json({ ok: true, refundCreated, refundAmount: refundCreated ? task.advance_amount : 0 });
});

router.delete('/:id', (req, res) => {
  if (req.user.role !== 'admin') {
    return res.status(403).json({ error: 'Admin only' });
  }

  const password = String(req.body?.password || '');
  if (!password) {
    return res.status(400).json({ error: 'Admin password is required' });
  }

  let passwordValid = false;
  try {
    passwordValid = bcrypt.compareSync(password, req.user.password_hash || '');
  } catch (error) {
    console.error('[tasks] delete password check failed:', error);
    return res.status(500).json({ error: 'Could not verify the admin password' });
  }

  if (!passwordValid) {
    return res.status(401).json({ error: 'Admin password is incorrect' });
  }

  const db = getDb();
  const task = db.prepare('SELECT id, client_name, storage_path FROM tasks WHERE id=?').get(req.params.id);
  if (!task) return res.status(404).json({ error: 'Not found' });

  try {
    deleteTaskFilesFromDisk(db, task.id);

    const deleteTaskRecords = db.transaction((taskId) => {
      db.prepare('DELETE FROM alerts WHERE task_id=?').run(taskId);
      db.prepare('DELETE FROM feedback WHERE task_id=?').run(taskId);
      db.prepare('DELETE FROM refunds WHERE task_id=?').run(taskId);
      db.prepare('DELETE FROM payments WHERE task_id=?').run(taskId);
      db.prepare('DELETE FROM task_undo WHERE task_id=?').run(taskId);
      db.prepare('DELETE FROM task_work_records WHERE task_id=?').run(taskId);
      db.prepare('DELETE FROM task_history WHERE task_id=?').run(taskId);
      db.prepare('DELETE FROM task_translation_pairs WHERE task_id=?').run(taskId);
      db.prepare('DELETE FROM task_files WHERE task_id=?').run(taskId);
      db.prepare('DELETE FROM tasks WHERE id=?').run(taskId);
    });

    deleteTaskRecords(task.id);

    if (task.storage_path) {
      pruneEmptyDirectories(getDataAbsolutePath(task.storage_path), getDataAbsolutePath('storage'));
    }

    req.io.emit('task_deleted', { taskId: task.id, clientName: task.client_name });
    res.json({ ok: true });
  } catch (error) {
    console.error('[tasks] delete failed:', error);
    res.status(500).json({ error: error.message });
  }
});

// GET /api/tasks/:id/translation-abspath
// Returns the absolute disk path of the current translated file (for Electron shell.openPath)
router.get('/:id/translation-abspath', (req, res) => {
  const db = getDb();
  const task = db.prepare('SELECT * FROM tasks WHERE id=?').get(req.params.id);
  if (!task) return res.status(404).json({ error: 'Not found' });

  const file = db.prepare("SELECT * FROM task_files WHERE task_id=? AND file_type='translated'").get(task.id);
  if (!file) return res.status(404).json({ error: 'No translation file' });

  const absPath = getDataAbsolutePath(file.file_path);
  res.json({ absPath, filePath: file.file_path, fileName: file.file_name });
});

// GET /api/tasks/:id/new-folder-abspath
// Returns the absolute path to the client workspace for this task (for shell.openPath folder)
router.get('/:id/new-folder-abspath', (req, res) => {
  const db = getDb();
  const task = db.prepare('SELECT * FROM tasks WHERE id=?').get(req.params.id);
  if (!task || !task.storage_path) return res.status(404).json({ error: 'Not found' });

  const absFolderPath = getDataAbsolutePath(task.storage_path);
  fs.mkdirSync(absFolderPath, { recursive: true });
  res.json({ absFolderPath });
});

// GET /api/tasks/:id/original-abspath
// Returns the absolute disk path of the original file (for Electron shell.openPath)
router.get('/:id/original-abspath', (req, res) => {
  const db = getDb();
  const task = db.prepare('SELECT * FROM tasks WHERE id=?').get(req.params.id);
  if (!task) return res.status(404).json({ error: 'Not found' });

  const file = db.prepare("SELECT * FROM task_files WHERE task_id=? AND file_type='original'").get(task.id);
  if (!file) return res.status(404).json({ error: 'No original file' });

  const absPath = getDataAbsolutePath(file.file_path);
  res.json({ absPath, filePath: file.file_path, fileName: file.file_name });
});

console.log('[tasks.js] Routes loaded. POST /:id/prepare-translation is registered.');
module.exports = router;
