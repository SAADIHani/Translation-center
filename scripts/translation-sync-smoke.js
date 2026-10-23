const assert = require('node:assert/strict');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

// Exercise the renderer's real sync code against the isolated workflow server.
// Only Electron's local-file bridge is simulated; uploads and role reads use HTTP.
module.exports = async function testTranslationSync({ call, createTask, users, events }) {
  const { getDataAbsolutePath } = require('../electron/taskHelpers');
  const { id } = await createTask({ client_name: 'Sync Regression', client_phone: '', client_phone2: '' });
  await call('reception', 'PATCH', `/tasks/${id}/confirm-payment`, { amount: 100 });
  await call('reception', 'PATCH', `/tasks/${id}/assign`, { user_id: users.translator.id });
  await call('translator', 'PATCH', `/tasks/${id}/start`, {});
  const prepared = await call('translator', 'POST', `/tasks/${id}/prepare-translation`, {});
  const hash = bytes => crypto.createHash('sha256').update(bytes).digest('hex');
  let bytes = fs.readFileSync(getDataAbsolutePath(prepared.filePath));
  let meta = { serverHash: prepared.fileHash, syncedHash: prepared.fileHash };
  let exists = true;
  let uploadError;
  let uploadGate;
  let uploads = 0;
  let submissions = 0;
  const originalWindow = global.window;
  const originalBridge = global.__translationSyncTest;
  const localPath = '/simulated-client/translation.docx';
  global.window = { electronAPI: {
    getClientFile: async () => ({ ok: true, exists, absPath: localPath, hash: hash(bytes), meta: { ...meta } }),
    readClientFile: async () => ({ ok: true, bytes, hash: hash(bytes), fileName: prepared.fileName }),
    updateClientFileMeta: async ({ meta: next }) => { meta = next; return { ok: true, meta }; },
    saveClientFile: async ({ bytes: next }) => { bytes = Buffer.from(next); return { ok: true, absPath: localPath, hash: hash(bytes) }; },
  } };
  global.__translationSyncTest = {
    api: {
      getTask: taskId => call('translator', 'GET', `/tasks/${taskId}`),
      uploadTranslation: async (taskId, form) => {
        uploads++;
        if (uploadGate) await uploadGate;
        if (uploadError) throw uploadError;
        return call('translator', 'POST', `/tasks/${taskId}/upload-translation`, form);
      },
      submitTask: taskId => { submissions++; return call('translator', 'PATCH', `/tasks/${taskId}/submit`, {}); },
    },
    apiFetch: async filePath => new Response(fs.readFileSync(getDataAbsolutePath(filePath.replace(/^\/files\//, '')))),
  };
  try {
    const source = fs.readFileSync(path.join(__dirname, '../src/utils/translationWorkspace.js'), 'utf8')
      .replace("import { api, apiFetch } from '../api';", 'const { api, apiFetch } = globalThis.__translationSyncTest;')
      .replace("import { debugLog, serializeError } from './debugLog';", 'const debugLog = () => {}; const serializeError = error => error.message;');
    const workspace = await import(`data:text/javascript;base64,${Buffer.from(source).toString('base64')}`);

    // No watcher is installed: a saved Word file still reaches the senior before submission.
    bytes = Buffer.from('Junior saved revision');
    let releaseUpload;
    uploadGate = new Promise(resolve => { releaseUpload = resolve; });
    let startedUpload;
    const uploadStarted = new Promise(resolve => { startedUpload = resolve; });
    const originalUpload = global.__translationSyncTest.api.uploadTranslation;
    global.__translationSyncTest.api.uploadTranslation = (...args) => { startedUpload(); return originalUpload(...args); };
    const eventStart = events.length;
    const submitting = workspace.submitTaskForReview(id);
    await uploadStarted;
    assert.equal(submissions, 0, 'review status must wait for the document upload');
    assert.equal((await call('senior', 'GET', `/tasks/${id}`)).status, 'in_progress');
    releaseUpload();
    await submitting;
    uploadGate = null;
    assert.ok(events.slice(eventStart).some(([event, payload]) => event === 'task_updated' && payload.taskId === id && payload.status === 'in_progress'),
      'saving a translation must notify connected workstations');
    for (const role of ['senior', 'admin']) {
      const detail = await call(role, 'GET', `/tasks/${id}`);
      assert.equal(detail.status, 'in_review');
      const file = detail.files.find(entry => entry.file_type === 'translated');
      assert.equal(file.file_hash, hash(bytes));
      assert.equal(fs.readFileSync(getDataAbsolutePath(file.file_path), 'utf8'), 'Junior saved revision');
    }
    let detail = await call('translator', 'GET', `/tasks/${id}`);
    await call('translator', 'PATCH', `/tasks/${id}/undo`, { action_id: detail.undo_action.id });

    // A failed upload must block submission, retain local bytes, and allow a retry.
    bytes = Buffer.from('Revision saved after leaving editor');
    uploadError = new Error('Simulated network failure');
    const submittedBefore = submissions;
    await assert.rejects(workspace.submitTaskForReview(id), /Simulated network failure/);
    assert.equal(submissions, submittedBefore);
    assert.equal((await call('senior', 'GET', `/tasks/${id}`)).status, 'in_progress');
    assert.equal(bytes.toString(), 'Revision saved after leaving editor');
    uploadError = null;

    // A save already uploading must finish before a later save/submission; latest bytes win.
    uploadGate = new Promise(resolve => { releaseUpload = resolve; });
    const liveUploadStarted = new Promise(resolve => { startedUpload = resolve; });
    const liveSync = workspace.syncPendingTranslationToServer(id);
    await liveUploadStarted;
    bytes = Buffer.from('Latest save while live upload is in flight');
    const queuedSubmission = workspace.submitTaskForReview(id);
    assert.equal(submissions, submittedBefore);
    releaseUpload();
    await Promise.all([liveSync, queuedSubmission]);
    uploadGate = null;
    detail = await call('senior', 'GET', `/tasks/${id}`);
    assert.equal(detail.files.find(entry => entry.file_type === 'translated').file_hash, hash(bytes));

    // An old clean reviewer cache downloads the latest server content, never uploads it.
    const serverBytes = Buffer.from(bytes);
    bytes = Buffer.from('Old reviewer cache');
    meta = { serverHash: hash(bytes), syncedHash: hash(bytes) };
    const beforeRefresh = uploads;
    await workspace.refreshTranslationWorkspace(id);
    assert.equal(uploads, beforeRefresh);
    assert.deepEqual(bytes, serverBytes);
    assert.equal(meta.syncedHash, hash(serverBytes));

    // Both sides edited: keep the local work and block automatic replacement/submission.
    bytes = Buffer.from('Unsynced reviewer edit');
    meta = { serverHash: 'older-base', syncedHash: 'older-base' };
    await assert.rejects(workspace.refreshTranslationWorkspace(id), /local translation and server version differ/);
    await assert.rejects(workspace.submitTaskForReview(id), /local translation and server version differ/);
    assert.equal(bytes.toString(), 'Unsynced reviewer edit');
    assert.equal(uploads, beforeRefresh);

    // Missing local files are normal on a different workstation.
    exists = false;
    await workspace.refreshTranslationWorkspace(id);
    assert.equal(uploads, beforeRefresh);
    console.log('PASS: translation upload before review; senior/admin content visibility; save notifications; failed-upload recovery; concurrent save/submission ordering; stale reviewer refresh; conflict preservation; missing local cache.');
  } finally {
    global.window = originalWindow;
    global.__translationSyncTest = originalBridge;
  }
};
