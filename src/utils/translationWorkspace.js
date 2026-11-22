import { api, apiFetch } from '../api';
import { debugLog, serializeError } from './debugLog';
import { getApiBaseUrl } from './serverConfig';

function ipcBytesToBlobPart(bytes) {
  if (bytes instanceof ArrayBuffer || ArrayBuffer.isView(bytes)) return bytes;
  return new Uint8Array(bytes?.data || bytes || []);
}

function buildSyncMeta({ serverHash, syncedHash, pendingUploadHash, serverUploadedAt, source }) {
  return {
    serverHash,
    syncedHash,
    pendingUploadHash,
    serverUploadedAt,
    lastSyncedAt: new Date().toISOString(),
    source,
  };
}

export function normalizeServerFilePath(filePath) {
  return String(filePath || '').replace(/\\/g, '/').replace(/^\/+/, '');
}

export function getTranslationWorkspaceName(task) {
  return task?.client_name || task?.client_full_name || `client-${task?.client_id || task?.id || 'workspace'}`;
}

function getLocalTarget(taskId, workspaceName, fileName) {
  return { taskId, workspaceName, fileName, serverKey: getApiBaseUrl() };
}

function syncRequestOptions() {
  return { signal: AbortSignal.timeout(30000) };
}

async function findLocalFile(target, fileHash, uploadedAt) {
  const local = await window.electronAPI.getClientFile({
    ...target,
    legacyBase: { hash: fileHash, uploadedAt },
  });
  if (local?.error) throw new Error(local.error);
  return local?.exists ? local : null;
}

async function recordSync(target, meta) {
  const result = await window.electronAPI.updateClientFileMeta({
    ...target,
    meta: buildSyncMeta(meta),
  });
  if (!result?.ok) throw new Error(result?.error || 'Could not record the saved document version');
}

async function cacheServerTranslationFile(target, { filePath, fileHash, uploadedAt }, existing) {
  const response = await apiFetch(`/files/${normalizeServerFilePath(filePath)}`, syncRequestOptions());
  if (!response.ok) {
    throw new Error(`Could not download file from server (HTTP ${response.status})`);
  }

  const saved = await window.electronAPI.saveClientFile({
    ...target,
    bytes: await response.arrayBuffer(),
    expectedDownloadHash: fileHash,
    expectedLocalHash: existing?.hash ?? null,
    protectOpenDocument: true,
    meta: buildSyncMeta({
      serverHash: fileHash,
      syncedHash: fileHash,
      serverUploadedAt: uploadedAt,
      source: 'server-download',
    }),
  });
  if (!saved?.ok || !saved?.absPath) {
    throw new Error(saved?.error || 'Could not save the translation file locally');
  }

  return saved;
}

// Word saves, manual sync, reopening, and submission share one queue per job.
const translationOperations = new Map();

function getSyncKey(taskId) {
  return `${getApiBaseUrl()}::${taskId}`;
}

function queueTranslationOperation(taskId, operation) {
  const key = getSyncKey(taskId);
  const previous = translationOperations.get(key) || Promise.resolve();
  const pending = previous.catch(() => {}).then(operation);
  translationOperations.set(key, pending);
  const cleanup = () => {
    if (translationOperations.get(key) === pending) translationOperations.delete(key);
  };
  pending.then(cleanup, cleanup);
  return pending;
}

function localConflict(absPath) {
  const error = new Error(
    `The server has a newer translation. Your changes could not be uploaded and are still in ${absPath}. Save a separate copy before reconciling the two versions.`,
  );
  error.status = 409;
  return error;
}

function matchesLocalServerBase(meta, serverHash) {
  return Boolean(serverHash) && (
    serverHash === (meta?.serverHash || meta?.syncedHash)
    || serverHash === meta?.pendingUploadHash
  );
}

