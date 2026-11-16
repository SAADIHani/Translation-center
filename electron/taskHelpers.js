const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { normalizePhoneNumber, isValidPhoneNumber } = require('../shared/phone');
const mammoth = require('mammoth');
const { Document, HeadingLevel, Packer, Paragraph, TextRun } = require('docx');
const { STORAGE_DIR, DATA_DIR } = require('./paths');

const LANGUAGE_ALIASES = {
  ar: 'Arabic',
  arabic: 'Arabic',
  fr: 'French',
  french: 'French',
  en: 'English',
  english: 'English',
  it: 'Italian',
  italian: 'Italian',
};

const SUPPORTED_LANGUAGES = ['French', 'Arabic', 'English', 'Italian'];

function sanitizeSegment(value) {
  return String(value || '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '_')
    .replace(/_+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 80) || 'item';
}

function sanitizeFileName(value, fallback = 'document') {
  const baseName = String(value || fallback)
    .replace(/[<>:"/\\|?*\x00-\x1f]/g, '_')
    .trim();
  return baseName || fallback;
}

function capitalizeFirstText(value) {
  if (typeof value !== 'string') return value;
  return value.replace(/^(\s*)(\p{L})/u, (_match, leading, firstChar) => (
    `${leading}${firstChar.toLocaleUpperCase()}`
  ));
}

function splitRelativeStoragePath(value) {
  return String(value || '')
    .replace(/\\/g, '/')
    .split('/')
    .filter(Boolean);
}

function hasUnsafeRelativeStoragePath(value) {
  return splitRelativeStoragePath(value).some((part) => part === '.' || part === '..');
}

function normalizeRelativeStoragePath(value) {
  return splitRelativeStoragePath(value)
    .filter((part) => part !== '.' && part !== '..')
    .join('/');
}

function joinRelativeStoragePath(...segments) {
  return normalizeRelativeStoragePath(segments.join('/'));
}

function taskFilePathKey(relativePath) {
  // Be conservative before unlinking: legacy paths may use different slashes
  // or letter case for the same file on a shared or Windows volume.
  return normalizeRelativeStoragePath(relativePath).normalize('NFC').toLowerCase();
}

function getReferencedTaskFilePaths(db, { excludingTaskId = null } = {}) {
  const files = db.prepare('SELECT file_path FROM task_files WHERE (? IS NULL OR task_id<>?)')
    .all(excludingTaskId, excludingTaskId);
  return new Set(files.map((file) => taskFilePathKey(file.file_path)));
}

function getDataAbsolutePath(relativePath) {
  const normalized = normalizeRelativeStoragePath(relativePath);
  if (!normalized) return DATA_DIR;

  const parts = normalized.split('/');
  if (parts[0] === 'storage') {
    const storageParts = parts.slice(1);
    return storageParts.length > 0 ? path.join(STORAGE_DIR, ...storageParts) : STORAGE_DIR;
  }

  return path.join(DATA_DIR, ...parts);
}

function getTaskTranslationFileName(task, extension = '.docx') {
  const normalizedExt = String(extension || '.docx').startsWith('.')
    ? String(extension || '.docx').toLowerCase()
    : `.${String(extension || 'docx').toLowerCase()}`;
  const baseName = sanitizeFileName(
    task?.client_name || task?.client_full_name || 'translation',
    'translation'
  );
  return `${baseName}${normalizedExt}`;
}

function getClientWorkspaceDefaults(client) {
  const safeClientName = sanitizeSegment(client?.full_name || client?.client_name || 'client');
  const clientDir = path.join(STORAGE_DIR, safeClientName);
  const storagePath = joinRelativeStoragePath('storage', safeClientName);
  return {
    safeClientName,
    clientDir,
    storagePath,
  };
}

function getTaskOriginalsFolderDefaults(taskOrClient, taskId) {
  const workspace = getClientWorkspaceDefaults(taskOrClient);
  const numericTaskId = Number(taskId || taskOrClient?.id || 0);
  const folderName = `task-${String(numericTaskId).padStart(4, '0')}`;
  const filePath = joinRelativeStoragePath(workspace.storagePath, 'originals', folderName);
  const absPath = getDataAbsolutePath(filePath);
  return {
    ...workspace,
    folderName,
    filePath,
    absPath,
  };
}

function getTaskTranslationFileDefaults(task, extension = '.docx', existingFileName) {
  const storedWorkspace = normalizeRelativeStoragePath(task.storage_path);
  const workspacePath = storedWorkspace.startsWith('storage/')
    ? storedWorkspace
    : getClientWorkspaceDefaults(task).storagePath;
  const folderName = `task-${String(task.id).padStart(4, '0')}`;
  const defaultName = getTaskTranslationFileName(task, extension);
  const fileName = sanitizeFileName(existingFileName || defaultName, defaultName);
  const filePath = joinRelativeStoragePath(workspacePath, 'translations', folderName, fileName);
  const absPath = getDataAbsolutePath(filePath);
  return {
    fileName,
    filePath,
    absPath,
  };
}

function normalizeLanguage(value) {
  const normalized = LANGUAGE_ALIASES[String(value || '').trim().toLowerCase()];
  return normalized || null;
}

function isValidAlgerianPhoneNumber(value) {
  const phone = normalizePhoneNumber(value);
  return /^(0)(5|6|7)\d{8}$/.test(phone);
}

function isValidEmail(value) {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(value || '').trim());
}

function normalizeBooleanFlag(value) {
  if (typeof value === 'boolean') return value;
  if (typeof value === 'number') return value !== 0;
  const normalized = String(value || '').trim().toLowerCase();
  return ['1', 'true', 'yes', 'on'].includes(normalized);
}

function formatLanguagePair(pair) {
  if (!pair?.source_language || !pair?.target_language) return '';
  return `${pair.source_language} → ${pair.target_language}`;
}

function summarizeTranslationPairs(pairs = []) {
  const filtered = pairs
    .map((pair) => formatLanguagePair(pair))
    .filter(Boolean);
  return filtered.join(' | ');
}

function parseTranslationPairs(rawValue) {
  let value = rawValue;
  if (typeof rawValue === 'string') {
    value = JSON.parse(rawValue);
  }
  if (!Array.isArray(value) || value.length === 0) {
    throw new Error('At least one translation pair is required');
  }

  const pairs = value.map((pair, index) => {
    const source = normalizeLanguage(pair?.source_language || pair?.source || pair?.from);
    const target = normalizeLanguage(pair?.target_language || pair?.target || pair?.to);
    if (!source || !target) {
      throw new Error(`Translation pair ${index + 1} uses an unsupported language`);
    }
    if (source === target) {
      throw new Error(`Translation pair ${index + 1} must use different languages`);
    }
    return {
      source_language: source,
      target_language: target,
      sort_order: index,
    };
  });

  return pairs;
}

function validateClientPayload({ full_name, phone, phone2, email }) {
  if (!String(full_name || '').trim()) {
    throw new Error('Client full name is required');
  }
  for (const number of [phone, phone2]) {
    if (String(number || '').trim() && !isValidPhoneNumber(number)) {
      throw new Error('Use an Algerian mobile number or an international number with country code');
    }
  }
  if (String(email || '').trim() && !isValidEmail(email)) {
    throw new Error('Invalid client email');
  }
}

function upsertClient(db, payload) {
  const fullName = capitalizeFirstText(String(payload.full_name || '').trim());
  const phone = normalizePhoneNumber(payload.phone) || null;
  const phone2 = normalizePhoneNumber(payload.phone2) || null;
  const email = String(payload.email || '').trim().toLowerCase() || null;
  const hasEmailValue = Boolean(email);
  const hasBlacklistFlag = Object.prototype.hasOwnProperty.call(payload || {}, 'is_blacklisted');
  const hasBlacklistNote = Object.prototype.hasOwnProperty.call(payload || {}, 'blacklist_note');
  const requestedBlacklistFlag = hasBlacklistFlag ? normalizeBooleanFlag(payload.is_blacklisted) : null;
  const requestedBlacklistNote = capitalizeFirstText(String(payload.blacklist_note || '').trim()) || null;
  validateClientPayload({ full_name: fullName, phone, phone2, email });

  const now = new Date().toISOString();
  let client = null;

  if (payload.id) {
    client = db.prepare('SELECT * FROM clients WHERE id=?').get(payload.id);
  }

  if (!client && phone) {
    client = db.prepare('SELECT * FROM clients WHERE phone=?').get(phone);
  }
  if (!client && email) {
    client = db.prepare('SELECT * FROM clients WHERE lower(email)=lower(?)').get(email);
  }
  if (!client) {
    client = db.prepare('SELECT * FROM clients WHERE lower(full_name)=lower(?)').get(fullName);
  }

  if (client) {
    const nextEmail = hasEmailValue ? email : (client.email || null);
    const nextIsBlacklisted = hasBlacklistFlag
      ? (requestedBlacklistFlag ? 1 : 0)
      : Number(client.is_blacklisted || 0);
    const nextBlacklistNote = nextIsBlacklisted
      ? (hasBlacklistNote ? requestedBlacklistNote : (client.blacklist_note || null))
      : null;
    db.prepare(`
      UPDATE clients
      SET full_name=?, phone=?, phone2=?, email=?, is_blacklisted=?, blacklist_note=?, updated_at=?
      WHERE id=?
    `).run(fullName, phone, Object.hasOwn(payload, 'phone2') ? phone2 : client.phone2 || null, nextEmail, nextIsBlacklisted, nextBlacklistNote, now, client.id);
    return db.prepare('SELECT * FROM clients WHERE id=?').get(client.id);
  }

  const nextIsBlacklisted = hasBlacklistFlag && requestedBlacklistFlag ? 1 : 0;
  const nextBlacklistNote = nextIsBlacklisted ? requestedBlacklistNote : null;
  const result = db.prepare(`
    INSERT INTO clients (full_name, phone, phone2, email, is_blacklisted, blacklist_note, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `).run(fullName, phone, phone2, email, nextIsBlacklisted, nextBlacklistNote, now, now);
  return db.prepare('SELECT * FROM clients WHERE id=?').get(result.lastInsertRowid);
}

function attachTranslationPairs(db, tasks) {
  if (!Array.isArray(tasks) || tasks.length === 0) return tasks;

  const ids = tasks.map((task) => task.id);
  const placeholders = ids.map(() => '?').join(',');
  const rows = db.prepare(`
    SELECT task_id, source_language, target_language, sort_order
    FROM task_translation_pairs
    WHERE task_id IN (${placeholders})
    ORDER BY task_id, sort_order, id
  `).all(...ids);

  const pairMap = new Map();
  rows.forEach((row) => {
    if (!pairMap.has(row.task_id)) pairMap.set(row.task_id, []);
    pairMap.get(row.task_id).push({
      source_language: row.source_language,
      target_language: row.target_language,
      sort_order: row.sort_order,
    });
  });

  return tasks.map((task) => {
    const translationPairs = pairMap.get(task.id) || (
      task.source_language && task.target_language
        ? [{ source_language: task.source_language, target_language: task.target_language, sort_order: 0 }]
        : []
    );
    return {
      ...task,
      translation_pairs: translationPairs,
      language_pairs_summary: summarizeTranslationPairs(translationPairs),
    };
  });
}

function replaceTaskTranslationPairs(db, taskId, translationPairs) {
  db.prepare('DELETE FROM task_translation_pairs WHERE task_id=?').run(taskId);
  const insertPair = db.prepare(`
    INSERT INTO task_translation_pairs (task_id, source_language, target_language, sort_order)
    VALUES (?, ?, ?, ?)
  `);
  translationPairs.forEach((pair, index) => {
    insertPair.run(taskId, pair.source_language, pair.target_language, pair.sort_order ?? index);
  });
}

async function extractFileText(absPath, fileName) {
  const ext = path.extname(fileName || absPath).toLowerCase();

  if (ext === '.docx') {
    const result = await mammoth.extractRawText({ path: absPath });
    return result.value || '';
  }

  if (ext === '.txt') {
    return fs.readFileSync(absPath, 'utf8');
  }

  if (ext === '.html' || ext === '.htm' || ext === '.doc') {
    const text = fs.readFileSync(absPath, 'utf8');
    if (ext !== '.doc' || /<html|<body|<p[\s>]/i.test(text)) {
      return text
        .replace(/<style[\s\S]*?<\/style>/gi, ' ')
        .replace(/<script[\s\S]*?<\/script>/gi, ' ')
        .replace(/<[^>]+>/g, ' ')
        .replace(/&nbsp;/gi, ' ')
        .replace(/&amp;/gi, '&')
        .replace(/&lt;/gi, '<')
        .replace(/&gt;/gi, '>')
        .replace(/&quot;/gi, '"')
        .replace(/&#39;/g, "'")
        .replace(/\s+/g, ' ')
        .trim();
    }
  }

  return `[Attachment preserved in task files: ${fileName}]`;
}

function buildDocParagraphs(text) {
  const chunks = String(text || '')
    .split(/\n\s*\n/)
    .map((chunk) => chunk.replace(/\s+/g, ' ').trim())
    .filter(Boolean);

  if (chunks.length === 0) {
    return [
      new Paragraph({
        children: [new TextRun({ text: 'No extractable text was available for this translation.', italics: true })],
      }),
    ];
  }

  return chunks.map((chunk) => new Paragraph({ text: chunk }));
}

function escapeHtmlText(value) {
  return String(value || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function collectDocxText(node, parts = []) {
  if (!node || typeof node !== 'object') return parts;
  if (node.rootKey === 'w:t' && Array.isArray(node.root)) {
    node.root.forEach((child) => {
      if (typeof child === 'string') parts.push(child);
    });
    return parts;
  }
  if (Array.isArray(node.root)) {
    node.root.forEach((child) => collectDocxText(child, parts));
  }
  return parts;
}

function writeLegacyWordFile(absPath, children = []) {
  const paragraphNodes = Array.isArray(children) && children.length > 0 ? children : [new Paragraph('')];
  const body = paragraphNodes.map((paragraph) => {
    const paragraphText = collectDocxText(paragraph).join('');
    return '<p>' + (paragraphText ? escapeHtmlText(paragraphText) : '&nbsp;') + '</p>';
  }).join('\n');
  const html = [
    '<!DOCTYPE html>',
    '<html xmlns:o="urn:schemas-microsoft-com:office:office" xmlns:w="urn:schemas-microsoft-com:office:word">',
    '<head>',
    '<meta charset="utf-8">',
    '<meta name="ProgId" content="Word.Document">',
    '<meta name="Generator" content="Tradexa">',
    '<style>body{font-family:Arial,sans-serif;font-size:12pt;line-height:1.45} p{margin:0 0 10pt}</style>',
    '</head>',
    '<body>' + body + '</body>',
    '</html>',
  ].join('\n');
  fs.writeFileSync(absPath, html, 'utf8');
}

async function writeWordFile(absPath, children = [new Paragraph('')]) {
  fs.mkdirSync(path.dirname(absPath), { recursive: true });
  if (path.extname(absPath).toLowerCase() === '.doc') {
    writeLegacyWordFile(absPath, children);
    return;
  }

  const doc = new Document({
    sections: [{
      children: Array.isArray(children) && children.length > 0 ? children : [new Paragraph('')],
    }],
  });
  const buffer = await Packer.toBuffer(doc);
  fs.writeFileSync(absPath, buffer);
}

function computeFileHash(absPath) {
  const hash = crypto.createHash('sha256');
  hash.update(fs.readFileSync(absPath));
  return hash.digest('hex');
}

function getClientMasterDocumentDefaults(client) {
  const workspace = getClientWorkspaceDefaults(client);
  const fileName = `${sanitizeFileName(client.full_name, 'client-history')} - history.doc`;
  const filePath = joinRelativeStoragePath(workspace.storagePath, fileName);
  const absPath = getDataAbsolutePath(filePath);
  return { clientDir: workspace.clientDir, fileName, filePath, absPath };
}

async function ensureClientMasterDocument(db, clientId) {
  const client = db.prepare('SELECT * FROM clients WHERE id=?').get(clientId);
  if (!client) return null;

  const existingPath = client.master_document_path ? normalizeRelativeStoragePath(client.master_document_path) : '';
  const defaultTarget = getClientMasterDocumentDefaults(client);
  const filePath = existingPath || defaultTarget.filePath;
  const absPath = getDataAbsolutePath(filePath);

  if (!fs.existsSync(absPath)) {
    await writeWordFile(absPath);
  }

  if (client.master_document_path !== filePath) {
    db.prepare('UPDATE clients SET master_document_path=?, updated_at=? WHERE id=?')
      .run(filePath, new Date().toISOString(), clientId);
  }

  return {
    absPath,
    fileName: path.basename(filePath),
    filePath,
  };
}

async function rebuildClientMasterDocument(db, clientId) {
  const client = db.prepare('SELECT * FROM clients WHERE id=?').get(clientId);
  if (!client) return null;

  const tasks = attachTranslationPairs(db, db.prepare(`
    SELECT t.*
    FROM tasks t
    WHERE t.client_id=? AND t.status='completed'
    ORDER BY COALESCE(t.completed_at, t.updated_at, t.created_at) ASC, t.id ASC
  `).all(clientId));

  const target = getClientMasterDocumentDefaults(client);
  fs.mkdirSync(target.clientDir, { recursive: true });
  const fileName = target.fileName;
  const absPath = target.absPath;
  const relPath = target.filePath;

  const children = [
    new Paragraph({
      text: client.full_name,
      heading: HeadingLevel.TITLE,
    }),
    new Paragraph({
      text: `Translation history generated on ${new Date().toLocaleString()}`,
    }),
  ];

  for (let index = 0; index < tasks.length; index += 1) {
    const task = tasks[index];
    const translatedFile = db.prepare(`
      SELECT *
      FROM task_files
      WHERE task_id=? AND file_type='translated'
      ORDER BY uploaded_at DESC, id DESC
      LIMIT 1
    `).get(task.id);

    let extractedText = '';
    if (translatedFile?.file_path) {
      const filePath = getDataAbsolutePath(translatedFile.file_path);
      if (fs.existsSync(filePath)) {
        extractedText = await extractFileText(filePath, translatedFile.file_name);
      }
    }

    children.push(
      new Paragraph({
        text: `Task #${String(task.id).padStart(4, '0')}`,
        heading: HeadingLevel.HEADING_1,
        pageBreakBefore: index > 0,
      }),
    );
    children.push(new Paragraph({ text: `Languages: ${task.language_pairs_summary || formatLanguagePair(task)}` }));
    children.push(new Paragraph({ text: `Completed: ${task.completed_at ? new Date(task.completed_at).toLocaleString() : new Date(task.updated_at || task.created_at).toLocaleString()}` }));
    if ((task.completed_at || task.status === 'completed') && task.completion_recipient_type === 'client' && task.completion_recipient_name) {
      children.push(new Paragraph({ text: `Collected by: ${task.completion_recipient_name}` }));
    } else if ((task.completed_at || task.status === 'completed') && task.delivery_company_name) {
      children.push(new Paragraph({ text: `Delivered by company: ${task.delivery_company_name}` }));
    }
    if (translatedFile?.file_name) {
      children.push(new Paragraph({ text: `Source file: ${translatedFile.file_name}` }));
    }
    children.push(...buildDocParagraphs(extractedText));
  }

  const doc = new Document({
    sections: [{
      children: tasks.length > 0 ? children : [
        ...children,
        new Paragraph({
          children: [new TextRun({ text: 'No completed translations are available for this client yet.', italics: true })],
        }),
      ],
    }],
  });
  const buffer = await Packer.toBuffer(doc);
  fs.writeFileSync(absPath, buffer);
  db.prepare('UPDATE clients SET master_document_path=?, updated_at=? WHERE id=?')
    .run(relPath, new Date().toISOString(), clientId);

  return {
    absPath,
    fileName,
    filePath: relPath,
  };
}

module.exports = {
  SUPPORTED_LANGUAGES,
  sanitizeFileName,
  hasUnsafeRelativeStoragePath,
  normalizeRelativeStoragePath,
  joinRelativeStoragePath,
  getDataAbsolutePath,
  getTaskTranslationFileName,
  getClientWorkspaceDefaults,
  getTaskOriginalsFolderDefaults,
  getTaskTranslationFileDefaults,
  getReferencedTaskFilePaths,
  taskFilePathKey,
  sanitizeSegment,
  normalizeLanguage,
  normalizePhoneNumber,
  isValidAlgerianPhoneNumber,
  isValidEmail,
  formatLanguagePair,
  summarizeTranslationPairs,
  parseTranslationPairs,
  validateClientPayload,
  upsertClient,
  attachTranslationPairs,
  replaceTaskTranslationPairs,
  extractFileText,
  buildDocParagraphs,
  writeWordFile,
  computeFileHash,
  capitalizeFirstText,
  ensureClientMasterDocument,
  rebuildClientMasterDocument,
};
