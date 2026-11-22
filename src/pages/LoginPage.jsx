import React, { useCallback, useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { useAuth } from '../context/AuthContext';
import i18n from '../i18n';
import { api } from '../api';
import PasswordInput from '../components/PasswordInput';

const LAST_LOGIN_USER_KEY = 'tc_last_login_user';

export default function LoginPage() {
  const { t } = useTranslation();
  const { login } = useAuth();
  const navigate = useNavigate();
  const [users, setUsers] = useState([]);
  const [selectedUserId, setSelectedUserId] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const [usersLoading, setUsersLoading] = useState(true);
  const passwordRef = useRef(null);
  const nativeFocusRepaired = useRef(false);
  const focusRepairPending = useRef(false);

  const focusPassword = useCallback(async () => {
    if (focusRepairPending.current) return;
    focusRepairPending.current = true;
    try {
      if (!nativeFocusRepaired.current || !document.hasFocus()) {
        const focused = await window.electronAPI?.focusInput?.().catch(() => false);
        if (focused) nativeFocusRepaired.current = true;
      }
      if (document.hasFocus()) passwordRef.current?.focus({ preventScroll: true });
    } finally {
      focusRepairPending.current = false;
    }
  }, []);

  useEffect(() => {
    let cancelled = false;

    async function loadUsers() {
      setUsersLoading(true);
      try {
        const nextUsers = await api.getLoginUsers();
        if (cancelled) return;
        setUsers(nextUsers);
        const savedUserId = localStorage.getItem(LAST_LOGIN_USER_KEY);
        const fallbackUserId = nextUsers[0] ? String(nextUsers[0].id) : '';
        const preferredUserId = nextUsers.some((user) => String(user.id) === savedUserId)
          ? savedUserId
          : fallbackUserId;
        setSelectedUserId(preferredUserId);
      } catch (err) {
        if (cancelled) return;
        setError(i18n.t('login.usersLoadError'));
      } finally {
        if (!cancelled) setUsersLoading(false);
      }
    }

    loadUsers();
    return () => { cancelled = true; };
  }, []);

  useEffect(() => {
    if (usersLoading || !selectedUserId) return undefined;
    // Once an account is available, focus the password instead of the select
    // that was disabled while accounts loaded.
    void focusPassword();
    const onFocus = () => {
      if (document.activeElement === document.body) void focusPassword();
    };
    window.addEventListener('focus', onFocus);
    return () => window.removeEventListener('focus', onFocus);
  }, [usersLoading, selectedUserId, focusPassword]);

  const selectedUser = users.find((user) => String(user.id) === selectedUserId);

  async function handleSubmit(e) {
    e.preventDefault();
    if (loading) return;
    if (!selectedUserId) {
      setError(t('login.selectUserError'));
      return;
    }
    setError('');
    setLoading(true);
    try {
      await login({ userId: selectedUserId, password });
      localStorage.setItem(LAST_LOGIN_USER_KEY, selectedUserId);
      navigate('/');
    } catch (err) {
      setError(t('login.error'));
      void focusPassword();
    } finally {
      setLoading(false);
    }
  }

  return (
    <div className="auth-screen login-page">
      <div className="auth-shell auth-shell--compact">
        <div className="auth-card login-card">
          <div className="auth-toolbar">
            {['en', 'ar', 'fr'].map((lang) => (
              <button
                key={lang}
                className={`btn btn-ghost btn-sm auth-lang-btn ${i18n.language === lang ? 'is-active' : ''}`}
                onClick={() => { i18n.changeLanguage(lang); localStorage.setItem('tc_lang', lang); }}
              >
                {lang.toUpperCase()}
              </button>
            ))}
          </div>

          <div className="login-logo">
            <h1>🌐 {t('appName')}</h1>
            <p>{t('login.workspaceSubtitle')}</p>
          </div>

          <form onSubmit={handleSubmit}>
            <div className="form-group">
              <label className="form-label" htmlFor="login-user">{t('login.username')}</label>
              <select
                id="login-user"
                className="form-select login-user-select"
                value={selectedUserId}
                onChange={(e) => {
                  setPassword('');
                  setError('');
                  setSelectedUserId(e.target.value);
                }}
                disabled={usersLoading || users.length === 0}
                required
              >
                <option value="">
                  {usersLoading ? t('login.loadingUsers') : t('login.usernamePlaceholder')}
                </option>
                {users.map((user) => (
                  <option key={user.id} value={user.id}>
                    {user.name}
                  </option>
                ))}
              </select>
              <div className="form-hint">{t('login.usernameHint')}</div>
            </div>

            <div className="login-account-preview" aria-live="polite">
              <div className="login-account-preview__avatar">
                {selectedUser?.name?.slice(0, 2).toUpperCase() || 'TC'}
              </div>
              <div className="login-account-preview__content">
                <div className="login-account-preview__eyebrow">{t('login.selectedUser')}</div>
                <div className="login-account-preview__name">
                  {selectedUser?.name || t('login.noUserSelected')}
                </div>
                <div className="login-account-preview__meta">
                  {selectedUser
                    ? t(`roles.${selectedUser.role}`)
                    : t('login.selectUserPrompt')}
                </div>
              </div>
            </div>

            <div className="form-group">
              <label className="form-label" htmlFor="login-password">{t('login.password')}</label>
              <PasswordInput
                ref={passwordRef}
                id="login-password"
                name="password"
                autoComplete="current-password"
                autoCapitalize="none"
                spellCheck={false}
                className="form-input"
                value={password}
                onPointerDown={() => {
                  if (!document.hasFocus()) void focusPassword();
                }}
                onChange={e => setPassword(e.target.value)}
                placeholder={t('login.password')}
                required
              />
            </div>
            {users.length === 0 && !usersLoading && !error && (
              <div className="auth-note auth-note--danger">{t('login.noUsers')}</div>
            )}
            {error && <div className="form-error mb-16">{error}</div>}
            <button
              className="btn btn-primary"
              style={{ width: '100%', justifyContent: 'center', padding: '11px' }}
              disabled={loading || usersLoading || !selectedUserId || !password.trim()}
            >
              {loading ? t('common.loading') : t('login.submit')}
            </button>
          </form>
        </div>
      </div>
    </div>
  );
}