async function uploadLocalTranslation(target, existing, expectedHash) {
  const token = localStorage.getItem('tc_token');
  const local = await window.electronAPI.readClientFile(existing.absPath);
  if (!local?.ok) throw new Error(local?.error || 'Could not read the local translation file');
  if (local.hash === expectedHash) return false;
  if (!matchesLocalServerBase(local.meta, expectedHash)) {
    throw localConflict(existing.absPath);
  }

  const fd = new FormData();
  fd.append('expected_file_hash', expectedHash);
  fd.append('file', new File([ipcBytesToBlobPart(local.bytes)], target.fileName, {
    type: 'application/octet-stream',
  }));

  // The server can commit an upload even if the reply never reaches us.
  // Record the attempted bytes so the next upload can recognize that base.
  await recordSync(target, {
    serverHash: expectedHash,
    syncedHash: expectedHash,
    pendingUploadHash: local.hash,
    serverUploadedAt: local.meta?.serverUploadedAt,
    source: 'server-upload-pending',
  });
  if (target.serverKey !== getApiBaseUrl() || token !== localStorage.getItem('tc_token')) {
    throw new Error('The server connection changed. Your Word file was kept locally.');
  }

  let result;
  try {
    result = await api.uploadTranslation(target.taskId, fd, syncRequestOptions());
  } catch (error) {
    if (error.status === 409) throw localConflict(existing.absPath);
    throw error;
  }

  await recordSync(target, {
    serverHash: result.fileHash || local.hash,
    syncedHash: local.hash,
    serverUploadedAt: result.uploadedAt,
    source: 'server-upload',
  });
  return result;
}

function syncState(local, currentServerHash) {
  if (!local) return 'missing';
  if (local.hash === currentServerHash) return 'current';
  if (currentServerHash && currentServerHash === local.meta?.pendingUploadHash) return 'pending';
  const baseHash = local.meta?.syncedHash || local.meta?.serverHash;
  if (baseHash && local.hash === baseHash) return 'clean';
  if (matchesLocalServerBase(local.meta, currentServerHash)) return 'pending';
  throw localConflict(local.absPath);
}

async function recordCurrentFile(target, local, fileHash, uploadedAt) {
  if (local.meta?.serverHash === fileHash && local.meta?.syncedHash === fileHash) return;
  await recordSync(target, {
    serverHash: fileHash,
    syncedHash: fileHash,
    serverUploadedAt: uploadedAt,
    source: 'server-current',
  });
}

// Watches and retries belong to the desktop session, so switching pages does
// not stop saves from Word. Only the status subscription belongs to a page.
const watchedTranslations = new Map();
const syncListeners = new Map();
let desktopSyncListenersInstalled = false;
const WATCH_STORAGE_KEY = 'tc_translation_watches_v1';
let activeWorkspaceUserId = null;

function readRememberedWatches() {
  try {
    const saved = JSON.parse(localStorage.getItem(WATCH_STORAGE_KEY) || '[]');
    return Array.isArray(saved) ? saved : [];
  } catch { return []; }
}

function rememberWatch(entry) {
  const saved = readRememberedWatches().filter((item) => item.key !== entry.key || item.userId !== entry.userId);
  saved.push({ key: entry.key, taskId: entry.taskId, absPath: entry.absPath, userId: entry.userId });
  localStorage.setItem(WATCH_STORAGE_KEY, JSON.stringify(saved));
}

export async function resumeTranslationWorkspaceWatches(userId) {
  activeWorkspaceUserId = userId;
  if (!window.electronAPI?.readClientFile) return;
  const token = localStorage.getItem('tc_token');
  for (const saved of readRememberedWatches()) {
    if (saved.userId !== userId || saved.key !== getSyncKey(saved.taskId)) continue;
    if (token !== localStorage.getItem('tc_token')) return;
    try {
      await watchTranslationWorkspace({ ...saved, userId });
    } catch (error) {
      window.dispatchEvent(new CustomEvent('translation-sync:error', {
        detail: { taskId: saved.taskId, message: error.message },
      }));
    }
  }
}

async function checkWatchedFile(entry) {
  if (entry.checking || entry.scheduled || !isCurrentSession(entry)) return;
  entry.checking = true;
  try {
    const local = await window.electronAPI.readClientFile(entry.absPath);
    if (!local?.ok || local.hash !== local.meta?.syncedHash) scheduleWatchedSync(entry);
  } catch { scheduleWatchedSync(entry); }
  finally { entry.checking = false; }
}

function setSyncStatus(entry, status, error) {
  if (!entry || watchedTranslations.get(entry.key) !== entry) return;
  const savedAt = status === 'saved' ? new Date() : entry.status.savedAt;
  entry.status = { status, savedAt, error };
  const listeners = syncListeners.get(entry.key);
  listeners?.forEach((listener) => listener(entry.status));
  if (status === 'saved' || status === 'watching') entry.reportedError = null;
  if (status === 'error' && !listeners?.size && entry.reportedError !== error) {
    entry.reportedError = error;
    window.dispatchEvent(new CustomEvent('translation-sync:error', {
      detail: { taskId: entry.taskId, message: error },
    }));
  }
}

