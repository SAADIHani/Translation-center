import React, { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { useAuth } from '../context/AuthContext';
import i18n from '../i18n';

export default function LoginPage() {
  const { t } = useTranslation();
  const { login } = useAuth();
  const navigate = useNavigate();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);

  async function handleSubmit(e) {
    e.preventDefault();
    setError('');
    setLoading(true);
    try {
      await login(email, password);
      navigate('/');
    } catch (err) {
      setError(t('login.error'));
    } finally {
      setLoading(false);
    }
  }

  return (
    <div className="login-page">
      <div className="login-card">
        <div className="login-logo">
          <h1>🌐 {t('appName')}</h1>
          <p>{t('login.workspaceSubtitle')}</p>
        </div>

        <form onSubmit={handleSubmit}>
          <div className="form-group">
            <label className="form-label">{t('login.email')}</label>
            <input
              className="form-input"
              type="email"
              value={email}
              onChange={e => setEmail(e.target.value)}
              placeholder={t('login.email')}
              required
              autoFocus
            />
          </div>
          <div className="form-group">
            <label className="form-label">{t('login.password')}</label>
            <input
              className="form-input"
              type="password"
              value={password}
              onChange={e => setPassword(e.target.value)}
              placeholder={t('login.password')}
              required
            />
          </div>
          {error && <div className="form-error mb-16">{error}</div>}
          <button className="btn btn-primary" style={{ width: '100%', justifyContent: 'center', padding: '11px' }} disabled={loading}>
            {loading ? t('common.loading') : t('login.submit')}
          </button>
        </form>

        <div className="divider" />
        <div className="flex-center gap-8" style={{ justifyContent: 'center' }}>
          {['en','ar','fr'].map(lang => (
            <button
              key={lang}
              className={`btn btn-ghost btn-sm`}
              style={{ opacity: i18n.language === lang ? 1 : 0.5 }}
              onClick={() => { i18n.changeLanguage(lang); localStorage.setItem('tc_lang', lang); }}
            >
              {lang.toUpperCase()}
            </button>
          ))}
        </div>

      </div>
    </div>
  );
}
