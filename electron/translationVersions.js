const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { STORAGE_DIR } = require('./paths');

const VERSION_ID = /^[a-f0-9]{64}$/;

function sha256(value) {
  return crypto.createHash('sha256').update(value).digest('hex');
}

function versionsDirectory(task) {
  // Use immutable task data so a rename does not move its history, and
  // restoring an older DB cannot expose a later job that reused the ID.
  const taskKey = sha256(JSON.stringify([task.id, task.created_at]));
  return path.join(STORAGE_DIR, '.translation-versions', taskKey);
}

function archiveTranslationVersion(task, { absPath, fileName, uploadedAt, fileHash }) {
  const savedAt = new Date(Date.parse(uploadedAt) || fs.statSync(absPath).mtimeMs).toISOString();
  const id = sha256(JSON.stringify([savedAt, fileName, fileHash]));
  const directory = versionsDirectory(task);
  const destination = path.join(directory, id);
  // If the previous save attempt archived the file but could not replace the
  // current copy, reuse the committed snapshot when that save is retried.
  if (fs.existsSync(destination)) {
    const existing = readVersion(directory, id);
    if (!existing || sha256(fs.readFileSync(existing.absPath)) !== fileHash) {
      throw new Error('A previous version exists but could not be verified');
    }
    return;
  }

  fs.mkdirSync(directory, { recursive: true });
  const staged = fs.mkdtempSync(path.join(directory, '.stage-'));
  try {
    const documentPath = path.join(staged, 'document');
    fs.copyFileSync(absPath, documentPath, fs.constants.COPYFILE_EXCL);
    if (sha256(fs.readFileSync(documentPath)) !== fileHash) {
      throw new Error('The previous translation changed while archiving it');
    }
    fs.writeFileSync(path.join(staged, 'version.json'), JSON.stringify({ id, savedAt, fileName }), { flag: 'wx' });
    fs.renameSync(staged, destination);
  } finally {
    try { fs.rmSync(staged, { recursive: true, force: true }); } catch {}
  }
}

function readVersion(directory, id) {
  if (!VERSION_ID.test(id)) return null;
  const versionDirectory = path.join(directory, id);
  try {
    const { savedAt, fileName } = JSON.parse(fs.readFileSync(path.join(versionDirectory, 'version.json'), 'utf8'));
    if (typeof savedAt !== 'string' || typeof fileName !== 'string') {
      throw new Error('Invalid translation version metadata');
    }
    const absPath = path.join(versionDirectory, 'document');
    if (!fs.statSync(absPath).isFile()) return null;
    return { id, savedAt, fileName, absPath };
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw error;
  }
}

function listTranslationVersions(task) {
  const directory = versionsDirectory(task);
  let entries;
  try {
    entries = fs.readdirSync(directory, { withFileTypes: true });
  } catch (error) {
    if (error.code === 'ENOENT') return [];
    throw error;
  }
  return entries
    .filter((entry) => entry.isDirectory() && VERSION_ID.test(entry.name))
    .map((entry) => readVersion(directory, entry.name))
    .filter(Boolean)
    .sort((a, b) => b.savedAt.localeCompare(a.savedAt) || b.id.localeCompare(a.id))
    .map(({ id, savedAt, fileName }) => ({ id, savedAt, fileName }));
}

function getTranslationVersion(task, versionId) {
  return readVersion(versionsDirectory(task), versionId);
}

function deleteTranslationVersions(task) {
  fs.rmSync(versionsDirectory(task), { recursive: true, force: true });
}

module.exports = { archiveTranslationVersion, listTranslationVersions, getTranslationVersion, deleteTranslationVersions };
