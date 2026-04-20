import React from 'react';

export default function PaginationControls({ t, page, totalPages, onChange }) {
  if (totalPages <= 1) return null;

  return (
    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12, marginTop: 14 }}>
      <div style={{ fontSize: 12, color: 'var(--text-3)' }}>
        {t('common.page')} {page} / {totalPages}
      </div>
      <div style={{ display: 'flex', gap: 8 }}>
        <button className="btn btn-ghost btn-sm" onClick={() => onChange(page - 1)} disabled={page <= 1}>
          {t('common.previous')}
        </button>
        <button className="btn btn-ghost btn-sm" onClick={() => onChange(page + 1)} disabled={page >= totalPages}>
          {t('common.next')}
        </button>
      </div>
    </div>
  );
}