export function subscribeToTranslationSync(taskId, onStatus) {
  const key = getSyncKey(taskId);
  const listeners = syncListeners.get(key) || new Set();
  listeners.add(onStatus);
  syncListeners.set(key, listeners);
  const entry = watchedTranslations.get(key);
  if (entry && isCurrentSession(entry)) onStatus(entry.status);
  return () => {
    listeners.delete(onStatus);
    if (!listeners.size) syncListeners.delete(key);
  };
}

function isCurrentSession(entry) {
  return entry.key === getSyncKey(entry.taskId) && entry.token === localStorage.getItem('tc_token');
}

export function stopTranslationWorkspaceWatches() {
  activeWorkspaceUserId = null;
  for (const entry of watchedTranslations.values()) {
    clearTimeout(entry.retry);
    clearInterval(entry.poll);
    window.electronAPI?.unwatchFile(entry.key).catch(() => {});
  }
  watchedTranslations.clear();
}

async function syncPendingTranslationChanges(taskId, entry) {
  if (entry && !isCurrentSession(entry)) return;
  const task = await api.getTask(taskId, syncRequestOptions());
  const file = task.files?.find((item) => item.file_type === 'translated');
  if (!file || !window.electronAPI?.getClientFile) {
    if (entry) throw new Error('The server translation is missing. Your local document was kept.');
    return task;
  }

  const target = getLocalTarget(taskId, getTranslationWorkspaceName(task), file.file_name);
  const local = await findLocalFile(target, file.file_hash, file.uploaded_at);
  if (entry && !local) {
    throw new Error('The working copy is temporarily unavailable. Save in Word and try again.');
  }
  if (entry && local?.absPath !== entry.absPath) {
    throw localConflict(entry.absPath);
  }
  const state = syncState(local, file.file_hash);
  if (state === 'current') {
    await recordCurrentFile(target, local, file.file_hash, file.uploaded_at);
    if (local.meta?.pendingUploadHash === file.file_hash) setSyncStatus(entry, 'saved');
  } else if (state === 'pending') {
    if (entry && !isCurrentSession(entry)) return;
    setSyncStatus(entry, 'saving');
    const result = await uploadLocalTranslation(target, local, file.file_hash);
    if (result) {
      return {
        ...task,
        files: task.files.map((item) => item !== file ? item : {
          ...item,
          file_path: result.path || item.file_path,
          file_name: result.fileName || item.file_name,
          file_hash: result.fileHash,
          uploaded_at: result.uploadedAt,
        }),
      };
    }
  }
  return task;
}

async function syncWithStatus(taskId) {
  const entry = watchedTranslations.get(getSyncKey(taskId));
  try {
    let task;
    let stillDirty = false;
    for (let attempt = 0; attempt < 5; attempt++) {
      task = await syncPendingTranslationChanges(taskId, entry);
      if (!entry || !isCurrentSession(entry)) break;
      const local = await window.electronAPI.readClientFile(entry.absPath);
      if (!local?.ok) throw new Error(local?.error || 'The Word save has not finished yet.');
      stillDirty = local.hash !== local.meta?.syncedHash;
      if (!stillDirty) {
        if (entry.status.status === 'saving') setSyncStatus(entry, 'saved');
        break;
      }
    }
    if (stillDirty && entry) {
      setSyncStatus(entry, 'saving');
      throw new Error('Word has more changes waiting to sync. Please wait for Saved to the server.');
    }
    if (entry && (entry.status.status === 'error' || entry.status.status === 'saving')) {
      setSyncStatus(entry, 'watching');
    }
    clearTimeout(entry?.retry);
    return task;
  } catch (error) {
    if (entry && isCurrentSession(entry)) {
      const message = error.status === 409
        ? error.message
        : `Could not sync the translation. Your Word file was kept locally. ${error.message}`;
      setSyncStatus(entry, 'error', message);
      clearTimeout(entry.retry);
      if (!error.status || error.status >= 500 || [408, 429].includes(error.status)) {
        entry.retry = setTimeout(() => scheduleWatchedSync(entry), 5000);
      }
    }
    throw error;
  }
}

export function syncPendingTranslationToServer(taskId) {
  return queueTranslationOperation(taskId, () => syncWithStatus(taskId));
}

