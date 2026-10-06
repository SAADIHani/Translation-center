import React, { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  BarChart, Bar, XAxis, YAxis, CartesianGrid, Tooltip, ResponsiveContainer,
  PieChart, Pie, Cell, Legend
} from 'recharts';
import { api } from '../api';
import { useSocket } from '../context/SocketContext';
import DateRangeFilter from '../components/DateRangeFilter';
import PaginationControls from '../components/PaginationControls';
import { getPresetRange, paginate } from '../utils/dateFilters';
import { getApiBaseUrl } from '../utils/serverConfig';

const STATUS_COLORS = {
  received: '#64748b',
  advance_paid: '#f59e0b',
  assigned: '#3b82f6',
  in_progress: '#8b5cf6',
  in_review: '#06b6d4',
  validating: '#f97316',
  validated: '#10b981',
  completed: '#16a34a',
  returned: '#ef4444',
  cancelled: '#475569',
};

const CHART_COLORS = ['#6366f1', '#10b981', '#f59e0b', '#ef4444', '#06b6d4', '#8b5cf6', '#f97316', '#84cc16'];

export default function ReportsPage() {
  const { t } = useTranslation();
  const { addToast, subscribe } = useSocket();
  const currency = t('common.currency');

  const [overview, setOverview] = useState(null);
  const [byPeriod, setByPeriod] = useState([]);
  const [byLanguage, setByLanguage] = useState([]);
  const [translatorProd, setTranslatorProd] = useState([]);
  const [seniorProd, setSeniorProd] = useState([]);
  const [datePreset, setDatePreset] = useState('month');
  const initialRange = getPresetRange('month');
  const [from, setFrom] = useState(initialRange.from);
  const [to, setTo] = useState(initialRange.to);
  const [loading, setLoading] = useState(true);
  const [exporting, setExporting] = useState('');
  const [translatorPage, setTranslatorPage] = useState(1);
  const [seniorPage, setSeniorPage] = useState(1);

  useEffect(() => { fetchAll(); }, [from, to]);
  useEffect(() => {
    if (from && to) {
      api.getReportByPeriod(from, to).then(setByPeriod).catch(() => {});
    }
  }, [from, to]);
  useEffect(() => {
    const events = ['task_created', 'task_updated', 'task_deleted', 'task_assigned', 'task_submitted', 'task_validated', 'task_returned'];
    const unsubs = events.map((eventName) => subscribe(eventName, fetchAll));
    return () => unsubs.forEach((unsub) => unsub());
  }, [subscribe, from, to]);

  function fetchAll() {
      setLoading(true);
      Promise.all([
      api.getReportOverview(from, to),
      api.getReportByPeriod(from, to),
      api.getReportByLanguage(from, to),
      api.getTranslatorProductivity(from, to),
      api.getSeniorProductivity(from, to),
    ]).then(([ov, bp, bl, tp, sp]) => {
      setOverview(ov);
      setByPeriod(bp);
      setByLanguage(bl);
      setTranslatorProd(tp);
      setSeniorProd(sp);
    }).catch(() => addToast(t('common.loadError'), 'error'))
      .finally(() => setLoading(false));
  }

  function handlePresetChange(preset) {
    setDatePreset(preset);
    if (preset !== 'custom') {
      const range = getPresetRange(preset);
      setFrom(range.from);
      setTo(range.to);
    }
    setTranslatorPage(1);
    setSeniorPage(1);
  }

  async function handleExport(format) {
    setExporting(format);
    try {
      const token = localStorage.getItem('tc_token');
      const params = new URLSearchParams({ from, to, format });
      const resp = await fetch(`${getApiBaseUrl()}/reports/export?${params}`, {
        headers: { Authorization: `Bearer ${token}` }
      });
      if (!resp.ok) throw new Error(t('reports.exportFailed'));
      const blob = await resp.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `report_${from}_${to}.${format === 'pdf' ? 'pdf' : 'xlsx'}`;
      a.click();
      URL.revokeObjectURL(url);
      addToast(t('reports.exportSuccess'), 'success');
    } catch (err) {
      addToast(err.message, 'error');
    } finally {
      setExporting('');
    }
  }

  if (loading) return <div className="empty-state"><p>{t('common.loading')}</p></div>;

  // Build pie chart data from overview counts
  const pieData = overview
    ? Object.entries(overview.counts)
        .filter(([, v]) => v > 0)
        .map(([name, value]) => ({ name: t(`status.${name}`), value, originalKey: name }))
    : [];

  const langData = byLanguage.slice(0, 10).map(l => ({
    name: `${l.source_language} → ${l.target_language}`,
    count: l.count
  }));

  const pagedTranslatorProd = paginate(translatorProd, translatorPage, 8);
  const pagedSeniorProd = paginate(seniorProd, seniorPage, 8);
  const headerStats = overview
    ? [
        { label: t('reports.totalTasks'), value: overview.totalTasks ?? 0 },
        { label: t('reports.overdueTasks'), value: overview.overdueTasks ?? 0 },
        {
          label: t('reports.totalPayments'),
          value: `${overview.totalPayments?.toLocaleString() ?? 0} ${currency}`,
        },
      ]
    : [];

  return (
    <>
      <div className="topbar reports-topbar">
        <div className="reports-topbar-main">
          <div className="reports-topbar-copy">
            <span className="reports-topbar-kicker">{t('reports.period')}</span>
            <div className="topbar-title reports-topbar-title">{t('reports.title')}</div>
            <p className="reports-topbar-subtitle">
              {t('reports.from')} {from} - {t('reports.to')} {to}
            </p>
          </div>

          {headerStats.length > 0 && (
            <div className="reports-topbar-stats">
              {headerStats.map((stat) => (
                <div key={stat.label} className="reports-topbar-stat">
                  <span className="reports-topbar-stat-value">{stat.value}</span>
                  <span className="reports-topbar-stat-label">{stat.label}</span>
                </div>
              ))}
            </div>
          )}
        </div>

        <div className="reports-topbar-actions-wrap">
          <div className="reports-topbar-filters">
            <DateRangeFilter
              t={t}
              preset={datePreset}
              from={from}
              to={to}
              onPresetChange={handlePresetChange}
              onFromChange={(value) => { setDatePreset('custom'); setFrom(value); setTranslatorPage(1); setSeniorPage(1); }}
              onToChange={(value) => { setDatePreset('custom'); setTo(value); setTranslatorPage(1); setSeniorPage(1); }}
            />
          </div>

          <div className="topbar-actions reports-topbar-actions">
            <button className="btn btn-ghost btn-sm" onClick={fetchAll}>↻ {t('common.refresh')}</button>
            <button className="btn btn-ghost btn-sm" onClick={() => handleExport('excel')} disabled={exporting === 'excel'}>
              {exporting === 'excel' ? '...' : '📊 Excel'}
            </button>
            <button className="btn btn-primary btn-sm" onClick={() => handleExport('pdf')} disabled={exporting === 'pdf'}>
              {exporting === 'pdf' ? '...' : '📄 PDF'}
            </button>
          </div>
        </div>
      </div>

      <div className="page-body">

        {/* Overview KPI Cards */}
        {overview && (
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, 1fr)', gap: 16, marginBottom: 24 }}>
            <KpiCard label={t('reports.totalTasks')} value={overview.totalTasks} icon="📋" color="var(--accent)" />
            <KpiCard label={t('reports.totalPayments')} value={`${overview.totalPayments?.toLocaleString()} ${currency}`} icon="💰" color="var(--green)" />
            <KpiCard label={t('reports.overdueTasks')} value={overview.overdueTasks} icon="⚠" color="var(--red)" />
            <KpiCard label={t('reports.avgTurnaround')} value={overview.avgTurnaround ? `${overview.avgTurnaround.toFixed(1)}h` : '—'} icon="⏱" color="var(--yellow)" />
          </div>
        )}

        {overview && <div className="card" style={{ marginBottom: 20 }}>
          <div className="card-title">{t('reports.feeBreakdown')}</div>
          <div className="form-hint">{t('reports.feeBreakdownHint')}</div>
          <div style={{ display: 'flex', gap: 24, flexWrap: 'wrap', marginTop: 12 }}>
            <span>{t('tasks.translationFee')}: <strong>{Number(overview.translation_fees || 0).toLocaleString()} {currency}</strong></span>
            <span>{t('tasks.deliveryFee')}: <strong>{Number(overview.delivery_fees || 0).toLocaleString()} {currency}</strong></span>
          </div>
        </div>}

        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 20, marginBottom: 20 }}>

          {/* Tasks by Period */}
          <div className="card">
            <div className="card-title">{t('reports.tasksByPeriod')}</div>
            {byPeriod.length > 0 ? (
              <ResponsiveContainer width="100%" height={220}>
                <BarChart data={byPeriod} margin={{ top: 0, right: 16, left: -10, bottom: 0 }}>
                  <CartesianGrid strokeDasharray="3 3" stroke="var(--border)" />
                  <XAxis dataKey="date" tick={{ fontSize: 11, fill: 'var(--text-3)' }} />
                  <YAxis tick={{ fontSize: 11, fill: 'var(--text-3)' }} />
                  <Tooltip
                    contentStyle={{ background: 'var(--bg-2)', border: '1px solid var(--border)', borderRadius: 8 }}
                    labelStyle={{ color: 'var(--text-1)' }}
                  />
                  <Bar dataKey="count" fill="var(--accent)" radius={[4, 4, 0, 0]} name={t('reports.tasks')} />
                </BarChart>
              </ResponsiveContainer>
            ) : (
              <div className="empty-state" style={{ height: 180 }}>
                <p>{t('reports.noData')}</p>
              </div>
            )}
          </div>

          {/* Status Distribution */}
          <div className="card">
            <div className="card-title">{t('reports.statusDistribution')}</div>
            {pieData.length > 0 ? (
              <ResponsiveContainer width="100%" height={220}>
                <PieChart>
                  <Pie
                    data={pieData}
                    cx="50%"
                    cy="50%"
                    innerRadius={55}
                    outerRadius={85}
                    paddingAngle={3}
                    dataKey="value"
                  >
                    {pieData.map((entry) => (
                      <Cell key={entry.originalKey} fill={STATUS_COLORS[entry.originalKey] || '#64748b'} />
                    ))}
                  </Pie>
                  <Tooltip
                    contentStyle={{ background: 'var(--bg-2)', border: '1px solid var(--border)', borderRadius: 8 }}
                  />
                  <Legend wrapperStyle={{ fontSize: 11, color: 'var(--text-2)' }} />
                </PieChart>
              </ResponsiveContainer>
            ) : (
              <div className="empty-state" style={{ height: 180 }}>
                <p>{t('reports.noData')}</p>
              </div>
            )}
          </div>
        </div>

        {/* Language Pairs */}
        <div className="card" style={{ marginBottom: 20 }}>
          <div className="card-title">{t('reports.byLanguage')}</div>
          {langData.length > 0 ? (
            <ResponsiveContainer width="100%" height={200}>
              <BarChart data={langData} layout="vertical" margin={{ top: 0, right: 24, left: 100, bottom: 0 }}>
                <CartesianGrid strokeDasharray="3 3" stroke="var(--border)" />
                <XAxis type="number" tick={{ fontSize: 11, fill: 'var(--text-3)' }} />
                <YAxis type="category" dataKey="name" tick={{ fontSize: 11, fill: 'var(--text-2)' }} width={120} />
                <Tooltip
                  contentStyle={{ background: 'var(--bg-2)', border: '1px solid var(--border)', borderRadius: 8 }}
                />
                <Bar dataKey="count" radius={[0, 4, 4, 0]} name={t('reports.tasks')}>
                  {langData.map((_, i) => <Cell key={i} fill={CHART_COLORS[i % CHART_COLORS.length]} />)}
                </Bar>
              </BarChart>
            </ResponsiveContainer>
          ) : (
            <div className="empty-state" style={{ height: 140 }}><p>{t('reports.noData')}</p></div>
          )}
        </div>

        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 20 }}>

          {/* Translator Productivity */}
          <div className="card">
            <div className="card-title">{t('reports.translatorProductivity')}</div>
            <div className="form-hint" style={{ marginBottom: 12 }}>{t('reports.productivityHint')}</div>
            {translatorProd.length > 0 ? (
              <>
              <div className="table-wrap">
                <table>
                  <thead>
                    <tr>
                      <th>{t('users.name')}</th>
                      <th>{t('reports.tasksDone')}</th>
                      <th>{t('reports.documentsDone')}</th>
                      <th>{t('reports.validated')}</th>
                      <th>{t('reports.returned')}</th>
                      <th>{t('reports.avgHours')}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {pagedTranslatorProd.pageItems.map(r => (
                      <tr key={r.id}>
                        <td className="font-bold">{r.name}</td>
                        <td className="text-sm">{r.total}</td>
                        <td className="text-sm">{r.documents}{r.uncounted_tasks > 0 && <div className="form-hint">{t('reports.uncountedTasks', { count: r.uncounted_tasks })}</div>}</td>
                        <td className="text-sm" style={{ color: 'var(--green)' }}>{r.validated}</td>
                        <td className="text-sm" style={{ color: 'var(--red)' }}>{r.returned}</td>
                        <td className="text-sm text-muted">{r.avg_hours ? `${r.avg_hours.toFixed(1)}h` : '—'}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <PaginationControls t={t} page={pagedTranslatorProd.currentPage} totalPages={pagedTranslatorProd.totalPages} onChange={setTranslatorPage} />
              </>
            ) : (
              <div className="empty-state"><p>{t('reports.noData')}</p></div>
            )}
          </div>

          {/* Senior Productivity */}
          <div className="card">
            <div className="card-title">{t('reports.seniorProductivity')}</div>
            <div className="form-hint" style={{ marginBottom: 12 }}>{t('reports.reviewProductivityHint')}</div>
            {seniorProd.length > 0 ? (
              <>
              <div className="table-wrap">
                <table>
                  <thead>
                    <tr>
                      <th>{t('users.name')}</th>
                      <th>{t('reports.tasksDone')}</th>
                      <th>{t('reports.documentsDone')}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {pagedSeniorProd.pageItems.map(r => (
                      <tr key={r.id}>
                        <td className="font-bold">{r.name}</td>
                        <td className="text-sm" style={{ color: 'var(--green)' }}>{r.total}</td>
                        <td className="text-sm">{r.documents}{r.uncounted_tasks > 0 && <div className="form-hint">{t('reports.uncountedTasks', { count: r.uncounted_tasks })}</div>}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <PaginationControls t={t} page={pagedSeniorProd.currentPage} totalPages={pagedSeniorProd.totalPages} onChange={setSeniorPage} />
              </>
            ) : (
              <div className="empty-state"><p>{t('reports.noData')}</p></div>
            )}
          </div>
        </div>
      </div>
    </>
  );
}

function KpiCard({ label, value, icon, color }) {
  return (
    <div className="stat-card">
      <div className="stat-icon" style={{ background: `${color}20`, color }}>{icon}</div>
      <div>
        <div className="stat-value">{value}</div>
        <div className="stat-label">{label}</div>
      </div>
    </div>
  );
}
