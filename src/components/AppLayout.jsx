import React from 'react';
import { Outlet, NavLink, useNavigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { useAuth } from '../context/AuthContext';
import { useSocket } from '../context/SocketContext';
import ExpenseQuickAction from './ExpenseQuickAction';
import brandLogo from '../../electron/assets/my-translator-icon.png';
import {
  canAccessCaisse,
  canAccessReports,
  canAccessSettings,
  canCreateTasks,
  canManageClients,
  canUseValidationQueue,
} from '../utils/permissions';

export default function AppLayout() {
  const { t } = useTranslation();
  const { user, logout } = useAuth();
  const { overdueCount } = useSocket();
  const navigate = useNavigate();

  const initials = user?.name?.split(' ').map(w => w[0]).join('').toUpperCase().slice(0, 2) || '?';

  const navItems = [
    { to: '/', icon: '⊞', label: t('nav.dashboard'), end: true, roles: ['admin'] },
    { to: '/tasks', icon: '📋', label: t('nav.tasks'), end: true, roles: ['admin','reception','translator','senior'] },
    { to: '/tasks/new', icon: '➕', label: t('nav.newTask'), end: true, visible: canCreateTasks(user?.role) },
    { to: '/clients', icon: '🧾', label: t('nav.clients', 'Clients'), end: true, visible: canManageClients(user?.role) },
    { to: '/validation-queue', icon: '🔍', label: t('nav.validationQueue'), visible: canUseValidationQueue(user?.role) },
    { to: '/users', icon: '👥', label: t('nav.users'), roles: ['admin'] },
    { to: '/caisse', icon: '💰', label: t('nav.caisse'), visible: canAccessCaisse(user?.role) },
    { to: '/reports', icon: '📊', label: t('nav.reports'), visible: canAccessReports(user?.role) },
    { to: '/settings', icon: '⚙', label: t('nav.settings'), visible: canAccessSettings(user?.role) },
  ];

  return (
    <div className="app-layout">
      <aside className="sidebar">
        <div className="sidebar-logo">
          <div className="sidebar-brand">
            <div className="sidebar-brand-mark">
              <img src={brandLogo} alt={`${t('appName')} logo`} />
            </div>
            <div className="sidebar-brand-copy">
              <h1>{t('appName')}</h1>
              <p>{t('common.operationsConsole')} - {t(`roles.${user?.role}`)}</p>
            </div>
          </div>
        </div>

        <div className="sidebar-section">Menu</div>
        <nav className="sidebar-nav">
          {navItems
            .filter(item => item.visible !== undefined ? item.visible : (!item.roles || item.roles.includes(user?.role)))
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
        <ExpenseQuickAction />
      </div>
    </div>
  );
}
