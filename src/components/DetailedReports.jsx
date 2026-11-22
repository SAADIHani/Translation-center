import React, { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { api } from '../api';
import { formatDateInput, paginate } from '../utils/dateFilters';
import PaginationControls from './PaginationControls';

const STATUS_COLORS = { sent: 'var(--green)', planned: 'var(--yellow)' };

function useReportData(loader, filter, refreshKey) {
  const [result, setResult] = useState({ rows: null, failed: false });
  useEffect(() => {
    let current = true;
    setResult({ rows: null, failed: false });
    loader(filter).then((rows) => {
      if (current) setResult({ rows, failed: false });
    }).catch(() => {
      if (current) setResult({ rows: [], failed: true });
    });
    return () => { current = false; };
  }, [loader, filter, refreshKey]);
  return result;
}

function ReportTable({ data, headers, renderRow }) {
  const { t } = useTranslation();
  const [page, setPage] = useState(1);
  if (data.rows === null) return <p role="status">{t('common.loading')}</p>;
  if (data.failed) return <p role="alert">{t('common.loadError')}</p>;
  if (!data.rows.length) return <p>{t('reports.noData')}</p>;
  const paged = paginate(data.rows, page, 10);
  return (
    <>
      <div className="table-wrap">
        <table>
          <thead><tr>{headers.map((header) => <th key={header} scope="col">{header}</th>)}</tr></thead>
          <tbody>{paged.pageItems.map(renderRow)}</tbody>
        </table>
      </div>
      <PaginationControls t={t} page={paged.currentPage} totalPages={paged.totalPages} onChange={setPage} />
    </>
  );
}

export function IndividualReport({ from, to, selfOnly, exporting, onExport }) {
  const { t } = useTranslation();
  const [workerId, setWorkerId] = useState('');
  const data = useReportData(api.getReportWorkers);
  const selected = data.rows?.find((row) => String(row.id) === workerId) || data.rows?.[0];
  const busy = exporting === 'individual';
  const periodValid = !from || !to || from <= to;
  return (
    <section className="card reports-productivity-card">
      <div className="card-header">
        <div>
          <h2 className="card-title">{t('reports.individualTitle')}</h2>
          <p className="card-subtitle">{t('reports.individualHelp')}</p>
        </div>
      </div>
      {data.rows === null && <p role="status">{t('common.loading')}</p>}
      {data.failed && <p role="alert">{t('common.loadError')}</p>}
      {selected && (
        <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 10 }}>
          {selfOnly ? <strong>{selected.name}</strong> : (
            <label style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <span>{t('reports.worker')}</span>
              <select className="input" style={{ width: 260 }} value={selected.id} onChange={(event) => setWorkerId(event.target.value)}>
                {data.rows.map((row) => (
                  <option key={row.id} value={row.id}>{row.name} — {t(`roles.${row.role}`)}</option>
                ))}
              </select>
            </label>
          )}
          <button
            type="button"
            className="btn btn-primary btn-sm"
            disabled={Boolean(exporting) || !periodValid}
            onClick={() => onExport('individual', `/reports/workers/${selected.id}/pdf?${new URLSearchParams({ from, to })}`,
              `rapport-individuel-${selected.id}-${from || 'debut'}-${to || 'fin'}.pdf`)}
          >
            {busy ? t('common.loading') : t('reports.exportPDF')}
          </button>
          {selected.role === 'senior' && ['translation', 'correction'].map((section) => (
            <button key={section} type="button" className="btn btn-ghost btn-sm"
              disabled={Boolean(exporting) || !periodValid}
              onClick={() => onExport('individual',
                `/reports/workers/${selected.id}/pdf?${new URLSearchParams({ from, to, section })}`,
                `rapport-senior-${section}-${selected.id}.pdf`)}>
              {t(`reports.seniorSections.${section}`)} · PDF
            </button>
          ))}
        </div>
      )}
      {!periodValid && <p role="alert">{t('reports.invalidDates')}</p>}
    </section>
  );
}

