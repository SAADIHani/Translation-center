import React from 'react';
import { Outlet, NavLink, useNavigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { useAuth } from '../context/AuthContext';
import { useSocket } from '../context/SocketContext';

export default function AppLayout() {
  const { t } = useTranslation();
  const { user, logout, updateLanguage } = useAuth();
  const { overdueCount } = useSocket();
  const navigate = useNavigate();

  const initials = user?.name?.split(' ').map(w => w[0]).join('').toUpperCase().slice(0, 2) || '?';

  const navItems = [
    { to: '/', icon: '⊞', label: t('nav.dashboard'), end: true, roles: ['admin'] },
    { to: '/tasks', icon: '📋', label: t('nav.tasks'), roles: ['admin','reception','translator','senior'] },
    { to: '/tasks/new', icon: '➕', label: t('nav.newTask'), roles: ['admin','reception'] },
    { to: '/validation-queue', icon: '🔍', label: t('nav.validationQueue'), roles: ['senior','admin','reception'] },
    { to: '/users', icon: '👥', label: t('nav.users'), roles: ['admin'] },
    { to: '/caisse', icon: '💰', label: t('nav.caisse'), roles: ['admin'] },
    { to: '/reports', icon: '📊', label: t('nav.reports'), roles: ['admin'] },
    { to: '/settings', icon: '⚙', label: t('nav.settings'), roles: ['admin'] },
  ];

  return (
    <div className="app-layout">
      <aside className="sidebar">
        <div className="sidebar-logo">
          <h1>{t('appName')}</h1>
          <p>{t('common.operationsConsole')} - {t(`roles.${user?.role}`)}</p>
        </div>

        <div className="sidebar-section">Menu</div>
        <nav className="sidebar-nav">
          {navItems
            .filter(item => !item.roles || item.roles.includes(user?.role))
            .map(item => (
              <NavLink
                key={item.to}
                to={item.to}
                end={item.end}
                className={({ isActive }) => `nav-item${isActive ? ' active' : ''}`}
              >
                <span className="nav-icon">{item.icon}</span>
                <span className="nav-label">{item.label}</span>
                {item.to === '/' && overdueCount > 0 && (
                  <span className="nav-badge">{overdueCount}</span>
                )}
              </NavLink>
            ))}
        </nav>

        <div className="sidebar-bottom">
          {/* Language switcher — accessible from any page */}
          <div style={{ display: 'flex', gap: 4, padding: '6px 10px 10px' }}>
            {['en', 'ar', 'fr'].map(lang => (
              <button
                key={lang}
                className="btn btn-ghost btn-sm"
                style={{
                  flex: 1, padding: '4px 0', fontSize: 11, fontWeight: 700, justifyContent: 'center', textAlign: 'center',
                  background: user?.preferred_language === lang ? 'var(--accent-soft)' : undefined,
                  color: user?.preferred_language === lang ? 'var(--accent)' : undefined,
                  borderColor: user?.preferred_language === lang ? 'var(--accent)' : undefined,
                }}
                onClick={() => updateLanguage(lang)}
              >
                {lang.toUpperCase()}
              </button>
            ))}
          </div>

          <div className="sidebar-user">
            <div className="sidebar-user-avatar">{initials}</div>
            <div className="sidebar-user-info">
              <div className="sidebar-user-name truncate">{user?.name}</div>
              <div className="sidebar-user-role">{t(`roles.${user?.role}`)}</div>
            </div>
          </div>
          <button className="nav-item" style={{ marginTop: 4 }} onClick={async () => { await logout(); navigate('/login'); }}>
            <span className="nav-icon">🚪</span>
            <span>{t('nav.logout')}</span>
          </button>
        </div>
      </aside>

      <div className="main-content">
        <Outlet />
      </div>
    </div>
  );
}
