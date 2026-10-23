import React, { useState } from 'react';
import { useTranslation } from 'react-i18next';

function DocumentCount({ row, t }) {
  return <>{row.documents}{row.uncounted_tasks > 0 && (
    <span className="reports-uncounted" title={t('reports.uncountedTasks', { count: row.uncounted_tasks })} aria-label={t('reports.uncountedTasks', { count: row.uncounted_tasks })}>⚠ {row.uncounted_tasks}</span>
  )}</>;
}

export default function SeniorProductivityTable({ rows }) {
  const { t } = useTranslation();
  const [expanded, setExpanded] = useState({});

  return (
    <div className="table-wrap">
      <table>
        <thead>
          <tr>
            <th>{t('users.name')}</th>
            <th>{t('reports.tasksDone')}</th>
            <th>{t('reports.documentsDone')}</th>
          </tr>
        </thead>
        {rows.map(row => (
          <React.Fragment key={row.id}>
            <tbody>
              <tr>
                <td className="font-bold">
                  <button
                    type="button"
                    className="reports-senior-toggle"
                    aria-expanded={Boolean(expanded[row.id])}
                    aria-controls={`senior-contributors-${row.id}`}
                    onClick={() => setExpanded(current => ({ ...current, [row.id]: !current[row.id] }))}
                  >
                    <span className="reports-senior-toggle-icon" aria-hidden="true">{expanded[row.id] ? '−' : '+'}</span>
                    {row.name}
                  </button>
                </td>
                <td className="text-sm" style={{ color: 'var(--green)' }}>{row.total}</td>
                <td className="text-sm"><DocumentCount row={row} t={t} /></td>
              </tr>
            </tbody>
            <tbody id={`senior-contributors-${row.id}`} hidden={!expanded[row.id]}>
              {(row.contributors || []).map(contributor => (
                <tr className="reports-senior-detail" key={contributor.id ?? 'unassigned'}>
                  <th scope="row">{contributor.is_own ? t('reports.ownWork') : contributor.name || t('tasks.unassigned')}</th>
                  <td>{contributor.total}</td>
                  <td><DocumentCount row={contributor} t={t} /></td>
                </tr>
              ))}
            </tbody>
          </React.Fragment>
        ))}
      </table>
    </div>
  );
}
