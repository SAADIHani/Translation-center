import React, { useState } from 'react';
import { createPortal } from 'react-dom';
import { useTranslation } from 'react-i18next';
import InvoiceAttachments, { expenseFormData } from './InvoiceAttachments';
import { api } from '../api';
import { useAuth } from '../context/AuthContext';
import { useSocket } from '../context/SocketContext';
import { canAccessCaisse } from '../utils/permissions';

const EXPENSE_CATEGORIES = [
  { value: 'consumable', label: 'Consommables' },
  { value: 'salary', label: 'Salaires' },
  { value: 'rent', label: 'Loyer' },
  { value: 'utility', label: 'Charges' },
  { value: 'equipment', label: 'Équipement' },
  { value: 'other', label: 'Autre' },
];

export default function ExpenseQuickAction() {
  const { t } = useTranslation();
  const { user } = useAuth();
  const { addToast } = useSocket();
  const currency = t('common.currency');
  const [open, setOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [files, setFiles] = useState([]);
  const [form, setForm] = useState({
    label: '',
    amount: '',
    category: 'other',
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
      await api.addExpense(expenseFormData(form, files));
      setFiles([]);
      addToast(t('expenses.added', 'Expense recorded'), 'success');
      setForm({ label: '', amount: '', category: 'other', note: '' });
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

      {open && createPortal(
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
                <label className="form-label">{t('expenses.category', 'Catégorie')}</label>
                <select
                  className="input"
                  value={form.category}
                  onChange={(event) => setForm((current) => ({ ...current, category: event.target.value }))}
                >
                  {EXPENSE_CATEGORIES.map((category) => (
                    <option key={category.value} value={category.value}>{category.label}</option>
                  ))}
                </select>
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
              <InvoiceAttachments files={files} onChange={setFiles} disabled={saving} />
            </div>
            <div className="modal-footer">
              <button className="btn btn-ghost" onClick={() => setOpen(false)}>{t('common.cancel')}</button>
              <button className="btn btn-primary" onClick={handleSave} disabled={saving}>
                {saving ? t('common.saving') : t('common.save')}
              </button>
            </div>
          </div>
        </div>,
        document.body
      )}
    </>
  );
}
