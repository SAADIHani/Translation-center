import React, { useEffect, useState, useCallback } from 'react';
import { useTranslation, Trans } from 'react-i18next';
import i18n from '../i18n';
import {
  loadRuntimeInfo, isServiceManagedRuntime,
  getServerBaseUrl, setServerBaseUrl,
  prepareServerBaseUrl,
  getStoredServerBaseUrl,
  getInstallSecret, setInstallSecret,
  isClientInstallRuntime,
  isLoopbackUrl,
  isLoopbackTarget, clearServerConfig,
} from '../utils/serverConfig';
import { pingServer } from '../api';
import { debugLog, serializeError } from '../utils/debugLog';

const STATE_KEY = 'tc_connectionConfigured';
const LAST_TARGET_KEY = 'tc_lastConnectedTarget';

function isConfigured() {
  try { return localStorage.getItem(STATE_KEY) === '1'; } catch { return false; }
}
function markConfigured(target) {
  try {
    localStorage.setItem(STATE_KEY, '1');
    if (target) localStorage.setItem(LAST_TARGET_KEY, target);
  } catch {}
}
function clearConfigured() {
  try {
    localStorage.removeItem(STATE_KEY);
    localStorage.removeItem(LAST_TARGET_KEY);
  } catch {}
}
function clearAuthToken() {
  try { localStorage.removeItem('tc_token'); } catch {}
}
function getLastTarget() {
  try { return localStorage.getItem(LAST_TARGET_KEY) || ''; } catch { return ''; }
}

export function resetConnection() {
  if (isServiceManagedRuntime()) {
    clearAuthToken();
    window.location.reload();
    return;
  }
  clearServerConfig();
  clearConfigured();
  clearAuthToken();
  window.location.reload();
}

