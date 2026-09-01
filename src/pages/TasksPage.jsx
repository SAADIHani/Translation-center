import React, { useEffect, useState, useCallback, useMemo } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { api } from '../api';
import { useAuth } from '../context/AuthContext';
import { useSocket } from '../context/SocketContext';
import StatusBadge from '../components/StatusBadge';
import DateRangeFilter from '../components/DateRangeFilter';
import PaginationControls from '../components/PaginationControls';
import { getPresetRange, isWithinDateRange, paginate } from '../utils/dateFilters';
import { summarizeTranslationPairs } from '../utils/translationPairs';
import { capitalizeFirst } from '../utils/textFormat';
import { canCreateTasks } from '../utils/permissions';

// Tabs visible per role
const ADMIN_STATUSES      = ['all','received','advance_paid','assigned','in_progress','in_review','validating','validated','completed','returned','cancelled'];
const TRANSLATOR_STATUSES = ['all','assigned','in_progress','validating','validated','completed','returned','cancelled'];
const SENIOR_STATUSES     = ['all','assigned','in_progress','in_review','validating','validated','completed','returned','cancelled'];
const ASSIGNEE_ALL = 'all';
const ASSIGNEE_UNASSIGNED = '__unassigned';
const TASK_FILTERS_STORAGE_KEY = 'tc_tasks_filters_v1';

function readStoredTaskFilters() {
  if (typeof window === 'undefined') return null;
  try {
    const parsed = JSON.parse(window.localStorage.getItem(TASK_FILTERS_STORAGE_KEY) || 'null');
    return parsed && typeof parsed === 'object' ? parsed : null;
  } catch {
    return null;
  }
}

function writeStoredTaskFilters(filters) {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(TASK_FILTERS_STORAGE_KEY, JSON.stringify(filters));
  } catch {}
}

function getInitialTaskFilters(searchParams) {
  const stored = readStoredTaskFilters();
  const fallbackRange = getPresetRange('year');

  return {
    activeTab: typeof stored?.activeTab === 'string' ? stored.activeTab : 'all',
    search: typeof stored?.search === 'string' ? stored.search : '',
    datePreset: typeof stored?.datePreset === 'string' ? stored.datePreset : 'year',
    from: typeof stored?.from === 'string' ? stored.from : fallbackRange.from,
    to: typeof stored?.to === 'string' ? stored.to : fallbackRange.to,
    assigneeFilter: typeof stored?.assigneeFilter === 'string' ? stored.assigneeFilter : ASSIGNEE_ALL,
    showOverdueOnly: searchParams.get('overdue') === '1' || stored?.showOverdueOnly === true,
  };
}

export default function TasksPage() {
  const { t } = useTranslation();
  const { user } = useAuth();
  const { subscribe, addToast } = useSocket();
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const currency = t('common.currency');
  const initialFilters = useMemo(() => getInitialTaskFilters(searchParams), []);
  const [tasks, setTasks] = useState([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [activeTab, setActiveTab] = useState(initialFilters.activeTab);
  const [search, setSearch] = useState(initialFilters.search);
  const [datePreset, setDatePreset] = useState(initialFilters.datePreset);
  const [from, setFrom] = useState(initialFilters.from);
  const [to, setTo] = useState(initialFilters.to);
  const [assigneeFilter, setAssigneeFilter] = useState(initialFilters.assigneeFilter);
  const [page, setPage] = useState(1);
  const showOverdueOnly = searchParams.get('overdue') === '1';

  const STATUSES =
    user.role === 'translator' ? TRANSLATOR_STATUSES :
    user.role === 'senior'     ? SENIOR_STATUSES :
    ADMIN_STATUSES; // admin + reception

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
    const events = ['task_assigned', 'task_updated', 'task_created', 'task_submitted', 'task_claimed', 'task_validated', 'task_returned', 'task_deleted'];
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
    if (searchParams.get('overdue') || !initialFilters.showOverdueOnly) return;
    const nextParams = new URLSearchParams(searchParams);
    nextParams.set('overdue', '1');
    setSearchParams(nextParams, { replace: true });
  }, [initialFilters.showOverdueOnly, searchParams, setSearchParams]);

  useEffect(() => {
    if (STATUSES.includes(activeTab)) return;
    setActiveTab('all');
  }, [STATUSES, activeTab]);

  useEffect(() => {
    setPage(1);
  }, [showOverdueOnly]);

  useEffect(() => {
    writeStoredTaskFilters({
      activeTab,
      search,
      datePreset,
      from,
      to,
      assigneeFilter,
      showOverdueOnly,
    });
  }, [activeTab, search, datePreset, from, to, assigneeFilter, showOverdueOnly]);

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

  const isOverdue = (task) => {
    if (!task.deadline || ['completed', 'cancelled'].includes(task.status)) return false;
    const deadline = new Date(task.deadline).getTime();
    return Number.isFinite(deadline) && deadline < Date.now();
  };

  const overdueCount = tasks.filter(isOverdue).length;

  const filtered = tasks.filter(task => {
    const matchTab = activeTab === 'all' || task.status === activeTab;
    const q = search.toLowerCase();
    const pairSummary = summarizeTranslationPairs(task).toLowerCase();
    const matchSearch = !q || task.client_name?.toLowerCase().includes(q) ||
      pairSummary.includes(q) ||
      String(task.id).includes(q);
    const matchDate = showOverdueOnly ? true : isWithinDateRange(task.created_at, from, to);
    const matchAssignee =
      assigneeFilter === ASSIGNEE_ALL ||
      (assigneeFilter === ASSIGNEE_UNASSIGNED
        ? !task.assigned_to
        : String(task.assigned_to) === assigneeFilter);
    const matchOverdue = !showOverdueOnly || isOverdue(task);
    return matchTab && matchSearch && matchDate && matchAssignee && matchOverdue;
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

  function handleOverdueToggle(event) {
    const nextParams = new URLSearchParams(searchParams);
    if (event.target.checked) {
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
            <span className="task-overdue-toggle-label">{t('tasks.overdueOnly')}</span>
            {overdueCount > 0 && (
              <span className="task-overdue-toggle-count">{overdueCount}</span>
            )}
          </label>
          <div className="search-bar">
            <span style={{ color: 'var(--text-3)' }}>🔍</span>
            <input
              placeholder={t('tasks.searchPlaceholder')}
              value={search}
              onChange={e => setSearch(e.target.value)}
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
          <DateRangeFilter
            t={t}
            preset={datePreset}
            from={from}
            to={to}
            onPresetChange={handlePresetChange}
            onFromChange={(value) => { setDatePreset('custom'); setFrom(value); setPage(1); }}
            onToChange={(value) => { setDatePreset('custom'); setTo(value); setPage(1); }}
          />
          {user.role !== 'translator' && (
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
                        <div className="font-bold">{capitalizeFirst(task.client_name)}</div>
                        {isOverdue(task) && (
                          <div style={{ fontSize: 10, color: 'var(--red)', fontWeight: 700, marginTop: 2 }}>
                            ⚠ {t('tasks.overdue', 'Overdue')}
                          </div>
                        )}
                      </td>
                      <td className="text-sm">{summarizeTranslationPairs(task)}</td>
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
