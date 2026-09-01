import React, { useEffect, useState } from 'react';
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
        setError(t('login.usersLoadError'));
      } finally {
        if (!cancelled) setUsersLoading(false);
      }
    }

    loadUsers();
    return () => { cancelled = true; };
  }, [t]);

  const selectedUser = users.find((user) => String(user.id) === selectedUserId);

  async function handleSubmit(e) {
    e.preventDefault();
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
              <label className="form-label">{t('login.username')}</label>
              <select
                className="form-select login-user-select"
                value={selectedUserId}
                onChange={(e) => setSelectedUserId(e.target.value)}
                disabled={usersLoading || users.length === 0}
                required
                autoFocus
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
              <label className="form-label">{t('login.password')}</label>
              <PasswordInput
                className="form-input"
                value={password}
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
