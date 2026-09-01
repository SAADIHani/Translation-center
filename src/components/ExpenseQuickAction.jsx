import React, { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { api } from '../api';
import { useAuth } from '../context/AuthContext';
import { useSocket } from '../context/SocketContext';
import { canAccessCaisse } from '../utils/permissions';

export default function ExpenseQuickAction() {
  const { t } = useTranslation();
  const { user } = useAuth();
  const { addToast } = useSocket();
  const currency = t('common.currency');
  const [open, setOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [form, setForm] = useState({
    label: '',
    amount: '',
    note: '',
  });

  if (!canAccessCaisse(user?.role)) {
    return null;
  }

  async function handleSave() {
    if (!form.label.trim() || !form.amount) {
      addToast(t('expenses.validationRequired', 'Name and amount are required'), 'error');
      return;
    }

    setSaving(true);
    try {
      await api.addExpense({ ...form, category: 'other' });
      addToast(t('expenses.added', 'Expense recorded'), 'success');
      setForm({ label: '', amount: '', note: '' });
      setOpen(false);
    } catch (error) {
      addToast(error.message, 'error');
    } finally {
      setSaving(false);
    }
  }

  return (
    <>
      <button
        type="button"
        className="expense-fab"
        onClick={() => setOpen(true)}
      >
        + {t('expenses.addButton', 'Add Expense')}
      </button>

      {open && (
        <div className="modal-overlay" onClick={() => setOpen(false)}>
          <div className="modal" onClick={(event) => event.stopPropagation()} style={{ maxWidth: 480 }}>
            <div className="modal-header">
              <h3>{t('expenses.addButton', 'Add Expense')}</h3>
              <button className="modal-close" onClick={() => setOpen(false)}>✕</button>
            </div>
            <div className="modal-body" style={{ display: 'grid', gap: 14 }}>
              <div>
                <label className="form-label">{t('expenses.name', 'Expense Name')}</label>
                <input
                  className="input"
                  value={form.label}
                  onChange={(event) => setForm((current) => ({ ...current, label: event.target.value }))}
                />
              </div>
              <div>
                <label className="form-label">{t('expenses.amount', 'Expense Amount')} ({currency})</label>
                <input
                  className="input"
                  type="number"
                  min="0"
                  value={form.amount}
                  onChange={(event) => setForm((current) => ({ ...current, amount: event.target.value }))}
                />
              </div>
              <div>
                <label className="form-label">{t('tasks.notes')}</label>
                <textarea
                  className="input"
                  rows={3}
                  value={form.note}
                  onChange={(event) => setForm((current) => ({ ...current, note: event.target.value }))}
                  style={{ resize: 'vertical' }}
                />
              </div>
            </div>
            <div className="modal-footer">
              <button className="btn btn-ghost" onClick={() => setOpen(false)}>{t('common.cancel')}</button>
              <button className="btn btn-primary" onClick={handleSave} disabled={saving}>
                {saving ? t('common.saving') : t('common.save')}
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  );
}
