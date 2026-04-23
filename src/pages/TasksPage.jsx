import React, { useEffect, useState, useCallback } from 'react';
import { useNavigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { api } from '../api';
import { useAuth } from '../context/AuthContext';
import { useSocket } from '../context/SocketContext';
import StatusBadge from '../components/StatusBadge';
import DateRangeFilter from '../components/DateRangeFilter';
import PaginationControls from '../components/PaginationControls';
import { getPresetRange, isWithinDateRange, paginate } from '../utils/dateFilters';

// Tabs visible per role
const ADMIN_STATUSES      = ['all','received','advance_paid','assigned','in_progress','in_review','validating','validated','completed','returned','cancelled'];
const TRANSLATOR_STATUSES = ['all','assigned','in_progress','validating','validated','completed','returned','cancelled'];
const SENIOR_STATUSES     = ['all','in_review','validating','validated','completed','returned','cancelled'];

export default function TasksPage() {
  const { t } = useTranslation();
  const { user } = useAuth();
  const { subscribe } = useSocket();
  const navigate = useNavigate();
  const currency = t('common.currency');
  const [tasks, setTasks] = useState([]);
  const [loading, setLoading] = useState(true);
  const [activeTab, setActiveTab] = useState('all');
  const [search, setSearch] = useState('');
  const [datePreset, setDatePreset] = useState('year');
  const initialRange = getPresetRange('year');
  const [from, setFrom] = useState(initialRange.from);
  const [to, setTo] = useState(initialRange.to);
  const [page, setPage] = useState(1);

  const STATUSES =
    user.role === 'translator' ? TRANSLATOR_STATUSES :
    user.role === 'senior'     ? SENIOR_STATUSES :
    ADMIN_STATUSES; // admin + reception

  const fetchTasks = useCallback(() => {
    setLoading(true);
    api.getTasks().then(setTasks).catch(() => {}).finally(() => setLoading(false));
  }, []);

  useEffect(() => { fetchTasks(); }, [fetchTasks]);

  // Auto-refresh on any task-related socket event
  useEffect(() => {
    const events = ['task_assigned', 'task_updated', 'task_created', 'task_submitted', 'task_claimed', 'task_validated', 'task_returned'];
    const unsubs = events.map(ev => subscribe(ev, fetchTasks));
    return () => unsubs.forEach(fn => fn());
  }, [subscribe, fetchTasks]);

  const filtered = tasks.filter(task => {
    const matchTab = activeTab === 'all' || task.status === activeTab;
    const q = search.toLowerCase();
    const matchSearch = !q || task.client_name?.toLowerCase().includes(q) ||
      task.source_language?.toLowerCase().includes(q) || task.target_language?.toLowerCase().includes(q) ||
      String(task.id).includes(q);
    const matchDate = isWithinDateRange(task.created_at, from, to);
    return matchTab && matchSearch && matchDate;
  });

  const sortedTasks = [...filtered].sort((a, b) => {
    const aIsPriority = a.status === 'advance_paid';
    const bIsPriority = b.status === 'advance_paid';

    if (aIsPriority !== bIsPriority) return aIsPriority ? -1 : 1;
    if (!aIsPriority && !bIsPriority) return 0;

    const aDeadline = a.deadline ? new Date(a.deadline).getTime() : Number.POSITIVE_INFINITY;
    const bDeadline = b.deadline ? new Date(b.deadline).getTime() : Number.POSITIVE_INFINITY;

    if (aDeadline !== bDeadline) return aDeadline - bDeadline;
    return 0;
  });

  const { pageItems, totalPages, currentPage } = paginate(sortedTasks, page, 12);

  const countByStatus = (s) => tasks.filter(task => task.status === s).length;

  const isOverdue = (task) => new Date(task.deadline) < new Date() && !['completed','cancelled'].includes(task.status);

  const getDeadlineUrgency = (task) => {
    if (task.status !== 'advance_paid' || !task.deadline) return null;
    const msPerDay = 24 * 60 * 60 * 1000;
    const daysLeft = Math.ceil((new Date(task.deadline).getTime() - Date.now()) / msPerDay);

    if (daysLeft <= 2) return 'critical';
    if (daysLeft <= 3) return 'warning';
    return null;
  };

  const getDeadlineStyle = (task) => {
    const urgency = getDeadlineUrgency(task);
    if (urgency === 'critical') {
      return { color: 'var(--red)', fontWeight: 700 };
    }
    if (urgency === 'warning') {
      return { color: 'var(--yellow)', fontWeight: 700 };
    }
    return {};
  };

  function handlePresetChange(preset) {
    setDatePreset(preset);
    if (preset !== 'custom') {
      const range = getPresetRange(preset);
      setFrom(range.from);
      setTo(range.to);
    }
    setPage(1);
  }

  return (
    <>
      <div className="topbar">
        <span className="topbar-title">{t('nav.tasks')}</span>
        <div className="topbar-actions">
          <div className="search-bar">
            <span style={{ color: 'var(--text-3)' }}>🔍</span>
            <input
              placeholder={t('tasks.searchPlaceholder')}
              value={search}
              onChange={e => setSearch(e.target.value)}
            />
          </div>
          {(user.role === 'admin' || user.role === 'reception') && (
            <button className="btn btn-primary" onClick={() => navigate('/tasks/new')}>
              + {t('nav.newTask')}
            </button>
          )}
        </div>
      </div>

      <div className="page-body">
        <div style={{ marginBottom: 16 }}>
          <DateRangeFilter
            t={t}
            preset={datePreset}
            from={from}
            to={to}
            onPresetChange={handlePresetChange}
            onFromChange={(value) => { setDatePreset('custom'); setFrom(value); setPage(1); }}
            onToChange={(value) => { setDatePreset('custom'); setTo(value); setPage(1); }}
          />
        </div>

        <div className="tabs">
          {STATUSES.map(s => (
            <button key={s} className={`tab${activeTab === s ? ' active' : ''}`} onClick={() => setActiveTab(s)}>
              {s === 'all' ? t('common.all') : t(`status.${s}`)}
              <span className="tab-count">{s === 'all' ? tasks.length : countByStatus(s)}</span>
            </button>
          ))}
        </div>

        {loading ? (
          <div className="empty-state"><p>{t('common.loading')}</p></div>
        ) : sortedTasks.length === 0 ? (
          <div className="empty-state">
            <div className="empty-icon">📭</div>
            <p>{t('tasks.noTasks')}</p>
          </div>
        ) : (
          <div className="card" style={{ padding: 0 }}>
            <div className="table-wrap">
              <table>
                <thead>
                  <tr>
                    <th>#</th>
                    <th>{t('tasks.client')}</th>
                    <th>Languages</th>
                    <th>{t('tasks.deadline')}</th>
                    {(user.role === 'admin' || user.role === 'reception') && <th>{t('tasks.totalPrice')}</th>}
                    {(user.role === 'admin' || user.role === 'reception') && <th>{t('tasks.remaining')}</th>}
                    <th>{t('tasks.status')}</th>
                    {user.role !== 'translator' && <th>{t('tasks.assignedTo')}</th>}
                    <th>{t('common.actions')}</th>
                  </tr>
                </thead>
                <tbody>
                  {pageItems.map(task => (
                    <tr key={task.id} style={{ cursor: 'pointer' }} onClick={() => navigate(`/tasks/${task.id}`)}>
                      <td className="text-sm text-muted">#{String(task.id).padStart(4,'0')}</td>
                      <td>
                        <div className="font-bold">{task.client_name}</div>
                        {isOverdue(task) && (
                          <div style={{ fontSize: 10, color: 'var(--red)', fontWeight: 700, marginTop: 2 }}>
                            ⚠ OVERDUE
                          </div>
                        )}
                      </td>
                      <td className="text-sm">{task.source_language} → {task.target_language}</td>
                       <td className="text-sm text-muted" style={getDeadlineStyle(task)}>{task.deadline ? new Date(task.deadline).toLocaleDateString() : '—'}</td>
                      {(user.role === 'admin' || user.role === 'reception') && <td className="text-sm text-muted">{(task.total_price || 0).toLocaleString()} {currency}</td>}
                      {(user.role === 'admin' || user.role === 'reception') && (
                        <td className="text-sm">
                          <span style={{ color: (task.remaining_amount || 0) > 0 ? 'var(--yellow)' : 'var(--green)', fontWeight: 600 }}>
                            {(task.remaining_amount || 0).toLocaleString()} {currency}
                          </span>
                        </td>
                      )}
                      <td><StatusBadge status={task.status} /></td>
                      {user.role !== 'translator' && (
                        <td className="text-sm text-muted">{task.assigned_to_name || '—'}</td>
                      )}
                      <td onClick={e => e.stopPropagation()}>
                        <button className="btn btn-ghost btn-sm" onClick={() => navigate(`/tasks/${task.id}`)}>
                          {t('common.details')}
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <div style={{ padding: '0 16px 16px' }}>
              <PaginationControls t={t} page={currentPage} totalPages={totalPages} onChange={setPage} />
            </div>
          </div>
        )}
      </div>
    </>
  );
}
