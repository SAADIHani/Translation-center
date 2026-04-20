import React, { useEffect, useState, useRef, useCallback } from 'react';
import { useParams, useNavigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import mammoth from 'mammoth';
import { api, apiFetch } from '../api';
import { useSocket } from '../context/SocketContext';
import { useAuth } from '../context/AuthContext';
import { getFilesBaseUrl } from '../utils/serverConfig';

function fileUrl(filePath) {
  return `${getFilesBaseUrl()}/${filePath}`;
}

function getExt(fileName) {
  return (fileName || '').split('.').pop().toLowerCase();
}

// ── Read-only DOCX / HTML / text preview ────────────────────────────────────
function DocPreview({ filePath, fileName }) {
  const [html, setHtml]       = useState('');
  const [loading, setLoading] = useState(true);
  const [error, setError]     = useState('');

  useEffect(() => {
    if (!filePath) { setLoading(false); return; }
    setLoading(true); setError('');
    const url     = fileUrl(filePath);
    const fileExt = getExt(fileName);

    (async () => {
      try {
        const resp = await apiFetch(`/files/${filePath}`);
        if (!resp.ok) { setError(`HTTP ${resp.status}`); return; }

        if (fileExt === 'docx' || fileExt === 'doc') {
          const buf    = await resp.arrayBuffer();
          const result = await mammoth.convertToHtml({ arrayBuffer: buf });
          setHtml(result.value);
        } else if (fileExt === 'html' || fileExt === 'htm') {
          const text  = await resp.text();
          const match = text.match(/<body[^>]*>([\s\S]*)<\/body>/i);
          setHtml(match ? match[1] : text);
        } else {
          const text = await resp.text();
          setHtml(`<pre style="white-space:pre-wrap;font-size:13px">${text}</pre>`);
        }
      } catch (e) {
        setError(e.message);
      } finally {
        setLoading(false);
      }
    })();
  }, [filePath, fileName]);

  if (loading) return (
    <div style={{ display:'flex', alignItems:'center', justifyContent:'center', height:'100%', color:'var(--text-3)' }}>
      Loading preview...
    </div>
  );
  if (error) return (
    <div style={{ padding:20, color:'var(--red)', fontSize:13 }}>Preview error: {error}</div>
  );
  return (
    <div
      className="doc-content"
      style={{ padding:'20px 24px', overflowY:'auto', height:'100%' }}
      dangerouslySetInnerHTML={{ __html: html }}
    />
  );
}

// ── Panel wrapper ─────────────────────────────────────────────────────────────
function Panel({ title, badge, children }) {
  return (
    <div className="editor-panel" style={{ display:'flex', flexDirection:'column' }}>
      <div className="editor-panel-header">
        <span style={{ fontWeight:700 }}>{title}</span>
        {badge && <span style={{ fontSize:11, color:'var(--text-3)', fontStyle:'italic' }}>{badge}</span>}
      </div>
      <div style={{ flex:1, overflow:'hidden', minHeight:0 }}>
        {children}
      </div>
    </div>
  );
}

// ── Action buttons bar (shown above the translation panel) ───────────────────
function ActionBar({ task, originalFile, translatedFile, onRefresh, addToast, userRole }) {
  const { t } = useTranslation();
  const [wordStatus, setWordStatus] = useState('idle'); // idle | preparing | opening | watching
  const [lastSaved, setLastSaved]   = useState(null);
  const [previewKey, setPreviewKey] = useState(0);
  const [workflowLoading, setWorkflowLoading] = useState(false);
  const cleanupRef = useRef(null);

  const isElectron = !!window.electronAPI;
  const origExt    = getExt(originalFile?.file_name || '');

  // ── File watcher ────────────────────────────────────────────────────────
  const startWatching = useCallback(async (absPath) => {
    if (!isElectron || !absPath) return;
    await window.electronAPI.watchFile(task.id, absPath);
    setWordStatus('watching');

    const cleanup = window.electronAPI.onFileChanged(async ({ taskId }) => {
      if (String(taskId) !== String(task.id)) return;
      setLastSaved(new Date());
      addToast('Word saved - syncing...', 'success');
      try {
        const r    = await api.getTranslationAbsPath(task.id);
        const resp = await apiFetch(`/files/${r.filePath}`);
        if (resp.ok) {
          const blob = await resp.blob();
          const file = new File([blob], r.fileName, { type: blob.type });
          const fd   = new FormData();
          fd.append('file', file);
          await api.uploadTranslation(task.id, fd);
          setPreviewKey(k => k + 1);
          onRefresh();
        }
      } catch (e) {
        addToast('Sync error: ' + e.message, 'error');
      }
    });

    cleanupRef.current = cleanup;
  }, [task.id, isElectron, addToast, onRefresh]);

  // Cleanup on unmount
  useEffect(() => {
    return () => {
      if (cleanupRef.current) cleanupRef.current();
      if (isElectron) window.electronAPI.unwatchFile(task.id);
    };
  }, [task.id, isElectron]);

  // Auto-start watcher if translation DOCX already exists
  useEffect(() => {
    const ext = getExt(translatedFile?.file_name || '');
    if (!isElectron || !translatedFile || ext === 'pdf') return;
    api.getTranslationAbsPath(task.id)
      .then(r => { if (r.absPath) startWatching(r.absPath); })
      .catch(() => {});
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [translatedFile?.id]);

  // ── Open in Word ─────────────────────────────────────────────────────────
  async function handleOpenInWord() {
    if (!isElectron) {
      addToast('Open in Word only works in the desktop app', 'error');
      return;
    }
    setWordStatus('preparing');
    try {
      const prepared = await api.prepareTranslation(task.id);

      if (!prepared?.absPath) throw new Error('Could not prepare translation file');

      setWordStatus('opening');
      const result = await window.electronAPI.openInWord(prepared.absPath);
      if (result?.error) throw new Error(result.error);

      addToast('Opened in Word - save there, changes sync automatically', 'success');
      await onRefresh();
      await startWatching(prepared.absPath);
    } catch (err) {
      addToast(err.message, 'error');
      setWordStatus('idle');
    }
  }

  // ── Open /new/ folder ────────────────────────────────────────────────────
  async function handleOpenFolder() {
    if (!isElectron) {
      addToast('Open folder only works in the desktop app', 'error');
      return;
    }
    try {
      const { absFolderPath } = await api.getNewFolderAbsPath(task.id);
      const result = await window.electronAPI.openFolder(absFolderPath);
      if (result?.error) throw new Error(result.error);
    } catch (err) {
      addToast(err.message, 'error');
    }
  }

  // ── Open original file ───────────────────────────────────────────────────
  async function handleOpenOriginal() {
    if (!isElectron) {
      addToast('Open original only works in the desktop app', 'error');
      return;
    }
    if (!originalFile) {
      addToast('No original file uploaded', 'error');
      return;
    }
    try {
      const { absPath } = await api.getOriginalAbsPath(task.id);
      const result = await window.electronAPI.openInWord(absPath);
      if (result?.error) throw new Error(result.error);
    } catch (err) {
      addToast(err.message, 'error');
    }
  }

  const wordBtnLabel =
    wordStatus === 'preparing' ? 'Preparing...' :
    wordStatus === 'opening'   ? 'Opening Word...' :
    translatedFile             ? 'Open in Word' :
                                 'Create & Open in Word';

  const wordBtnDisabled = wordStatus === 'preparing' || wordStatus === 'opening';
  const canManageWorkflow = userRole === 'admin' || userRole === 'translator';

  async function handleStartTask() {
    setWorkflowLoading(true);
    try {
      await api.startTask(task.id);
      addToast('Task started', 'success');
      await onRefresh();
    } catch (err) {
      addToast(err.message, 'error');
    } finally {
      setWorkflowLoading(false);
    }
  }

  async function handleSubmitForReview() {
    setWorkflowLoading(true);
    try {
      await api.submitTask(task.id);
      addToast('Submitted for review', 'success');
      await onRefresh();
    } catch (err) {
      addToast(err.message, 'error');
    } finally {
      setWorkflowLoading(false);
    }
  }

  return (
    <div style={{
      display: 'flex',
      flexDirection: 'column',
      height: '100%',
    }}>
      {/* ── Two action buttons ───────────────────────────────────────── */}
      <div style={{
        display: 'flex',
        gap: 12,
        padding: '16px',
        borderBottom: '1px solid var(--border)',
        background: 'var(--bg-2)',
        flexShrink: 0,
        flexWrap: 'wrap',
        alignItems: 'center',
      }}>

        {/* Button 1: Open in Word — hidden for reception role */}
        {userRole !== 'reception' && (
          <button
            className="btn btn-primary"
            onClick={handleOpenInWord}
            disabled={wordBtnDisabled}
            style={{ display:'flex', alignItems:'center', gap:10, fontWeight:700, fontSize:14, padding:'10px 20px' }}
          >
            <span style={{ fontSize:20 }}>📝</span>
            {wordBtnLabel}
          </button>
        )}

        {/* Button 2: Open folder (for reception / all roles) */}
        <button
          className="btn btn-secondary"
          onClick={handleOpenFolder}
          style={{ display:'flex', alignItems:'center', gap:10, fontWeight:700, fontSize:14, padding:'10px 20px' }}
        >
          <span style={{ fontSize:20 }}>📁</span>
          Open Folder
        </button>

        {/* Button 3: Open original document */}
        {originalFile && (
          <button
            className="btn btn-secondary"
            onClick={handleOpenOriginal}
            style={{ display:'flex', alignItems:'center', gap:10, fontWeight:700, fontSize:14, padding:'10px 20px' }}
          >
            <span style={{ fontSize:20 }}>📄</span>
            Open Original
          </button>
        )}

        {canManageWorkflow && task.status === 'assigned' && (
          <button
            className="btn btn-primary"
            onClick={handleStartTask}
            disabled={workflowLoading}
            style={{ display:'flex', alignItems:'center', gap:10, fontWeight:700, fontSize:14, padding:'10px 20px' }}
          >
            <span style={{ fontSize:20 }}>▶</span>
            {t('tasks.startTask')}
          </button>
        )}

        {canManageWorkflow && task.status === 'in_progress' && (
          <button
            className="btn btn-success"
            onClick={handleSubmitForReview}
            disabled={workflowLoading}
            style={{ display:'flex', alignItems:'center', gap:10, fontWeight:700, fontSize:14, padding:'10px 20px' }}
          >
            <span style={{ fontSize:20 }}>✓</span>
            {t('tasks.submitForReview')}
          </button>
        )}

        {/* Watch status */}
        {wordStatus === 'watching' && (
          <div style={{ display:'flex', alignItems:'center', gap:6, fontSize:12, color:'var(--green)', marginLeft:4 }}>
            <span style={{
              width:8, height:8, borderRadius:'50%', background:'var(--green)',
              display:'inline-block', animation:'pulse 2s infinite',
            }} />
            Watching for saves
            {lastSaved && (
              <span style={{ color:'var(--text-3)', marginLeft:4 }}>
                - last sync {lastSaved.toLocaleTimeString()}
              </span>
            )}
          </div>
        )}

        {/* Download */}
        {translatedFile && (
          <a
            href={fileUrl(translatedFile.file_path)}
            download={translatedFile.file_name}
            className="btn btn-ghost btn-sm"
            style={{ textDecoration:'none', marginLeft:'auto' }}
          >
            ⬇ Download
          </a>
        )}
      </div>

      {/* ── Translation preview ────────────────────────────────────── */}
      <div style={{ flex:1, overflow:'hidden', minHeight:0 }}>
        {!translatedFile ? (
          <div className="empty-state" style={{ height:'100%' }}>
            <div className="empty-icon" style={{ fontSize:48 }}>📝</div>
            <p style={{ fontWeight:600, marginBottom:8 }}>No translation yet</p>
            <p style={{ color:'var(--text-3)', fontSize:13, marginBottom:20, textAlign:'center', maxWidth:340 }}>
              Click "Open in Word" to copy the original document into the new folder and start translating.
            </p>
          </div>
        ) : getExt(translatedFile.file_name) === 'pdf' ? (
          <iframe
            src={fileUrl(translatedFile.file_path)}
            style={{ width:'100%', height:'100%', border:'none' }}
            title="Translation PDF"
          />
        ) : (
          <DocPreview
            key={previewKey}
            filePath={translatedFile.file_path}
            fileName={translatedFile.file_name}
          />
        )}
      </div>

      {translatedFile && getExt(translatedFile.file_name) !== 'pdf' && (
        <div style={{
          padding:'6px 16px', fontSize:11, color:'var(--text-3)',
          borderTop:'1px solid var(--border)', background:'var(--bg-2)', flexShrink:0,
        }}>
          Preview updates automatically when you save in Word.
        </div>
      )}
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
  const [uploading, setUploading] = useState(false);
  const fileInputRef = useRef(null);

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

  async function handleUploadFile(file) {
    if (!file) return;
    setUploading(true);
    try {
      const fd = new FormData();
      fd.append('file', file);
      await api.uploadTranslation(id, fd);
      addToast('Uploaded successfully', 'success');
      await fetchTask();
    } catch (err) {
      addToast(err.message, 'error');
    } finally {
      setUploading(false);
    }
  }

  if (loading) return <div className="empty-state"><p>{t('common.loading')}</p></div>;
  if (!task)   return null;

  const originalFile   = task.files?.find(f => f.file_type === 'original');
  const translatedFile = task.files?.find(f => f.file_type === 'translated');
  const origExt        = getExt(originalFile?.file_name || '');
  const origIsPdf      = origExt === 'pdf';

  // Back destination depends on role
  const backPath = user?.role === 'senior' ? `/tasks/${id}` : `/tasks/${id}`;

  return (
    <>
      {/* ── Topbar ──────────────────────────────────────────────────────── */}
      <div className="topbar">
        <div style={{ display:'flex', alignItems:'center', gap:12 }}>
          <button className="btn btn-ghost btn-sm" onClick={() => navigate(backPath)}>
            ← {t('common.back')}
          </button>
          <span className="topbar-title">
            Editor — #{String(task.id).padStart(4,'0')} {task.client_name}
          </span>
          <span style={{
            fontSize:11, padding:'2px 8px', borderRadius:6, fontWeight:600,
            background:'var(--accent-dim)', color:'var(--accent)',
          }}>
            {task.source_language} → {task.target_language}
          </span>
        </div>

        <div className="topbar-actions">
          <input
            ref={fileInputRef}
            type="file"
            accept=".pdf,.docx,.doc,.txt,.odt,.html"
            style={{ display:'none' }}
            onChange={e => { handleUploadFile(e.target.files[0]); e.target.value = ''; }}
          />
          <button
            className="btn btn-ghost btn-sm"
            onClick={() => fileInputRef.current?.click()}
            disabled={uploading}
          >
            {uploading ? 'Uploading…' : '📎 Upload translation file'}
          </button>

          {originalFile && (
            <a
              href={fileUrl(originalFile.file_path)}
              download={originalFile.file_name}
              className="btn btn-ghost btn-sm"
              style={{ textDecoration:'none' }}
            >
              ⬇ Original
            </a>
          )}
        </div>
      </div>

      {/* ── Two-panel layout ────────────────────────────────────────────── */}
      <div className="editor-layout">

        {/* LEFT — Original (read-only) */}
        <Panel
          title="Original Document"
          badge={originalFile?.file_name || 'No file uploaded'}
        >
          {!originalFile ? (
            <div className="empty-state" style={{ height:'100%' }}>
              <div className="empty-icon">📄</div>
              <p>No original document</p>
            </div>
          ) : origIsPdf ? (
            <iframe
              src={fileUrl(originalFile.file_path)}
              style={{ width:'100%', height:'100%', border:'none' }}
              title="Original PDF"
            />
          ) : (
            <DocPreview filePath={originalFile.file_path} fileName={originalFile.file_name} />
          )}
        </Panel>

        {/* RIGHT — Translation with action buttons */}
        <Panel
          title="Translation"
          badge={translatedFile?.file_name || 'Not started'}
        >
          <ActionBar
            task={task}
            originalFile={originalFile}
            translatedFile={translatedFile}
            onRefresh={fetchTask}
            addToast={addToast}
            userRole={user?.role}
          />
        </Panel>

      </div>
    </>
  );
}