export default function ConnectionGate({ children }) {
  const { t } = useTranslation();
  const [configured, setConfigured] = useState(isConfigured());
  const [step, setStep] = useState('url'); // 'url' | 'secret' | 'done'
  const [url, setUrl] = useState('');
  const [secret, setSecret] = useState(getInstallSecret());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [info, setInfo] = useState(null);
  const [runtimeReady, setRuntimeReady] = useState(!window.electronAPI);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      await loadRuntimeInfo();
      if (cancelled) return;

      const savedTarget = getStoredServerBaseUrl();
      debugLog('info', 'connection-gate:init', {
        configuredInitially: configured,
        savedTarget,
        runtimeServerBaseUrl: getServerBaseUrl(),
        isClientInstallRuntime: isClientInstallRuntime(),
        isServiceManagedRuntime: isServiceManagedRuntime(),
      });

      if (isClientInstallRuntime()) {
        if (!savedTarget || isLoopbackUrl(savedTarget)) {
          clearServerConfig();
          clearConfigured();
          clearAuthToken();
          setConfigured(false);
          setStep('url');
          setUrl('');
          debugLog('warn', 'connection-gate:init-reset', {
            reason: !savedTarget ? 'missing-saved-target' : 'loopback-target-disallowed-for-client-install',
            savedTarget,
          });
        } else {
          setUrl(savedTarget);
        }
      } else {
        setUrl(savedTarget || getServerBaseUrl());
      }

      setRuntimeReady(true);
    })();
    return () => { cancelled = true; };
  }, []);

  const finishConfigured = useCallback((target) => {
    const last = getLastTarget();
    if (last && last !== target) {
      clearAuthToken();
    }
    markConfigured(target);
    setConfigured(true);
  }, []);

  // Auto-skip the wizard when the page itself is loaded from the server
  // (the bundled UI on the server PC). Loopback target → no secret needed.
  useEffect(() => {
    if (!runtimeReady || configured) return;
    if (isServiceManagedRuntime()) {
      debugLog('info', 'connection-gate:auto-configure', {
        reason: 'service-managed-runtime',
        target: getServerBaseUrl(),
      });
      finishConfigured(getServerBaseUrl());
      return;
    }
    if (isClientInstallRuntime()) {
      debugLog('info', 'connection-gate:auto-configure-skipped', {
        reason: 'client-install-runtime',
      });
      return;
    }
    if (isLoopbackTarget()) {
      debugLog('info', 'connection-gate:auto-configure', {
        reason: 'loopback-target',
        target: getServerBaseUrl(),
      });
      finishConfigured(getServerBaseUrl());
    }
  }, [configured, finishConfigured, runtimeReady]);

  const testUrl = useCallback(async () => {
    setError('');
    const prepared = prepareServerBaseUrl(url);
    debugLog('info', 'connection-gate:test-url:start', {
      input: url,
      prepared,
    });
    if (!prepared.ok) {
      setError(
        prepared.reason === 'scheme'
          ? t('connectionGate.errorUrlScheme')
          : t('connectionGate.errorUrlInvalid')
      );
      debugLog('warn', 'connection-gate:test-url:invalid', {
        input: url,
        prepared,
      });
      return;
    }

    setBusy(true);
    try {
      const cleaned = prepared.normalized;
      setUrl(cleaned);
      const health = await pingServer(cleaned);
      setInfo(health);
      setServerBaseUrl(cleaned);
      debugLog('info', 'connection-gate:test-url:success', {
        cleaned,
        health,
      });
      if (health?.mode !== 'service') {
        finishConfigured(cleaned);
        return;
      }
      setStep('secret');
    } catch (e) {
      setError(t('connectionGate.errorUnreachable', { message: e.message }));
      debugLog('error', 'connection-gate:test-url:error', {
        input: url,
        error: serializeError(e),
      });
    } finally {
      setBusy(false);
    }
  }, [url, finishConfigured, t]);

  const testSecret = useCallback(async () => {
    setError('');
    setBusy(true);
    try {
      setInstallSecret(secret);
      const base = getServerBaseUrl();
      debugLog('info', 'connection-gate:test-secret:start', {
        base,
        hasSecret: Boolean(secret.trim()),
      });
      const res = await fetch(`${base}/api/auth/me`, {
        method: 'GET',
        headers: { 'X-Install-Secret': secret.trim() },
      });
      if (res.status === 401) {
        const body = await res.json().catch(() => ({}));
        if (body.error === 'install_secret_invalid' || body.error === 'install_secret_required') {
          throw new Error(t('connectionGate.errorSecretRejected'));
        }
      } else if (!res.ok && res.status !== 401) {
        throw new Error(t('connectionGate.errorServerStatus', { status: res.status }));
      }
      debugLog('info', 'connection-gate:test-secret:success', {
        base,
        status: res.status,
      });
      finishConfigured(base);
    } catch (e) {
      setError(e.message);
      debugLog('error', 'connection-gate:test-secret:error', {
        error: serializeError(e),
      });
    } finally {
      setBusy(false);
    }
  }, [secret, finishConfigured, t]);

  if (!runtimeReady) return null;
  if (configured) return children;

  const changeLang = (lang) => {
    i18n.changeLanguage(lang);
    try { localStorage.setItem('tc_lang', lang); } catch {}
  };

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
            <h2 style={styles.title}>{t('connectionGate.title')}</h2>
            <p style={styles.subtitle}>
              {step === 'url'
                ? t('connectionGate.subtitleUrl')
                : t('connectionGate.subtitleSecret')}
            </p>
          </div>
        </div>

        {step === 'url' && (
          <>
            <label style={styles.label}>{t('connectionGate.serverUrl')}</label>
            <input
              autoFocus
              style={styles.input}
              value={url}
              onChange={(e) => setUrl(e.target.value)}
              placeholder={t('connectionGate.urlPlaceholder')}
              onKeyDown={(e) => { if (e.key === 'Enter') testUrl(); }}
              dir="ltr"
            />
            <p style={styles.help}>
              <Trans i18nKey="connectionGate.urlHelp" components={{ code: <code /> }} />
            </p>
            {error && <div style={styles.error}>{error}</div>}
            <div style={styles.actions}>
              <button style={styles.primary} onClick={testUrl} disabled={busy || !url.trim()}>
                {busy ? t('connectionGate.testing') : t('connectionGate.connect')}
              </button>
            </div>
          </>
        )}

        {step === 'secret' && (
          <>
            {info && (
              <div style={styles.success}>
                ✓ <Trans
                    i18nKey="connectionGate.reachedServer"
                    components={{ strong: <strong /> }}
                    values={{ url: getServerBaseUrl(), mode: info.mode || 'unknown' }}
                  />
              </div>
            )}
            <label style={styles.label}>{t('connectionGate.installSecret')}</label>
            <input
              autoFocus
              style={{ ...styles.input, fontFamily: 'monospace' }}
              value={secret}
              onChange={(e) => setSecret(e.target.value)}
              placeholder={t('connectionGate.secretPlaceholder')}
              onKeyDown={(e) => { if (e.key === 'Enter') testSecret(); }}
              dir="ltr"
            />
            {error && <div style={styles.error}>{error}</div>}
            <div style={styles.actions}>
              <button style={styles.secondary} onClick={() => setStep('url')} disabled={busy}>
                {t('connectionGate.back')}
              </button>
              <button style={styles.primary} onClick={testSecret} disabled={busy || !secret.trim()}>
                {busy ? t('connectionGate.verifying') : t('connectionGate.continue')}
              </button>
            </div>
          </>
        )}
      </div>
    </div>
  );
}

