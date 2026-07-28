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

export async function syncLocalTranslationToServer({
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
