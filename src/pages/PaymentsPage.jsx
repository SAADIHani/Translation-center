import React, { useEffect, useState, useCallback } from 'react';
import { useTranslation } from 'react-i18next';
import { api } from '../api';
import { useSocket } from '../context/SocketContext';
import DateRangeFilter from '../components/DateRangeFilter';
import PaginationControls from '../components/PaginationControls';
import { getPresetRange, isWithinDateRange, paginate } from '../utils/dateFilters';

export default function PaymentsPage() {
  const { t } = useTranslation();
  const { subscribe } = useSocket();
  const currency = t('common.currency');
  const [payments, setPayments] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [search, setSearch] = useState('');
  const [datePreset, setDatePreset] = useState('today');
  const initialRange = getPresetRange('today');
  const [from, setFrom] = useState(initialRange.from);
  const [to, setTo] = useState(initialRange.to);
  const [page, setPage] = useState(1);

  const fetchPayments = useCallback(() => {
    api.getPayments()
      .then(data => setPayments(data))
      .catch(() => setError(t('common.loadError')))
      .finally(() => setLoading(false));
  }, [t]);

  useEffect(() => { fetchPayments(); }, [fetchPayments]);

  // Auto-refresh on payment-related task events
  useEffect(() => {
    const events = ['task_updated', 'task_deleted'];
    const unsubs = events.map((eventName) => subscribe(eventName, fetchPayments));
    return () => unsubs.forEach((unsub) => unsub());
  }, [subscribe, fetchPayments]);

  const filtered = payments.filter(p => {
    const q = search.toLowerCase();
    const matchesSearch = (
      !q ||
      String(p.task_id).includes(q) ||
      (p.client_name || '').toLowerCase().includes(q) ||
      (p.confirmed_by_name || '').toLowerCase().includes(q)
    );
    return matchesSearch && isWithinDateRange(p.confirmed_at, from, to);
  });

  const { pageItems, totalPages, currentPage } = paginate(filtered, page, 12);

  function handlePresetChange(preset) {
    setDatePreset(preset);
    if (preset !== 'custom') {
      const range = getPresetRange(preset);
      setFrom(range.from);
      setTo(range.to);
    }
    setPage(1);
  }

  const total = filtered.reduce((sum, p) => sum + (p.amount || 0), 0);

  return (
    <>
      <div className="topbar">
        <span className="topbar-title">{t('nav.payments')}</span>
        <div className="topbar-actions">
          <input
            className="input"
            style={{ width: 240 }}
            placeholder={t('common.search') + '...'}
            value={search}
            onChange={e => setSearch(e.target.value)}
          />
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

        {/* Summary card */}
        <div className="stats-grid" style={{ marginBottom: 24 }}>
          <div className="stat-card">
            <div className="stat-icon" style={{ background: 'var(--yellow-soft)', color: 'var(--yellow)' }}>💰</div>
            <div>
              <div className="stat-label">{t('reports.totalPayments')}</div>
              <div className="stat-value">{total.toLocaleString()}</div>
              <div className="stat-sub">{currency}</div>
            </div>
          </div>
          <div className="stat-card">
            <div className="stat-icon" style={{ background: 'var(--accent-dim)', color: 'var(--accent)' }}>📄</div>
            <div>
              <div className="stat-label">{t('reports.totalTasks')}</div>
              <div className="stat-value">{filtered.length}</div>
            </div>
          </div>
        </div>

        <div className="card">
          <div className="card-header">
            <div className="card-title">{t('nav.payments')}</div>
          </div>

          {loading ? (
            <div className="empty-state"><p>{t('common.loading')}</p></div>
          ) : error ? (
            <div className="empty-state"><p className="text-red">{error}</p></div>
          ) : filtered.length === 0 ? (
            <div className="empty-state">
              <div className="empty-icon">💳</div>
              <p>{t('common.noData')}</p>
            </div>
          ) : (
            <>
            <div className="table-wrap">
              <table>
                <thead>
                  <tr>
                    <th>{t('tasks.id')}</th>
                    <th>{t('tasks.client')}</th>
                    <th>{t('tasks.advance')}</th>
                    <th>{t('tasks.assignedTo')}</th>
                    <th>{t('tasks.status')}</th>
                    <th>{t('tasks.createdAt')}</th>
                    <th>Confirmed By</th>
                    <th>Confirmed At</th>
                  </tr>
                </thead>
                <tbody>
                  {pageItems.map(p => (
                    <tr key={p.id}>
                      <td className="text-muted text-sm">#{String(p.task_id).padStart(4, '0')}</td>
                      <td className="font-bold">{p.client_name || '—'}</td>
                      <td>
                        <span style={{ color: 'var(--yellow)', fontWeight: 700 }}>
                          {(p.amount || 0).toLocaleString()} {currency}
                        </span>
                      </td>
                      <td className="text-sm">{p.assigned_to_name || '—'}</td>
                      <td>
                        <span className={`badge badge-${p.task_status}`}>
                          {t(`status.${p.task_status}`, p.task_status)}
                        </span>
                      </td>
                      <td className="text-sm text-muted">
                        {p.task_created_at ? new Date(p.task_created_at).toLocaleDateString() : '—'}
                      </td>
                      <td className="text-sm">{p.confirmed_by_name || '—'}</td>
                      <td className="text-sm text-muted">
                        {p.confirmed_at ? new Date(p.confirmed_at).toLocaleString() : '—'}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <div style={{ padding: '0 16px 16px' }}>
              <PaginationControls t={t} page={currentPage} totalPages={totalPages} onChange={setPage} />
            </div>
            </>
          )}
        </div>
      </div>
    </>
  );
}
