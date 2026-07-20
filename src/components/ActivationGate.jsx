import React, { useEffect, useState, useCallback } from 'react';
import { useTranslation } from 'react-i18next';
import i18n from '../i18n';
import { api } from '../api';
import { isClientInstallRuntime, loadRuntimeInfo } from '../utils/serverConfig';

const SUPPORT_CONTACTS = [
  { key: 'phone', value: '0552664443', dir: 'ltr' },
  { key: 'email', value: 'hanisaadi2010@gmail.com', dir: 'ltr' },
  { key: 'whatsapp', value: '0779214439', dir: 'ltr' },
  { key: 'telegram', value: '@hanisa15', dir: 'ltr' },
];

export default function ActivationGate({ children }) {
  const { t } = useTranslation();
  const [status, setStatus] = useState('loading');
  const [info, setInfo] = useState(null);
  const [key, setKey] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [copied, setCopied] = useState(false);
  const [serverManaged, setServerManaged] = useState(false);

  const load = useCallback(async () => {
    try {
      await loadRuntimeInfo();
      if (isClientInstallRuntime()) {
        const activation = await api.getActivationStatus();
        setServerManaged(true);
        setInfo(activation);
        if (activation?.isActivated) { setStatus('ok'); return; }
        if (activation?.isTrialActive && !activation?.clockRolledBack) { setStatus('ok'); return; }
        setStatus('blocked');
        return;
      }

      if (!window.electronAPI?.getActivationInfo) {
        setStatus('ok');
        return;
      }

      const activation = await window.electronAPI.getActivationInfo();
      setInfo(activation);
      if (activation?.isActivated) { setStatus('ok'); return; }
      if (activation?.isTrialActive && !activation?.clockRolledBack) { setStatus('ok'); return; }
      setStatus('blocked');
    } catch {
      setStatus('ok');
    }
  }, []);

  useEffect(() => { load(); }, [load]);

  const handleActivate = async () => {
    if (serverManaged) return;
    setError('');
    const trimmed = key.trim().toUpperCase();
    if (!trimmed) {
      setError(t('parameters.activationKeyRequired'));
      return;
    }
    setBusy(true);
    try {
      const ok = await window.electronAPI?.validateActivationKey?.(trimmed);
      if (!ok) {
        setError(t('parameters.activationFailed'));
        return;
      }
      await load();
    } catch {
      setError(t('parameters.activationFailed'));
    } finally {
      setBusy(false);
    }
  };

  const handleCopyId = async () => {
    if (!info?.machineId) return;
    try {
      await navigator.clipboard.writeText(info.machineId);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {}
  };

  const changeLang = (lang) => {
    i18n.changeLanguage(lang);
    try { localStorage.setItem('tc_lang', lang); } catch {}
  };

  if (status === 'loading') return null;
  if (status === 'ok') return children;

  const isRtl = i18n.language === 'ar';

  return (
    <div className="auth-screen auth-screen--fixed" dir={isRtl ? 'rtl' : 'ltr'}>
      <div className="auth-shell">
        <div className="auth-card auth-card--medium">
          <div className="auth-toolbar">
            {['en', 'fr', 'ar'].map((lang) => (
              <button
                key={lang}
                onClick={() => changeLang(lang)}
                className={`btn btn-ghost btn-sm auth-lang-btn ${i18n.language === lang ? 'is-active' : ''}`}
              >
                {lang.toUpperCase()}
              </button>
            ))}
          </div>

          <div className="auth-header">
            <div className="auth-logo auth-logo--alert">TC</div>
            <div>
              <h2 className="auth-title">{t('parameters.activationTitle')}</h2>
              <p className="auth-subtitle">
                {serverManaged
                  ? t('parameters.activationServerManaged')
                  : t('parameters.trialExpired')}
              </p>
            </div>
          </div>

          <div className="auth-note auth-note--danger">
            {serverManaged ? t('parameters.activationServerExpired') : t('parameters.trialExpired')}
          </div>

          <div className="auth-support-card">
            <div className="auth-support-kicker">{t('parameters.contactSupportTitle')}</div>
            <p className="auth-support-subtitle">{t('parameters.contactSupportSubtitle')}</p>
            <div className="auth-support-grid">
              {SUPPORT_CONTACTS.map((contact) => (
                <div key={contact.key} className="auth-support-item">
                  <span className="auth-support-label">
                    {t(`parameters.contact${contact.key[0].toUpperCase()}${contact.key.slice(1)}`)}
                  </span>
                  <span className="auth-support-value" dir={contact.dir}>{contact.value}</span>
                </div>
              ))}
            </div>
            <p className="auth-support-note">{t('parameters.contactSupportNote')}</p>
          </div>

          <div className="form-group">
            <label className="form-label">{t('parameters.activationId')}</label>
            <div className="auth-inline-row">
              <input
                className="form-input auth-input-mono"
                value={info?.machineId || ''}
                readOnly
                dir="ltr"
              />
              <button className="btn btn-secondary auth-inline-button" onClick={handleCopyId}>
                {copied ? t('parameters.copySuccess') : t('parameters.copyId')}
              </button>
            </div>
          </div>
          <p className="auth-help">{t('parameters.activationHint')}</p>

          {!serverManaged && (
            <div className="form-group">
              <label className="form-label">{t('parameters.activationKey')}</label>
              <input
                autoFocus
                className="form-input auth-input-mono"
                value={key}
                onChange={(e) => setKey(e.target.value)}
                placeholder={t('parameters.activationKeyPlaceholder')}
                onKeyDown={(e) => { if (e.key === 'Enter') handleActivate(); }}
                dir="ltr"
              />
            </div>
          )}

          {error && <div className="auth-note auth-note--danger">{error}</div>}

          {serverManaged ? (
            <p className="auth-help auth-help--spaced">{t('parameters.activationClientHint')}</p>
          ) : (
            <div className="auth-actions">
              <button
                className="btn btn-primary"
                onClick={handleActivate}
                disabled={busy || !key.trim()}
              >
                {busy ? t('common.loading') : t('parameters.activate')}
              </button>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
