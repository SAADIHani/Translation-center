import React, { useEffect, useState, useCallback } from 'react';
import { useNavigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import usePageFilters from '../hooks/usePageFilters';
import { api } from '../api';
import { useSocket } from '../context/SocketContext';
import StatusBadge from '../components/StatusBadge';
import { BarChart, Bar, XAxis, YAxis, Tooltip, ResponsiveContainer, Cell, PieChart, Pie, Legend } from 'recharts';
import DateRangeFilter from '../components/DateRangeFilter';
import PaginationControls from '../components/PaginationControls';
import { getPresetRange, isWithinDateRange, paginate } from '../utils/dateFilters';
import { summarizeTranslationPairs } from '../utils/translationPairs';
import { formatDeadlineForDisplay } from '../utils/deadlines';

const STATUS_COLORS = {
  received: '#64748b', advance_paid: '#eab308', assigned: '#3b82f6',
  in_progress: '#f97316', paused: '#94a3b8', in_review: '#a855f7', validating: '#eab308',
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
  const { datePreset, setDatePreset, from, setFrom, to, setTo, page, setPage } = usePageFilters('dashboard', {
    datePreset: 'year', from: '', to: '', page: 1,
  });

  const fetchAll = useCallback(() => {
    Promise.all([api.getReportOverview(from, to), api.getTasks()])
      .then(([ov, tasks]) => {
        setOverview(ov);
        setRecentTasks(tasks.filter(task => isWithinDateRange(task.created_at, from, to)));
      })
      .catch(() => {})
      .finally(() => setLoading(false));
  }, [from, to]);

  useEffect(() => { fetchAll(); }, [fetchAll]);

  // Auto-refresh dashboard on any task event
  useEffect(() => {
    const events = ['task_created', 'task_updated', 'task_assigned', 'task_submitted', 'task_validated', 'task_returned', 'task_deleted', 'overdue_alert'];
    const unsubs = events.map(ev => subscribe(ev, fetchAll));
    return () => unsubs.forEach(fn => fn());
  }, [subscribe, fetchAll]);

  if (loading) return <div className="empty-state"><p>{t('common.loading')}</p></div>;

  const pagedRecentTasks = paginate(recentTasks, page, 5);

  function openOverdueTasks() {
    navigate('/tasks?overdue=1');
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
    ? t('dashboard.overdueAlertOne', '1 pickup alert')
    : t('dashboard.overdueAlertMany', { count: overdueCount, defaultValue: '{{count}} pickup alerts' });

  const statistics = [
    { label: t('dashboard.totalTasks'), value: overview?.totalTasks ?? 0, icon: '📋', color: 'var(--accent)' },
    { label: t('status.completed'), value: overview?.counts?.completed ?? 0, icon: '✓', color: 'var(--green)' },
    { label: t('dashboard.overdue'), value: overview?.overdueTasks ?? 0, icon: '⚠', color: 'var(--red)', action: openOverdueTasks },
    { label: t('dashboard.totalPayments'), value: `${(overview?.totalPayments ?? 0).toLocaleString()} ${currency}`, icon: '💰', color: 'var(--green)' },
    { label: t('dashboard.avgTurnaround'), value: overview?.avgTurnaround ? `${overview.avgTurnaround.toFixed(1)} ${t('dashboard.hours')}` : '—', icon: '⏱', color: 'var(--purple)' },
    { label: t('dashboard.openWorkflow'), value: (overview?.totalTasks ?? 0) - (overview?.counts?.completed ?? 0), icon: '⇄', color: 'var(--accent)' },
    { label: t('dashboard.validationReady'), value: (overview?.counts?.in_review ?? 0) + (overview?.counts?.validating ?? 0), icon: '☑', color: 'var(--green)' },
    { label: t('status.advance_paid'), value: overview?.counts?.advance_paid ?? 0, icon: '💳', color: 'var(--yellow)' },
  ];

  return (
    <>
      <div className="topbar dashboard-topbar">
        <div className="dashboard-topbar-main">
          <span className="topbar-title">{t('dashboard.title')}</span>
          {overdueCount > 0 && (
            <button type="button" className="btn btn-ghost btn-sm dashboard-overdue-link" onClick={openOverdueTasks}>
              <span className="overdue-dot" aria-hidden="true" />
              <span>{overdueAlertLabel}</span>
              <span className="dashboard-overdue-action">{t('tasks.openOverdueList')} →</span>
            </button>
          )}
        </div>
        <div className="dashboard-date-filter">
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
      </div>

      <div className="page-body dashboard-page">
        <div className="dashboard-statistics">
          {statistics.map(({ label, value, icon, color, action }) => {
            const Tag = action ? 'button' : 'div';
            return (
              <Tag key={label} type={action ? 'button' : undefined} className={`stat-card${action ? ' stat-card-action' : ''}`} onClick={action}>
                <div className="stat-icon" style={{ color }} aria-hidden="true">{icon}</div>
                <div>
                  <div className="stat-value" style={{ color }}>{value}</div>
                  <div className="stat-label">{label}</div>
                </div>
              </Tag>
            );
          })}
        </div>

        <div className="dashboard-charts">
          <div className="card dashboard-chart-card">
            <div className="card-header"><div className="card-title">{t('dashboard.tasksByStatus')}</div></div>
            <ResponsiveContainer width="100%" height={150}>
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

          <div className="card dashboard-chart-card">
            <div className="card-header"><div className="card-title">{t('reports.statusDistribution')}</div></div>
            <ResponsiveContainer width="100%" height={150}>
              <PieChart>
                <Pie data={pieData} dataKey="value" nameKey="name" cx="50%" cy="50%" outerRadius={48} paddingAngle={2}>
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

        <div className="card dashboard-recent-card">
          <div className="card-header">
            <div className="card-title">{t('dashboard.recentTasks')}</div>
            <button className="btn btn-ghost btn-sm" onClick={() => navigate('/tasks')}>{t('dashboard.viewAllTasks')} →</button>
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
                    <th>{t('tasks.languages')}</th>
                    <th>{t('tasks.documentCount')}</th>
                    <th>{t('tasks.creationDate')}</th>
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
                      <td className="text-sm">{task.document_count ?? t('tasks.countUnknown')}</td>
                      <td className="text-sm text-muted">{formatDeadlineForDisplay(task.created_at)}</td>
                      <td className="text-sm text-muted">{formatDeadlineForDisplay(task.deadline)}</td>
                      <td><StatusBadge status={task.status} /></td>
                      <td className="text-sm text-muted">{task.assigned_to_name || '—'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <div className="dashboard-pagination">
              <PaginationControls t={t} page={pagedRecentTasks.currentPage} totalPages={pagedRecentTasks.totalPages} onChange={setPage} />
            </div>
            </>
          )}
        </div>
      </div>
    </>
  );
}
