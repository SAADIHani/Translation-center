import React, { useEffect, useState, useRef, useCallback } from 'react';
import { useParams, useNavigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { api, apiFetch } from '../api';
import { useSocket } from '../context/SocketContext';
import { useAuth } from '../context/AuthContext';
import { summarizeTranslationPairs } from '../utils/translationPairs';
import { debugLog, serializeError } from '../utils/debugLog';

function getExt(fileName) {
  return (fileName || '').split('.').pop().toLowerCase();
}

function isWordDocument(fileName) {
  const ext = getExt(fileName);
  return ext === 'doc' || ext === 'docx';
}

function formatSyncTime(value) {
  if (!value) return null;
  return value.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
}

function ipcBytesToBlobPart(bytes) {
  if (bytes instanceof ArrayBuffer) return bytes;
  if (ArrayBuffer.isView(bytes)) return bytes;
  if (bytes?.data) return new Uint8Array(bytes.data);
  return new Uint8Array(bytes || []);
}

function normalizeServerFilePath(filePath) {
  return String(filePath || '').replace(/\\/g, '/').replace(/^\/+/, '');
}

async function triggerBrowserDownload(response, fileName) {
  const blob = await response.blob();
  triggerBlobDownload(blob, fileName);
}

function triggerBlobDownload(blob, fileName) {
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = fileName || 'download';
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  URL.revokeObjectURL(url);
}

// ── Action buttons bar (shown above the translation panel) ───────────────────
function ActionBar({ task, originalFiles, translatedFile, onRefresh, addToast, userRole }) {
  const { t } = useTranslation();
  const [translationStatus, setTranslationStatus] = useState('idle'); // idle | preparing | opening | watching
  const [translationLastSaved, setTranslationLastSaved] = useState(null);
  const watchHandlersRef = useRef(new Map());
  const translationLocalCopyRef = useRef(null);

  const isElectron = !!window.electronAPI;
  const hasOriginalFiles = originalFiles.length > 0;
  const translationWatchKey = `task-${task.id}-translation`;
  const translationWorkspaceName = task.client_name || task.client_full_name || `client-${task.client_id || task.id}`;

  useEffect(() => {
    if (!isElectron) return undefined;

    const cleanup = window.electronAPI.onFileChanged(({ taskId: watchKey, absPath, eventType }) => {
      debugLog('info', 'editor:file-changed', {
        watchKey,
        absPath,
        eventType,
      });
      const handler = watchHandlersRef.current.get(String(watchKey));
      if (handler) {
        Promise.resolve(handler()).catch((error) => {
          debugLog('error', 'editor:file-sync-handler', {
            watchKey,
            error: serializeError(error),
          });
          addToast(`Sync error: ${error.message}`, 'error');
        });
      }
    });

    return () => {
      cleanup?.();
      const activeWatchKeys = Array.from(watchHandlersRef.current.keys());
      watchHandlersRef.current.clear();
      activeWatchKeys.forEach((watchKey) => {
        try {
          window.electronAPI.unwatchFile(watchKey);
        } catch (_) {}
      });
    };
  }, [addToast, isElectron, task.client_id, task.id]);

  useEffect(() => {
    setTranslationStatus('idle');
    setTranslationLastSaved(null);
    translationLocalCopyRef.current = null;
  }, [task.id]);

  const saveClientBytes = useCallback(async ({ workspaceId, workspaceName, fileName, bytes }) => {
    if (!isElectron) throw new Error('Desktop app is required to open local files');
    const saved = await window.electronAPI.saveClientFile({
      taskId: workspaceId,
      workspaceName,
      fileName,
      bytes,
    });
    if (!saved?.ok) throw new Error(saved?.error || 'Could not save local working copy');
    return saved;
  }, [isElectron]);

  const getLocalClientFile = useCallback(async ({ workspaceId, workspaceName, fileName }) => {
    if (!isElectron) return null;
    const result = await window.electronAPI.getClientFile({
      taskId: workspaceId,
      workspaceName,
      fileName,
    });
    return result?.ok && result?.exists ? result : null;
  }, [isElectron]);

  const cacheServerFile = useCallback(async (file, options = {}) => {
    if (!file?.file_path) throw new Error('No file is available from the server');

    const resp = await apiFetch(`/files/${normalizeServerFilePath(file.file_path)}`);
    if (!resp.ok) throw new Error(`Could not download file from server (HTTP ${resp.status})`);

    const bytes = await resp.arrayBuffer();
    return saveClientBytes({
      workspaceId: options.workspaceId ?? task.id,
      workspaceName: options.workspaceName,
      fileName: options.fileName ?? file.file_name,
      bytes,
    });
  }, [saveClientBytes, task.id]);

  const getOrCreateLocalServerFile = useCallback(async (file, options = {}) => {
    const workspaceId = options.workspaceId ?? task.id;
    const workspaceName = options.workspaceName;
    const fileName = options.fileName ?? file?.file_name;
    const existingLocalFile = await getLocalClientFile({ workspaceId, workspaceName, fileName });
    if (existingLocalFile) {
      return { ...existingLocalFile, source: 'local-cache' };
    }
    const downloaded = await cacheServerFile(file, { workspaceId, workspaceName, fileName });
    return { ...downloaded, source: 'server-download' };
  }, [cacheServerFile, getLocalClientFile, task.id]);

  const refreshLocalServerFile = useCallback(async (file, options = {}) => (
    cacheServerFile(file, {
      workspaceId: options.workspaceId ?? task.id,
      workspaceName: options.workspaceName,
      fileName: options.fileName ?? file?.file_name,
    })
  ), [cacheServerFile, task.id]);

  const startWatching = useCallback(async ({
    watchKey,
    absPath,
    fileName,
    onSync,
    onWatching,
    onSynced,
  }) => {
    if (!isElectron || !absPath) return;
    const normalizedKey = String(watchKey);
    const watchResult = await window.electronAPI.watchFile(normalizedKey, absPath);
    if (watchResult?.error) throw new Error(watchResult.error);
    debugLog('info', 'editor:file-watch-start', {
      watchKey: normalizedKey,
      absPath,
      fileName,
    });
    watchHandlersRef.current.set(normalizedKey, async () => {
      debugLog('info', 'editor:file-watch-trigger', {
        watchKey: normalizedKey,
        absPath,
        fileName,
      });
      const localFile = await window.electronAPI.readClientFile(absPath);
      if (!localFile?.ok) throw new Error(localFile?.error || 'Could not read the saved Word file');

      const uploadFile = new File(
        [ipcBytesToBlobPart(localFile.bytes)],
        fileName || localFile.fileName || 'document.docx',
        { type: 'application/octet-stream' }
      );

      await onSync(uploadFile);
      const syncedAt = new Date();
      onSynced?.(syncedAt);
    });

    onWatching?.();
  }, [isElectron]);

  const syncLocalTranslationCopy = useCallback(async (absPath, fileName) => {
    if (!isElectron || !absPath) return false;
    debugLog('info', 'editor:sync-local-translation:start', {
      absPath,
      fileName,
      taskId: task.id,
    });
    const localFile = await window.electronAPI.readClientFile(absPath);
    if (!localFile?.ok) throw new Error(localFile?.error || 'Could not read the local translation file');

    const uploadFile = new File(
      [ipcBytesToBlobPart(localFile.bytes)],
      fileName || localFile.fileName || 'document.docx',
      { type: 'application/octet-stream' }
    );

    const fd = new FormData();
    fd.append('file', uploadFile);
    await api.uploadTranslation(task.id, fd);
    await onRefresh();
    debugLog('info', 'editor:sync-local-translation:success', {
      absPath,
      fileName: fileName || localFile.fileName,
      taskId: task.id,
    });
    return true;
  }, [isElectron, onRefresh, task.id]);

  const syncRememberedTranslationCopy = useCallback(async (fallbackFileName) => {
    if (!isElectron) return false;

    const remembered = translationLocalCopyRef.current;
    const localCopy = remembered?.absPath
      ? remembered
      : await getLocalClientFile({
          workspaceId: task.id,
          workspaceName: translationWorkspaceName,
          fileName: fallbackFileName,
        });

    if (!localCopy?.absPath) {
      debugLog('info', 'editor:sync-local-translation:skipped', {
        reason: 'no-local-copy',
        fallbackFileName,
        taskId: task.id,
      });
      return false;
    }

    translationLocalCopyRef.current = localCopy;
    await syncLocalTranslationCopy(localCopy.absPath, localCopy.fileName || fallbackFileName);
    return true;
  }, [getLocalClientFile, isElectron, syncLocalTranslationCopy, task.id, translationWorkspaceName]);

  // ── Open in desktop editor ───────────────────────────────────────────────
  async function handleOpenInWord() {
    if (!isElectron) {
      addToast('Opening the translation file only works in the desktop app', 'error');
      return;
    }
    setTranslationStatus('preparing');
    try {
      const prepared = await api.prepareTranslation(task.id);
      if (!prepared?.filePath) throw new Error('Could not prepare translation file');

      const localCopy = await getOrCreateLocalServerFile({
        file_path: prepared.filePath,
        file_name: prepared.fileName || `${task.client_name || 'translation'}.docx`,
      }, {
        workspaceName: translationWorkspaceName,
      });
      translationLocalCopyRef.current = localCopy;
      debugLog('info', 'editor:open-translation:local-copy', {
        source: localCopy.source || 'unknown',
        absPath: localCopy.absPath,
        fileName: localCopy.fileName,
      });

      setTranslationStatus('opening');
      const result = await window.electronAPI.openInWord(localCopy.absPath);
      if (result?.error) throw new Error(result.error);

      addToast('Translation file opened', 'success');
      await onRefresh();
      await startWatching({
        watchKey: translationWatchKey,
        absPath: localCopy.absPath,
        fileName: localCopy.fileName || prepared.fileName || `${task.client_name || 'translation'}.docx`,
        onSync: async () => syncLocalTranslationCopy(
          localCopy.absPath,
          localCopy.fileName || prepared.fileName || `${task.client_name || 'translation'}.docx`,
        ),
        onWatching: () => setTranslationStatus('watching'),
        onSynced: (syncedAt) => {
          setTranslationLastSaved(syncedAt);
          addToast('Translation synced to the server', 'success');
        },
      });
    } catch (err) {
      debugLog('error', 'editor:open-translation:error', {
        error: serializeError(err),
      });
      addToast(err.message, 'error');
      setTranslationStatus('idle');
    }
  }

  // ── Open original file ───────────────────────────────────────────────────
  async function handleOpenOriginal(file) {
    if (!isElectron) {
      addToast('Open original only works in the desktop app', 'error');
      return;
    }
    if (!file) {
      addToast('No original file uploaded', 'error');
      return;
    }
    try {
      const localCopy = await getOrCreateLocalServerFile(file);
      const result = await window.electronAPI.openInWord(localCopy.absPath);
      if (result?.error) throw new Error(result.error);
    } catch (err) {
      addToast(err.message, 'error');
    }
  }

  async function handleDownloadServerFile(filePath, fileName) {
    try {
      const response = await apiFetch(`/files/${normalizeServerFilePath(filePath)}`);
      if (!response.ok) throw new Error(`Could not download file (HTTP ${response.status})`);
      await triggerBrowserDownload(response, fileName);
    } catch (error) {
      addToast(error.message, 'error');
    }
  }

  async function handleDownloadTranslation() {
    if (!translatedFile) {
      addToast(t('editor.noTranslation'), 'error');
      return;
    }

    try {
      if (isElectron) {
        try {
          const synced = await syncRememberedTranslationCopy(translatedFile.file_name);
          if (synced) {
            setTranslationLastSaved(new Date());
            debugLog('info', 'editor:download-translation:pre-sync', {
              taskId: task.id,
              fileName: translatedFile.file_name,
            });
          }
        } catch (syncError) {
          debugLog('error', 'editor:download-translation:pre-sync-error', {
            error: serializeError(syncError),
          });
          addToast(`Sync warning: ${syncError.message}`, 'error');
        }
      }

      await handleDownloadServerFile(translatedFile.file_path, translatedFile.file_name);
    } catch (error) {
      addToast(error.message, 'error');
    }
  }

  async function handleOpenTranslationLocation() {
    if (!translatedFile) {
      addToast(t('editor.noTranslation'), 'error');
      return;
    }
    if (!isElectron) {
      addToast(t('editor.openFileLocationDesktopOnly'), 'error');
      return;
    }

    try {
      const localCopy = translationLocalCopyRef.current?.folderPath
        ? translationLocalCopyRef.current
        : await getOrCreateLocalServerFile({
            file_path: translatedFile.file_path,
            file_name: translatedFile.file_name,
          }, {
            workspaceName: translationWorkspaceName,
          });

      translationLocalCopyRef.current = localCopy;

      if (!localCopy?.folderPath) {
        throw new Error(t('editor.openFileLocationFailed'));
      }

      const result = await window.electronAPI.openFolder(localCopy.folderPath);
      if (result?.error) throw new Error(result.error);

      addToast(t('editor.openFileLocationSuccess'), 'success');
    } catch (error) {
      addToast(error.message || t('editor.openFileLocationFailed'), 'error');
    }
  }

  const wordBtnLabel =
    translationStatus === 'preparing' ? 'Preparing translation file...' :
    translationStatus === 'opening'   ? 'Opening translation file...' :
    translatedFile                    ? 'Open translation file' :
                                        'Create translation file';

  const wordBtnDisabled = translationStatus === 'preparing'
    || translationStatus === 'opening'
    || (!hasOriginalFiles && !translatedFile);

  const suggestedTranslationFileName = `${task.client_name || 'translation'}.docx`;
  const translationSyncCopy = translationStatus === 'watching'
    ? `Live sync is active${formatSyncTime(translationLastSaved) ? ` - last sync ${formatSyncTime(translationLastSaved)}` : ''}`
    : translatedFile
      ? 'The translation file is ready on the server.'
      : hasOriginalFiles
        ? 'A working translation file will be created for this task.'
        : 'Upload originals before creating a translation file.';

  const translationHelpCopy = originalFiles.length > 1
    ? 'This task has multiple originals. Keep them separate below and work inside one translation file.'
    : 'Open the task translation file in your document editor and save there. The app uploads each save back to the server.';

  return (
    <div className="editor-command-stack">
      <div className="editor-overview-grid">
        <section className="editor-panel editor-panel-primary editor-panel-full">
          <div className="editor-panel-header">
            <div>
              <p className="editor-panel-kicker">Translation workspace</p>
              <h3>One working translation file</h3>
              <p>{translationHelpCopy}</p>
            </div>
            <span className={`editor-status-chip${translationStatus === 'watching' ? ' is-live' : ''}`}>
              {translationStatus === 'watching' ? 'Live sync' : translatedFile ? 'Ready' : 'Pending'}
            </span>
          </div>

          <div className="editor-workspace-shell">
            <div className="editor-workspace-main">
              <div className="editor-status-list">
                <div className="editor-status-row">
                  <div className="editor-status-copy">
                    <strong>{translatedFile?.file_name || suggestedTranslationFileName}</strong>
                    <span>{translationSyncCopy}</span>
                  </div>
                  {translatedFile && (
                    <span className="editor-doc-tag">{getExt(translatedFile.file_name).toUpperCase()}</span>
                  )}
                </div>
              </div>
            </div>

            <aside className="editor-action-hub">
              <div className="editor-action-hub-copy">
                <span className="editor-action-hub-kicker">Workspace actions</span>
                <strong>Keep every translation-file step in one place.</strong>
              </div>

              <div className="editor-action-list">
                {userRole !== 'reception' && (
                  <button
                    className="btn btn-primary editor-action-btn"
                    onClick={handleOpenInWord}
                    disabled={wordBtnDisabled}
                  >
                    {wordBtnLabel}
                  </button>
                )}

                {translatedFile && (
                  <>
                    <button
                      className="btn btn-ghost editor-action-btn"
                      onClick={handleDownloadTranslation}
                    >
                      {t('editor.downloadTranslation')}
                    </button>
                    <button
                      className="btn btn-ghost editor-action-btn"
                      onClick={handleOpenTranslationLocation}
                    >
                      {t('editor.openFileLocation')}
                    </button>
                  </>
                )}
              </div>
            </aside>
          </div>
        </section>

        <section className="editor-panel editor-panel-full">
          <div className="editor-panel-header">
            <div>
              <p className="editor-panel-kicker">Original documents</p>
              <h3>{originalFiles.length === 1 ? '1 original file' : `${originalFiles.length} original files`}</h3>
              <p>Open any source document directly, or download it if you only need to review the file.</p>
            </div>
          </div>

          {originalFiles.length > 0 ? (
            <div className="editor-doc-list">
              {originalFiles.map((file, index) => {
                const ext = getExt(file.file_name);
                return (
                  <div className="editor-doc-row" key={file.id || `${file.file_path}-${index}`}>
                    <div className="editor-doc-copy">
                      <strong className="editor-doc-name">{file.file_name}</strong>
                      <div className="editor-doc-meta">
                        <span className="editor-doc-tag">Original</span>
                        {file.document_type_category_label && (
                          <span className="editor-doc-tag">{file.document_type_category_label}</span>
                        )}
                        {file.document_type_name && (
                          <span className="editor-doc-tag">{file.document_type_name}</span>
                        )}
                        {ext && <span className="editor-doc-tag">{ext.toUpperCase()}</span>}
                        {isWordDocument(file.file_name) && <span className="editor-doc-tag">Word</span>}
                      </div>
                    </div>

                    <div className="editor-doc-actions">
                      <button
                        className="btn btn-ghost btn-sm"
                        onClick={() => handleOpenOriginal(file)}
                        disabled={!isElectron}
                      >
                        Open
                      </button>
                      <button
                        className="btn btn-ghost btn-sm"
                        onClick={() => handleDownloadServerFile(file.file_path, file.file_name)}
                      >
                        Download
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          ) : (
            <div className="editor-empty-note">No original documents have been uploaded yet.</div>
          )}
        </section>
      </div>

      <div className="editor-workflow-note">
        <strong>How this page works</strong>
        <span>The originals stay separate, while the task uses one translation file named after the client. Keep the desktop app running while saving in your document editor so each save can sync back to the server.</span>
      </div>
    </div>
  );
}

// ── Main EditorPage ───────────────────────────────────────────────────────────
export default function EditorPage() {
  const { id }   = useParams();
  const { t }    = useTranslation();
  const { user } = useAuth();
  const { addToast } = useSocket();
  const navigate = useNavigate();

  const [task, setTask]       = useState(null);
  const [loading, setLoading] = useState(true);
  const [submittingReview, setSubmittingReview] = useState(false);

  const fetchTask = useCallback(async () => {
    try {
      const data = await api.getTask(id);
      setTask(data);
    } catch {
      navigate('/tasks');
    } finally {
      setLoading(false);
    }
  }, [id, navigate]);

  useEffect(() => { fetchTask(); }, [fetchTask]);

  async function handleSubmitForReview() {
    setSubmittingReview(true);
    try {
      await api.submitTask(id);
      addToast(t('tasks.taskSubmitted'), 'success');
      await fetchTask();
    } catch (error) {
      addToast(error.message, 'error');
    } finally {
      setSubmittingReview(false);
    }
  }

  if (loading) return <div className="empty-state"><p>{t('common.loading')}</p></div>;
  if (!task)   return null;

  const originalFiles  = task.files?.filter(f => f.file_type === 'original') || [];
  const translatedFile = task.files?.find(f => f.file_type === 'translated');
  const isAssignedWorker = (user?.role === 'admin' || user?.role === 'translator')
    && Number(task.assigned_to) === Number(user?.id);
  const canAdminSubmit = user?.role === 'admin' && ['assigned', 'in_progress', 'returned'].includes(task.status);

  // Back destination depends on role
  const backPath = user?.role === 'senior' ? `/tasks/${id}` : `/tasks/${id}`;

  return (
    <>
      {/* ── Topbar ──────────────────────────────────────────────────────── */}
      <div className="topbar editor-topbar">
        <div className="editor-topbar-main">
          <div className="editor-topbar-title-row">
            <button className="btn btn-ghost btn-sm" onClick={() => navigate(backPath)}>
              ← {t('common.back')}
            </button>
            <span className="topbar-title">
              Editor — #{String(task.id).padStart(4,'0')} {task.client_name}
            </span>
          </div>
          <div className="editor-pair-badge">
            {summarizeTranslationPairs(task)}
          </div>
        </div>

        <div className="topbar-actions">
          {(isAssignedWorker && task.status === 'in_progress') || canAdminSubmit ? (
            <button
              className="btn btn-primary btn-submit-review"
              onClick={handleSubmitForReview}
              disabled={submittingReview}
            >
              {submittingReview ? t('common.saving') : t('tasks.submitForReview')}
            </button>
          ) : null}
        </div>
      </div>

      <div className="editor-layout editor-layout-commands">
        <section className="editor-command-surface">
          <div className="editor-command-header">
            <div>
              <p className="editor-command-kicker">Translation command desk</p>
              <h2>Work on the files without exposing server folders</h2>
              <span>Only actions and sync status are shown here. The client downloads a safe local copy before opening the document editor.</span>
            </div>
            <div className="editor-task-badge">{task.status?.replace(/_/g, ' ') || 'task'}</div>
          </div>

          <ActionBar
            task={task}
            originalFiles={originalFiles}
            translatedFile={translatedFile}
            onRefresh={fetchTask}
            addToast={addToast}
            userRole={user?.role}
          />
        </section>
      </div>
    </>
  );
}
