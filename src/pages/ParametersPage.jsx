import React, { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import i18n from '../i18n';
import { useSocket } from '../context/SocketContext';
import { getServerBaseUrl, setServerBaseUrl, loadRuntimeInfo, isServiceManagedRuntime } from '../utils/serverConfig';
import { resetConnection } from '../components/ConnectionGate';
import { api, apiFetch } from '../api';
import { useAuth } from '../context/AuthContext';

export default function ParametersPage() {
  const { t } = useTranslation();
  const { addToast } = useSocket();
  const { user, updateLanguage } = useAuth();
  const [serverUrl, setServerUrlState] = useState('');
  const [activationKey, setActivationKey] = useState('');
  const [activationInfo, setActivationInfo] = useState({ machineId: '', isActivated: false, isTrialActive: false, remainingTrialDays: 0, trialDurationDays: 30 });
  const [savingConfig, setSavingConfig] = useState(false);
  const [activating, setActivating] = useState(false);
  const [serviceManagedMode, setServiceManagedMode] = useState(false);

  // System tab state (admin only)
  const isStrictAdmin = user?.role === 'admin';
  const [diag, setDiag] = useState(null);
  const [diagLoading, setDiagLoading] = useState(false);
  const [installSecret, setInstallSecretValue] = useState('');
  const [secretBusy, setSecretBusy] = useState(false);
  const [backupBusy, setBackupBusy] = useState(false);
  const [restoreBusy, setRestoreBusy] = useState(false);

  // Change-password (every user)
  const [pwCurrent, setPwCurrent] = useState('');
  const [pwNew, setPwNew] = useState('');
  const [pwConfirm, setPwConfirm] = useState('');
  const [pwBusy, setPwBusy] = useState(false);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      await loadRuntimeInfo();
      if (cancelled) return;
      setServiceManagedMode(isServiceManagedRuntime());
      setServerUrlState(getServerBaseUrl());
      loadActivationInfo();
      if (user?.role === 'admin') {
        loadDiagnostics();
      }
    })();
    return () => { cancelled = true; };
  }, [user?.role]);

  async function loadActivationInfo() {
    try {
      const info = await window.electronAPI?.getActivationInfo?.();
      if (info) setActivationInfo(info);
    } catch {
      addToast(t('parameters.activationLoadFailed'), 'error');
    }
  }

  async function loadDiagnostics() {
    setDiagLoading(true);
    try {
      const d = await api.getDiagnostics();
      setDiag(d);
    } catch (e) {
      addToast(e.message || t('parameters.diagFailed'), 'error');
    } finally {
      setDiagLoading(false);
    }
  }

  async function loadInstallSecret() {
    try {
      const r = await api.getInstallSecretValue();
      setInstallSecretValue(r.secret || '');
    } catch {
      // service mode only — fine to ignore in standalone
    }
  }

  async function handleRotateSecret() {
    if (!window.confirm(t('parameters.rotateSecretConfirm'))) return;
    setSecretBusy(true);
    try {
      const r = await api.rotateInstallSecret();
      setInstallSecretValue(r.secret);
      addToast(t('parameters.rotateSecretSuccess'), 'success');
    } catch (e) {
      addToast(e.message || t('parameters.rotateSecretFailed'), 'error');
    } finally {
      setSecretBusy(false);
    }
  }

  async function handleCopySecret() {
    if (!installSecret) return;
    try {
      await navigator.clipboard.writeText(installSecret);
      addToast(t('parameters.copySuccess'), 'success');
    } catch {
      addToast(t('parameters.copyFailed'), 'error');
    }
  }

  async function handleDownloadBackup() {
    setBackupBusy(true);
    try {
      const res = await apiFetch('/admin/backup');
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const blob = await res.blob();
      const stamp = new Date().toISOString().replace(/[:.]/g, '-');
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `translation-center-backup-${stamp}.db`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
      addToast(t('parameters.backupSuccess'), 'success');
    } catch (e) {
      addToast(e.message || t('parameters.backupFailed'), 'error');
    } finally {
      setBackupBusy(false);
    }
  }

  async function handleRestore(e) {
    const file = e.target.files?.[0];
    e.target.value = ''; // allow re-picking same file
    if (!file) return;
    if (!window.confirm(t('parameters.restoreConfirm', { name: file.name }))) return;
    setRestoreBusy(true);
    try {
      const fd = new FormData();
      fd.append('file', file);
      const res = await apiFetch('/admin/restore', { method: 'POST', body: fd });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body.message || body.error || `HTTP ${res.status}`);
      addToast(t('parameters.restoreSuccess'), 'success');
      // The server exits to apply the restore; force a reload after a short pause.
      setTimeout(() => window.location.reload(), 3000);
    } catch (err) {
      addToast(err.message || t('parameters.restoreFailed'), 'error');
    } finally {
      setRestoreBusy(false);
    }
  }

  async function handleChangePassword(e) {
    if (e?.preventDefault) e.preventDefault();
    if (!pwCurrent || !pwNew || !pwConfirm) {
      addToast(t('parameters.pwAllRequired'), 'error');
      return;
    }
    if (pwNew.length < 6) {
      addToast(t('parameters.pwTooShort'), 'error');
      return;
    }
    if (pwNew !== pwConfirm) {
      addToast(t('parameters.pwMismatch'), 'error');
      return;
    }
    if (pwNew === pwCurrent) {
      addToast(t('parameters.pwSame'), 'error');
      return;
    }
    setPwBusy(true);
    try {
      await api.changePassword(pwCurrent, pwNew);
      setPwCurrent(''); setPwNew(''); setPwConfirm('');
      addToast(t('parameters.pwChanged'), 'success');
    } catch (err) {
      addToast(err.message || t('parameters.pwFailed'), 'error');
    } finally {
      setPwBusy(false);
    }
  }

  async function handleSaveConfig() {
    setSavingConfig(true);
    try {
      setServerBaseUrl(serverUrl);
      addToast(t('parameters.configSaved'), 'success');
    } finally {
      setSavingConfig(false);
    }
  }

  async function handleCopyActivationId() {
    if (!activationInfo.machineId) return;
    try {
      await navigator.clipboard.writeText(activationInfo.machineId);
      addToast(t('parameters.copySuccess'), 'success');
    } catch {
      addToast(t('parameters.copyFailed'), 'error');
    }
  }

  async function handleActivate() {
    const key = activationKey.trim().toUpperCase();
    if (!key) {
      addToast(t('parameters.activationKeyRequired'), 'error');
      return;
    }

    setActivating(true);
    try {
      const ok = await window.electronAPI?.validateActivationKey?.(key);
      if (!ok) {
        addToast(t('parameters.activationFailed'), 'error');
        return;
      }
      setActivationKey('');
      await loadActivationInfo();
      addToast(t('parameters.activationSuccess'), 'success');
    } catch {
      addToast(t('parameters.activationFailed'), 'error');
    } finally {
      setActivating(false);
    }
  }

  return (
    <>
      <div className="topbar parameters-topbar">
        <div>
          <span className="topbar-title">{t('parameters.title')}</span>
          <p className="parameters-topbar-subtitle">{t('parameters.subtitle')}</p>
        </div>
      </div>

      <div className="page-body">
        <div className="parameters-grid">
          <div className="card parameters-card">
            <div className="card-header">
              <div>
                <div className="card-title">{t('parameters.languageTitle')}</div>
                <div className="card-subtitle">{t('parameters.languageSubtitle')}</div>
              </div>
            </div>

            <div className="form-group">
              <label className="form-label">{t('parameters.language')}</label>
              <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                {['en', 'fr', 'ar'].map((lang) => {
                  const active = (user?.preferred_language || i18n.language) === lang;
                  return (
                    <button
                      key={lang}
                      type="button"
                      className={`btn ${active ? 'btn-primary' : 'btn-ghost'}`}
                      style={{ minWidth: 90, justifyContent: 'center' }}
                      onClick={() => {
                        if (updateLanguage) updateLanguage(lang);
                        else {
                          i18n.changeLanguage(lang);
                          try { localStorage.setItem('tc_lang', lang); } catch {}
                        }
                      }}
                    >
                      {t(`parameters.lang_${lang}`)}
                    </button>
                  );
                })}
              </div>
              <div className="form-hint">{t('parameters.languageHint')}</div>
            </div>
          </div>

          <div className="card parameters-card">
            <div className="card-header">
              <div>
                <div className="card-title">{t('parameters.pwTitle')}</div>
                <div className="card-subtitle">{t('parameters.pwSubtitle')}</div>
              </div>
            </div>

            <form onSubmit={handleChangePassword} autoComplete="off">
              <div className="form-group">
                <label className="form-label">{t('parameters.pwCurrent')}</label>
                <input
                  className="input"
                  type="password"
                  autoComplete="current-password"
                  value={pwCurrent}
                  onChange={(e) => setPwCurrent(e.target.value)}
                />
              </div>

              <div className="form-group">
                <label className="form-label">{t('parameters.pwNew')}</label>
                <input
                  className="input"
                  type="password"
                  autoComplete="new-password"
                  value={pwNew}
                  onChange={(e) => setPwNew(e.target.value)}
                />
                <div className="form-hint">{t('parameters.pwHint')}</div>
              </div>

              <div className="form-group">
                <label className="form-label">{t('parameters.pwConfirm')}</label>
                <input
                  className="input"
                  type="password"
                  autoComplete="new-password"
                  value={pwConfirm}
                  onChange={(e) => setPwConfirm(e.target.value)}
                />
              </div>

              <div className="parameters-actions">
                <button
                  className="btn btn-primary"
                  type="submit"
                  disabled={pwBusy || !pwCurrent || !pwNew || !pwConfirm}
                >
                  {pwBusy ? t('common.loading') : t('parameters.pwChangeBtn')}
                </button>
              </div>
            </form>
          </div>

          <div className="card parameters-card">
            <div className="card-header">
              <div>
                <div className="card-title">{t('parameters.serverTitle')}</div>
                <div className="card-subtitle">{t('parameters.serverSubtitle')}</div>
              </div>
            </div>

            <div className="form-group">
              <label className="form-label">{t('parameters.serverUrl')}</label>
              <input
                className="input"
                value={serverUrl}
                onChange={(e) => setServerUrlState(e.target.value)}
                placeholder={t('parameters.serverUrlPlaceholder')}
                disabled={serviceManagedMode}
              />
              <div className="form-hint">{serviceManagedMode ? t('parameters.serverUrlServiceManagedHint') : t('parameters.serverUrlHint')}</div>
            </div>

            <div className="parameters-actions">
              <button className="btn btn-primary" onClick={handleSaveConfig} disabled={savingConfig || serviceManagedMode}>
                {savingConfig ? t('common.saving') : t('parameters.saveConfig')}
              </button>
              <button
                className="btn btn-ghost"
                type="button"
                onClick={() => {
                  if (window.confirm(t('parameters.resetConnectionConfirm'))) {
                    resetConnection();
                  }
                }}
              >
                {t('parameters.resetConnection')}
              </button>
            </div>
          </div>

          <div className="card parameters-card">
            <div className="card-header">
              <div>
                <div className="card-title">{t('parameters.activationTitle')}</div>
                <div className="card-subtitle">{t('parameters.activationSubtitle')}</div>
              </div>
              <span className={`badge ${activationInfo.isActivated ? 'badge-validated' : 'badge-returned'}`}>
                {activationInfo.isActivated ? t('parameters.activated') : t('parameters.notActivated')}
              </span>
            </div>

            {!activationInfo.isActivated && (
              <div className="parameters-trial-banner">
                {activationInfo.isTrialActive
                  ? t('parameters.trialActive', { days: activationInfo.remainingTrialDays, total: activationInfo.trialDurationDays })
                  : t('parameters.trialExpired')}
              </div>
            )}

            {!activationInfo.isActivated && (
              <>
                <div className="form-group">
                  <label className="form-label">{t('parameters.activationId')}</label>
                  <div className="parameters-inline-row">
                    <input className="input" value={activationInfo.machineId} readOnly placeholder={t('parameters.activationId')} />
                    <button className="btn btn-ghost" onClick={handleCopyActivationId} type="button">
                      {t('parameters.copyId')}
                    </button>
                  </div>
                </div>

                <div className="form-group">
                  <label className="form-label">{t('parameters.activationKey')}</label>
                  <input
                    className="input"
                    value={activationKey}
                    onChange={(e) => setActivationKey(e.target.value.toUpperCase())}
                    placeholder={t('parameters.activationKeyPlaceholder')}
                  />
                  <div className="form-hint">{t('parameters.activationHint')}</div>
                </div>

                <div className="parameters-actions">
                  <button className="btn btn-primary" onClick={handleActivate} disabled={activating}>
                    {activating ? t('common.saving') : t('parameters.activate')}
                  </button>
                </div>
                </>
            )}
          </div>

          {isStrictAdmin && (
            <div className="card parameters-card">
              <div className="card-header">
                <div>
                  <div className="card-title">{t('parameters.systemTitle')}</div>
                  <div className="card-subtitle">{t('parameters.systemSubtitle')}</div>
                </div>
                <button
                  className="btn btn-ghost"
                  type="button"
                  onClick={loadDiagnostics}
                  disabled={diagLoading}
                >
                  {diagLoading ? t('common.loading') : t('parameters.refresh')}
                </button>
              </div>

              {diag && (
                <div className="form-group" style={{ marginBottom: 16 }}>
                  <label className="form-label">{t('parameters.diagnostics')}</label>
                  <div style={{ background: '#f8fafc', border: '1px solid #e2e8f0', borderRadius: 8, padding: 12, fontSize: 13, color: '#334155' }}>
                    <div><strong>{t('parameters.mode')}:</strong> {diag.server.mode}</div>
                    <div><strong>{t('parameters.host')}:</strong> {diag.server.hostname} ({diag.server.platform}/{diag.server.arch})</div>
                    <div><strong>{t('parameters.uptime')}:</strong> {Math.floor(diag.server.uptimeSeconds / 60)} min</div>
                    <div><strong>{t('parameters.memory')}:</strong> {diag.server.memoryMB} MB</div>
                    <div><strong>{t('parameters.dataDir')}:</strong> <code style={{ fontSize: 12 }}>{diag.paths.dataDir}</code></div>
                    <div><strong>{t('parameters.dbSize')}:</strong> {diag.files.database.exists ? `${(diag.files.database.size / 1024 / 1024).toFixed(2)} MB` : t('parameters.missing')}</div>
                    <div><strong>{t('parameters.counts')}:</strong> {diag.counts.users || 0} users · {diag.counts.tasks || 0} tasks · {diag.counts.payments || 0} payments · {diag.counts.sessions || 0} sessions</div>
                  </div>
                </div>
              )}

              {/* Install secret is intentionally not displayed in the UI.
                  Admins can retrieve it from the server via
                  `npm run service:show-secret` or the install-secret file. */}

              <div className="parameters-actions" style={{ flexWrap: 'wrap', gap: 8 }}>
                <button
                  className="btn btn-primary"
                  type="button"
                  onClick={handleDownloadBackup}
                  disabled={backupBusy}
                >
                  {backupBusy ? t('common.loading') : t('parameters.downloadBackup')}
                </button>

                <label className={`btn btn-ghost ${restoreBusy ? 'is-disabled' : ''}`} style={{ marginBottom: 0 }}>
                  {restoreBusy ? t('common.loading') : t('parameters.restoreBackup')}
                  <input
                    type="file"
                    accept=".db,application/octet-stream"
                    onChange={handleRestore}
                    disabled={restoreBusy}
                    style={{ display: 'none' }}
                  />
                </label>

                {/* Rotate install secret is intentionally hidden from the UI.
                    Operators should use the server-side script if rotation is
                    ever needed. */}
              </div>
              <div className="form-hint" style={{ marginTop: 8 }}>
                {t('parameters.systemFooter')}
              </div>
            </div>
          )}
        </div>
      </div>
    </>
  );
}
