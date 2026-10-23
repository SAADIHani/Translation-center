import { api, apiFetch } from '../api';
import { debugLog, serializeError } from './debugLog';

function ipcBytesToBlobPart(bytes) {
  if (bytes instanceof ArrayBuffer) return bytes;
  if (ArrayBuffer.isView(bytes)) return bytes;
  if (bytes?.data) return new Uint8Array(bytes.data);
  return new Uint8Array(bytes || []);
}

function parseTimeMs(value) {
  const time = Date.parse(String(value || ''));
  return Number.isFinite(time) ? time : 0;
}

function buildSyncMeta({ serverHash, syncedHash, serverUploadedAt, source }) {
  return {
    serverHash: serverHash || syncedHash || null,
    syncedHash: syncedHash || serverHash || null,
    serverUploadedAt: serverUploadedAt || null,
    lastSyncedAt: new Date().toISOString(),
    source: source || 'unknown',
  };
}

async function updateLocalSyncMeta({ taskId, workspaceName, fileName, serverHash, syncedHash, serverUploadedAt, source }) {
  if (!window.electronAPI?.updateClientFileMeta) return null;
  const result = await window.electronAPI.updateClientFileMeta({
    taskId,
    workspaceName,
    fileName,
    meta: buildSyncMeta({
      serverHash,
      syncedHash,
      serverUploadedAt,
      source,
    }),
  });
  if (!result?.ok) {
    throw new Error(result?.error || 'Could not update local sync metadata');
  }
  return result.meta || null;
}

export function normalizeServerFilePath(filePath) {
  return String(filePath || '').replace(/\\/g, '/').replace(/^\/+/, '');
}

export function getTranslationWorkspaceName(task) {
  return task?.client_name || task?.client_full_name || `client-${task?.client_id || task?.id || 'workspace'}`;
}

export async function cacheServerTranslationFile({ taskId, workspaceName, fileName, filePath, fileHash, uploadedAt }) {
  if (!window.electronAPI?.saveClientFile) {
    throw new Error('Desktop app is required to cache translation files locally');
  }

  const response = await apiFetch(`/files/${normalizeServerFilePath(filePath)}`);
  if (!response.ok) {
    throw new Error(`Could not download file from server (HTTP ${response.status})`);
  }

  const bytes = await response.arrayBuffer();
  const saved = await window.electronAPI.saveClientFile({
    taskId,
    workspaceName,
    fileName,
    bytes,
  });
  if (!saved?.ok || !saved?.absPath) {
    throw new Error(saved?.error || 'Could not save the translation file locally');
  }

  await updateLocalSyncMeta({
    taskId,
    workspaceName,
    fileName,
    serverHash: fileHash || saved.hash || null,
    syncedHash: saved.hash || fileHash || null,
    serverUploadedAt: uploadedAt || null,
    source: 'server-download',
  });

  return {
    ...saved,
    hash: saved.hash || fileHash || null,
    source: 'server-download',
  };
}

// Word saves, manual refresh and submission must not upload out of order.
const translationOperations = new Map();

function queueTranslationOperation(taskId, operation) {
  const key = String(taskId);
  const previous = translationOperations.get(key) || Promise.resolve();
  const pending = previous.catch(() => {}).then(operation);
  translationOperations.set(key, pending);
  const cleanup = () => {
    if (translationOperations.get(key) === pending) translationOperations.delete(key);
  };
  pending.then(cleanup, cleanup);
  return pending;
}

export function syncLocalTranslationToServer(options) {
  return queueTranslationOperation(options.taskId, () => uploadLocalTranslation(options));
}

async function uploadLocalTranslation({
  taskId,
  workspaceName,
  fileName,
  absPath,
  onAfterUpload,
}) {
  if (!window.electronAPI?.readClientFile) {
    throw new Error('Desktop app is required to sync translation files');
  }

  const localFile = await window.electronAPI.readClientFile(absPath);
  if (!localFile?.ok) {
    throw new Error(localFile?.error || 'Could not read the local translation file');
  }

  const uploadFile = new File(
    [ipcBytesToBlobPart(localFile.bytes)],
    fileName || localFile.fileName || 'document.docx',
    { type: 'application/octet-stream' }
  );

  const fd = new FormData();
  fd.append('file', uploadFile);
  const uploadResult = await api.uploadTranslation(taskId, fd);

  await updateLocalSyncMeta({
    taskId,
    workspaceName,
    fileName: fileName || localFile.fileName || 'document.docx',
    serverHash: uploadResult?.fileHash || localFile.hash || null,
    syncedHash: localFile.hash || uploadResult?.fileHash || null,
    serverUploadedAt: uploadResult?.uploadedAt || null,
    source: 'server-upload',
  });

  await onAfterUpload?.({
    localFile,
    uploadResult,
  });

  return {
    localFile,
    uploadResult,
  };
}