const styles = {
  backdrop: {
    position: 'fixed', inset: 0, display: 'grid', placeItems: 'center',
    background: 'linear-gradient(135deg, #0f172a 0%, #1e293b 100%)',
    zIndex: 9999, padding: 16,
  },
  card: {
    background: '#fff', borderRadius: 16, padding: 32, width: 'min(520px, 100%)',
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
  header: { display: 'flex', alignItems: 'center', gap: 16, marginBottom: 24 },
  logo: {
    width: 48, height: 48, borderRadius: 12,
    background: 'linear-gradient(135deg, #3b82f6, #8b5cf6)', color: '#fff',
    display: 'grid', placeItems: 'center', fontWeight: 700, fontSize: 18,
  },
  title: { margin: 0, fontSize: 20, color: '#0f172a' },
  subtitle: { margin: '4px 0 0', fontSize: 14, color: '#64748b' },
  label: { display: 'block', fontSize: 13, fontWeight: 600, color: '#334155', marginBottom: 6 },
  input: {
    width: '100%', padding: '12px 14px', fontSize: 15, borderRadius: 8,
    border: '1px solid #cbd5e1', outline: 'none', boxSizing: 'border-box',
  },
  help: { fontSize: 12, color: '#64748b', margin: '8px 0 16px' },
  error: {
    background: '#fef2f2', color: '#991b1b', padding: '10px 12px',
    borderRadius: 8, fontSize: 13, marginBottom: 12, border: '1px solid #fecaca',
  },
  success: {
    background: '#f0fdf4', color: '#166534', padding: '10px 12px',
    borderRadius: 8, fontSize: 13, marginBottom: 16, border: '1px solid #bbf7d0',
  },
  actions: { display: 'flex', gap: 8, justifyContent: 'flex-end', marginTop: 8 },
  primary: {
    background: '#3b82f6', color: '#fff', border: 0, padding: '10px 20px',
    borderRadius: 8, fontWeight: 600, cursor: 'pointer', fontSize: 14,
  },
  secondary: {
    background: '#f1f5f9', color: '#334155', border: 0, padding: '10px 20px',
    borderRadius: 8, fontWeight: 600, cursor: 'pointer', fontSize: 14,
  },
};