function scheduleWatchedSync(entry) {
  if (!isCurrentSession(entry) || watchedTranslations.get(entry.key) !== entry) return;
  if (entry.scheduled) return;
  entry.scheduled = true;
  queueTranslationOperation(entry.taskId, () => {
    entry.scheduled = false;
    if (watchedTranslations.get(entry.key) === entry && isCurrentSession(entry)) {
      return syncWithStatus(entry.taskId);
    }
  }).catch((error) => {
    debugLog('warn', 'translation:background-sync', { taskId: entry.taskId, error: serializeError(error) });
  });
}

export async function watchTranslationWorkspace({ taskId, absPath, onStatus, userId }) {
  const key = getSyncKey(taskId);
  if (!desktopSyncListenersInstalled) {
    window.electronAPI.onFileChanged(({ taskId: watchKey, absPath: changedPath }) => {
      const entry = watchedTranslations.get(watchKey);
      if (entry?.absPath === changedPath) scheduleWatchedSync(entry);
    });
    window.addEventListener('online', () => {
      watchedTranslations.forEach((entry) => {
        if (entry.status.status === 'error') scheduleWatchedSync(entry);
      });
    });
    window.addEventListener('focus', () => {
      // Catch a save missed by the filesystem watcher when returning from Word.
      watchedTranslations.forEach((entry) => {
        if (!isCurrentSession(entry) || entry.scheduled) return;
        void checkWatchedFile(entry);
      });
    });
    desktopSyncListenersInstalled = true;
  }

  let entry = watchedTranslations.get(key);
  if (!entry || entry.absPath !== absPath || !isCurrentSession(entry)) {
    clearTimeout(entry?.retry);
    clearInterval(entry?.poll);
    entry = {
      key, taskId, absPath, userId: userId ?? activeWorkspaceUserId, token: localStorage.getItem('tc_token'),
      status: { status: 'watching', savedAt: null },
    };
    watchedTranslations.set(key, entry);
    entry.ready = window.electronAPI.watchFile(key, absPath).then((result) => {
      if (!result?.ok) throw new Error(result?.error || 'Could not watch the Word file');
      if (watchedTranslations.get(key) !== entry || !isCurrentSession(entry)) return;
      rememberWatch(entry);
      setSyncStatus(entry, 'watching');
      // A filesystem event can be missed during Word's replace/rename save.
      // Poll hashes as a second path, including while another task is open.
      entry.poll = setInterval(() => { void checkWatchedFile(entry); }, 5000);
      scheduleWatchedSync(entry);
    }).catch((error) => {
      clearInterval(entry.poll);
      window.electronAPI.unwatchFile(key).catch(() => {});
      if (watchedTranslations.get(key) === entry) watchedTranslations.delete(key);
      throw error;
    });
  }
  await entry.ready;
  return onStatus ? subscribeToTranslationSync(taskId, onStatus) : () => {};
}

export function submitTaskForReview(taskId) {
  return queueTranslationOperation(taskId, async () => {
    await syncWithStatus(taskId);
    return api.submitTask(taskId);
  });
}

export function refreshTranslationWorkspace(taskId) {
  // Refresh server metadata, but never replace a working copy behind Word.
  // The next explicit open reconciles it with the latest server revision.
  return syncPendingTranslationToServer(taskId);
}

export function ensureFreshTranslationLocalCopy({ taskId, workspaceName }) {
  return queueTranslationOperation(taskId, async () => {
    if (!window.electronAPI?.getClientFile) {
      throw new Error('Desktop app is required to open local translation files');
    }
    const server = await api.prepareTranslation(taskId, syncRequestOptions());
    const { filePath, fileHash, uploadedAt, fileName } = server;
    if (!filePath || !fileHash || !fileName) {
      throw new Error('The server translation could not be verified. Your local document was kept.');
    }

    const target = getLocalTarget(taskId, workspaceName, fileName);
    const local = await findLocalFile(target, fileHash, uploadedAt);
    const state = syncState(local, fileHash);
    if (state === 'current') {
      await recordCurrentFile(target, local, fileHash, uploadedAt);
      return local;
    }
    if (state === 'pending') {
      const entry = watchedTranslations.get(getSyncKey(taskId));
      if (await uploadLocalTranslation(target, local, fileHash)) setSyncStatus(entry, 'saved');
      return local;
    }
    return cacheServerTranslationFile(target, server, local);
  });
}
