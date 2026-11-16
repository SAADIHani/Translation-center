import React, { useCallback, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  BarChart, Bar, XAxis, YAxis, CartesianGrid, Tooltip, ResponsiveContainer,
  PieChart, Pie, Cell, Legend
} from 'recharts';
import usePageFilters from '../hooks/usePageFilters';
import { api, apiFetch } from '../api';
import { useSocket } from '../context/SocketContext';
import { useAuth } from '../context/AuthContext';
import { canAccessFinance } from '../utils/permissions';
import DateRangeFilter from '../components/DateRangeFilter';
import PaginationControls from '../components/PaginationControls';
import SeniorProductivityTable from '../components/SeniorProductivityTable';
import { FinancialReports, IndividualReport } from '../components/DetailedReports';
import { getPresetRange, paginate } from '../utils/dateFilters';

const STATUS_COLORS = {
  received: '#64748b',
  advance_paid: '#f59e0b',
  assigned: '#3b82f6',
  in_progress: '#8b5cf6',
  paused: '#94a3b8',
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
  const { user } = useAuth();
  const canViewFinancials = canAccessFinance(user?.role);
  const selfOnly = user?.role === 'translator';
  const currency = t('common.currency');

  const [overview, setOverview] = useState(null);
  const [byPeriod, setByPeriod] = useState([]);
  const [byLanguage, setByLanguage] = useState([]);
  const [translatorProd, setTranslatorProd] = useState([]);
  const [seniorProd, setSeniorProd] = useState([]);
  const { datePreset, setDatePreset, from, setFrom, to, setTo, translatorPage, setTranslatorPage, seniorPage, setSeniorPage } = usePageFilters('reports', {
    datePreset: 'month', from: '', to: '', translatorPage: 1, seniorPage: 1,
  });
  const [loading, setLoading] = useState(true);
  const [exporting, setExporting] = useState('');
  const [detailsRefresh, setDetailsRefresh] = useState(0);
  const requestId = useRef(0);
  const range = datePreset === 'custom' ? { from, to } : getPresetRange(datePreset);
  const rangeFrom = range.from;
  const rangeTo = range.to;
  const rangeValid = !rangeFrom || !rangeTo || rangeFrom <= rangeTo;

  const fetchAll = useCallback(async () => {
    const id = ++requestId.current;
    if (selfOnly || !rangeValid) {
      setLoading(false);
      return;
    }
    setLoading(true);
    try {
      const [ov, bp, bl, tp, sp] = await Promise.all([
        api.getReportOverview(rangeFrom, rangeTo),
        api.getReportByPeriod(rangeFrom, rangeTo),
        api.getReportByLanguage(rangeFrom, rangeTo),
        api.getTranslatorProductivity(rangeFrom, rangeTo),
        api.getSeniorProductivity(rangeFrom, rangeTo),
      ]);
      if (id !== requestId.current) return;
      setOverview(ov);
      setByPeriod(bp);
      setByLanguage(bl);
      setTranslatorProd(tp);
      setSeniorProd(sp);
    } catch {
      if (id === requestId.current) addToast(t('common.loadError'), 'error');
    } finally {
      if (id === requestId.current) setLoading(false);
    }
  }, [selfOnly, rangeValid, rangeFrom, rangeTo, addToast, t]);

  useEffect(() => { fetchAll(); }, [fetchAll]);
  useEffect(() => {
    if (selfOnly) return undefined;
    const events = ['task_created', 'task_updated', 'task_deleted', 'task_assigned', 'task_submitted', 'task_claimed', 'task_validated', 'task_returned'];
    const unsubs = events.map((eventName) => subscribe(eventName, () => {
      void fetchAll();
      setDetailsRefresh((key) => key + 1);
    }));
    return () => unsubs.forEach((unsub) => unsub());
  }, [subscribe, fetchAll, selfOnly]);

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

  async function downloadReport(key, path, fileName) {
    setExporting(key);
    try {
      const resp = await apiFetch(path);
      if (!resp.ok) throw new Error(t('reports.exportFailed'));
      const blob = await resp.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = fileName;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      addToast(t('reports.exportSuccess'), 'success');
    } catch (err) {
      addToast(err.message, 'error');
    } finally {
      setExporting('');
    }
  }

  function handleExport(format) {
    const params = new URLSearchParams({ from: rangeFrom, to: rangeTo, format });
    return downloadReport(format, `/reports/export?${params}`,
      `rapport-${rangeFrom || 'debut'}-${rangeTo || 'fin'}.${format === 'pdf' ? 'pdf' : 'xlsx'}`);
  }

  const languageName = (value) => t(`reports.languageNames.${value}`, { defaultValue: value });
  const formatLanguages = (row) => row.translation_pairs?.length
    ? row.translation_pairs.map(({ source_language, target_language }) => `${languageName(source_language)} → ${languageName(target_language)}`).join(' / ')
    : row.source_language && row.target_language ? `${languageName(row.source_language)} → ${languageName(row.target_language)}` : '—';

  // Build pie chart data from overview counts
  const pieData = overview
    ? Object.entries(overview.counts)
        .filter(([, v]) => v > 0)
        .map(([name, value]) => ({ name: t(`status.${name}`), value, originalKey: name }))
    : [];

  const langData = byLanguage.slice(0, 10).map(l => ({
    name: formatLanguages(l),
    count: l.count
  }));

  const pagedTranslatorProd = paginate(translatorProd, translatorPage, 5);
  const pagedSeniorProd = paginate(seniorProd, seniorPage, 5);

  return (
    <>
      <div className="topbar reports-topbar">
        <div className="reports-topbar-main">
          <div className="reports-topbar-copy">
            <div className="topbar-title reports-topbar-title">{t('reports.title')}</div>
          </div>

          {!selfOnly && <div className="topbar-actions reports-topbar-actions">
            <button className="btn btn-ghost btn-sm" onClick={() => { void fetchAll(); setDetailsRefresh((key) => key + 1); }}>↻ {t('common.refresh')}</button>
            <button className="btn btn-ghost btn-sm" onClick={() => handleExport('excel')} disabled={Boolean(exporting) || !rangeValid}>
              {exporting === 'excel' ? '...' : '📊 Excel'}
            </button>
            <button className="btn btn-primary btn-sm" onClick={() => handleExport('pdf')} disabled={Boolean(exporting) || !rangeValid}>
              {exporting === 'pdf' ? '...' : '📄 PDF'}
            </button>
          </div>}
        </div>

        <div className="reports-topbar-actions-wrap">
          <div className="reports-topbar-filters">
            <DateRangeFilter
              t={t}
              preset={datePreset}
              from={rangeFrom}
              to={rangeTo}
              onPresetChange={handlePresetChange}
              onFromChange={(value) => { setDatePreset('custom'); setFrom(value); setTo(rangeTo); setTranslatorPage(1); setSeniorPage(1); }}
              onToChange={(value) => { setDatePreset('custom'); setFrom(rangeFrom); setTo(value); setTranslatorPage(1); setSeniorPage(1); }}
            />
          </div>
        </div>
      </div>

      <div className="page-body reports-page">
        <IndividualReport from={rangeFrom} to={rangeTo} selfOnly={selfOnly} exporting={exporting} onExport={downloadReport} />
        {canViewFinancials && !selfOnly && (
          <FinancialReports refreshKey={detailsRefresh} exporting={exporting} onExport={downloadReport} formatLanguages={formatLanguages} />
        )}
        {!selfOnly && rangeValid && (
          loading ? <p role="status">{t('common.loading')}</p> : <>

        {/* Overview KPI Cards */}
        {overview && (
          <div className="reports-kpis">
            <KpiCard label={t('reports.totalTasks')} value={overview.totalTasks} icon="📋" color="var(--accent)" />
            {canViewFinancials && <KpiCard label={t('reports.totalPayments')} value={`${Number(overview.totalPayments || 0).toLocaleString()} ${currency}`} icon="💰" color="var(--green)" />}
            <KpiCard label={t('reports.overdueTasks')} value={overview.overdueTasks} icon="⚠" color="var(--red)" />
            <KpiCard label={t('reports.avgTurnaround')} value={overview.avgTurnaround ? `${overview.avgTurnaround.toFixed(1)}h` : '—'} icon="⏱" color="var(--yellow)" />
            {canViewFinancials && <KpiCard label={t('tasks.translationFee')} value={`${Number(overview.translation_fees || 0).toLocaleString()} ${currency}`} icon="📄" color="var(--accent)" hint={t('reports.feeBreakdownHint')} />}
            {canViewFinancials && <KpiCard label={t('tasks.deliveryFee')} value={`${Number(overview.delivery_fees || 0).toLocaleString()} ${currency}`} icon="🚚" color="var(--green)" hint={t('reports.feeBreakdownHint')} />}
          </div>
        )}

        <div className="reports-charts">

          {/* Tasks by Period */}
          <div className="card reports-chart-card">
            <div className="card-title">{t('reports.tasksByPeriod')}</div>
            {byPeriod.length > 0 ? (
              <ResponsiveContainer width="100%" height={180}>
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
          <div className="card reports-chart-card">
            <div className="card-title">{t('reports.statusDistribution')}</div>
            {pieData.length > 0 ? (
              <ResponsiveContainer width="100%" height={180}>
                <PieChart>
                  <Pie
                    data={pieData}
                    cx="50%"
                    cy="50%"
                    innerRadius={30}
                    outerRadius={48}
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
          {/* Language Pairs */}
          <div className="card reports-chart-card reports-language-card">
            <div className="card-title">{t('reports.byLanguage')}</div>
            {langData.length > 0 ? (
              <ResponsiveContainer width="100%" height={180}>
                <BarChart data={langData} layout="vertical" margin={{ top: 0, right: 8, left: 0, bottom: 0 }}>
                  <CartesianGrid strokeDasharray="3 3" stroke="var(--border)" />
                  <XAxis type="number" tick={{ fontSize: 11, fill: 'var(--text-3)' }} />
                  <YAxis type="category" dataKey="name" tick={({ x, y, payload }) => <text x={x} y={y} dy={3} textAnchor="end" fontSize={10} fill="var(--text-2)">{payload.value}</text>} width={128} interval={0} />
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

        </div>

        <div className="reports-productivity">

          {/* Translator Productivity */}
          <div className="card reports-productivity-card reports-translator-card">
            <div className="reports-productivity-heading">
              <div className="card-title">{t('reports.translatorProductivity')}</div>
              <details className="reports-productivity-note">
                <summary aria-label={t('common.details')} title={t('common.details')}>ⓘ</summary>
                <div className="form-hint">{t('reports.productivityHint')}</div>
              </details>
            </div>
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
                      <th>{t('reports.avgHours')}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {pagedTranslatorProd.pageItems.map(r => (
                      <tr key={r.id}>
                        <td className="font-bold">{r.name}</td>
                        <td className="text-sm">{r.total}</td>
                        <td className="text-sm">{r.documents}{r.uncounted_tasks > 0 && <span className="reports-uncounted" title={t('reports.uncountedTasks', { count: r.uncounted_tasks })} aria-label={t('reports.uncountedTasks', { count: r.uncounted_tasks })}>⚠ {r.uncounted_tasks}</span>}</td>
                        <td className="text-sm" style={{ color: 'var(--green)' }}>{r.validated}</td>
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
          <div className="card reports-productivity-card reports-senior-card">
            <div className="reports-productivity-heading">
              <div className="card-title">{t('reports.seniorProductivity')}</div>
              <details className="reports-productivity-note">
                <summary aria-label={t('common.details')} title={t('common.details')}>ⓘ</summary>
                <div className="form-hint">{t('reports.reviewProductivityHint')}</div>
              </details>
            </div>
            {seniorProd.length > 0 ? (
              <>
              <SeniorProductivityTable rows={pagedSeniorProd.pageItems} />
              <PaginationControls t={t} page={pagedSeniorProd.currentPage} totalPages={pagedSeniorProd.totalPages} onChange={setSeniorPage} />
              </>
            ) : (
              <div className="empty-state"><p>{t('reports.noData')}</p></div>
            )}
          </div>
        </div>
        </>)}
      </div>
    </>
  );
}

function KpiCard({ label, value, icon, color, hint }) {
  return (
    <div className="stat-card" title={hint}>
      <div className="stat-icon" style={{ background: `${color}20`, color }}>{icon}</div>
      <div>
        <div className="stat-value">{value}</div>
        <div className="stat-label">{label}</div>
      </div>
    </div>
  );
}
