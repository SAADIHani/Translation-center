import React from 'react';
import { useTranslation } from 'react-i18next';

export default function StatusBadge({ status }) {
  const { t } = useTranslation();
  const isCompleted = status === 'completed';
  return (
    <span className={`badge badge-${status}`}>
      {isCompleted ? <span className="badge-icon" aria-hidden="true">✓</span> : null}
      {t(`status.${status}`, status)}
    </span>
  );
}
