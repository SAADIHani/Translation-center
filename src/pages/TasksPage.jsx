import React, { useEffect, useState, useCallback, useMemo } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import usePageFilters from '../hooks/usePageFilters';
import { api } from '../api';
import { useAuth } from '../context/AuthContext';
import { useSocket } from '../context/SocketContext';
import StatusBadge from '../components/StatusBadge';
import DateRangeFilter from '../components/DateRangeFilter';
import PaginationControls from '../components/PaginationControls';
import { getPresetRange, isWithinDateRange, paginate } from '../utils/dateFilters';
import { summarizeTranslationPairs } from '../utils/translationPairs';
import { capitalizeFirst } from '../utils/textFormat';
import { matchesTaskSearch, sortTasks } from '../utils/taskSearch';
import TaskSortSelect from '../components/TaskSortSelect';
import { canCreateTasks, canAccessFinance } from '../utils/permissions';
import { formatDeadlineForDisplay } from '../utils/deadlines';

// Tabs visible per role
const ADMIN_STATUSES      = ['all','received','advance_paid','assigned','in_progress','paused','in_review','validating','validated','completed','returned','cancelled'];
const ASSIGNEE_ALL = 'all';
const ASSIGNEE_UNASSIGNED = '__unassigned';

export default function TasksPage() {
  const { t } = useTranslation();
  const { user } = useAuth();
  const { subscribe, addToast } = useSocket();
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const currency = t('common.currency');
  const [tasks, setTasks] = useState([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const {
    activeTab, setActiveTab, search, setSearch, sort, setSort, page, setPage,
    datePreset, setDatePreset, dateBasis, setDateBasis, from, setFrom, to, setTo,
    assigneeFilter, setAssigneeFilter, showOverdueOnly, setShowOverdueOnly,
  } = usePageFilters('tasks', {
    activeTab: 'all', search: '', sort: 'date_desc', datePreset: 'all', dateBasis: 'created', from: '', to: '',
    assigneeFilter: ASSIGNEE_ALL, showOverdueOnly: false, page: 1,
  });

  const STATUSES = ADMIN_STATUSES;
  const canViewFinancialColumns = canAccessFinance(user.role);

  const fetchTasks = useCallback(async ({ showLoading = true, notifyError = false } = {}) => {
    if (showLoading) setLoading(true);
    try {
      const data = await api.getTasks();
      setTasks(data);
      return true;
    } catch (error) {
      if (notifyError) {
        addToast(error.message || t('common.loadError'), 'error');
      }
      return false;
    } finally {
      if (showLoading) setLoading(false);
    }
  }, [addToast, t]);

  useEffect(() => { fetchTasks(); }, [fetchTasks]);

  // Auto-refresh on any task-related socket event
  useEffect(() => {
    const events = ['task_assigned', 'task_updated', 'task_created', 'task_submitted', 'task_claimed', 'task_validated', 'task_returned', 'task_deleted', 'overdue_alert'];
    const unsubs = events.map((eventName) => subscribe(eventName, () => {
      fetchTasks({ showLoading: false });
    }));
    return () => unsubs.forEach(fn => fn());
  }, [subscribe, fetchTasks]);

  async function handleRefresh() {
    setRefreshing(true);
    try {
      const ok = await fetchTasks({ showLoading: false, notifyError: true });
      if (ok) {
        addToast(t('tasks.listRefreshed', 'Task list refreshed'), 'success');
      }
    } finally {
      setRefreshing(false);
    }
  }

  useEffect(() => {
    if (searchParams.has('overdue') && (searchParams.get('overdue') === '1') !== showOverdueOnly) {
      setShowOverdueOnly(searchParams.get('overdue') === '1');
      setPage(1);
    }
  }, [searchParams, showOverdueOnly, setShowOverdueOnly, setPage]);

  useEffect(() => {
    if (STATUSES.includes(activeTab)) return;
    setActiveTab('all');
  }, [STATUSES, activeTab]);

  const assigneeOptions = useMemo(() => {
    const people = new Map();
    let hasUnassigned = false;

    tasks.forEach(task => {
      if (task.assigned_to) {
        people.set(String(task.assigned_to), task.assigned_to_name || `#${task.assigned_to}`);
      } else {
        hasUnassigned = true;
      }
    });

    return {
      hasUnassigned,
      people: Array.from(people, ([id, name]) => ({ id, name }))
        .sort((a, b) => a.name.localeCompare(b.name)),
    };
  }, [tasks]);

  const deadlineUrgency = (task) => task.deadline_urgency;

  const listedTasks = tasks;

  const matchesVisibleFiltersWithoutStatus = (task) => {
    const matchSearch = matchesTaskSearch(task, search);
    const inPeriod = (date) => isWithinDateRange(date, from, to);
    const lastUpdated = task.last_activity_at || task.updated_at;
    const matchDate = showOverdueOnly || (!from && !to) || (
      dateBasis === 'assigned' ? inPeriod(task.assigned_at) :
      dateBasis === 'updated' ? inPeriod(lastUpdated) :
      dateBasis === 'assigned_or_updated' ? inPeriod(task.assigned_at) || inPeriod(lastUpdated) :
      inPeriod(task.created_at)
    );
    const matchAssignee =
      assigneeFilter === ASSIGNEE_ALL ||
      (assigneeFilter === ASSIGNEE_UNASSIGNED
        ? !task.assigned_to
        : String(task.assigned_to) === assigneeFilter);
    return matchSearch && matchDate && matchAssignee;
  };

  const overdueCount = listedTasks.filter((task) => matchesVisibleFiltersWithoutStatus(task) && deadlineUrgency(task)).length;

  const matchesActiveFilters = (task) => {
    const matchVisibleFilters = matchesVisibleFiltersWithoutStatus(task);
    const matchOverdue = !showOverdueOnly || deadlineUrgency(task);
    return matchVisibleFilters && matchOverdue;
  };

  const filtered = listedTasks.filter(task => {
    const matchTab = activeTab === 'all' || task.status === activeTab;
    return matchTab && matchesActiveFilters(task);
  });

  const sortedTasks = sortTasks(filtered, sort);

  const { pageItems, totalPages, currentPage } = paginate(sortedTasks, page, 12);

  const countByStatus = (status) => listedTasks.filter((task) => (
    (status === 'all' || task.status === status) && matchesActiveFilters(task)
  )).length;

  const getDeadlineStyle = (task) => {
    const urgency = deadlineUrgency(task);
    if (urgency === 'overdue') {
      return { color: 'var(--red)', fontWeight: 700 };
    }
    if (urgency === 'due_soon') {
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

  function handleOverdueToggle(event) {
    const checked = event.target.checked;
    setShowOverdueOnly(checked);

    const nextParams = new URLSearchParams(searchParams);
    if (checked) {
      nextParams.set('overdue', '1');
    } else {
      nextParams.delete('overdue');
    }
    setSearchParams(nextParams, { replace: true });
    setPage(1);
  }

  return (
    <>
      <div className="topbar tasks-topbar">
        <span className="topbar-title">{t('nav.tasks')}</span>
        <div className="topbar-actions tasks-topbar-actions">
          <button className="btn btn-ghost btn-sm" onClick={handleRefresh} disabled={refreshing}>
            ↻ {refreshing ? t('common.loading') : t('common.refresh')}
          </button>
          <label className={`task-overdue-toggle${showOverdueOnly ? ' active' : ''}`}>
            <input
              className="task-overdue-toggle-checkbox"
              type="checkbox"
              checked={showOverdueOnly}
              onChange={handleOverdueToggle}
            />
            <span className="task-overdue-toggle-label">{t('tasks.pickupAlerts', 'Pickup alerts')}</span>
            {overdueCount > 0 && (
              <span className="task-overdue-toggle-count">{overdueCount}</span>
            )}
          </label>
          <div className="search-bar">
            <span style={{ color: 'var(--text-3)' }}>🔍</span>
            <input
              aria-label={t('tasks.searchPlaceholder')}
              placeholder={t('tasks.searchPlaceholder')}
              value={search}
              onChange={e => { setSearch(e.target.value); setPage(1); }}
            />
          </div>
          {canCreateTasks(user.role) && (
            <button className="btn btn-primary" onClick={() => navigate('/tasks/new')}>
              + {t('nav.newTask')}
            </button>
          )}
        </div>
      </div>

      <div className="page-body">
        <div style={{ display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap', marginBottom: 16 }}>
          <label style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <span className="form-label" style={{ margin: 0 }}>{t('tasks.dateBasis')}</span>
            <select className="input" value={dateBasis}
              onChange={e => { setDateBasis(e.target.value); setPage(1); }}>
              {['created', 'assigned', 'updated', 'assigned_or_updated'].map((value) => (
                <option key={value} value={value}>{t(`tasks.dateBasisOptions.${value}`)}</option>
              ))}
            </select>
          </label>
          <DateRangeFilter
            t={t}
            preset={datePreset}
            from={from}
            to={to}
            onPresetChange={handlePresetChange}
            onFromChange={(value) => { setDatePreset('custom'); setFrom(value); setPage(1); }}
            onToChange={(value) => { setDatePreset('custom'); setTo(value); setPage(1); }}
          />
          <TaskSortSelect value={sort} onChange={value => { setSort(value); setPage(1); }} />
          {(
            <label style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <span style={{ color: 'var(--text-3)', fontSize: 12, fontWeight: 600 }}>
                {t('tasks.assigneeFilter')}
              </span>
              <select
                className="input"
                value={assigneeFilter}
                onChange={e => { setAssigneeFilter(e.target.value); setPage(1); }}
                style={{ width: 190 }}
              >
                <option value={ASSIGNEE_ALL}>{t('tasks.allAssignees')}</option>
                {assigneeOptions.hasUnassigned && (
                  <option value={ASSIGNEE_UNASSIGNED}>{t('tasks.unassigned')}</option>
                )}
                {assigneeOptions.people.map(person => (
                  <option key={person.id} value={person.id}>{person.name}</option>
                ))}
              </select>
            </label>
          )}
        </div>



        <div className="tabs">
          {STATUSES.map(s => (
            <button key={s} className={`tab${activeTab === s ? ' active' : ''}`} onClick={() => setActiveTab(s)}>
              {s === 'all' ? t('common.all') : t(`status.${s}`)}
              <span className="tab-count">{countByStatus(s)}</span>
            </button>
          ))}
        </div>

        {loading ? (
          <div className="empty-state"><p>{t('common.loading')}</p></div>
        ) : sortedTasks.length === 0 ? (
          <div className="empty-state">
            <div className="empty-icon">📭</div>
            <p>{tasks.length > 0 ? t('tasks.noTasksForFilters', 'No tasks match the current filters. Try Year or clear the search.') : t('tasks.noTasks')}</p>
          </div>
        ) : (
          <div className="card" style={{ padding: 0 }}>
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
                    {canViewFinancialColumns && <th>{t('tasks.totalPrice')}</th>}
                    {canViewFinancialColumns && <th>{t('tasks.remaining')}</th>}
                    <th>{t('tasks.status')}</th>
                    {user.role !== 'translator' && <th>{t('tasks.assignedTo')}</th>}
                    <th>{t('common.actions')}</th>
                  </tr>
                </thead>
                <tbody>
                  {pageItems.map((task, index) => (
                    <tr key={task.id} style={{ cursor: 'pointer' }}
                      onClick={() => navigate(`/tasks/${task.id}`)}>
                      <td className="text-sm text-muted">{(currentPage - 1) * 12 + index + 1}</td>
                      <td>
                        <div className="font-bold">{capitalizeFirst(task.client_name)}</div>
                        {deadlineUrgency(task) && (
                          <div style={{ fontSize: 10, ...getDeadlineStyle(task), marginTop: 2 }}>
                            ⚠ {deadlineUrgency(task) === 'overdue'
                              ? t('tasks.overdue', 'Overdue')
                              : t('tasks.pickupSoon', 'Pickup soon')}
                          </div>
                        )}
                      </td>
                      <td className="text-sm">{summarizeTranslationPairs(task)}</td>
                      <td className="text-sm font-bold">{task.document_count ?? t('tasks.countUnknown')}</td>
                      <td className="text-sm text-muted">{formatDeadlineForDisplay(task.created_at)}</td>
                      <td className="text-sm text-muted" style={getDeadlineStyle(task)}>{formatDeadlineForDisplay(task.deadline)}</td>
                      {canViewFinancialColumns && <td className="text-sm text-muted">{(task.total_price || 0).toLocaleString()} {currency}</td>}
                      {canViewFinancialColumns && (
                        <td className="text-sm">
                          <span style={{ color: (task.remaining_amount || 0) > 0 ? 'var(--yellow)' : 'var(--green)', fontWeight: 600 }}>
                            {(task.remaining_amount || 0).toLocaleString()} {currency}
                          </span>
                        </td>
                      )}
                      <td>
                        <StatusBadge status={task.status} />
                        {user.role !== 'translator' && task.status === 'validating' && task.validation_note && (
                          <div className="text-sm text-muted" style={{ marginTop: 4, maxWidth: 220, whiteSpace: 'normal' }}>
                            <strong>{t('tasks.validationNote', 'Validation note')}</strong>
                            <div dir="auto" style={{ display: '-webkit-box', WebkitLineClamp: 2, WebkitBoxOrient: 'vertical', overflow: 'hidden', overflowWrap: 'anywhere' }}>
                              {task.validation_note}
                            </div>
                          </div>
                        )}
                      </td>
                      {user.role !== 'translator' && (
                        <td className="text-sm text-muted">{task.assigned_to_name || '—'}</td>
                      )}
                      <td onClick={e => e.stopPropagation()}>
                        {(
                          <button className="btn btn-ghost btn-sm" onClick={() => navigate(`/tasks/${task.id}`)}>
                            {t('common.details')}
                          </button>
                        )}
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
