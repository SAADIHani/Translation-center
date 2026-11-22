import React, { useEffect, useState, useRef, useCallback } from 'react';
import { useParams, useNavigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { api, apiFetch } from '../api';
import { useSocket } from '../context/SocketContext';
import { useAuth } from '../context/AuthContext';
import { summarizeTranslationPairs } from '../utils/translationPairs';
import { debugLog, serializeError } from '../utils/debugLog';
import { capitalizeFirst } from '../utils/textFormat';
import { getApiBaseUrl } from '../utils/serverConfig';
import {
  ensureFreshTranslationLocalCopy,
  getTranslationWorkspaceName,
  normalizeServerFilePath,
  syncPendingTranslationToServer,
  refreshTranslationWorkspace,
  submitTaskForReview,
  subscribeToTranslationSync,
  watchTranslationWorkspace,
} from '../utils/translationWorkspace';

function getExt(fileName) {
  return (fileName || '').split('.').pop().toLowerCase();
}

function isWordDocument(fileName) {
  const ext = getExt(fileName);
  return ext === 'doc' || ext === 'docx';
}

function formatSyncTime(value) {
  if (!value) return null;
  return new Date(value).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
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

function formatVersionDate(savedAt, locale) {
  if (!savedAt) return null;
  const date = new Date(savedAt);
  return Number.isNaN(date.getTime()) ? null : date.toLocaleString(locale, {
    dateStyle: 'medium',
    timeStyle: 'medium',
  });
}

function getVersionDownloadName(version) {
  const fileName = version.fileName || 'translation.docx';
  const extensionIndex = fileName.lastIndexOf('.');
  const date = version.savedAt ? new Date(version.savedAt) : null;
  const stamp = date && !Number.isNaN(date.getTime())
    ? date.toISOString().replace('T', ' ').replace(/[:.]/g, '-')
    : String(version.id).slice(0, 8);
  const suffix = ` - ${stamp}`;
  const name = extensionIndex > 0 ? fileName.slice(0, extensionIndex) : fileName;
  const extension = extensionIndex > 0 ? fileName.slice(extensionIndex) : '';
  return `${name.slice(0, 90)}${suffix}${extension}`;
}

function TranslationVersionHistory({ taskId, isElectron }) {
  const { t, i18n } = useTranslation();
  const [revision, setRevision] = useState(0);
  const [history, setHistory] = useState({ status: 'loading', versions: [] });
  const [visibleVersions, setVisibleVersions] = useState(10);
  const [downloading, setDownloading] = useState(null);
  const [downloadFailed, setDownloadFailed] = useState(null);
  const headingId = `translation-history-title-${taskId}`;

  useEffect(() => {
    const controller = new AbortController();
    api.getTranslationVersions(taskId, { signal: controller.signal })
      .then(({ versions }) => {
        if (!Array.isArray(versions)) throw new Error('Invalid version history');
        if (!controller.signal.aborted) setHistory({ status: 'ready', versions });
      })
      .catch(() => {
        if (!controller.signal.aborted) setHistory({ status: 'error', versions: [] });
      });
    return () => controller.abort();
  }, [taskId, revision]);

  function refreshHistory() {
    setHistory({ status: 'loading', versions: [] });
    setDownloadFailed(null);
    setRevision((value) => value + 1);
  }

  async function downloadVersion(version) {
    setDownloading(version.id);
    setDownloadFailed(null);
    try {
      const response = await api.downloadTranslationVersion(taskId, version.id);
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      await triggerBrowserDownload(response, getVersionDownloadName(version));
    } catch {
      setDownloadFailed(version.id);
    } finally {
      setDownloading(null);
    }
  }

  return (
    <section className="editor-history" aria-labelledby={headingId}>
      <div className="editor-panel-header">
        <div>
          <h3 id={headingId}>{t('editor.versionHistory', 'Previous saves')}</h3>
          <p>{t('editor.versionHistoryHelp', 'Download an earlier server version as a separate file. The current translation stays unchanged.')}</p>
        </div>
        <button
          type="button"
          className="btn btn-ghost btn-sm"
          onClick={refreshHistory}
          disabled={history.status === 'loading' || downloading !== null}
        >
          {t('common.refresh', 'Refresh')}
        </button>
      </div>
      {isElectron && <p className="editor-inline-note">{t('editor.versionLocalHelp', 'For local recovery, choose Open File Location → Saved copies. This folder appears after Tradexa captures a Word save.')}</p>}
      {history.status === 'loading' && <div className="editor-empty-note" role="status">{t('common.loading', 'Loading…')}</div>}
      {history.status === 'error' && <div className="editor-empty-note" role="alert">{t('editor.versionHistoryFailed', 'Could not load the previous saves from the server. Try refreshing.')}</div>}
      {history.status === 'ready' && history.versions.length === 0 && (
        <div className="editor-empty-note" role="status">
          {t('editor.versionHistoryEmpty', 'There are no previous server saves yet. When a new version replaces the current one, the previous version will appear here.')}
        </div>
      )}
      {history.versions.length > 0 && (
        <ul className="editor-doc-list editor-history-list">
          {history.versions.slice(0, visibleVersions).map((version) => {
            const date = formatVersionDate(version.savedAt, i18n.resolvedLanguage);
            const label = t('editor.versionDownload', 'Download copy');
            return (
              <li key={version.id} className="editor-doc-row">
                <div className="editor-doc-copy">
                  {date
                    ? <time className="editor-doc-name" dateTime={version.savedAt}>{date}</time>
                    : <span className="editor-doc-name">{t('editor.versionDateUnknown', 'Save date unknown')}</span>}
                  <span className="editor-inline-note"><bdi>{version.fileName}</bdi></span>
                  {downloadFailed === version.id && <span className="editor-inline-note" role="alert">{t('editor.versionDownloadFailed', 'Could not download this copy. Try again.')}</span>}
                </div>
                <div className="editor-doc-actions">
                  <button
                    type="button"
                    className="btn btn-ghost btn-sm"
                    onClick={() => downloadVersion(version)}
                    disabled={downloading !== null}
                    aria-label={[label, date, version.fileName].filter(Boolean).join(' — ')}
                  >
                    {downloading === version.id ? t('common.loading', 'Loading…') : label}
                  </button>
                </div>
              </li>
            );
          })}
        </ul>
      )}
      {history.versions.length > visibleVersions && (
        <button
          type="button"
          className="btn btn-ghost btn-sm editor-history-more"
          onClick={() => setVisibleVersions((visible) => visible + 10)}
        >
          {t('editor.versionShowOlder', 'Show older saves')}
        </button>
      )}
    </section>
  );
}

// ── Action buttons bar (shown above the translation panel) ───────────────────
function ActionBar({ task, originalFiles, translatedFile, onRefresh, addToast, userRole }) {
  const { t } = useTranslation();
  const [translationStatus, setTranslationStatus] = useState('idle');
  const [syncState, setSyncState] = useState(null);
  const [syncingManually, setSyncingManually] = useState(false);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [printing, setPrinting] = useState(null);
  const printInProgress = useRef(false);
  const historyId = `translation-history-${task.id}`;

  const isElectron = Boolean(window.electronAPI);
  const isReception = userRole === 'reception';
  const canPrint = isReception && Boolean(window.electronAPI?.printDocument);
  const hasOriginalFiles = originalFiles.length > 0;
  const translationWorkspaceName = getTranslationWorkspaceName(task);

  useEffect(() => {
    if (!isElectron || isReception) return undefined;
    return subscribeToTranslationSync(task.id, setSyncState);
  }, [isElectron, isReception, task.id]);

  async function getCurrentOriginal(file) {
    const latestTask = await api.getTask(task.id);
    const latestFile = latestTask.files?.find((entry) => entry.file_type === 'original'
      && (file.id ? entry.id === file.id : entry.file_path === file.file_path));
    if (!latestFile?.file_path || latestFile.file_exists === false) {
      throw new Error(t('editor.originalUnavailable', 'This original is no longer available on the server.'));
    }
    return latestFile;
  }

  async function getOriginalReference(file) {
    const desktop = window.electronAPI;
    const serverKey = getApiBaseUrl();
    const baseTaskId = `original-${task.id}-${file.id || 'file'}`;
    const snapshotId = `${baseTaskId}-${file.file_hash?.slice(0, 16) || 'unknown'}`;
    const identity = { taskId: snapshotId, serverKey, fileName: file.file_name };
    const existing = await desktop.getClientFile(identity);
    if (existing?.error) throw new Error(existing.error);
    if (existing?.exists && file.file_hash && existing.hash === file.file_hash) return existing;

    const response = await apiFetch(`/files/${normalizeServerFilePath(file.file_path)}`);
    if (!response.ok) throw new Error(`Could not download file (HTTP ${response.status})`);
    const bytes = await response.arrayBuffer();
    const saved = await desktop.saveClientFile({
      ...identity,
      // Keep any edits someone made to a reference copy, and open a fresh copy.
      taskId: existing?.exists ? `${snapshotId}-${Date.now()}` : snapshotId,
      bytes,
      expectedDownloadHash: file.file_hash || undefined,
      expectedLocalHash: null,
    });
    if (!saved?.ok) throw new Error(saved?.error || 'Could not save local reference copy');
    return saved;
  }

  // ── Open in desktop editor ───────────────────────────────────────────────
  async function handleOpenInWord() {
    if (!isElectron) {
      addToast(t('editor.openTranslationDesktopOnly', 'Opening the translation file only works in the desktop app'), 'error');
      return;
    }
    setTranslationStatus('preparing');
    try {
      const localCopy = await ensureFreshTranslationLocalCopy({
        taskId: task.id,
        workspaceName: translationWorkspaceName,
      });
      await watchTranslationWorkspace({ taskId: task.id, absPath: localCopy.absPath });

      setTranslationStatus('opening');
      const result = await window.electronAPI.openInWord(localCopy.absPath);
      if (result?.error) throw new Error(result.error);

      await onRefresh();
      addToast(t('editor.translationOpened', 'Translation file opened'), 'success');
    } catch (err) {
      debugLog('error', 'editor:open-translation:error', {
        error: serializeError(err),
      });
      addToast(err.message, 'error');
    } finally {
      setTranslationStatus('idle');
    }
  }

  // ── Open original file ───────────────────────────────────────────────────
  async function handleOpenOriginal(file) {
    if (!isElectron) {
      addToast(t('editor.openOriginalDesktopOnly', 'Open original only works in the desktop app'), 'error');
      return;
    }
    if (!file) {
      addToast(t('editor.noOriginalsUploaded', 'No original documents have been uploaded yet.'), 'error');
      return;
    }
    try {
      const localCopy = await getOriginalReference(await getCurrentOriginal(file));
      const result = await window.electronAPI.openInWord(localCopy.absPath);
      if (result?.error) throw new Error(result.error);
    } catch (err) {
      addToast(err.message, 'error');
    }
  }

  async function downloadServerFile({ file_path, file_name }) {
    const response = await apiFetch(`/files/${normalizeServerFilePath(file_path)}`);
    if (!response.ok) throw new Error(`Could not download file (HTTP ${response.status})`);
    await triggerBrowserDownload(response, file_name);
  }

  async function handleDownloadOriginal(file) {
    try {
      await downloadServerFile(await getCurrentOriginal(file));
    } catch (error) {
      addToast(error.message, 'error');
    }
  }

  async function handleDownloadTranslation() {
    try {
      const latestTask = isElectron && !isReception
        ? await syncPendingTranslationToServer(task.id)
        : await api.getTask(task.id);
      const latestFile = latestTask.files?.find((file) => file.file_type === 'translated');
      if (!latestFile?.file_path) throw new Error(t('editor.noTranslation'));
      await downloadServerFile(latestFile);
    } catch (error) {
      addToast(error.message, 'error');
    }
  }

  async function handlePrint(file) {
    if (!canPrint || printInProgress.current) return;
    printInProgress.current = true;
    setPrinting(file || 'translation');

    try {
      const latest = file
        ? await getCurrentOriginal(file)
        : (await api.getTask(task.id)).files?.find((entry) => entry.file_type === 'translated');
      if (!latest?.file_path || latest.file_exists === false || !latest.file_hash) {
        throw new Error(t('editor.printFileUnavailable', 'The current file could not be verified on the server.'));
      }

      const filePath = normalizeServerFilePath(latest.file_path).split('/').map(encodeURIComponent).join('/');
      const response = await apiFetch(`/files/${filePath}`);
      if (!response.ok) throw new Error(t('editor.printFileUnavailable', 'The current file could not be verified on the server.'));

      const result = await window.electronAPI.printDocument({
        fileName: latest.file_name,
        bytes: await response.arrayBuffer(),
        expectedHash: latest.file_hash,
      });
      if (!result?.ok) {
        throw new Error(result?.error || t('editor.printFailed', 'Could not open the document for printing.'));
      }
      if (result.mode === 'viewer') {
        addToast(t('editor.printViewerHelp', {
          shortcut: window.electronAPI.platform === 'darwin' ? '⌘+P' : 'Ctrl+P',
          defaultValue: 'The document opened in a viewer. Press {{shortcut}} there to print.',
        }), 'info');
      }
    } catch (error) {
      addToast(error.message || t('editor.printFailed', 'Could not open the document for printing.'), 'error');
    } finally {
      printInProgress.current = false;
      setPrinting(null);
    }
  }

  async function handleSyncNow() {
    setSyncingManually(true);
    try {
      await syncPendingTranslationToServer(task.id);
      await onRefresh();
      addToast(t('editor.syncUpToDate', 'All saved Word changes are up to date on the server.'), 'success');
    } catch (error) {
      addToast(error.message, 'error');
    } finally {
      setSyncingManually(false);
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
      let localCopy;
      let recoveryError;
      try {
        localCopy = await ensureFreshTranslationLocalCopy({
          taskId: task.id,
          workspaceName: translationWorkspaceName,
        });
        await watchTranslationWorkspace({ taskId: task.id, absPath: localCopy.absPath });
      } catch (error) {
        // Keep the working file accessible for recovery even if the server
        // cannot currently confirm it or a conflict prevents opening for edit.
        recoveryError = error;
        localCopy ||= await window.electronAPI.getClientFile({
          taskId: task.id,
          workspaceName: translationWorkspaceName,
          serverKey: getApiBaseUrl(),
          fileName: translatedFile.file_name,
        });
        if (!localCopy?.ok) throw recoveryError;
      }
      if (!localCopy?.folderPath) {
        throw new Error(t('editor.openFileLocationFailed'));
      }

      const result = await window.electronAPI.openFolder(localCopy.folderPath);
      if (result?.error) throw new Error(result.error);

      if (recoveryError) {
        addToast(t('editor.recoveryFolderOpened', 'The local file is available for recovery, but server sync could not be confirmed.'), 'warning');
      } else {
        addToast(t('editor.openFileLocationSuccess'), 'success');
      }
    } catch (error) {
      addToast(error.message || t('editor.openFileLocationFailed'), 'error');
    }
  }

  const wordBtnLabel =
    translationStatus === 'preparing' ? t('editor.preparingTranslation', 'Preparing translation file...') :
    translationStatus === 'opening'   ? t('editor.openingTranslation', 'Opening translation file...') :
    translatedFile                    ? t('editor.openTranslation', 'Open translation file') :
                                        t('editor.createTranslation', 'Create translation file');

  const wordBtnDisabled = translationStatus === 'preparing'
    || translationStatus === 'opening'
    || (!hasOriginalFiles && !translatedFile);

  const suggestedTranslationFileName = `${task.client_name || 'translation'}.doc`;
  const lastSyncTime = formatSyncTime(syncState?.savedAt);
  const isSaving = syncingManually || syncState?.status === 'saving';
  const hasSyncError = syncState?.status === 'error';
  const syncErrorMessage = typeof syncState?.error === 'string' ? syncState.error : syncState?.error?.message;
  const isWatching = syncState?.status === 'watching' || syncState?.status === 'saved';
  const translationSyncCopy = isReception
    ? translatedFile ? t('editor.syncReadyOnServer', 'The translation file is ready on the server.') : t('editor.noTranslation')
    : isSaving
      ? t('editor.syncSaving', 'Saving Word changes to the server…')
      : hasSyncError
        ? t('editor.syncError', 'The latest changes have not synced. Your local file is still on this computer.')
        : lastSyncTime
          ? t('editor.syncSavedAt', { time: lastSyncTime, defaultValue: 'Saved to the server at {{time}}' })
          : isWatching
            ? t('editor.syncWaitingForWord', 'Save in Word (Ctrl+S) to sync changes to the server.')
            : translatedFile
              ? t('editor.syncReadyOnServer', 'The translation file is ready on the server.')
              : hasOriginalFiles
                ? t('editor.syncWillBeCreated', 'A working translation file will be created for this task.')
                : t('editor.syncNeedsOriginals', 'Upload originals before creating a translation file.');

  const translationHelpCopy = isReception
    ? t('editor.receptionTranslationHelp', 'Use the latest translation saved on the server.')
    : originalFiles.length > 1
    ? t('editor.translationWorkspaceHelpMany', 'This task has multiple originals. Keep them separate below and work inside one translation file.')
    : t('editor.translationWorkspaceHelpSingle', 'Open the task translation file in your document editor and save there. The app uploads each save back to the server.');
  const translatedStatusLabel = isSaving
    ? t('common.saving')
    : hasSyncError
      ? t('editor.statusSyncFailed', 'Sync failed')
      : isWatching
        ? t('editor.statusLive', 'Live sync')
        : translatedFile
          ? t('editor.statusReady', 'Ready')
          : t('editor.statusPending', 'Pending');
  const originalFilesTitle = originalFiles.length === 1
    ? t('editor.originalDocumentsOne', '1 original file')
    : t('editor.originalDocumentsMany', { count: originalFiles.length, defaultValue: '{{count}} original files' });

  return (
    <div className="editor-command-stack">
      <div className="editor-overview-grid">
        <section className="editor-panel editor-panel-primary editor-panel-full">
          <div className="editor-panel-header">
            <div>
              <p className="editor-panel-kicker">{t('editor.translationWorkspaceKicker', 'Translation workspace')}</p>
              <h3>{t('editor.translationWorkspaceTitle', 'One working translation file')}</h3>
              <p>{translationHelpCopy}</p>
            </div>
            <span className={`editor-status-chip${isWatching && !isSaving ? ' is-live' : ''}`}>
              {translatedStatusLabel}
            </span>
          </div>

          <div className="editor-workspace-shell">
            <div className="editor-workspace-main">
              <div className="editor-status-list">
                <div className="editor-status-row">
                  <div className="editor-status-copy">
                    <strong>{capitalizeFirst(translatedFile?.file_name || suggestedTranslationFileName)}</strong>
                    <span role="status">
                      {translationSyncCopy}
                      {hasSyncError && !isSaving && syncErrorMessage ? ` ${syncErrorMessage}` : ''}
                    </span>
                  </div>
                  {translatedFile && (
                    <span className="editor-doc-tag">{getExt(translatedFile.file_name).toUpperCase()}</span>
                  )}
                </div>
              </div>
            </div>

            <aside className="editor-action-hub">
              <div className="editor-action-hub-copy">
                <span className="editor-action-hub-kicker">{t('editor.workspaceActionsKicker', 'Workspace actions')}</span>
                <strong>{t('editor.workspaceActionsLead', 'Keep every translation-file step in one place.')}</strong>
              </div>

              <div className="editor-action-list">
                {!isReception && (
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
                    {canPrint && (
                      <button
                        type="button"
                        className="btn btn-primary editor-action-btn"
                        onClick={() => handlePrint()}
                        disabled={printing !== null}
                      >
                        {printing === 'translation' ? t('common.loading') : t('editor.printTranslation', 'Print translation')}
                      </button>
                    )}
                    {isElectron && !isReception && (
                      <button
                        className="btn btn-ghost editor-action-btn"
                        onClick={handleSyncNow}
                        disabled={isSaving}
                      >
                        {t('editor.translationSyncNow', 'Sync Word saves now')}
                      </button>
                    )}
                    <button
                      className="btn btn-ghost editor-action-btn"
                      onClick={handleDownloadTranslation}
                      disabled={isSaving}
                    >
                      {t('editor.downloadTranslation')}
                    </button>
                    {!isReception && (
                      <button
                        className="btn btn-ghost editor-action-btn"
                        onClick={handleOpenTranslationLocation}
                      >
                        {t('editor.openFileLocation')}
                      </button>
                    )}
                  </>
                )}
                <button
                  type="button"
                  className="btn btn-ghost editor-action-btn"
                  onClick={() => setHistoryOpen((open) => !open)}
                  aria-expanded={historyOpen}
                  aria-controls={historyId}
                >
                  {t('editor.versionHistory', 'Previous saves')}
                </button>
              </div>
            </aside>
          </div>
          <div id={historyId} hidden={!historyOpen}>
            {historyOpen && <TranslationVersionHistory taskId={task.id} isElectron={isElectron && !isReception} />}
          </div>
        </section>

        <section className="editor-panel editor-panel-full">
          <div className="editor-panel-header">
            <div>
              <p className="editor-panel-kicker">{t('editor.originalDocumentsKicker', 'Original documents')}</p>
              <h3>{originalFilesTitle}</h3>
              {!isReception && (
                <p>{t('editor.originalReferenceHelp', 'Original files are for reference. Make and save your changes in the translation file.')}</p>
              )}
            </div>
          </div>

          {originalFiles.length > 0 ? (
            <div className="editor-doc-list">
              {originalFiles.map((file, index) => {
                const ext = getExt(file.file_name);
                return (
                  <div className="editor-doc-row" key={file.id || `${file.file_path}-${index}`}>
                    <div className="editor-doc-copy">
                      <strong className="editor-doc-name">{capitalizeFirst(file.file_name)}</strong>
                      <div className="editor-doc-meta">
                        <span className="editor-doc-tag">{t('editor.original', 'Original')}</span>
                        {file.document_type_category_label && (
                          <span className="editor-doc-tag">{capitalizeFirst(file.document_type_category_label)}</span>
                        )}
                        {file.document_type_name && (
                          <span className="editor-doc-tag">{capitalizeFirst(file.document_type_name)}</span>
                        )}
                        {ext && <span className="editor-doc-tag">{ext.toUpperCase()}</span>}
                        {isWordDocument(file.file_name) && <span className="editor-doc-tag">Word</span>}
                      </div>
                    </div>

                    <div className="editor-doc-actions">
                      {canPrint && (
                        <button
                          type="button"
                          className="btn btn-ghost btn-sm"
                          onClick={() => handlePrint(file)}
                          disabled={printing !== null}
                          aria-label={t('editor.printNamedDocument', { name: file.file_name, defaultValue: 'Print {{name}}' })}
                        >
                          {printing === file ? t('common.loading') : t('editor.print', 'Print')}
                        </button>
                      )}
                      <button
                        className="btn btn-ghost btn-sm"
                        onClick={() => handleOpenOriginal(file)}
                        disabled={!isElectron}
                      >
                        {t('editor.openOriginal', 'Open')}
                      </button>
                      <button
                        className="btn btn-ghost btn-sm"
                        onClick={() => handleDownloadOriginal(file)}
                      >
                        {t('common.download', 'Download')}
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          ) : (
            <div className="editor-empty-note">{t('editor.noOriginalsUploaded', 'No original documents have been uploaded yet.')}</div>
          )}
        </section>
      </div>

      {!isReception && (
        <div className="editor-workflow-note">
          <strong>{t('editor.workflowTitle', 'How this page works')}</strong>
          <span>{t('editor.workflowNote', 'The originals stay separate, while the task uses one translation file named after the client. Keep the desktop app running while saving in your document editor so each save can sync back to the server.')}</span>
        </div>
      )}
    </div>
  );
}

// ── Main EditorPage ───────────────────────────────────────────────────────────
export default function EditorPage() {
  const { id } = useParams();
  return <EditorTaskPage key={id} id={id} />;
}

function EditorTaskPage({ id }) {
  const { t }    = useTranslation();
  const { user } = useAuth();
  const { addToast, subscribe } = useSocket();
  const navigate = useNavigate();

  const [task, setTask]       = useState(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [submittingReview, setSubmittingReview] = useState(false);
  const [changingWorkState, setChangingWorkState] = useState(false);
  const currentRequest = useRef(0);
  const mounted = useRef(false);

  const fetchTask = useCallback(async ({ redirectOnError = false } = {}) => {
    if (!mounted.current) return null;
    const request = ++currentRequest.current;
    try {
      const data = await api.getTask(id);
      if (data.read_only) {
        navigate(`/tasks/${id}`, { replace: true });
        return null;
      }
      if (request !== currentRequest.current) return null;
      setTask(data);
      return data;
    } catch (error) {
      if (request === currentRequest.current) {
        if (redirectOnError) navigate('/tasks');
        else addToast(error.message || t('common.loadError'), 'error');
      }
      return null;
    } finally {
      if (request === currentRequest.current) setLoading(false);
    }
  }, [addToast, id, navigate, t]);

  useEffect(() => {
    mounted.current = true;
    fetchTask({ redirectOnError: true });
    return () => {
      mounted.current = false;
      currentRequest.current++;
    };
  }, [fetchTask]);

  useEffect(() => {
    if (user?.role !== 'reception') return undefined;
    return subscribe('task_updated', ({ taskId }) => {
      if (String(taskId) === String(id)) fetchTask();
    });
  }, [fetchTask, id, subscribe, user?.role]);

  async function handleSubmitForReview() {
    setSubmittingReview(true);
    try {
      await submitTaskForReview(id);
      addToast(t('tasks.taskSubmitted'), 'success');
      await fetchTask();
    } catch (error) {
      addToast(error.message, 'error');
    } finally {
      setSubmittingReview(false);
    }
  }

  async function handleChangeWorkState() {
    if (changingWorkState) return;
    const resuming = task.status === 'paused';
    setChangingWorkState(true);
    try {
      if (resuming) await api.resumeTask(id);
      else await api.pauseTask(id);
      await fetchTask();
      addToast(resuming ? t('tasks.taskResumed', 'Translation resumed') : t('tasks.taskPaused', 'Translation paused'), 'success');
    } catch (error) {
      addToast(error.message, 'error');
      await fetchTask();
    } finally {
      setChangingWorkState(false);
    }
  }

  async function handleRefresh() {
    setRefreshing(true);
    try {
      if (user?.role !== 'reception') await refreshTranslationWorkspace(id);
      const refreshedTask = await fetchTask();
      if (refreshedTask) {
        addToast(t('editor.workspaceRefreshed', 'Workspace refreshed with the latest task and file data'), 'success');
      }
    } catch (error) {
      addToast(error.message || t('common.loadError'), 'error');
    } finally {
      setRefreshing(false);
    }
  }

  if (loading) return <div className="empty-state"><p>{t('common.loading')}</p></div>;
  if (!task)   return null;

  const originalFiles  = task.files?.filter(f => f.file_type === 'original') || [];
  const translatedFile = task.files?.find(f => f.file_type === 'translated');
  const isReception = user?.role === 'reception';
  const isAssignedWorker = ['admin', 'translator', 'senior'].includes(user?.role)
    && Number(task.assigned_to) === Number(user?.id);
  const canAdminSubmit = user?.role === 'admin' && ['assigned', 'in_progress', 'returned'].includes(task.status);
  const canChangeWorkState = (isAssignedWorker || user?.role === 'admin')
    && ['in_progress', 'paused'].includes(task.status);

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
              {isReception ? t('editor.receptionTitle', 'Documents and printing') : t('editor.pageTitle', 'Editor')} — #{String(task.id).padStart(4,'0')} {capitalizeFirst(task.client_name)}
            </span>
          </div>
          <div className="editor-pair-badge">
            {summarizeTranslationPairs(task)}
          </div>
        </div>

        <div className="topbar-actions">
          <button
            className="btn btn-ghost btn-sm"
            onClick={handleRefresh}
            disabled={refreshing}
          >
            ↻ {refreshing ? t('common.loading') : t('common.refresh')}
          </button>
          {canChangeWorkState && (
            <button
              className={task.status === 'paused' ? 'btn btn-primary btn-sm' : 'btn btn-ghost btn-sm'}
              onClick={handleChangeWorkState}
              disabled={changingWorkState || submittingReview}
            >
              {task.status === 'paused' ? t('tasks.resumeTask', 'Resume translation') : t('tasks.pauseTask', 'Pause translation')}
            </button>
          )}
          {(isAssignedWorker && task.status === 'in_progress') || canAdminSubmit ? (
            <button
              className="btn btn-primary btn-submit-review"
              onClick={handleSubmitForReview}
              disabled={submittingReview || changingWorkState}
            >
              {submittingReview ? t('common.saving') : t('tasks.submitForReview')}
            </button>
          ) : null}
        </div>
      </div>

      <div className="editor-layout editor-layout-commands">
        <div className="editor-inline-note">{t('tasks.creationDate')}: {new Date(task.created_at).toLocaleDateString()}</div>
        <section className="editor-command-surface">
          <div className="editor-command-header">
            <div>
              {isReception ? (
                <>
                  <p className="editor-command-kicker">{t('tasks.files', 'Files')}</p>
                  <h2>{t('editor.receptionTitle', 'Documents and printing')}</h2>
                  <span>{window.electronAPI?.printDocument
                    ? t('editor.receptionPrintHelp', 'Print or download the originals and the latest translation saved on the server.')
                    : t('editor.printDesktopOnly', 'Open this page in the desktop app to print, or download the documents here.')}</span>
                </>
              ) : (
                <>
                  <p className="editor-command-kicker">{t('editor.commandKicker', 'Translation command desk')}</p>
                  <h2>{t('editor.commandTitle', 'Work on the files without exposing server folders')}</h2>
                  <span>{t('editor.commandLead', 'Only actions and sync status are shown here. The client downloads a safe local copy before opening the document editor.')}</span>
                </>
              )}
            </div>
            <div className="editor-task-badge">{t(`status.${task.status}`, capitalizeFirst(task.status?.replace(/_/g, ' ') || 'task'))}</div>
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
