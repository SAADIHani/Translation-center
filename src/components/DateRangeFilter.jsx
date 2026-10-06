import React from 'react';

const PRESETS = ['all', 'today', 'yesterday', 'week', 'month', 'year', 'custom'];

export default function DateRangeFilter({ t, preset, from, to, onPresetChange, onFromChange, onToChange }) {
  return (
    <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
      {PRESETS.map(key => (
        <button
          key={key}
          type="button"
          className={`btn btn-ghost btn-sm${preset === key ? ' active-filter' : ''}`}
          style={{
            justifyContent: 'center',
            minWidth: 78,
            background: preset === key ? 'var(--accent-soft)' : undefined,
            color: preset === key ? 'var(--accent)' : undefined,
            borderColor: preset === key ? 'rgba(101,179,255,0.28)' : undefined,
          }}
          onClick={() => onPresetChange(key)}
        >
          {t(`common.datePresets.${key}`)}
        </button>
      ))}

      <input type="date" className="input" style={{ width: 140 }} value={from} onChange={e => onFromChange(e.target.value)} />
      <span style={{ color: 'var(--text-3)' }}>-</span>
      <input type="date" className="input" style={{ width: 140 }} value={to} onChange={e => onToChange(e.target.value)} />
    </div>
  );
}
