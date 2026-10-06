import React from 'react';
import { Outlet, NavLink, useNavigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { useAuth } from '../context/AuthContext';
import { useSocket } from '../context/SocketContext';
import ExpenseQuickAction from './ExpenseQuickAction';
import brandLogo from '../assets/sidebar-brand-logo.png';
import dashboardIcon from '../../assets/Icons Tradexa/Tableau de bord.png';
import tasksIcon from '../../assets/Icons Tradexa/Tâches.png';
import newTaskIcon from '../../assets/Icons Tradexa/Nouvelle tâche.png';
import clientsIcon from '../../assets/Icons Tradexa/Clients.png';
import validationQueueIcon from '../../assets/Icons Tradexa/File de validation.png';
import usersIcon from '../../assets/Icons Tradexa/Utilisateurs.png';
import caisseIcon from '../../assets/Icons Tradexa/Caisse & Finances.png';
import reportsIcon from '../../assets/Icons Tradexa/Rapports.png';
import settingsIcon from '../../assets/Icons Tradexa/Paramètres.png';
import logoutIcon from '../../assets/Icons Tradexa/Déconnexion.png';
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
    { to: '/', iconSrc: dashboardIcon, label: t('nav.dashboard'), end: true, roles: ['admin'] },
    { to: '/tasks', iconSrc: tasksIcon, label: t('nav.tasks'), end: true, roles: ['admin', 'reception', 'translator', 'senior'] },
    { to: '/tasks/new', iconSrc: newTaskIcon, label: t('nav.newTask'), end: true, visible: canCreateTasks(user?.role) },
    { to: '/clients', iconSrc: clientsIcon, label: t('nav.clients', 'Clients'), end: true, visible: canManageClients(user?.role) },
    { to: '/validation-queue', iconSrc: validationQueueIcon, label: t('nav.validationQueue'), visible: canUseValidationQueue(user?.role) },
    { to: '/users', iconSrc: usersIcon, label: t('nav.users'), roles: ['admin'] },
    { to: '/caisse', iconSrc: caisseIcon, label: t('nav.caisse'), visible: canAccessCaisse(user?.role) },
    { to: '/reports', iconSrc: reportsIcon, label: t('nav.reports'), visible: canAccessReports(user?.role) },
    { to: '/settings', iconSrc: settingsIcon, label: t('nav.settings'), visible: canAccessSettings(user?.role) },
  ];

  return (
    <div className="app-layout">
      <aside className="sidebar">
        <div className="sidebar-logo">
          <div className="sidebar-brand">
            <img className="sidebar-brand-logo" src={brandLogo} alt={`${t('appName')} logo`} />
            <p>{t('common.operationsConsole')} - {t(`roles.${user?.role}`)}</p>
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
                <span className="nav-icon" aria-hidden="true">
                  <img src={item.iconSrc} alt="" />
                </span>
                <span className="nav-label">{item.label}</span>
                {item.to === '/' && overdueCount > 0 && (
                  <span className="nav-badge">{overdueCount}</span>
                )}
              </NavLink>
            ))}
        </nav>

        <div className="sidebar-bottom">
          <ExpenseQuickAction />
          <div className="sidebar-user">
            <div className="sidebar-user-avatar">{initials}</div>
            <div className="sidebar-user-info">
              <div className="sidebar-user-name truncate">{user?.name}</div>
              <div className="sidebar-user-role">{t(`roles.${user?.role}`)}</div>
            </div>
          </div>
          <button className="nav-item" style={{ marginTop: 4 }} onClick={async () => { await logout(); navigate('/login'); }}>
            <span className="nav-icon" aria-hidden="true">
              <img src={logoutIcon} alt="" />
            </span>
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
