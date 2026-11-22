import React, { useEffect, useState, useCallback } from 'react';
import { useNavigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { matchesTaskSearch, sortTasks } from '../utils/taskSearch';
import TaskSortSelect from '../components/TaskSortSelect';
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
import { formatDeadlineForDisplay } from '../utils/deadlines';

export default function ValidationQueuePage() {
  const { t } = useTranslation();
  const { user } = useAuth();
  const { addToast, subscribe } = useSocket();
  const navigate = useNavigate();

  const [tasks, setTasks] = useState([]);
  const [search, setSearch] = useState('');
  const [sort, setSort] = useState('date_desc');
  const { datePreset, setDatePreset, from, setFrom, to, setTo, myPage, setMyPage, availablePage, setAvailablePage } = usePageFilters('validation_queue', {
    datePreset: 'today', from: '', to: '', myPage: 1, availablePage: 1,
  });
  const [loading, setLoading] = useState(true);
  const [claiming, setClaiming] = useState(null);

  const fetchQueue = useCallback(() => {
    setLoading(true);
    api.getValidationQueue()
      .then(setTasks)
      .catch(() => addToast(t('common.loadError'), 'error'))
      .finally(() => setLoading(false));
  }, [addToast, t]);

  useEffect(() => { fetchQueue(); }, [fetchQueue]);

  // Auto-refresh when tasks change via socket
  useEffect(() => {
    const events = ['task_submitted', 'task_claimed', 'task_validated', 'task_returned', 'task_updated', 'task_deleted', 'overdue_alert'];
    const unsubs = events.map(ev => subscribe(ev, fetchQueue));
    return () => unsubs.forEach(fn => fn());
  }, [subscribe, fetchQueue]);

  async function handleClaim(taskId) {
    setClaiming(taskId);
    try {
      await api.claimTask(taskId);
      addToast(t('tasks.taskClaimed'), 'success');
      fetchQueue();
    } catch (err) {
      addToast(err.message, 'error');
    } finally {
      setClaiming(null);
    }
  }

  const filteredTasks = sortTasks(tasks.filter(task => isWithinDateRange(task.created_at, from, to) && matchesTaskSearch(task, search)), sort);
  const myTasks = filteredTasks.filter(t => t.validated_by === user.id);
  const availableTasks = filteredTasks.filter(t => !t.validated_by);
  const pagedMyTasks = paginate(myTasks, myPage, 8);
  const pagedAvailableTasks = paginate(availableTasks, availablePage, 8);

  function handlePresetChange(preset) {
    setDatePreset(preset);
    if (preset !== 'custom') {
      const range = getPresetRange(preset);
      setFrom(range.from);
      setTo(range.to);
    }
    setMyPage(1);
    setAvailablePage(1);
  }

  return (
    <>
      <div className="topbar">
        <span className="topbar-title">{t('nav.validationQueue')}</span>
        <div className="topbar-actions">
          <button className="btn btn-ghost btn-sm" onClick={fetchQueue}>
            ↻ {t('common.refresh')}
          </button>
        </div>
      </div>

      <div className="page-body">
        <div style={{ marginBottom: 16, display: 'flex', gap: 12, flexWrap: 'wrap', alignItems: 'center' }}>
          <input className="input" style={{ width: 260 }} aria-label={t('tasks.searchPlaceholder')} placeholder={t('tasks.searchPlaceholder')}
            value={search} onChange={e => { setSearch(e.target.value); setMyPage(1); setAvailablePage(1); }} />
          <TaskSortSelect value={sort} onChange={value => { setSort(value); setMyPage(1); setAvailablePage(1); }} />
          <DateRangeFilter
            t={t}
            preset={datePreset}
            from={from}
            to={to}
            onPresetChange={handlePresetChange}
            onFromChange={(value) => { setDatePreset('custom'); setFrom(value); setMyPage(1); setAvailablePage(1); }}
            onToChange={(value) => { setDatePreset('custom'); setTo(value); setMyPage(1); setAvailablePage(1); }}
          />
        </div>

        {/* My claimed tasks */}
        {myTasks.length > 0 && (
          <div style={{ marginBottom: 24 }}>
            <h3 style={{ fontSize: 13, fontWeight: 700, color: 'var(--text-2)', marginBottom: 12, textTransform: 'uppercase', letterSpacing: '0.05em' }}>
              {t('queue.myTasks')} ({myTasks.length})
            </h3>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
              {pagedMyTasks.pageItems.map(task => (
                <TaskQueueCard
                  key={task.id}
                  task={task}
                  isMine={true}
                  claiming={claiming}
                  onOpen={() => navigate(`/tasks/${task.id}`)}
                  t={t}
                />
              ))}
            </div>
            <PaginationControls t={t} page={pagedMyTasks.currentPage} totalPages={pagedMyTasks.totalPages} onChange={setMyPage} />
          </div>
        )}

        {/* Available queue */}
        <div>
          <h3 style={{ fontSize: 13, fontWeight: 700, color: 'var(--text-2)', marginBottom: 12, textTransform: 'uppercase', letterSpacing: '0.05em' }}>
            {t('queue.available')} ({availableTasks.length})
          </h3>

          {loading ? (
            <div className="empty-state"><p>{t('common.loading')}</p></div>
          ) : availableTasks.length === 0 ? (
            <div className="empty-state">
              <div className="empty-icon">✓</div>
              <p>{t('queue.empty')}</p>
            </div>
          ) : (
            <>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                {pagedAvailableTasks.pageItems.map(task => (
                  <TaskQueueCard
                    key={task.id}
                    task={task}
                    isMine={false}
                    claiming={claiming}
                    onClaim={() => handleClaim(task.id)}
                    onOpen={() => navigate(`/tasks/${task.id}`)}
                    t={t}
                  />
                ))}
              </div>
              <PaginationControls t={t} page={pagedAvailableTasks.currentPage} totalPages={pagedAvailableTasks.totalPages} onChange={setAvailablePage} />
            </>
          )}
        </div>
      </div>
    </>
  );
}

function TaskQueueCard({ task, isMine, claiming, onClaim, onOpen, t }) {
  const urgency = task.deadline_urgency;
  return (
    <div className="card" style={{ padding: '16px 20px', cursor: 'pointer' }} onClick={onOpen}>
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 16 }}>
        <div style={{ flex: 1 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 4 }}>
            <span style={{ fontSize: 12, color: 'var(--text-3)', fontFamily: 'monospace' }}>
              #{String(task.id).padStart(4, '0')}
            </span>
            <span style={{ fontSize: 14, fontWeight: 700, color: 'var(--text-1)' }}>{capitalizeFirst(task.client_name)}</span>
            {urgency && (
              <span style={{
                background: urgency === 'overdue' ? 'var(--red-soft)' : 'var(--yellow-soft)',
                color: urgency === 'overdue' ? 'var(--red)' : 'var(--yellow)',
                borderRadius: 4, padding: '1px 6px', fontSize: 10, fontWeight: 700,
              }}>
                ⚠ {urgency === 'overdue' ? t('tasks.overdue', 'Overdue') : t('tasks.pickupSoon', 'Pickup soon')}
              </span>
            )}
          </div>
          <div style={{ display: 'flex', gap: 16, fontSize: 12, color: 'var(--text-3)' }}>
            <span>{summarizeTranslationPairs(task)}</span>
            <span>🕐 {formatDeadlineForDisplay(task.deadline)}</span>
            <span>{t('tasks.creationDate')}: {formatDeadlineForDisplay(task.created_at)}</span>
            {task.assigned_to_name && <span>👤 {capitalizeFirst(task.assigned_to_name)}</span>}
          </div>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
          <StatusBadge status={task.status} />
          {isMine ? (
            <button
              className="btn btn-primary btn-sm"
              onClick={e => { e.stopPropagation(); onOpen(); }}
            >
              {t('tasks.review')}
            </button>
          ) : (
            <button
              className="btn btn-primary btn-sm"
              disabled={claiming === task.id}
              onClick={e => { e.stopPropagation(); onClaim(); }}
            >
              {claiming === task.id ? t('common.loading') : t('tasks.claimTask')}
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
