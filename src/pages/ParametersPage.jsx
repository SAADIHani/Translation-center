import React, { useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import i18n from '../i18n';
import { useSocket } from '../context/SocketContext';
import { getServerBaseUrl, getStoredServerBaseUrl, setServerBaseUrl, loadRuntimeInfo, isClientInstallRuntime, isServiceManagedRuntime, prepareServerBaseUrl } from '../utils/serverConfig';
import { resetConnection } from '../components/ConnectionGate';
import { api, apiFetch } from '../api';
import { useAuth } from '../context/AuthContext';
import { buildDocumentTypeGroups } from '../utils/documentTypes';

export default function ParametersPage() {
  const { t } = useTranslation();
  const { addToast } = useSocket();
  const { user, updateLanguage, updateTheme } = useAuth();
  const [serverUrl, setServerUrlState] = useState('');
  const [activationKey, setActivationKey] = useState('');
  const [activationInfo, setActivationInfo] = useState({ machineId: '', isActivated: false, isTrialActive: false, remainingTrialDays: 0, trialDurationDays: 30 });
  const [savingConfig, setSavingConfig] = useState(false);
  const [activating, setActivating] = useState(false);
  const [serviceManagedMode, setServiceManagedMode] = useState(false);
  const [clientInstallMode, setClientInstallMode] = useState(false);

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
  const [deliveryCompanies, setDeliveryCompanies] = useState([]);
  const [deliveryCompanyName, setDeliveryCompanyName] = useState('');
  const [editingDeliveryCompanyId, setEditingDeliveryCompanyId] = useState(null);
  const [deliveryBusy, setDeliveryBusy] = useState(false);
  const [documentCatalog, setDocumentCatalog] = useState({ categories: [], items: [] });
  const [documentTypeCategoryKey, setDocumentTypeCategoryKey] = useState('');
  const [documentTypeName, setDocumentTypeName] = useState('');
  const [editingDocumentTypeId, setEditingDocumentTypeId] = useState(null);
  const [documentTypeBusy, setDocumentTypeBusy] = useState(false);
  const documentTypesByCategory = useMemo(
    () => buildDocumentTypeGroups(documentCatalog),
    [documentCatalog],
  );
  const canEditServerConfig = !window.electronAPI || clientInstallMode;
  const showActivationCard = !clientInstallMode || !activationInfo.isActivated;

  useEffect(() => {
    let cancelled = false;
    (async () => {
      await loadRuntimeInfo();
      if (cancelled) return;
      setServiceManagedMode(isServiceManagedRuntime());
      setClientInstallMode(isClientInstallRuntime());
      setServerUrlState(isClientInstallRuntime() ? (getStoredServerBaseUrl() || '') : getServerBaseUrl());
      loadActivationInfo();
      loadDeliveryCompanies();
      loadDocumentTypes();
      if (user?.role === 'admin') {
        loadDiagnostics();
      }
    })();
    return () => { cancelled = true; };
  }, [user?.role]);

  async function loadActivationInfo() {
    try {
      if (isClientInstallRuntime()) {
        const info = await api.getActivationStatus();
        if (info) setActivationInfo(info);
        return;
      }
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

  async function loadDeliveryCompanies() {
    try {
      const companies = await api.getDeliveryCompanies();
      setDeliveryCompanies(companies);
    } catch (_) {
      // Settings should still load if this list fails.
    }
  }

  async function loadDocumentTypes() {
    try {
      const catalog = await api.getDocumentTypes();
      setDocumentCatalog(catalog);
      setDocumentTypeCategoryKey((current) => current || catalog.categories?.[0]?.key || '');
    } catch (_) {
      // Settings should still load if this list fails.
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
    const nextPassword = pwNew.trim();
    const confirmPassword = pwConfirm.trim();
    if (!pwCurrent || !nextPassword || !confirmPassword) {
      addToast(t('parameters.pwAllRequired'), 'error');
      return;
    }
    if (nextPassword.length < 6) {
      addToast(t('parameters.pwTooShort'), 'error');
      return;
    }
    if (nextPassword !== confirmPassword) {
      addToast(t('parameters.pwMismatch'), 'error');
      return;
    }
    if (nextPassword === pwCurrent) {
      addToast(t('parameters.pwSame'), 'error');
      return;
    }
    setPwBusy(true);
    try {
      await api.changePassword(pwCurrent, nextPassword);
      setPwCurrent(''); setPwNew(''); setPwConfirm('');
      addToast(t('parameters.pwChanged'), 'success');
    } catch (err) {
      addToast(err.message || t('parameters.pwFailed'), 'error');
    } finally {
      setPwBusy(false);
    }
  }

  async function handleSaveConfig() {
    const prepared = prepareServerBaseUrl(serverUrl);
    if (!prepared.ok) {
      addToast(
        prepared.reason === 'scheme'
          ? t('connectionGate.errorUrlScheme')
          : t('connectionGate.errorUrlInvalid'),
        'error'
      );
      return;
    }

    setSavingConfig(true);
    try {
      setServerBaseUrl(prepared.normalized);
      setServerUrlState(prepared.normalized);
      addToast(t('parameters.configSaved'), 'success');
    } finally {
      setSavingConfig(false);
    }
  }

  async function handleCopyActivationId() {
    if (!activationInfo.machineId) return;
    try {
      await navigator.clipboard.writeText(activationInfo.machineId);
      addToast(t('parameters.copyDeviceSuccess'), 'success');
    } catch {
      addToast(t('parameters.copyFailed'), 'error');
    }
  }

  async function handleCopyActivationKey() {
    if (!activationInfo.activationKey) return;
    try {
      await navigator.clipboard.writeText(activationInfo.activationKey);
      addToast(t('parameters.copyKeySuccess'), 'success');
    } catch {
      addToast(t('parameters.copyFailed'), 'error');
    }
  }

  async function handleActivate() {
    if (clientInstallMode) return;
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

  async function handleSaveDeliveryCompany() {
    if (!deliveryCompanyName.trim()) {
      addToast(t('parameters.deliveryCompanyRequired', 'Delivery company name is required'), 'error');
      return;
    }
    setDeliveryBusy(true);
    try {
      if (editingDeliveryCompanyId) {
        await api.updateDeliveryCompany(editingDeliveryCompanyId, { name: deliveryCompanyName });
        addToast(t('parameters.deliveryCompanyUpdated', 'Delivery company updated'), 'success');
      } else {
        await api.createDeliveryCompany({ name: deliveryCompanyName });
        addToast(t('parameters.deliveryCompanyCreated', 'Delivery company added'), 'success');
      }
      setDeliveryCompanyName('');
      setEditingDeliveryCompanyId(null);
      await loadDeliveryCompanies();
    } catch (error) {
      addToast(error.message || t('common.saveFailed', 'Save failed'), 'error');
    } finally {
      setDeliveryBusy(false);
    }
  }

  async function handleDeleteDeliveryCompany(company) {
    if (!window.confirm(t('parameters.deleteDeliveryCompanyConfirm', { name: company.name }))) return;
    setDeliveryBusy(true);
    try {
      await api.deleteDeliveryCompany(company.id);
      addToast(t('parameters.deliveryCompanyDeleted', 'Delivery company deleted'), 'success');
      if (editingDeliveryCompanyId === company.id) {
        setEditingDeliveryCompanyId(null);
        setDeliveryCompanyName('');
      }
      await loadDeliveryCompanies();
    } catch (error) {
      addToast(error.message, 'error');
    } finally {
      setDeliveryBusy(false);
    }
  }

  async function handleSaveDocumentType() {
    if (!documentTypeCategoryKey) {
      addToast(t('parameters.documentTypeCategoryRequired', 'Choose a document category'), 'error');
      return;
    }
    if (!documentTypeName.trim()) {
      addToast(t('parameters.documentTypeNameRequired', 'Document name is required'), 'error');
      return;
    }

    setDocumentTypeBusy(true);
    try {
      if (editingDocumentTypeId) {
        await api.updateDocumentType(editingDocumentTypeId, {
          category_key: documentTypeCategoryKey,
          name: documentTypeName,
        });
        addToast(t('parameters.documentTypeUpdated', 'Document updated'), 'success');
      } else {
        await api.createDocumentType({
          category_key: documentTypeCategoryKey,
          name: documentTypeName,
        });
        addToast(t('parameters.documentTypeCreated', 'Document added'), 'success');
      }
      setDocumentTypeName('');
      setEditingDocumentTypeId(null);
      await loadDocumentTypes();
    } catch (error) {
      addToast(error.message || t('common.saveFailed', 'Save failed'), 'error');
    } finally {
      setDocumentTypeBusy(false);
    }
  }

  async function handleDeleteDocumentType(item) {
    if (!window.confirm(t('parameters.deleteDocumentTypeConfirm', { name: item.name, defaultValue: `Delete "${item.name}"?` }))) {
      return;
    }
    setDocumentTypeBusy(true);
    try {
      await api.deleteDocumentType(item.id);
      addToast(t('parameters.documentTypeDeleted', 'Document deleted'), 'success');
      if (editingDocumentTypeId === item.id) {
        setEditingDocumentTypeId(null);
        setDocumentTypeName('');
      }
      await loadDocumentTypes();
    } catch (error) {
      addToast(error.message, 'error');
    } finally {
      setDocumentTypeBusy(false);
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
                <div className="card-title">{t('parameters.themeTitle', 'Theme')}</div>
                <div className="card-subtitle">{t('parameters.themeSubtitle', 'Choose how the workspace looks on this device')}</div>
              </div>
            </div>

            <div className="form-group">
              <label className="form-label">{t('parameters.themeLabel', 'Theme mode')}</label>
              <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                {['light', 'dark'].map((theme) => {
                  const active = (user?.theme_preference || 'light') === theme;
                  return (
                    <button
                      key={theme}
                      type="button"
                      className={`btn ${active ? 'btn-primary' : 'btn-ghost'}`}
                      style={{ minWidth: 110, justifyContent: 'center' }}
                      onClick={() => updateTheme(theme)}
                    >
                      {theme === 'light' ? t('parameters.themeLight', 'Light') : t('parameters.themeDark', 'Dark')}
                    </button>
                  );
                })}
              </div>
              <div className="form-hint">{t('parameters.themeHint', 'Your selection is restored automatically the next time you open the app.')}</div>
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
                disabled={!canEditServerConfig}
              />
              <div className="form-hint">
                {serviceManagedMode
                  ? t('parameters.serverUrlServiceManagedHint')
                  : canEditServerConfig
                  ? t('parameters.serverUrlHint')
                  : t('parameters.serverUrlLocalModeHint', 'This setup mode always uses the local server on this device.')}
              </div>
            </div>

            <div className="parameters-actions">
              <button className="btn btn-primary" onClick={handleSaveConfig} disabled={savingConfig || !canEditServerConfig}>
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

          {showActivationCard ? (
            <div className="card parameters-card">
              <div className="card-header">
                <div>
                  <div className="card-title">{t('parameters.activationTitle')}</div>
                  <div className="card-subtitle">{clientInstallMode ? t('parameters.activationServerManaged') : t('parameters.activationSubtitle')}</div>
                </div>
                <span className={`badge ${activationInfo.isActivated ? 'badge-validated' : 'badge-returned'}`}>
                  {activationInfo.isActivated ? t('parameters.activated') : t('parameters.notActivated')}
                </span>
              </div>

              {!activationInfo.isActivated && (
                <div className="parameters-trial-banner">
                  {clientInstallMode
                    ? (activationInfo.isTrialActive
                      ? t('parameters.trialActive', { days: activationInfo.remainingTrialDays, total: activationInfo.trialDurationDays })
                      : t('parameters.activationServerExpired'))
                    : activationInfo.isTrialActive
                    ? t('parameters.trialActive', { days: activationInfo.remainingTrialDays, total: activationInfo.trialDurationDays })
                    : t('parameters.trialExpired')}
                </div>
              )}

              {activationInfo.machineId && (
                <div className="form-group">
                  <label className="form-label">{t('parameters.deviceId')}</label>
                  <div className="parameters-inline-row">
                    <input className="input parameters-code-input" value={activationInfo.machineId} readOnly placeholder={t('parameters.deviceId')} />
                    <button className="btn btn-ghost" onClick={handleCopyActivationId} type="button">
                      {t('parameters.copyDeviceId')}
                    </button>
                  </div>
                </div>
              )}

              {activationInfo.activationKey ? (
                <div className="form-group">
                  <label className="form-label">{t('parameters.activationKey')}</label>
                  <div className="parameters-inline-row">
                    <input className="input parameters-code-input" value={activationInfo.activationKey} readOnly placeholder={t('parameters.activationKey')} />
                    <button className="btn btn-ghost" onClick={handleCopyActivationKey} type="button">
                      {t('parameters.copyActivationKey')}
                    </button>
                  </div>
                </div>
              ) : null}

              {clientInstallMode ? (
                <div className="form-hint">{t('parameters.activationClientHint')}</div>
              ) : !activationInfo.activationKey && (
                <>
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
          ) : null}

          <div className="card parameters-card">
            <div className="card-header">
              <div>
                <div className="card-title">{t('parameters.documentCatalogTitle', 'Document Catalog')}</div>
                <div className="card-subtitle">{t('parameters.documentCatalogSubtitle', 'Editable by everyone. These names are used when adding original documents to a task.')}</div>
              </div>
            </div>

            <div className="form-group">
              <label className="form-label">{t('parameters.documentTypeCategory', 'Category')}</label>
              <select
                className="input"
                value={documentTypeCategoryKey}
                onChange={(event) => setDocumentTypeCategoryKey(event.target.value)}
              >
                <option value="">{t('parameters.documentTypeCategoryPlaceholder', 'Choose a category')}</option>
                {documentCatalog.categories.map((category) => (
                  <option key={category.key} value={category.key}>{category.label}</option>
                ))}
              </select>
            </div>

            <div className="form-group">
              <label className="form-label">{t('parameters.documentTypeName', 'Document name')}</label>
              <div className="parameters-inline-row">
                <input
                  className="input"
                  value={documentTypeName}
                  onChange={(event) => setDocumentTypeName(event.target.value)}
                  placeholder={t('parameters.documentTypeNamePlaceholder', 'Ex: Acte de naissance')}
                />
                <button className="btn btn-primary" type="button" onClick={handleSaveDocumentType} disabled={documentTypeBusy}>
                  {documentTypeBusy ? t('common.saving') : editingDocumentTypeId ? t('common.save') : t('common.add', 'Add')}
                </button>
              </div>
              {editingDocumentTypeId ? (
                <div className="parameters-actions" style={{ justifyContent: 'flex-start', marginTop: 10 }}>
                  <button
                    className="btn btn-ghost btn-sm"
                    type="button"
                    onClick={() => {
                      setEditingDocumentTypeId(null);
                      setDocumentTypeName('');
                    }}
                  >
                    {t('common.cancel')}
                  </button>
                </div>
              ) : null}
            </div>

            <div className="document-catalog-groups">
              {documentCatalog.categories.map((category) => {
                const items = documentTypesByCategory.get(category.key) || [];
                return (
                  <div key={category.key} className="document-catalog-group">
                    <div className="document-catalog-group-head">
                      <strong>{category.label}</strong>
                      <span>{items.length}</span>
                    </div>

                    {items.length === 0 ? (
                      <div className="document-catalog-empty">{t('parameters.noDocumentTypesInCategory', 'No documents in this category yet')}</div>
                    ) : items.map((item) => (
                      <div key={item.id} className="data-panel document-catalog-item">
                        <div style={{ fontSize: 14, fontWeight: 700, color: 'var(--text-1)' }}>{item.name}</div>
                        <div style={{ display: 'flex', gap: 8 }}>
                          <button
                            className="btn btn-ghost btn-sm"
                            type="button"
                            onClick={() => {
                              setEditingDocumentTypeId(item.id);
                              setDocumentTypeCategoryKey(item.category_key);
                              setDocumentTypeName(item.name);
                            }}
                          >
                            {t('common.edit')}
                          </button>
                          <button
                            className="btn btn-ghost btn-sm"
                            type="button"
                            style={{ color: 'var(--red)' }}
                            onClick={() => handleDeleteDocumentType(item)}
                          >
                            {t('common.delete')}
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                );
              })}
            </div>
          </div>

          {isStrictAdmin && (
            <div className="card parameters-card">
              <div className="card-header">
                <div>
                  <div className="card-title">{t('parameters.deliveryCompaniesTitle', 'Delivery Companies')}</div>
                  <div className="card-subtitle">{t('parameters.deliveryCompaniesSubtitle', 'Manage the companies used during completed-task delivery.')}</div>
                </div>
              </div>

              <div className="form-group">
                <label className="form-label">{t('parameters.deliveryCompanyName', 'Company name')}</label>
                <div className="parameters-inline-row">
                  <input
                    className="input"
                    value={deliveryCompanyName}
                    onChange={(event) => setDeliveryCompanyName(event.target.value)}
                    placeholder={t('parameters.deliveryCompanyName', 'Company name')}
                  />
                  <button className="btn btn-primary" type="button" onClick={handleSaveDeliveryCompany} disabled={deliveryBusy}>
                    {deliveryBusy ? t('common.saving') : editingDeliveryCompanyId ? t('common.save') : t('common.add', 'Add')}
                  </button>
                </div>
              </div>

              <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                {deliveryCompanies.length === 0 ? (
                  <div className="empty-state" style={{ minHeight: 120 }}>
                    <p>{t('parameters.noDeliveryCompanies', 'No delivery companies configured yet')}</p>
                  </div>
                ) : deliveryCompanies.map((company) => (
                  <div key={company.id} className="data-panel" style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12 }}>
                    <div>
                      <div style={{ fontSize: 14, fontWeight: 700, color: 'var(--text-1)' }}>{company.name}</div>
                      <div style={{ fontSize: 12, color: 'var(--text-3)' }}>{new Date(company.created_at).toLocaleDateString()}</div>
                    </div>
                    <div style={{ display: 'flex', gap: 8 }}>
                      <button
                        className="btn btn-ghost btn-sm"
                        type="button"
                        onClick={() => {
                          setEditingDeliveryCompanyId(company.id);
                          setDeliveryCompanyName(company.name);
                        }}
                      >
                        {t('common.edit')}
                      </button>
                      <button
                        className="btn btn-ghost btn-sm"
                        type="button"
                        style={{ color: 'var(--red)' }}
                        onClick={() => handleDeleteDeliveryCompany(company)}
                      >
                        {t('common.delete')}
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}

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
                  <div style={{ background: 'var(--bg-2)', border: '1px solid var(--border)', borderRadius: 8, padding: 12, fontSize: 13, color: 'var(--text-2)' }}>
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