function UnpaidReport({ refreshKey, exporting, onExport }) {
  const { t, i18n } = useTranslation();
  const data = useReportData(api.getUnpaidClientsReport, '', refreshKey);
  const money = (amount) => `${Number(amount).toLocaleString(i18n.resolvedLanguage, { maximumFractionDigits: 2 })} ${t('common.currency')}`;
  return (
    <section className="card reports-productivity-card">
      <div className="card-header">
        <div>
          <h2 className="card-title">{t('reports.unpaidTitle')}</h2>
          <p className="card-subtitle">{t('reports.unpaidHelp')}</p>
        </div>
        <button type="button" className="btn btn-ghost btn-sm" disabled={Boolean(exporting)}
          onClick={() => onExport('unpaid', '/reports/unpaid-clients?format=pdf', 'clients-restant-a-payer.pdf')}>
          {exporting === 'unpaid' ? t('common.loading') : t('reports.exportPDF')}
        </button>
      </div>
      {Boolean(data.rows?.length) && (
        <p className="form-hint">{t('reports.outstandingTotal', { amount: money(data.rows.reduce((sum, row) => sum + row.remaining, 0)) })}</p>
      )}
      <ReportTable data={data} headers={[
        t('tasks.client'), t('clients.phone'), t('reports.tasks'), t('tasks.totalPrice'), t('tasks.paidTotal'), t('tasks.remaining'),
      ]} renderRow={(row) => (
        <tr key={row.id}>
          <td className="font-bold">{row.clientName}</td>
          <td><bdi>{[row.phone, row.phone2].filter(Boolean).join(' / ') || '—'}</bdi></td>
          <td>{row.taskIds.map((id) => `#${id}`).join(', ')}</td>
          <td>{money(row.fee)}</td><td>{money(row.paid)}</td><td>{money(row.remaining)}</td>
        </tr>
      )} />
    </section>
  );
}

function DeliveryReport({ refreshKey, exporting, onExport, formatLanguages }) {
  const { t, i18n } = useTranslation();
  const [month, setMonth] = useState(() => formatDateInput(new Date()).slice(0, 7));
  const data = useReportData(api.getMonthlyDeliveryReport, month, refreshKey);
  const displayDate = (date) => date ? new Date(`${date}T00:00:00`).toLocaleDateString(i18n.resolvedLanguage) : '—';
  return (
    <section className="card reports-productivity-card">
      <div className="card-header">
        <div>
          <h2 className="card-title">{t('reports.deliveryTitle')}</h2>
          <p className="card-subtitle">{t('reports.deliveryHelp')}</p>
        </div>
        <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 8 }}>
          <label style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            {t('reports.deliveryMonth')}
            <input type="month" className="input" value={month} onChange={(event) => {
              if (event.target.value) setMonth(event.target.value);
            }} />
          </label>
          <button type="button" className="btn btn-ghost btn-sm" disabled={Boolean(exporting)}
            onClick={() => onExport('delivery', `/reports/delivery?${new URLSearchParams({ month, format: 'pdf' })}`, `livraisons-${month}.pdf`)}>
            {exporting === 'delivery' ? t('common.loading') : t('reports.exportPDF')}
          </button>
        </div>
      </div>
      <ReportTable key={month} data={data} headers={[
        '#', t('tasks.client'), t('tasks.deliveryCompany'), t('tasks.creationDate'), t('reports.deliveryDate'),
        t('reports.deliveryState'), t('tasks.languages'), t('tasks.files'), t('tasks.documentCount'),
        t('tasks.paidTotal'), t('tasks.remaining'),
      ]} renderRow={(row) => (
        <tr key={row.id}>
          <td>#{row.id}</td><td className="font-bold">{row.client_name}</td><td>{row.company || '—'}</td>
          <td>{displayDate(row.created_at?.slice(0, 10))}</td>
          <td>{displayDate(row.delivery_date)}</td>
          <td style={{ color: STATUS_COLORS[row.delivery_status] }}>{t(`reports.deliveryStatuses.${row.delivery_status}`)}</td>
          <td>{formatLanguages(row)}</td>
          <td><div dir="auto" style={{ minWidth: 120, maxWidth: 300, overflowWrap: 'anywhere' }}>{row.documents || '—'}</div></td>
          <td>{row.document_count ?? t('tasks.countUnknown')}</td>
          <td>{Number(row.paid || 0).toLocaleString(i18n.resolvedLanguage)} {t('common.currency')}</td>
          <td>{Number(row.remaining || 0).toLocaleString(i18n.resolvedLanguage)} {t('common.currency')}</td>
        </tr>
      )} />
    </section>
  );
}

export function FinancialReports(props) {
  return (
    <>
      <UnpaidReport {...props} />
      <DeliveryReport {...props} />
    </>
  );
}