async function syncPendingTranslationChanges(taskId) {
  const task = await api.getTask(taskId);
  const file = task.files?.find(entry => entry.file_type === 'translated');
  if (!file || !window.electronAPI?.getClientFile) return task;

  const workspaceName = getTranslationWorkspaceName(task);
  const local = await window.electronAPI.getClientFile({ taskId, workspaceName, fileName: file.file_name });
  if (local?.error) throw new Error(local.error);
  if (!local?.exists || local.hash === file.file_hash) return task;

  const baseHash = local.meta?.syncedHash || local.meta?.serverHash;
  // A clean but old reviewer cache must never overwrite a newer server file.
  if (baseHash && local.hash === baseHash) return task;
  if (!baseHash || (file.file_hash && file.file_hash !== (local.meta?.serverHash || baseHash))) {
    throw new Error('The local translation and server version differ. Reopen the translation to reconcile the versions before submitting. Your local file has been kept.');
  }

  await uploadLocalTranslation({ taskId, workspaceName, fileName: file.file_name, absPath: local.absPath });
  return api.getTask(taskId);
}

export function syncPendingTranslationToServer(taskId) {
  return queueTranslationOperation(taskId, () => syncPendingTranslationChanges(taskId));
}

export async function submitTaskForReview(taskId) {
  // This also works after leaving the editor, when its file watcher is gone.
  await syncPendingTranslationToServer(taskId);
  return api.submitTask(taskId);
}

export function refreshTranslationWorkspace(taskId) {
  return queueTranslationOperation(taskId, async () => {
    const task = await syncPendingTranslationChanges(taskId);
    const file = task.files?.find(entry => entry.file_type === 'translated');
    if (!file || !window.electronAPI?.getClientFile) return task;
    const workspaceName = getTranslationWorkspaceName(task);
    const local = await window.electronAPI.getClientFile({ taskId, workspaceName, fileName: file.file_name });
    if (local?.error) throw new Error(local.error);
    if (local?.exists && local.hash !== file.file_hash) {
      await cacheServerTranslationFile({
        taskId, workspaceName, fileName: file.file_name, filePath: file.file_path,
        fileHash: file.file_hash, uploadedAt: file.uploaded_at,
      });
    }
    return task;
  });
}

export async function ensureFreshTranslationLocalCopy({
  taskId,
  workspaceName,
  prepared,
  onRefreshTask,
  onConflictBackup,
}) {
  if (!window.electronAPI?.getClientFile) {
    throw new Error('Desktop app is required to open local translation files');
  }

  const fileName = prepared?.fileName || 'document.docx';
  const filePath = prepared?.filePath;
  const serverHash = prepared?.fileHash || null;
  const serverUploadedAt = prepared?.uploadedAt || null;

  if (!filePath) {
    throw new Error('No translation file is available from the server');
  }

  const existingLocalFile = await window.electronAPI.getClientFile({
    taskId,
    workspaceName,
    fileName,
  });

  if (!existingLocalFile?.ok || !existingLocalFile?.exists) {
    return cacheServerTranslationFile({
      taskId,
      workspaceName,
      fileName,
      filePath,
      fileHash: serverHash,
      uploadedAt: serverUploadedAt,
    });
  }

  const meta = existingLocalFile.meta || {};
  const localHash = existingLocalFile.hash || null;
  const syncedHash = meta.syncedHash || meta.serverHash || null;
  const localDirty = Boolean(localHash && syncedHash && localHash !== syncedHash);
  const localMatchesServer = Boolean(localHash && serverHash && localHash === serverHash);
  const serverMatchesLocalBase = Boolean(serverHash && meta.serverHash && meta.serverHash === serverHash);
  const localLooksNewerThanServer = !syncedHash
    && Boolean(localHash && serverHash && localHash !== serverHash)
    && existingLocalFile.mtimeMs > parseTimeMs(serverUploadedAt) + 2000;

  debugLog('info', 'translation:ensure-local-copy', {
    taskId,
    fileName,
    localHash,
    syncedHash,
    serverHash,
    localDirty,
    localMatchesServer,
    serverMatchesLocalBase,
    localLooksNewerThanServer,
  });

  if (localMatchesServer) {
    await updateLocalSyncMeta({
      taskId,
      workspaceName,
      fileName,
      serverHash,
      syncedHash: localHash,
      serverUploadedAt,
      source: 'local-cache-current',
    });
    return {
      ...existingLocalFile,
      source: 'local-cache-current',
    };
  }

  if ((localDirty && serverMatchesLocalBase) || localLooksNewerThanServer) {
    try {
      await syncLocalTranslationToServer({
        taskId,
        workspaceName,
        fileName,
        absPath: existingLocalFile.absPath,
      });
      await onRefreshTask?.();

      const refreshedLocalFile = await window.electronAPI.getClientFile({
        taskId,
        workspaceName,
        fileName,
      });
      return {
        ...(refreshedLocalFile?.ok && refreshedLocalFile?.exists ? refreshedLocalFile : existingLocalFile),
        source: 'local-promoted',
      };
    } catch (error) {
      debugLog('error', 'translation:promote-local-copy', {
        taskId,
        fileName,
        error: serializeError(error),
      });
      throw error;
    }
  }

  if (localHash && serverHash && localHash !== serverHash && window.electronAPI?.backupClientFile) {
    const backup = await window.electronAPI.backupClientFile({
      absPath: existingLocalFile.absPath,
      reason: localDirty ? 'unsynced-local' : 'stale-local',
    });
    if (!backup?.ok) {
      throw new Error(backup?.error || 'Could not create a safety backup of the local translation file');
    }
    onConflictBackup?.(backup.backupPath);
  }

  return cacheServerTranslationFile({
    taskId,
    workspaceName,
    fileName,
    filePath,
    fileHash: serverHash,
    uploadedAt: serverUploadedAt,
  });
}
