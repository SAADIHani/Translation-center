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
  const [step, setStep] = useState('url');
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
  }, [finishConfigured, t, url]);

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
      const res = await fetch(`${base}/api/activation-info`, {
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
  }, [finishConfigured, secret, t]);

  if (!runtimeReady) return null;
  if (configured) return children;

  const changeLang = (lang) => {
    i18n.changeLanguage(lang);
    try { localStorage.setItem('tc_lang', lang); } catch {}
  };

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
            <div className="auth-logo">TC</div>
            <div>
              <h2 className="auth-title">{t('connectionGate.title')}</h2>
              <p className="auth-subtitle">
                {step === 'url'
                  ? t('connectionGate.subtitleUrl')
                  : t('connectionGate.subtitleSecret')}
              </p>
            </div>
          </div>

          {step === 'url' && (
            <>
              <div className="form-group">
                <label className="form-label">{t('connectionGate.serverUrl')}</label>
                <input
                  autoFocus
                  className="form-input"
                  value={url}
                  onChange={(e) => setUrl(e.target.value)}
                  placeholder={t('connectionGate.urlPlaceholder')}
                  onKeyDown={(e) => { if (e.key === 'Enter') testUrl(); }}
                  dir="ltr"
                />
              </div>
              <p className="auth-help">
                <Trans i18nKey="connectionGate.urlHelp" components={{ code: <code /> }} />
              </p>
              {error && <div className="auth-note auth-note--danger">{error}</div>}
              <div className="auth-actions">
                <button className="btn btn-primary" onClick={testUrl} disabled={busy || !url.trim()}>
                  {busy ? t('connectionGate.testing') : t('connectionGate.connect')}
                </button>
              </div>
            </>
          )}

          {step === 'secret' && (
            <>
              {info && (
                <div className="auth-note auth-note--success">
                  ✓ <Trans
                    i18nKey="connectionGate.reachedServer"
                    components={{ strong: <strong /> }}
                    values={{ url: getServerBaseUrl(), mode: info.mode || 'unknown' }}
                  />
                </div>
              )}
              <div className="form-group">
                <label className="form-label">{t('connectionGate.installSecret')}</label>
                <input
                  autoFocus
                  className="form-input auth-input-mono"
                  value={secret}
                  onChange={(e) => setSecret(e.target.value)}
                  placeholder={t('connectionGate.secretPlaceholder')}
                  onKeyDown={(e) => { if (e.key === 'Enter') testSecret(); }}
                  dir="ltr"
                />
              </div>
              {error && <div className="auth-note auth-note--danger">{error}</div>}
              <div className="auth-actions">
                <button className="btn btn-secondary" onClick={() => setStep('url')} disabled={busy}>
                  {t('connectionGate.back')}
                </button>
                <button className="btn btn-primary" onClick={testSecret} disabled={busy || !secret.trim()}>
                  {busy ? t('connectionGate.verifying') : t('connectionGate.continue')}
                </button>
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
