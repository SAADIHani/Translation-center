import React from 'react';
import { useTranslation } from 'react-i18next';

export default function TaskSortSelect({ value, onChange }) {
  const { t } = useTranslation();
  return <label style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
    <span className="form-label" style={{ margin: 0 }}>{t('tasks.sortBy')}</span>
    <select className="input" style={{ width: 190 }} value={value} onChange={e => onChange(e.target.value)}>
      {['date_desc', 'date_asc', 'name_asc', 'name_desc'].map(option =>
        <option key={option} value={option}>{t(`tasks.sortOptions.${option}`)}</option>)}
    </select>
  </label>;
}
