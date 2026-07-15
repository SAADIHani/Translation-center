import React, { useEffect, useState, useCallback } from 'react';
import { useTranslation } from 'react-i18next';
import i18n from '../i18n';
import { api } from '../api';
import { isClientInstallRuntime, loadRuntimeInfo } from '../utils/serverConfig';

/**
 * Full-screen activation gate.
 *
 * Shown when:
 *   - electronAPI is available (desktop build on the server PC)
 *   - the install is NOT activated
 *   - AND the trial has expired (or the clock was rolled back)
 *
 * Hidden (children rendered normally) when:
 *   - running in a pure browser context (no electronAPI) — e.g. a remote client
 *     PC that connects to the server over the LAN. The server PC is what
 *     carries the license; clients are thin terminals.
 *   - the app is activated
 *   - the trial is still active
 */
export default function ActivationGate({ children }) {
  const { t } = useTranslation();
  const [status, setStatus] = useState('loading'); // 'loading' | 'ok' | 'blocked'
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
        const a = await api.getActivationStatus();
        setServerManaged(true);
        setInfo(a);
        if (a?.isActivated) { setStatus('ok'); return; }
        if (a?.isTrialActive && !a?.clockRolledBack) { setStatus('ok'); return; }
        setStatus('blocked');
        return;
      }

      // No Electron → can't enforce locally; this path belongs to remote
      // clients which reach the server over the LAN. Do not block them.
      if (!window.electronAPI?.getActivationInfo) {
        setStatus('ok');
        return;
      }
      const a = await window.electronAPI.getActivationInfo();
      setInfo(a);
      if (a?.isActivated) { setStatus('ok'); return; }
      if (a?.isTrialActive && !a?.clockRolledBack) { setStatus('ok'); return; }
      setStatus('blocked');
    } catch {
      // If the IPC fails for any reason, fail-open so we don't brick the app
      // on unexpected environments (also important for automated tests).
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

  if (status === 'loading') return null; // brief — avoid a flash of children
  if (status === 'ok') return children;

  const isRtl = i18n.language === 'ar';

  return (
    <div style={styles.backdrop} dir={isRtl ? 'rtl' : 'ltr'}>
      <div style={styles.card}>
        <div style={styles.langBar}>
          {['en', 'fr', 'ar'].map((lang) => (
            <button
              key={lang}
              onClick={() => changeLang(lang)}
              style={{
                ...styles.langBtn,
                opacity: i18n.language === lang ? 1 : 0.45,
                fontWeight: i18n.language === lang ? 700 : 500,
              }}
            >
              {lang.toUpperCase()}
            </button>
          ))}
        </div>

        <div style={styles.header}>
          <div style={styles.logo}>TC</div>
          <div>
            <h2 style={styles.title}>{t('parameters.activationTitle')}</h2>
            <p style={styles.subtitle}>
              {serverManaged
                ? t('parameters.activationServerManaged')
                : t('parameters.trialExpired')}
            </p>
          </div>
        </div>

        <div style={styles.warning}>
          {serverManaged ? t('parameters.activationServerExpired') : t('parameters.trialExpired')}
        </div>

        <label style={styles.label}>{t('parameters.activationId')}</label>
        <div style={styles.row}>
          <input
            style={{ ...styles.input, fontFamily: 'monospace' }}
            value={info?.machineId || ''}
            readOnly
            dir="ltr"
          />
          <button style={styles.secondary} onClick={handleCopyId}>
            {copied ? t('parameters.copySuccess') : t('parameters.copyId')}
          </button>
        </div>
        <p style={styles.help}>{t('parameters.activationHint')}</p>

        {!serverManaged && (
          <>
            <label style={{ ...styles.label, marginTop: 16 }}>{t('parameters.activationKey')}</label>
            <input
              autoFocus
              style={{ ...styles.input, fontFamily: 'monospace' }}
              value={key}
              onChange={(e) => setKey(e.target.value)}
              placeholder={t('parameters.activationKeyPlaceholder')}
              onKeyDown={(e) => { if (e.key === 'Enter') handleActivate(); }}
              dir="ltr"
            />
          </>
        )}

        {error && <div style={styles.error}>{error}</div>}

        {serverManaged ? (
          <p style={styles.help}>{t('parameters.activationClientHint')}</p>
        ) : (
          <div style={styles.actions}>
            <button
              style={styles.primary}
              onClick={handleActivate}
              disabled={busy || !key.trim()}
            >
              {busy ? t('common.loading') : t('parameters.activate')}
            </button>
          </div>
        )}
      </div>
    </div>
  );
}

const styles = {
  backdrop: {
    position: 'fixed', inset: 0, display: 'grid', placeItems: 'center',
    background: 'linear-gradient(135deg, #0f172a 0%, #1e293b 100%)',
    zIndex: 10000, padding: 16,
  },
  card: {
    background: '#fff', borderRadius: 16, padding: 32, width: 'min(560px, 100%)',
    boxShadow: '0 25px 50px -12px rgba(0,0,0,0.5)',
    position: 'relative',
  },
  langBar: {
    display: 'flex', justifyContent: 'flex-end', gap: 4, marginBottom: 12,
  },
  langBtn: {
    background: 'transparent', border: '1px solid #e2e8f0', color: '#334155',
    padding: '4px 10px', borderRadius: 6, fontSize: 12, cursor: 'pointer',
  },
  header: { display: 'flex', alignItems: 'center', gap: 16, marginBottom: 20 },
  logo: {
    width: 48, height: 48, borderRadius: 12,
    background: 'linear-gradient(135deg, #ef4444, #f97316)', color: '#fff',
    display: 'grid', placeItems: 'center', fontWeight: 700, fontSize: 18,
  },
  title: { margin: 0, fontSize: 20, color: '#0f172a' },
  subtitle: { margin: '4px 0 0', fontSize: 14, color: '#64748b' },
  warning: {
    background: '#fef2f2', color: '#991b1b', padding: '12px 14px',
    borderRadius: 8, fontSize: 14, marginBottom: 20, border: '1px solid #fecaca',
    fontWeight: 500,
  },
  label: { display: 'block', fontSize: 13, fontWeight: 600, color: '#334155', marginBottom: 6 },
  row: { display: 'flex', gap: 8 },
  input: {
    width: '100%', padding: '12px 14px', fontSize: 15, borderRadius: 8,
    border: '1px solid #cbd5e1', outline: 'none', boxSizing: 'border-box',
  },
  help: { fontSize: 12, color: '#64748b', margin: '8px 0 0' },
  error: {
    background: '#fef2f2', color: '#991b1b', padding: '10px 12px',
    borderRadius: 8, fontSize: 13, marginTop: 12, border: '1px solid #fecaca',
  },
  actions: { display: 'flex', gap: 8, justifyContent: 'flex-end', marginTop: 16 },
  primary: {
    background: '#3b82f6', color: '#fff', border: 0, padding: '10px 22px',
    borderRadius: 8, fontWeight: 600, cursor: 'pointer', fontSize: 14,
  },
  secondary: {
    background: '#f1f5f9', color: '#334155', border: 0, padding: '10px 16px',
    borderRadius: 8, fontWeight: 600, cursor: 'pointer', fontSize: 13,
    whiteSpace: 'nowrap',
  },
};
