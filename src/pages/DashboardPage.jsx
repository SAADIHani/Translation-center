import React, { useEffect, useState, useCallback } from 'react';
import { useNavigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { api } from '../api';
import { useSocket } from '../context/SocketContext';
import StatusBadge from '../components/StatusBadge';
import { BarChart, Bar, XAxis, YAxis, Tooltip, ResponsiveContainer, Cell, PieChart, Pie, Legend } from 'recharts';
import DateRangeFilter from '../components/DateRangeFilter';
import PaginationControls from '../components/PaginationControls';
import { getPresetRange, paginate } from '../utils/dateFilters';
import { summarizeTranslationPairs } from '../utils/translationPairs';
import { formatDeadlineForDisplay } from '../utils/deadlines';

const STATUS_COLORS = {
  received: '#64748b', advance_paid: '#eab308', assigned: '#3b82f6',
  in_progress: '#f97316', in_review: '#a855f7', validating: '#eab308',
  validated: '#22c55e', completed: '#16a34a', returned: '#ef4444', cancelled: '#374151',
};

export default function DashboardPage() {
  const { t } = useTranslation();
  const { overdueCount, subscribe } = useSocket();
  const navigate = useNavigate();
  const currency = t('common.currency');
  const [overview, setOverview] = useState(null);
  const [recentTasks, setRecentTasks] = useState([]);
  const [loading, setLoading] = useState(true);
  const [datePreset, setDatePreset] = useState('year');
  const initialRange = getPresetRange('year');
  const [from, setFrom] = useState(initialRange.from);
  const [to, setTo] = useState(initialRange.to);
  const [page, setPage] = useState(1);

  const fetchAll = useCallback(() => {
    Promise.all([api.getReportOverview(from, to), api.getTasks()])
      .then(([ov, tasks]) => {
        setOverview(ov);
        setRecentTasks(tasks.filter(task => task.created_at >= `${from}T00:00:00` && task.created_at <= `${to}T23:59:59`));
      })
      .catch(() => {})
      .finally(() => setLoading(false));
  }, [from, to]);

  useEffect(() => { fetchAll(); }, [fetchAll]);

  // Auto-refresh dashboard on any task event
  useEffect(() => {
    const events = ['task_created', 'task_updated', 'task_assigned', 'task_submitted', 'task_validated', 'task_returned', 'task_deleted'];
    const unsubs = events.map(ev => subscribe(ev, fetchAll));
    return () => unsubs.forEach(fn => fn());
  }, [subscribe, fetchAll]);

  if (loading) return <div className="empty-state"><p>{t('common.loading')}</p></div>;

  const pagedRecentTasks = paginate(recentTasks, page, 8);

  function openOverdueTasks() {
    navigate('/tasks?overdue=1');
  }

  function handleActionKeyDown(event, action) {
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      action();
    }
  }

  function handlePresetChange(preset) {
    setDatePreset(preset);
    if (preset !== 'custom') {
      const range = getPresetRange(preset);
      setFrom(range.from);
      setTo(range.to);
    }
    setPage(1);
  }

  const pieData = overview ? Object.entries(overview.counts)
    .filter(([, v]) => v > 0)
    .map(([k, v]) => ({ name: t(`status.${k}`), value: v, color: STATUS_COLORS[k] })) : [];

  const barData = overview ? Object.entries(overview.counts).map(([k, v]) => ({
    name: t(`status.${k}`).substring(0, 10),
    count: v,
    color: STATUS_COLORS[k],
  })) : [];
  const overdueAlertLabel = overdueCount === 1
    ? t('dashboard.overdueAlertOne', '1 overdue task')
    : t('dashboard.overdueAlertMany', { count: overdueCount, defaultValue: '{{count}} overdue tasks' });

  return (
    <>
      <div className="topbar">
        <span className="topbar-title">{t('appName')} — {t('dashboard.title')}</span>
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

        {overdueCount > 0 && (
          <div className="alert-banner">
            <div className="overdue-dot" />
            {overdueAlertLabel} - {t('alerts.overdue')}
            <button type="button" className="btn btn-ghost btn-sm" style={{ marginLeft: 'auto' }} onClick={openOverdueTasks}>
              {t('tasks.openOverdueList')}
            </button>
          </div>
        )}

        <div className="hero-strip">
          <div className="card hero-panel">
            <div className="hero-kicker">{t('dashboard.heroKicker')}</div>
            <div className="hero-title">{t('dashboard.heroTitle')}</div>
            <div className="hero-text">
              {t('dashboard.heroText')}
            </div>
            <div className="hero-meta">
              <div className="hero-meta-item">
                <div className="hero-meta-label">{t('dashboard.openWorkflow')}</div>
                <div className="hero-meta-value">{(overview?.totalTasks ?? 0) - (overview?.counts?.completed ?? 0)}</div>
              </div>
              <div className="hero-meta-item">
                <div className="hero-meta-label">{t('dashboard.validationReady')}</div>
                <div className="hero-meta-value">{(overview?.counts?.in_review ?? 0) + (overview?.counts?.validating ?? 0)}</div>
              </div>
            </div>
          </div>

          <div className="card">
            <div className="card-header">
              <div>
                <div className="card-title">{t('dashboard.controlSignal')}</div>
                <div className="card-subtitle">{t('dashboard.riskMarkers')}</div>
              </div>
            </div>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
              <div className="data-panel">
                <div className="hero-meta-label">{t('dashboard.overdueAlert')}</div>
                <div className="hero-meta-value" style={{ color: 'var(--red)' }}>{overview?.overdueTasks ?? 0}</div>
              </div>
              <div className="data-panel">
                <div className="hero-meta-label">{t('status.advance_paid')}</div>
                <div className="hero-meta-value" style={{ color: 'var(--yellow)' }}>{overview?.counts?.advance_paid ?? 0}</div>
              </div>
              <div className="data-panel">
                <div className="hero-meta-label">{t('dashboard.validatedView')}</div>
                <div className="hero-meta-value" style={{ color: 'var(--green)' }}>{overview?.counts?.completed ?? 0}</div>
              </div>
            </div>
          </div>
        </div>

        <div className="stats-grid">
          <div className="stat-card">
            <div className="stat-icon" style={{ background: 'var(--accent-dim)', color: 'var(--accent)' }}>📋</div>
            <div>
              <div className="stat-label">{t('dashboard.totalTasks')}</div>
              <div className="stat-value">{overview?.totalTasks ?? 0}</div>
            </div>
          </div>
          <div className="stat-card">
            <div className="stat-icon" style={{ background: 'var(--green-soft)', color: 'var(--green)' }}>✓</div>
            <div>
              <div className="stat-label">{t('status.completed')}</div>
              <div className="stat-value" style={{ color: 'var(--green)' }}>{overview?.counts?.completed ?? 0}</div>
            </div>
          </div>
          <div
            className="stat-card stat-card-action"
            role="button"
            tabIndex={0}
            onClick={openOverdueTasks}
            onKeyDown={(event) => handleActionKeyDown(event, openOverdueTasks)}
          >
            <div className="stat-icon" style={{ background: 'var(--red-soft)', color: 'var(--red)' }}>⚠</div>
            <div>
              <div className="stat-label">{t('dashboard.overdue')}</div>
              <div className="stat-value" style={{ color: 'var(--red)' }}>{overview?.overdueTasks ?? 0}</div>
            </div>
          </div>
          <div className="stat-card">
            <div className="stat-icon" style={{ background: 'var(--yellow-soft)', color: 'var(--yellow)' }}>💰</div>
            <div>
              <div className="stat-label">{t('dashboard.totalPayments')}</div>
              <div className="stat-value">{(overview?.totalPayments ?? 0).toLocaleString()}</div>
              <div className="stat-sub">{currency}</div>
            </div>
          </div>
          <div className="stat-card">
            <div className="stat-icon" style={{ background: 'var(--purple-soft)', color: 'var(--purple)' }}>⏱</div>
            <div>
              <div className="stat-label">{t('dashboard.avgTurnaround')}</div>
              <div className="stat-value">{overview?.avgTurnaround ? overview.avgTurnaround.toFixed(1) : '—'}</div>
              <div className="stat-sub">{t('dashboard.hours')}</div>
            </div>
          </div>
        </div>

        <div className="grid-2" style={{ marginBottom: 24 }}>
          <div className="card">
            <div className="card-header"><div className="card-title">{t('dashboard.tasksByStatus')}</div></div>
            <ResponsiveContainer width="100%" height={200}>
              <BarChart data={barData} margin={{ top: 0, right: 0, left: -20, bottom: 0 }}>
                <XAxis dataKey="name" tick={{ fontSize: 10, fill: '#64748b' }} />
                <YAxis tick={{ fontSize: 10, fill: '#64748b' }} allowDecimals={false} />
                <Tooltip
                  contentStyle={{ background: 'var(--surface)', border: '1px solid var(--border)', borderRadius: 8 }}
                  labelStyle={{ color: 'var(--text)', fontWeight: 700 }}
                  itemStyle={{ color: 'var(--text-2)' }}
                />
                <Bar dataKey="count" radius={[4, 4, 0, 0]}>
                  {barData.map((entry, i) => <Cell key={i} fill={entry.color} />)}
                </Bar>
              </BarChart>
            </ResponsiveContainer>
          </div>

          <div className="card">
            <div className="card-header"><div className="card-title">Distribution</div></div>
            <ResponsiveContainer width="100%" height={200}>
              <PieChart>
                <Pie data={pieData} dataKey="value" nameKey="name" cx="50%" cy="50%" outerRadius={75} paddingAngle={2}>
                  {pieData.map((entry, i) => <Cell key={i} fill={entry.color} />)}
                </Pie>
                <Tooltip
                  contentStyle={{ background: 'var(--surface)', border: '1px solid var(--border)', borderRadius: 8 }}
                  itemStyle={{ color: 'var(--text-2)' }}
                />
                <Legend iconType="circle" iconSize={8} wrapperStyle={{ fontSize: 11 }} />
              </PieChart>
            </ResponsiveContainer>
          </div>
        </div>

        <div className="card">
          <div className="card-header">
            <div className="card-title">{t('dashboard.recentTasks')}</div>
            <button className="btn btn-ghost btn-sm" onClick={() => navigate('/tasks')}>View All →</button>
          </div>
          {recentTasks.length === 0 ? (
            <div className="empty-state"><div className="empty-icon">📭</div><p>{t('tasks.noTasks')}</p></div>
          ) : (
            <>
            <div className="table-wrap">
              <table>
                <thead>
                  <tr>
                    <th>#</th>
                    <th>{t('tasks.client')}</th>
                    <th>Languages</th>
                    <th>{t('tasks.deadline')}</th>
                    <th>{t('tasks.status')}</th>
                    <th>{t('tasks.assignedTo')}</th>
                  </tr>
                </thead>
                <tbody>
                  {pagedRecentTasks.pageItems.map(task => (
                    <tr key={task.id} style={{ cursor: 'pointer' }} onClick={() => navigate(`/tasks/${task.id}`)}>
                      <td className="text-muted text-sm">#{String(task.id).padStart(4,'0')}</td>
                      <td className="font-bold">{task.client_name}</td>
                      <td className="text-sm">{summarizeTranslationPairs(task)}</td>
                      <td className="text-sm text-muted">{formatDeadlineForDisplay(task.deadline)}</td>
                      <td><StatusBadge status={task.status} /></td>
                      <td className="text-sm text-muted">{task.assigned_to_name || '—'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <div style={{ paddingTop: 12 }}>
              <PaginationControls t={t} page={pagedRecentTasks.currentPage} totalPages={pagedRecentTasks.totalPages} onChange={setPage} />
            </div>
            </>
          )}
        </div>
      </div>
    </>
  );
}
