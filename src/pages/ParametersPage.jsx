import React, { useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import i18n from '../i18n';
import { useSocket } from '../context/SocketContext';
import { getServerBaseUrl, getStoredServerBaseUrl, setServerBaseUrl, loadRuntimeInfo, isClientInstallRuntime, isServiceManagedRuntime, prepareServerBaseUrl } from '../utils/serverConfig';
import { resetConnection } from '../components/ConnectionGate';
import { api, apiFetch } from '../api';
import { useAuth } from '../context/AuthContext';
import PasswordInput from '../components/PasswordInput';
import { buildDocumentTypeGroups } from '../utils/documentTypes';
import { clearPreferredScanner, getPreferredScanner, setPreferredScanner as persistPreferredScanner } from '../utils/scannerConfig';
import { capitalizeFirst } from '../utils/textFormat';

export default function ParametersPage() {
  const { t } = useTranslation();
  const { addToast } = useSocket();
  const { user, updateLanguage, updateTheme } = useAuth();
  const [serverUrl, setServerUrlState] = useState('');
  const [activationKey, setActivationKey] = useState('');
  const [activationLoaded, setActivationLoaded] = useState(false);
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
  const [showPasswordModal, setShowPasswordModal] = useState(false);
  const [showScannerConfigModal, setShowScannerConfigModal] = useState(false);
  const [deliveryCompanies, setDeliveryCompanies] = useState([]);
  const [deliveryCompanyName, setDeliveryCompanyName] = useState('');
  const [editingDeliveryCompanyId, setEditingDeliveryCompanyId] = useState(null);
  const [deliveryBusy, setDeliveryBusy] = useState(false);
  const [showDeliveryCompaniesModal, setShowDeliveryCompaniesModal] = useState(false);
  const [showDocumentCatalogModal, setShowDocumentCatalogModal] = useState(false);
  const [showServerConfigModal, setShowServerConfigModal] = useState(false);
  const [showSystemModal, setShowSystemModal] = useState(false);
  const [scanners, setScanners] = useState([]);
  const [scannersLoading, setScannersLoading] = useState(false);
  const [scannerError, setScannerError] = useState('');
  const [preferredScanner, setPreferredScannerState] = useState(() => getPreferredScanner());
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
  const canListScanners = Boolean(window.electronAPI?.listScanners);
  const showActivationCard = activationLoaded && !activationInfo.isActivated;
  const documentCatalogEntriesLabel = documentCatalog.items.length === 1
    ? t('parameters.documentCatalogEntriesOne', '1 document')
    : t('parameters.documentCatalogEntriesMany', { count: documentCatalog.items.length, defaultValue: '{{count}} documents' });
  const preferredScannerLabel = preferredScanner?.name || t('parameters.noScannerSelected', 'No scanner selected');
  const scannerStatusLabel = !canListScanners
    ? t('parameters.scannerUnsupportedShort', 'Desktop only')
    : preferredScanner?.id
      ? t('common.ready', 'Ready')
      : t('common.add', 'Add');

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
    } finally {
      setActivationLoaded(true);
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

  async function loadScanners() {
    if (!window.electronAPI?.listScanners) {
      setScanners([]);
      setScannerError(t('parameters.scannerUnsupported', 'Scanner selection is available only in the desktop app.'));
      return;
    }

    setScannersLoading(true);
    setScannerError('');
    try {
      const result = await window.electronAPI.listScanners();
      if (!result?.ok) {
        setScanners([]);
        setScannerError(result?.error || result?.message || t('parameters.scannerLoadFailed', 'Could not load scanners right now.'));
        return;
      }

      setScanners(Array.isArray(result.scanners) ? result.scanners : []);
      if (!result.supported) {
        setScannerError(result?.message || t('parameters.scannerUnsupported', 'Scanner selection is available only in the Windows desktop app.'));
      }
    } catch (error) {
      setScanners([]);
      setScannerError(error.message || t('parameters.scannerLoadFailed', 'Could not load scanners right now.'));
    } finally {
      setScannersLoading(false);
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
      a.download = `tradexa-backup-${stamp}.db`;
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
      setShowPasswordModal(false);
      addToast(t('parameters.pwChanged'), 'success');
    } catch (err) {
      addToast(err.message || t('parameters.pwFailed'), 'error');
    } finally {
      setPwBusy(false);
    }
  }

  function closePasswordModal() {
    setShowPasswordModal(false);
    setPwCurrent('');
    setPwNew('');
    setPwConfirm('');
  }

  function openScannerConfigModal() {
    setShowScannerConfigModal(true);
    loadScanners();
  }

  function closeScannerConfigModal() {
    setShowScannerConfigModal(false);
    setScannerError('');
  }

  function handleSelectScanner(scanner) {
    persistPreferredScanner(scanner);
    setPreferredScannerState(scanner);
    addToast(
      t('parameters.scannerSaved', {
        name: scanner?.name || '',
        defaultValue: 'Scanner "{{name}}" selected',
      }),
      'success',
    );
  }

  function handleClearScanner() {
    clearPreferredScanner();
    setPreferredScannerState(null);
    addToast(t('parameters.scannerCleared', 'Scanner selection cleared'), 'success');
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
    const normalizedName = capitalizeFirst(deliveryCompanyName.trim());
    if (!normalizedName) {
      addToast(t('parameters.deliveryCompanyRequired', 'Delivery company name is required'), 'error');
      return;
    }
    setDeliveryBusy(true);
    try {
      if (editingDeliveryCompanyId) {
        await api.updateDeliveryCompany(editingDeliveryCompanyId, { name: normalizedName });
        addToast(t('parameters.deliveryCompanyUpdated', 'Delivery company updated'), 'success');
      } else {
        await api.createDeliveryCompany({ name: normalizedName });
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

  function closeDeliveryCompaniesModal() {
    setShowDeliveryCompaniesModal(false);
    setEditingDeliveryCompanyId(null);
    setDeliveryCompanyName('');
  }

  async function handleSaveDocumentType() {
    if (!documentTypeCategoryKey) {
      addToast(t('parameters.documentTypeCategoryRequired', 'Choose a document category'), 'error');
      return;
    }
    const normalizedName = capitalizeFirst(documentTypeName.trim());
    if (!normalizedName) {
      addToast(t('parameters.documentTypeNameRequired', 'Document name is required'), 'error');
      return;
    }

    setDocumentTypeBusy(true);
    try {
      if (editingDocumentTypeId) {
        await api.updateDocumentType(editingDocumentTypeId, {
          category_key: documentTypeCategoryKey,
          name: normalizedName,
        });
        addToast(t('parameters.documentTypeUpdated', 'Document updated'), 'success');
      } else {
        await api.createDocumentType({
          category_key: documentTypeCategoryKey,
          name: normalizedName,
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

  function closeDocumentCatalogModal() {
    setShowDocumentCatalogModal(false);
    setEditingDocumentTypeId(null);
    setDocumentTypeName('');
  }

  function closeServerConfigModal() {
    setShowServerConfigModal(false);
  }

  function closeSystemModal() {
    setShowSystemModal(false);
  }

  const preferredLanguage = user?.preferred_language || i18n.language || 'en';
  const preferredTheme = user?.theme_preference || 'light';
  const activeLanguageLabel = t(`parameters.lang_${preferredLanguage}`, preferredLanguage.toUpperCase());
  const activeThemeLabel = preferredTheme === 'dark'
    ? t('parameters.themeDark', 'Dark')
    : t('parameters.themeLight', 'Light');
  const resolvedServerUrl = serverUrl || getServerBaseUrl();
  const connectionModeLabel = serviceManagedMode
    ? t('parameters.connectionManaged', 'Managed locally')
    : canEditServerConfig
      ? t('parameters.connectionCustom', 'Custom server')
      : t('parameters.connectionLocked', 'Locked');
  const activationSummary = activationLoaded
    ? activationInfo.isActivated
      ? t('parameters.activated')
      : clientInstallMode
        ? t('parameters.activationServerManaged')
        : activationInfo.isTrialActive
          ? t('parameters.trialActive', { days: activationInfo.remainingTrialDays, total: activationInfo.trialDurationDays })
          : t('parameters.notActivated')
    : t('common.loading');
  const uptimeMinutes = diag ? Math.max(1, Math.floor((diag.server?.uptimeSeconds || 0) / 60)) : 0;
  const databaseSizeLabel = diag?.files?.database?.exists
    ? `${(diag.files.database.size / 1024 / 1024).toFixed(2)} MB`
    : t('parameters.missing');
  const diagnosticsCountLabel = diag
    ? `${diag.counts?.users || 0} users · ${diag.counts?.tasks || 0} tasks`
    : t('parameters.systemPending', 'Open to review');

  return (
    <>
      <div className="topbar parameters-topbar">
        <div>
          <span className="topbar-title">{t('parameters.title')}</span>
          <p className="parameters-topbar-subtitle">
            {t('parameters.settingsPageSubtitle', 'Personalize the workspace and open technical tools only when needed.')}
          </p>
        </div>
      </div>

      <div className="page-body">
        <div className="hero-strip parameters-hero-strip">
          <div className="card hero-panel parameters-hero-main">
            <span className="hero-kicker">{t('parameters.settingsKicker', 'Settings dashboard')}</span>
            <div className="hero-title">{t('parameters.settingsHeadline', 'A cleaner control center for your workspace')}</div>
            <p className="hero-text">
              {t(
                'parameters.settingsLead',
                'Keep everyday preferences close, and open technical tools in focused modals only when you need them.'
              )}
            </p>

            <div className="hero-meta">
              <div className="hero-meta-item">
                <div className="hero-meta-label">{t('parameters.languageTitle')}</div>
                <div className="hero-meta-value">{activeLanguageLabel}</div>
              </div>
              <div className="hero-meta-item">
                <div className="hero-meta-label">{t('parameters.themeTitle', 'Theme')}</div>
                <div className="hero-meta-value">{activeThemeLabel}</div>
              </div>
              <div className="hero-meta-item">
                <div className="hero-meta-label">{t('parameters.serverTitle')}</div>
                <div className="hero-meta-value">{connectionModeLabel}</div>
              </div>
              <div className="hero-meta-item">
                <div className="hero-meta-label">{t('parameters.activationTitle')}</div>
                <div className="hero-meta-value">{activationSummary}</div>
              </div>
            </div>
          </div>

          <div className="card hero-panel parameters-hero-side">
            <div className="parameters-overview-head">
              <strong>{t('parameters.quickOverviewTitle', 'Quick overview')}</strong>
              <span>{t('parameters.quickOverviewSubtitle', 'The busiest actions are grouped into simple launchers.')}</span>
            </div>

            <div className="parameters-overview-list">
              <div className="parameters-overview-item">
                <span>{t('parameters.pwTitle')}</span>
                <strong>{t('parameters.quickOverviewSecurity', 'Secure modal')}</strong>
                <p>{t('parameters.quickOverviewSecurityHint', 'Update your sign-in password without cluttering the main page.')}</p>
              </div>

              <div className="parameters-overview-item">
                <span>{t('parameters.documentCatalogTitle', 'Document Catalog')}</span>
                <strong>{documentCatalogEntriesLabel}</strong>
                <p>{t('parameters.quickOverviewCatalogHint', 'Manage shared task document names from one focused workspace.')}</p>
              </div>

              <div className="parameters-overview-item">
                <span>{t('parameters.systemTitle')}</span>
                <strong>{isStrictAdmin ? diagnosticsCountLabel : t('common.details')}</strong>
                <p>
                  {isStrictAdmin
                    ? t('parameters.quickOverviewAdminHint', 'Backups, restore, and diagnostics stay available without taking over the page.')
                    : t('parameters.quickOverviewGeneralHint', 'The layout keeps advanced details tucked away until they are needed.')}
                </p>
              </div>
            </div>
          </div>
        </div>

        <div className="parameters-grid">
          <div className="card parameters-card parameters-card-span">
            <div className="card-header">
              <div>
                <div className="card-title">{t('parameters.workspaceExperienceTitle', 'Workspace experience')}</div>
                <div className="card-subtitle">{t('parameters.workspaceExperienceSubtitle', 'Choose how the app looks and reads for you every time you sign in.')}</div>
              </div>
            </div>

            <div className="settings-preferences-grid">
              <section className="settings-choice-panel">
                <div className="settings-choice-head">
                  <span className="settings-action-kicker">{t('parameters.languageTitle')}</span>
                  <strong>{activeLanguageLabel}</strong>
                  <p>{t('parameters.languageHint')}</p>
                </div>

                <div className="settings-choice-row">
                  {['en', 'fr', 'ar'].map((lang) => {
                    const active = preferredLanguage === lang;
                    return (
                      <button
                        key={lang}
                        type="button"
                        className={`btn ${active ? 'btn-primary' : 'btn-ghost'}`}
                        style={{ minWidth: 96, justifyContent: 'center' }}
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
              </section>

              <section className="settings-choice-panel">
                <div className="settings-choice-head">
                  <span className="settings-action-kicker">{t('parameters.themeTitle', 'Theme')}</span>
                  <strong>{activeThemeLabel}</strong>
                  <p>{t('parameters.themeHint', 'Your selection is restored automatically the next time you open the app.')}</p>
                </div>

                <div className="settings-choice-row">
                  {['light', 'dark'].map((theme) => {
                    const active = preferredTheme === theme;
                    return (
                      <button
                        key={theme}
                        type="button"
                        className={`btn ${active ? 'btn-primary' : 'btn-ghost'}`}
                        style={{ minWidth: 120, justifyContent: 'center' }}
                        onClick={() => updateTheme(theme)}
                      >
                        {theme === 'light' ? t('parameters.themeLight', 'Light') : t('parameters.themeDark', 'Dark')}
                      </button>
                    );
                  })}
                </div>
              </section>
            </div>
          </div>

          <div className="card parameters-card">
            <div className="card-header">
              <div>
                <div className="card-title">{t('parameters.accountConnectionTitle', 'Account and connection')}</div>
                <div className="card-subtitle">{t('parameters.accountConnectionSubtitle', 'Keep your access secure and control where this app connects.')}</div>
              </div>
            </div>

            <div className="settings-launcher-stack">
              <div className="settings-action-card settings-action-card-compact">
                <div className="settings-action-copy">
                  <span className="settings-action-kicker">{t('parameters.pwTitle')}</span>
                  <strong>{t('parameters.pwChangeBtn')}</strong>
                  <p>{t('parameters.pwSubtitle')}</p>
                </div>

                <div className="settings-action-side">
                  <div className="settings-action-note">
                    <span>{t('parameters.pwNew')}</span>
                    <strong>6+</strong>
                  </div>
                  <button
                    className="btn btn-primary"
                    type="button"
                    onClick={() => setShowPasswordModal(true)}
                  >
                    {t('parameters.pwChangeBtn')}
                  </button>
                </div>
              </div>

              <div className="settings-action-card settings-action-card-compact">
                <div className="settings-action-copy">
                  <span className="settings-action-kicker">{t('parameters.serverTitle')}</span>
                  <strong>{connectionModeLabel}</strong>
                  <p>{resolvedServerUrl}</p>
                </div>

                <div className="settings-action-side">
                  <div className="settings-action-note">
                    <span>{t('parameters.serverUrl')}</span>
                    <strong>{resolvedServerUrl.replace(/^https?:\/\//, '')}</strong>
                  </div>
                  <button
                    className="btn btn-primary"
                    type="button"
                    onClick={() => setShowServerConfigModal(true)}
                  >
                    {t('parameters.openServerSettings', 'Open server settings')}
                  </button>
                </div>
              </div>
            </div>
          </div>

          <div className="card parameters-card">
            <div className="card-header">
              <div>
                <div className="card-title">{t('parameters.scannerTitle', 'Scanner')}</div>
                <div className="card-subtitle">{t('parameters.scannerSubtitle', 'Choose which connected scanner should be used when task files are scanned directly from the app.')}</div>
              </div>
              <button
                className="btn btn-primary"
                type="button"
                onClick={openScannerConfigModal}
              >
                {t('parameters.openScannerSettings', 'Open scanner settings')}
              </button>
            </div>

            <div className="settings-action-card settings-action-card-compact">
              <div className="settings-action-copy">
                <span className="settings-action-kicker">{t('parameters.scannerTitle', 'Scanner')}</span>
                <strong>{preferredScannerLabel}</strong>
                <p>{t('parameters.scannerHint', 'This selection is used when you choose "scan from printer" while adding or updating task files.')}</p>
              </div>

              <div className="settings-action-side">
                <div className="settings-action-note">
                  <span>{t('parameters.selectedScanner', 'Selected scanner')}</span>
                  <strong style={{ fontSize: 16, lineHeight: 1.4 }}>{preferredScanner?.name || t('parameters.noScannerSelectedShort', 'Not set')}</strong>
                </div>
                <div className="settings-action-note">
                  <span>{t('parameters.scannerMode', 'Capture')}</span>
                  <strong>{scannerStatusLabel}</strong>
                </div>
              </div>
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
              <button
                className="btn btn-primary"
                type="button"
                onClick={() => setShowDocumentCatalogModal(true)}
              >
                {t('parameters.openDocumentCatalog', 'Open catalog')}
              </button>
            </div>

            <div className="catalog-launch-card">
              <div className="catalog-launch-copy">
                <span className="catalog-launch-kicker">{t('parameters.documentCatalogReady', 'Ready to manage')}</span>
                <strong>{t('parameters.documentCatalogModalTitle', 'Document Catalog')}</strong>
                <p>{t('parameters.documentCatalogModalSubtitle', 'Add, rename, and clean up the document names used across tasks from one focused workspace.')}</p>
              </div>

              <div className="catalog-launch-stats">
                <div className="catalog-launch-stat">
                  <span>{t('parameters.documentCatalogCategories', 'Categories')}</span>
                  <strong>{documentCatalog.categories.length}</strong>
                </div>
                <div className="catalog-launch-stat">
                  <span>{t('parameters.documentCatalogEntries', 'Documents')}</span>
                  <strong>{documentCatalog.items.length}</strong>
                </div>
              </div>
            </div>
          </div>

          {isStrictAdmin && (
            <div className="card parameters-card">
              <div className="card-header">
                <div>
                  <div className="card-title">{t('parameters.deliveryCompaniesTitle', 'Delivery Companies')}</div>
                  <div className="card-subtitle">{t('parameters.deliveryCompaniesSubtitle', 'Manage the companies used during completed-task delivery.')}</div>
                </div>
                <button
                  className="btn btn-primary"
                  type="button"
                  onClick={() => setShowDeliveryCompaniesModal(true)}
                >
                  {t('common.manage', 'Manage')}
                </button>
              </div>

              <div className="settings-action-card">
                <div className="settings-action-copy">
                  <span className="settings-action-kicker">{t('parameters.deliveryCompaniesTitle', 'Delivery Companies')}</span>
                  <strong>{t('parameters.deliveryCompanyName', 'Company name')}</strong>
                  <p>{t('parameters.deliveryCompaniesSubtitle', 'Manage the companies used during completed-task delivery.')}</p>
                </div>

                <div className="settings-action-side">
                  <div className="settings-action-note">
                    <span>{t('parameters.deliveryCompaniesCount', 'Companies')}</span>
                    <strong>{deliveryCompanies.length}</strong>
                  </div>
                  <div className="settings-action-note">
                    <span>{t('parameters.deliveryCompaniesState', 'Status')}</span>
                    <strong>{deliveryCompanies.length > 0 ? t('common.ready', 'Ready') : t('common.add', 'Add')}</strong>
                  </div>
                </div>
              </div>
            </div>
          )}

          {isStrictAdmin && (
            <div className="card parameters-card">
              <div className="card-header">
                <div>
                  <div className="card-title">{t('parameters.systemTitle')}</div>
                  <div className="card-subtitle">{t('parameters.systemSectionSubtitle', 'Admin-only maintenance, backup, and diagnostics in one focused workspace.')}</div>
                </div>
                <button
                  className="btn btn-primary"
                  type="button"
                  onClick={() => {
                    setShowSystemModal(true);
                    if (!diag && !diagLoading) loadDiagnostics();
                  }}
                >
                  {t('parameters.openSystemTools', 'Open system tools')}
                </button>
              </div>

              <div className="settings-action-card settings-action-card-compact">
                <div className="settings-action-copy">
                  <span className="settings-action-kicker">{t('parameters.systemTitle')}</span>
                  <strong>{t('parameters.systemPrimaryAction', 'Backups, restore, and diagnostics')}</strong>
                  <p>{t('parameters.systemModalLead', 'Keep advanced admin operations in one focused modal instead of leaving them open on the page.')}</p>
                </div>

                <div className="settings-action-side">
                  <div className="settings-action-note">
                    <span>{t('parameters.dbSize')}</span>
                    <strong>{databaseSizeLabel}</strong>
                  </div>
                  <div className="settings-action-note">
                    <span>{t('parameters.diagnostics')}</span>
                    <strong>{diagLoading ? t('common.loading') : t('common.ready', 'Ready')}</strong>
                  </div>
                </div>
              </div>
            </div>
          )}
        </div>
      </div>

      {showServerConfigModal ? (
        <div className="modal-overlay" onClick={closeServerConfigModal}>
          <div className="modal" onClick={(event) => event.stopPropagation()}>
            <div className="modal-header">
              <div>
                <div className="modal-title">{t('parameters.serverTitle')}</div>
                <div className="card-subtitle">{t('parameters.serverSubtitle')}</div>
              </div>
              <button className="modal-close" onClick={closeServerConfigModal} type="button">✕</button>
            </div>

            <div className="modal-body document-catalog-modal-body">
              <div className="catalog-modal-summary">
                <div className="catalog-modal-summary-item">
                  <span>{t('parameters.mode')}</span>
                  <strong>{connectionModeLabel}</strong>
                </div>
                <div className="catalog-modal-summary-item">
                  <span>{t('parameters.serverUrl')}</span>
                  <strong>{resolvedServerUrl.replace(/^https?:\/\//, '')}</strong>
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
            </div>

            <div className="modal-footer">
              <button className="btn btn-ghost" type="button" onClick={closeServerConfigModal}>
                {t('common.close', 'Close')}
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
              <button className="btn btn-primary" onClick={handleSaveConfig} disabled={savingConfig || !canEditServerConfig}>
                {savingConfig ? t('common.saving') : t('parameters.saveConfig')}
              </button>
            </div>
          </div>
        </div>
      ) : null}

      {showSystemModal ? (
        <div className="modal-overlay" onClick={closeSystemModal}>
          <div className="modal modal-wide" onClick={(event) => event.stopPropagation()}>
            <div className="modal-header">
              <div>
                <div className="modal-title">{t('parameters.systemTitle')}</div>
                <div className="card-subtitle">{t('parameters.systemModalLead', 'Keep advanced admin operations in one focused modal instead of leaving them open on the page.')}</div>
              </div>
              <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
                <button
                  className="btn btn-ghost"
                  type="button"
                  onClick={loadDiagnostics}
                  disabled={diagLoading}
                >
                  {diagLoading ? t('common.loading') : t('parameters.refresh')}
                </button>
                <button className="modal-close" onClick={closeSystemModal} type="button">✕</button>
              </div>
            </div>

            <div className="modal-body document-catalog-modal-body">
              <div className="catalog-modal-summary">
                <div className="catalog-modal-summary-item">
                  <span>{t('parameters.mode')}</span>
                  <strong>{diag?.server?.mode || '—'}</strong>
                </div>
                <div className="catalog-modal-summary-item">
                  <span>{t('parameters.uptime')}</span>
                  <strong>{diag ? `${uptimeMinutes} min` : '—'}</strong>
                </div>
                <div className="catalog-modal-summary-item">
                  <span>{t('parameters.dbSize')}</span>
                  <strong>{diag ? databaseSizeLabel : '—'}</strong>
                </div>
                <div className="catalog-modal-summary-item">
                  <span>{t('parameters.counts')}</span>
                  <strong>{diag ? `${diag.counts?.tasks || 0} tasks` : '—'}</strong>
                </div>
              </div>

              {diag ? (
                <div className="settings-system-grid">
                  <div className="data-panel settings-detail-panel">
                    <div className="settings-detail-title">{t('parameters.diagnostics')}</div>
                    <div className="settings-detail-list">
                      <div className="settings-detail-row">
                        <span>{t('parameters.host')}</span>
                        <strong>{diag.server.hostname}</strong>
                      </div>
                      <div className="settings-detail-row">
                        <span>{t('parameters.memory')}</span>
                        <strong>{diag.server.memoryMB} MB</strong>
                      </div>
                      <div className="settings-detail-row">
                        <span>{t('parameters.platform', 'Platform')}</span>
                        <strong>{diag.server.platform}/{diag.server.arch}</strong>
                      </div>
                    </div>
                  </div>

                  <div className="data-panel settings-detail-panel">
                    <div className="settings-detail-title">{t('parameters.dataDir')}</div>
                    <div className="settings-detail-list">
                      <div className="settings-detail-row settings-detail-row-wrap">
                        <span>{t('parameters.dataDir')}</span>
                        <strong>{diag.paths.dataDir}</strong>
                      </div>
                      <div className="settings-detail-row">
                        <span>{t('parameters.counts')}</span>
                        <strong>{diag.counts?.users || 0} users · {diag.counts?.payments || 0} payments</strong>
                      </div>
                      <div className="settings-detail-row">
                        <span>{t('parameters.sessions', 'Sessions')}</span>
                        <strong>{diag.counts?.sessions || 0}</strong>
                      </div>
                    </div>
                  </div>
                </div>
              ) : (
                <div className="empty-state" style={{ minHeight: 160 }}>
                  <p>{diagLoading ? t('common.loading') : t('parameters.diagFailed')}</p>
                </div>
              )}

              <div className="settings-modal-actions">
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
              </div>

              <div className="form-hint">
                {t('parameters.systemFooter')}
              </div>
            </div>

            <div className="modal-footer">
              <button className="btn btn-ghost" type="button" onClick={closeSystemModal}>
                {t('common.close', 'Close')}
              </button>
            </div>
          </div>
        </div>
      ) : null}

      {showDocumentCatalogModal ? (
        <div className="modal-overlay" onClick={closeDocumentCatalogModal}>
          <div className="modal modal-wide" onClick={(event) => event.stopPropagation()}>
            <div className="modal-header">
              <div>
                <div className="modal-title">{t('parameters.documentCatalogModalTitle', 'Document Catalog')}</div>
                <div className="card-subtitle">{t('parameters.documentCatalogModalSubtitle', 'Add, rename, and clean up the document names used across tasks from one focused workspace.')}</div>
              </div>
              <button className="modal-close" onClick={closeDocumentCatalogModal} type="button">✕</button>
            </div>

            <div className="modal-body document-catalog-modal-body">
              <div className="catalog-modal-summary">
                <div className="catalog-modal-summary-item">
                  <span>{t('parameters.documentCatalogCategories', 'Categories')}</span>
                  <strong>{documentCatalog.categories.length}</strong>
                </div>
                <div className="catalog-modal-summary-item">
                  <span>{t('parameters.documentCatalogEntries', 'Documents')}</span>
                  <strong>{documentCatalog.items.length}</strong>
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
                    className="input input-capitalize-first"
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
                          <div style={{ fontSize: 14, fontWeight: 700, color: 'var(--text-1)' }}>{capitalizeFirst(item.name)}</div>
                          <div style={{ display: 'flex', gap: 8 }}>
                            <button
                              className="btn btn-ghost btn-sm"
                              type="button"
                              onClick={() => {
                                setEditingDocumentTypeId(item.id);
                                setDocumentTypeCategoryKey(item.category_key);
                                setDocumentTypeName(capitalizeFirst(item.name));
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

            <div className="modal-footer">
              <button className="btn btn-ghost" type="button" onClick={closeDocumentCatalogModal}>
                {t('common.close', 'Close')}
              </button>
            </div>
          </div>
        </div>
      ) : null}

      {showDeliveryCompaniesModal ? (
        <div className="modal-overlay" onClick={closeDeliveryCompaniesModal}>
          <div className="modal modal-wide" onClick={(event) => event.stopPropagation()}>
            <div className="modal-header">
              <div>
                <div className="modal-title">{t('parameters.deliveryCompaniesTitle', 'Delivery Companies')}</div>
                <div className="card-subtitle">{t('parameters.deliveryCompaniesSubtitle', 'Manage the companies used during completed-task delivery.')}</div>
              </div>
              <button className="modal-close" onClick={closeDeliveryCompaniesModal} type="button">✕</button>
            </div>

            <div className="modal-body document-catalog-modal-body">
              <div className="catalog-modal-summary">
                <div className="catalog-modal-summary-item">
                  <span>{t('parameters.deliveryCompaniesCount', 'Companies')}</span>
                  <strong>{deliveryCompanies.length}</strong>
                </div>
                <div className="catalog-modal-summary-item">
                  <span>{t('parameters.deliveryCompaniesState', 'Status')}</span>
                  <strong>{deliveryCompanies.length > 0 ? t('common.ready', 'Ready') : t('common.add', 'Add')}</strong>
                </div>
              </div>

              <div className="form-group">
                <label className="form-label">{t('parameters.deliveryCompanyName', 'Company name')}</label>
                <div className="parameters-inline-row">
                  <input
                    className="input input-capitalize-first"
                    value={deliveryCompanyName}
                    onChange={(event) => setDeliveryCompanyName(event.target.value)}
                    placeholder={t('parameters.deliveryCompanyName', 'Company name')}
                  />
                  <button className="btn btn-primary" type="button" onClick={handleSaveDeliveryCompany} disabled={deliveryBusy}>
                    {deliveryBusy ? t('common.saving') : editingDeliveryCompanyId ? t('common.save') : t('common.add', 'Add')}
                  </button>
                </div>
                {editingDeliveryCompanyId ? (
                  <div className="parameters-actions" style={{ justifyContent: 'flex-start', marginTop: 10 }}>
                    <button
                      className="btn btn-ghost btn-sm"
                      type="button"
                      onClick={() => {
                        setEditingDeliveryCompanyId(null);
                        setDeliveryCompanyName('');
                      }}
                    >
                      {t('common.cancel')}
                    </button>
                  </div>
                ) : null}
              </div>

              <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                {deliveryCompanies.length === 0 ? (
                  <div className="empty-state" style={{ minHeight: 120 }}>
                    <p>{t('parameters.noDeliveryCompanies', 'No delivery companies configured yet')}</p>
                  </div>
                ) : deliveryCompanies.map((company) => (
                  <div key={company.id} className="data-panel" style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12 }}>
                    <div>
                      <div style={{ fontSize: 14, fontWeight: 700, color: 'var(--text-1)' }}>{capitalizeFirst(company.name)}</div>
                      <div style={{ fontSize: 12, color: 'var(--text-3)' }}>{new Date(company.created_at).toLocaleDateString()}</div>
                    </div>
                    <div style={{ display: 'flex', gap: 8 }}>
                      <button
                        className="btn btn-ghost btn-sm"
                        type="button"
                        onClick={() => {
                          setEditingDeliveryCompanyId(company.id);
                          setDeliveryCompanyName(capitalizeFirst(company.name));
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

            <div className="modal-footer">
              <button className="btn btn-ghost" type="button" onClick={closeDeliveryCompaniesModal}>
                {t('common.close', 'Close')}
              </button>
            </div>
          </div>
        </div>
      ) : null}

      {showPasswordModal ? (
        <div className="modal-overlay" onClick={closePasswordModal}>
          <div className="modal" onClick={(event) => event.stopPropagation()}>
            <form onSubmit={handleChangePassword} autoComplete="off">
              <div className="modal-header">
                <div>
                  <div className="modal-title">{t('parameters.pwTitle')}</div>
                  <div className="card-subtitle">{t('parameters.pwSubtitle')}</div>
                </div>
                <button className="modal-close" onClick={closePasswordModal} type="button">✕</button>
              </div>

              <div className="modal-body">
                <div className="form-group">
                  <label className="form-label">{t('parameters.pwCurrent')}</label>
                  <PasswordInput
                    className="input"
                    autoComplete="current-password"
                    value={pwCurrent}
                    onChange={(e) => setPwCurrent(e.target.value)}
                  />
                </div>

                <div className="form-group">
                  <label className="form-label">{t('parameters.pwNew')}</label>
                  <PasswordInput
                    className="input"
                    autoComplete="new-password"
                    value={pwNew}
                    onChange={(e) => setPwNew(e.target.value)}
                  />
                  <div className="form-hint">{t('parameters.pwHint')}</div>
                </div>

                <div className="form-group">
                  <label className="form-label">{t('parameters.pwConfirm')}</label>
                  <PasswordInput
                    className="input"
                    autoComplete="new-password"
                    value={pwConfirm}
                    onChange={(e) => setPwConfirm(e.target.value)}
                  />
                </div>
              </div>

              <div className="modal-footer">
                <button className="btn btn-ghost" type="button" onClick={closePasswordModal}>
                  {t('common.cancel')}
                </button>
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
        </div>
      ) : null}

      {showScannerConfigModal ? (
        <div className="modal-overlay" onClick={closeScannerConfigModal}>
          <div className="modal modal-wide" onClick={(event) => event.stopPropagation()}>
            <div className="modal-header">
              <div>
                <div className="modal-title">{t('parameters.scannerModalTitle', 'Scanner settings')}</div>
                <div className="card-subtitle">{t('parameters.scannerModalSubtitle', 'Choose the scanner used for direct task capture from the app.')}</div>
              </div>
              <button className="modal-close" onClick={closeScannerConfigModal} type="button">✕</button>
            </div>

            <div className="modal-body document-catalog-modal-body">
              <div className="catalog-modal-summary">
                <div className="catalog-modal-summary-item">
                  <span>{t('parameters.selectedScanner', 'Selected scanner')}</span>
                  <strong style={{ fontSize: 16, lineHeight: 1.35 }}>{preferredScannerLabel}</strong>
                </div>
                <div className="catalog-modal-summary-item">
                  <span>{t('parameters.detectedScanners', 'Detected scanners')}</span>
                  <strong>{scannersLoading ? t('common.loading') : scanners.length}</strong>
                </div>
              </div>

              <div className="form-hint">
                {t('parameters.scannerSettingsHint', 'This scanner will be used when you choose direct scan while adding files to a task.')}
              </div>

              {!canListScanners ? (
                <div className="empty-state" style={{ minHeight: 160 }}>
                  <p>{t('parameters.scannerUnsupported', 'Scanner selection is available only in the desktop app.')}</p>
                </div>
              ) : scannersLoading ? (
                <div className="empty-state" style={{ minHeight: 160 }}>
                  <p>{t('tasks.loadingScanners', 'Loading scanners...')}</p>
                </div>
              ) : scanners.length === 0 ? (
                <div className="empty-state" style={{ minHeight: 160 }}>
                  <p>{scannerError || t('parameters.noScannersDetected', 'No scanners were detected on this computer yet.')}</p>
                </div>
              ) : (
                <div className="scanner-option-list">
                  {scanners.map((scanner) => {
                    const isSelected = String(scanner.id) === String(preferredScanner?.id);
                    return (
                      <button
                        key={scanner.id || scanner.name}
                        type="button"
                        className={`scanner-option-card${isSelected ? ' is-selected' : ''}`}
                        onClick={() => handleSelectScanner(scanner)}
                      >
                        <div className="scanner-option-copy">
                          <strong>{scanner.name || t('parameters.unnamedScanner', 'Unnamed scanner')}</strong>
                          <span>{scanner.id || t('common.details')}</span>
                        </div>
                        <span className={`badge ${isSelected ? 'badge-validated' : 'badge-assigned'}`}>
                          {isSelected ? t('parameters.selected', 'Selected') : t('parameters.useThisScanner', 'Use this scanner')}
                        </span>
                      </button>
                    );
                  })}
                </div>
              )}

              {scannerError && canListScanners && scanners.length > 0 ? (
                <div className="form-error">{scannerError}</div>
              ) : null}
            </div>

            <div className="modal-footer">
              <button className="btn btn-ghost" type="button" onClick={closeScannerConfigModal}>
                {t('common.close', 'Close')}
              </button>
              <button
                className="btn btn-ghost"
                type="button"
                onClick={handleClearScanner}
                disabled={!preferredScanner?.id}
              >
                {t('parameters.clearScannerSelection', 'Clear selection')}
              </button>
              <button
                className="btn btn-primary"
                type="button"
                onClick={loadScanners}
                disabled={!canListScanners || scannersLoading}
              >
                {scannersLoading ? t('common.loading') : t('common.refresh')}
              </button>
            </div>
          </div>
        </div>
      ) : null}
    </>
  );
}
