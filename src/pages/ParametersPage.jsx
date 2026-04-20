import React, { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useSocket } from '../context/SocketContext';
import { getServerBaseUrl, setServerBaseUrl } from '../utils/serverConfig';

export default function ParametersPage() {
  const { t } = useTranslation();
  const { addToast } = useSocket();
  const [serverUrl, setServerUrlState] = useState('');
  const [activationKey, setActivationKey] = useState('');
  const [activationInfo, setActivationInfo] = useState({ machineId: '', isActivated: false, isTrialActive: false, remainingTrialDays: 0, trialDurationDays: 30 });
  const [savingConfig, setSavingConfig] = useState(false);
  const [activating, setActivating] = useState(false);

  useEffect(() => {
    setServerUrlState(getServerBaseUrl());
    loadActivationInfo();
  }, []);

  async function loadActivationInfo() {
    try {
      const info = await window.electronAPI?.getActivationInfo?.();
      if (info) setActivationInfo(info);
    } catch {
      addToast(t('parameters.activationLoadFailed'), 'error');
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
              />
              <div className="form-hint">{t('parameters.serverUrlHint')}</div>
            </div>

            <div className="parameters-actions">
              <button className="btn btn-primary" onClick={handleSaveConfig} disabled={savingConfig}>
                {savingConfig ? t('common.saving') : t('parameters.saveConfig')}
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
          </div>
        </div>
      </div>
    </>
  );
}
