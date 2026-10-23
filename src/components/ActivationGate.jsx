import React, { useEffect, useState, useCallback, useRef } from 'react';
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
  const [serverManaged, setServerManaged] = useState(true);
  const [checking, setChecking] = useState(false);
  const checkId = useRef(0);

  const load = useCallback(async () => {
    const id = ++checkId.current;
    setChecking(true);
    try {
      const runtime = await loadRuntimeInfo();
      if (window.electronAPI && !runtime) throw new Error('Runtime unavailable');
      if (id !== checkId.current) return;
      setServerManaged(isClientInstallRuntime() || !window.electronAPI?.validateActivationKey);
      // The backend is authoritative for desktop, LAN and browser clients.
      const activation = await api.getActivationStatus({ signal: AbortSignal.timeout(10000) });
      if (id !== checkId.current) return;
      if (typeof activation?.isActivated !== 'boolean' || typeof activation?.isTrialActive !== 'boolean') {
        throw new Error('Invalid activation response');
      }
      const remainingMs = activation.trialExpirationDate - activation.serverTime;
      setInfo({ ...activation, trialDeadline: performance.now() + remainingMs });
      if (activation.isActivated) { setStatus('ok'); return; }
      if (activation.isTrialActive && !activation.clockRolledBack &&
          Number.isFinite(remainingMs) && remainingMs > 0) {
        setStatus('ok');
        return;
      }
      setStatus('blocked');
    } catch {
      if (id === checkId.current) setStatus('error');
    } finally {
      if (id === checkId.current) setChecking(false);
    }
  }, []);

  useEffect(() => {
    load();
    const timer = setInterval(load, 15000);
    const onVisible = () => { if (!document.hidden) load(); };
    const onRequired = (event) => {
      ++checkId.current; // Ignore any success response already in flight.
      setStatus(event.detail?.error === 'activation_unavailable' ? 'error' : 'blocked');
      load();
    };
    window.addEventListener('focus', load);
    window.addEventListener('activation:required', onRequired);
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      ++checkId.current;
      clearInterval(timer);
      window.removeEventListener('focus', load);
      window.removeEventListener('activation:required', onRequired);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [load]);

  // Expire at the known deadline even when a periodic check is still pending.
  useEffect(() => {
    if (status !== 'ok' || info?.isActivated || !Number.isFinite(info?.trialDeadline)) return;
    const remaining = info.trialDeadline - performance.now();
    const timer = setTimeout(() => {
      if (info.trialDeadline <= performance.now()) {
        ++checkId.current;
        setStatus('blocked');
      }
      load();
    }, Math.min(Math.max(remaining, 0), 2147483647));
    return () => clearTimeout(timer);
  }, [status, info, load]);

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
  const checkFailed = status === 'error';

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
                {checkFailed ? t('parameters.activationLoadFailed') : serverManaged
                  ? t('parameters.activationServerManaged')
                  : t('parameters.trialExpired')}
              </p>
            </div>
          </div>

          <div className="auth-note auth-note--danger">
            {checkFailed ? t('parameters.activationCheckUnavailable')
              : info?.clockRolledBack ? t('parameters.activationClockError')
              : serverManaged ? t('parameters.activationServerExpired') : t('parameters.trialExpired')}
          </div>

          <div className="auth-actions">
            <button className="btn btn-secondary" onClick={load} disabled={checking || busy}>
              {checking ? t('common.loading') : t('parameters.activationRetry')}
            </button>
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
