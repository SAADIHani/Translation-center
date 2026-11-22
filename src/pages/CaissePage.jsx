import { confirmAction } from '../utils/confirmAction';
import React, { useEffect, useState, useCallback, useRef } from 'react';
import { useNavigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import InvoiceAttachments, { expenseFormData } from '../components/InvoiceAttachments';
import usePageFilters from '../hooks/usePageFilters';
import { api } from '../api';
import { useSocket } from '../context/SocketContext';
import { useAuth } from '../context/AuthContext';
import StatusBadge from '../components/StatusBadge';
import DateRangeFilter from '../components/DateRangeFilter';
import PaginationControls from '../components/PaginationControls';
import { getPresetRange, isWithinDateRange, paginate } from '../utils/dateFilters';
import { capitalizeFirst } from '../utils/textFormat';
import { canAccessFinance } from '../utils/permissions';

const EXPENSE_CATEGORIES = [
  { value: 'consumable', label: 'Consommables',  color: '#f97316' },
  { value: 'salary',     label: 'Salaires',       color: '#a855f7' },
  { value: 'rent',       label: 'Loyer',           color: '#3b82f6' },
  { value: 'utility',    label: 'Charges',         color: '#eab308' },
  { value: 'equipment',  label: 'Équipement',      color: '#22c55e' },
  { value: 'other',      label: 'Autre',           color: '#64748b' },
];

function catLabel(val) {
  return EXPENSE_CATEGORIES.find(c => c.value === val)?.label || val;
}
function catColor(val) {
  return EXPENSE_CATEGORIES.find(c => c.value === val)?.color || '#64748b';
}

function formatDisplay(value) {
  const formatted = capitalizeFirst(String(value || '').trim());
  return formatted || '—';
}

// ── Stat card ─────────────────────────────────────────────────────────────────
function StatCard({ icon, label, value, sub, color }) {
  return (
    <div className="stat-card">
      <div className="stat-icon" style={{ background: color + '22', color }}>{icon}</div>
      <div>
        <div className="stat-label">{label}</div>
        <div className="stat-value" style={{ color }}>{value}</div>
        {sub && <div className="stat-sub">{sub}</div>}
      </div>
    </div>
  );
}

// ── Movement type badge ───────────────────────────────────────────────────────
function MovBadge({ type }) {
  const map = {
    payment: { label: 'Recette',       color: '#22c55e', bg: 'rgba(34,197,94,0.12)' },
    refund:  { label: 'Remboursement', color: '#ef4444', bg: 'rgba(239,68,68,0.12)' },
    expense: { label: 'Dépense',       color: '#f97316', bg: 'rgba(249,115,22,0.12)' },
  };
  const s = map[type] || { label: type, color: '#94a3b8', bg: 'rgba(148,163,184,0.12)' };
  return (
    <span style={{ fontSize: 11, fontWeight: 700, padding: '2px 8px', borderRadius: 5, background: s.bg, color: s.color }}>
      {s.label}
    </span>
  );
}

// ── Add expense modal ─────────────────────────────────────────────────────────
function ExpenseModal({ expense, readOnly = false, onClose, onSaved, addToast, currency, t }) {
  const [form, setForm] = useState({
    label: expense?.label || '',
    amount: expense?.amount || '',
    category: expense?.category || 'consumable',
    note: expense?.note || '',
  });
  const [saving, setSaving] = useState(false);
  const [files, setFiles] = useState([]);
  const [removedIds, setRemovedIds] = useState([]);

  async function handleSave() {
    if (readOnly) return onClose();
    const normalizedLabel = capitalizeFirst(form.label.trim());
    const normalizedNote = capitalizeFirst(form.note.trim());
    if (!normalizedLabel || !form.amount) {
      addToast(t('expenses.validationRequired', 'Label and amount are required'), 'error'); return;
    }
    setSaving(true);
    try {
      if (expense?.id) {
        await api.updateExpense(expense.id, expenseFormData({ ...form, label: normalizedLabel, note: normalizedNote }, files, removedIds));
        addToast('Dépense mise à jour', 'success');
      } else {
        await api.addExpense(expenseFormData({ ...form, label: normalizedLabel, note: normalizedNote }, files));
        addToast(t('expenses.added', 'Expense recorded'), 'success');
      }
      onSaved();
      onClose();
    } catch (err) {
      addToast(err.message, 'error');
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="modal-overlay" onClick={onClose}>
      <div className="modal" onClick={e => e.stopPropagation()} style={{ maxWidth: 460 }}>
        <div className="modal-header">
          <h3>{readOnly ? 'Détails de la dépense' : expense?.id ? 'Modifier la dépense' : t('expenses.addButton', 'Ajouter une dépense')}</h3>
          <button className="modal-close" onClick={onClose}>✕</button>
        </div>
        <div className="modal-body" style={{ gap: 14 }}>
          <div>
            <label className="form-label">Libellé *</label>
            <input className="input input-capitalize-first"
              disabled={readOnly}
              placeholder="Libellé"
              value={form.label} onChange={e => setForm(f => ({ ...f, label: e.target.value }))} />
          </div>
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12 }}>
            <div>
              <label className="form-label">Montant ({currency}) *</label>
              <input className="input" type="number" min="0"
                disabled={readOnly}
                placeholder="Montant"
                value={form.amount} onChange={e => setForm(f => ({ ...f, amount: e.target.value }))} />
            </div>
            <div>
              <label className="form-label">Catégorie</label>
              <select className="input" value={form.category} disabled={readOnly}
                onChange={e => setForm(f => ({ ...f, category: e.target.value }))}>
                {EXPENSE_CATEGORIES.map(c => (
                  <option key={c.value} value={c.value}>{c.label}</option>
                ))}
              </select>
            </div>
          </div>
          <div>
            <label className="form-label">Note (optionnel)</label>
            <textarea className="input input-capitalize-first" rows={2}
              disabled={readOnly}
              placeholder="Note"
              value={form.note} onChange={e => setForm(f => ({ ...f, note: e.target.value }))}
              style={{ resize: 'vertical' }} />
          </div>
          <InvoiceAttachments files={files} onChange={setFiles} existing={expense?.files || []} expenseId={expense?.id}
            removedIds={removedIds} onRemoveExisting={id => setRemovedIds(current => [...current, id])} readOnly={readOnly} disabled={saving} />
          {expense && (
            <div className="data-panel">
              <div className="hero-meta-label">Enregistré par</div>
              <div style={{ fontSize: 13, fontWeight: 700 }}>{formatDisplay(expense.recorded_by_name)}</div>
              <div className="hero-meta-label" style={{ marginTop: 10 }}>Date</div>
              <div style={{ fontSize: 13, fontWeight: 700 }}>{expense.created_at ? new Date(expense.created_at).toLocaleString() : '-'}</div>
            </div>
          )}
        </div>
        <div className="modal-footer">
          <button className="btn btn-ghost" onClick={onClose}>{readOnly ? 'Fermer' : 'Annuler'}</button>
          {!readOnly && (
            <button className="btn btn-primary" onClick={handleSave} disabled={saving}>
              {saving ? 'Enregistrement...' : expense?.id ? 'Mettre à jour' : 'Enregistrer'}
            </button>
          )}
        </div>
      </div>
    </div>
  );
}

// ── Main CaissePage ───────────────────────────────────────────────────────────
export default function CaissePage() {
  const { t } = useTranslation();
  const { subscribe, addToast } = useSocket();
  const { user } = useAuth();
  const currency = t('common.currency');
  const addToastRef = useRef(addToast);
  useEffect(() => { addToastRef.current = addToast; }, [addToast]);
  const navigate = useNavigate();

  const [search, setSearch] = useState('');
  const [expenseCategoryFilter, setExpenseCategoryFilter] = useState('all');
  const { tab, setTab, datePreset, setDatePreset, from, setFrom, to, setTo, page, setPage } = usePageFilters('caisse', {
    tab: 'caisse', datePreset: 'today', from: '', to: '', page: 1,
  });
  const [summary, setSummary] = useState(null);
  const [payments, setPayments] = useState([]);
  const [expenses, setExpenses] = useState([]);
  const [refunds, setRefunds] = useState([]);
  const [loading, setLoading] = useState(true);
  const [showAddExpense, setShowAddExpense] = useState(false);
  const [expenseModal, setExpenseModal] = useState({ open: false, expense: null, readOnly: false });
  const [deletingId, setDeletingId] = useState(null);
  const canAddExpense = canAccessFinance(user?.role);
  const canEditExpense = user?.role === 'admin';

  const fetchAll = useCallback(async () => {
    setLoading(true);
    try {
      const [sum, pay, exp, ref] = await Promise.all([
        api.getCaisseSummary(),
        api.getCaissePayments(),
        api.getCaisseExpenses(),
        api.getCaisseRefunds(),
      ]);
      setSummary(sum);
      setPayments(pay);
      setExpenses(exp);
      setRefunds(ref);
    } catch {
      addToastRef.current('Erreur de chargement', 'error');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { fetchAll(); }, [fetchAll]);

  // Auto-refresh on financial events
  useEffect(() => {
    const events = ['task_updated', 'task_created', 'task_deleted', 'expense_added'];
    const unsubs = events.map(ev => subscribe(ev, fetchAll));
    return () => unsubs.forEach(fn => fn());
  }, [subscribe, fetchAll]);

  async function handleDeleteExpense(id) {
    if (!await confirmAction('Supprimer cette dépense ?')) return;
    setDeletingId(id);
    try {
      await api.deleteExpense(id);
      addToast('Dépense supprimée', 'success');
      fetchAll();
    } catch (err) {
      addToast(err.message, 'error');
    } finally {
      setDeletingId(null);
    }
  }

  function openExpenseDetails(expense) {
    setExpenseModal({ open: true, expense, readOnly: true });
  }

  function openExpenseEdit(expense) {
    setExpenseModal({ open: true, expense, readOnly: false });
  }

  // ── Filter helpers ──────────────────────────────────────────────────────────
  const q = search.toLowerCase();

  const filteredPayments = payments.filter(p =>
    (!q || String(p.task_id).includes(q) ||
    (p.client_name || '').toLowerCase().includes(q) ||
    (p.confirmed_by_name || '').toLowerCase().includes(q)) &&
    isWithinDateRange(p.confirmed_at, from, to)
  );

  const filteredExpenses = expenses.filter(e =>
    (!q || (e.label || '').toLowerCase().includes(q) ||
    (e.category || '').toLowerCase().includes(q) ||
    (e.recorded_by_name || '').toLowerCase().includes(q)) &&
    (expenseCategoryFilter === 'all' || e.category === expenseCategoryFilter) &&
    isWithinDateRange(e.created_at, from, to)
  );

  const filteredRefunds = refunds.filter(r =>
    (!q || String(r.task_id).includes(q) ||
    (r.client_name || '').toLowerCase().includes(q) ||
    (r.reason || '').toLowerCase().includes(q)) &&
    isWithinDateRange(r.refunded_at, from, to)
  );

  const filteredMovements = (summary?.recentMovements || []).filter(m => isWithinDateRange(m.date, from, to));
  const pagedPayments = paginate(filteredPayments, page, 10);
  const pagedExpenses = paginate(filteredExpenses, page, 10);
  const pagedRefunds = paginate(filteredRefunds, page, 10);
  const pagedMovements = paginate(filteredMovements, page, 10);

  function handlePresetChange(preset) {
    setDatePreset(preset);
    if (preset !== 'custom') {
      const range = getPresetRange(preset);
      setFrom(range.from);
      setTo(range.to);
    }
    setPage(1);
  }

  // ── Caisse tab content ──────────────────────────────────────────────────────
  function CaisseTab() {
    if (!summary) return <div className="empty-state"><p>{t('common.loading')}</p></div>;

    const movements = pagedMovements.pageItems;

    return (
      <>
        {/* KPI row */}
        <div className="stats-grid" style={{ marginBottom: 24 }}>
          <StatCard icon="💰" label="Total Recettes"
            value={(summary.totalReceived || 0).toLocaleString()} sub={currency}
            color="#22c55e" />
          <StatCard icon="↩" label="Remboursements"
            value={`-${(summary.totalRefunded || 0).toLocaleString()}`} sub={currency}
            color="#ef4444" />
          <StatCard icon="🧾" label={t('reports.expenses')}
            value={`-${(summary.totalExpenses || 0).toLocaleString()}`} sub={currency}
            color="#f97316" />
          <StatCard icon="🏦" label="Solde Caisse"
            value={(summary.netBalance || 0).toLocaleString()} sub={currency}
            color={summary.netBalance >= 0 ? '#22c55e' : '#ef4444'} />
        </div>

        {/* Expenses by category */}
        {summary.expensesByCategory?.length > 0 && (
          <div className="card" style={{ marginBottom: 20 }}>
            <div className="card-header">
              <div className="card-title">{t('reports.expensesByCategory')}</div>
            </div>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 10, padding: '4px 0' }}>
              {summary.expensesByCategory.map(c => (
                <div key={c.category} style={{
                  display: 'flex', alignItems: 'center', gap: 8,
                  padding: '8px 14px', borderRadius: 8,
                  background: catColor(c.category) + '18',
                  border: `1px solid ${catColor(c.category)}33`,
                }}>
                  <div style={{ width: 10, height: 10, borderRadius: '50%', background: catColor(c.category) }} />
                  <div>
                    <div style={{ fontSize: 12, fontWeight: 700, color: catColor(c.category) }}>{catLabel(c.category)}</div>
                    <div style={{ fontSize: 11, color: 'var(--text-3)' }}>{c.count} entrée{c.count > 1 ? 's' : ''} · {c.total.toLocaleString()} {currency}</div>
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}

        {/* Recent movements timeline */}
        <div className="card">
          <div className="card-header">
            <div className="card-title">Mouvements récents</div>
          </div>
          {movements.length === 0 ? (
            <div className="empty-state"><div className="empty-icon">📊</div><p>Aucun mouvement</p></div>
          ) : (
            <>
            <div className="table-wrap">
              <table>
                <thead>
                  <tr>
                    <th>Type</th>
                    <th>Libellé / Client</th>
                    <th>Catégorie</th>
                    <th>Montant</th>
                    <th>Par</th>
                    <th>Note</th>
                    <th>Date</th>
                  </tr>
                </thead>
                <tbody>
                  {movements.map((m, i) => (
                    <tr key={i}>
                      <td><MovBadge type={m.type} /></td>
                      <td className="font-bold">{formatDisplay(m.label)}</td>
                      <td>
                        {m.category
                          ? <span style={{ fontSize: 11, color: catColor(m.category), fontWeight: 600 }}>{catLabel(m.category)}</span>
                          : <span style={{ color: 'var(--text-3)' }}>—</span>}
                      </td>
                      <td>
                        <span style={{
                          fontWeight: 700,
                          color: m.amount >= 0 ? 'var(--green)' : 'var(--red)',
                        }}>
                          {m.amount >= 0 ? '+' : ''}{(m.amount || 0).toLocaleString()} {currency}
                        </span>
                      </td>
                      <td className="text-sm text-muted">{formatDisplay(m.by_name)}</td>
                      <td className="text-sm" style={{ maxWidth: 200, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                        {formatDisplay(m.note)}
                      </td>
                      <td className="text-sm text-muted">{new Date(m.date).toLocaleString()}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <div style={{ padding: '0 16px 16px' }}>
              <PaginationControls t={t} page={pagedMovements.currentPage} totalPages={pagedMovements.totalPages} onChange={setPage} />
            </div>
            </>
          )}
        </div>
      </>
    );
  }

  // ── Recettes tab ────────────────────────────────────────────────────────────
  function RecettesTab() {
    const total = filteredPayments.reduce((s, p) => s + (p.amount || 0), 0);
    return (
      <>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 16 }}>
          <div style={{ fontSize: 13, color: 'var(--text-2)' }}>
            <span style={{ fontWeight: 700, color: 'var(--green)', fontSize: 18 }}>{total.toLocaleString()} {currency}</span>
            <span style={{ marginLeft: 8 }}>· {filteredPayments.length} paiement{filteredPayments.length !== 1 ? 's' : ''}</span>
          </div>
        </div>
        <div className="card" style={{ padding: 0 }}>
          <>
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Tâche</th>
                  <th>Client</th>
                  <th>Langues</th>
                  <th>Montant</th>
                  <th>Statut tâche</th>
                  <th>Assigné à</th>
                  <th>Confirmé par</th>
                  <th>Date</th>
                </tr>
              </thead>
              <tbody>
                {filteredPayments.length === 0 ? (
                  <tr><td colSpan={8} style={{ textAlign: 'center', color: 'var(--text-3)', padding: 32 }}>Aucun paiement</td></tr>
                ) : pagedPayments.pageItems.map(p => (
                  <tr key={p.id} style={{ cursor: 'pointer' }} onClick={() => navigate(`/tasks/${p.task_id}`)}>
                    <td className="text-sm text-muted">#{String(p.task_id).padStart(4, '0')}</td>
                    <td className="font-bold">{formatDisplay(p.client_name)}</td>
                    <td className="text-sm">{p.language_pairs_summary || `${p.source_language} → ${p.target_language}`}</td>
                    <td><span style={{ color: 'var(--green)', fontWeight: 700 }}>{(p.amount || 0).toLocaleString()} {currency}</span></td>
                    <td><StatusBadge status={p.task_status} /></td>
                    <td className="text-sm">{formatDisplay(p.assigned_to_name)}</td>
                    <td className="text-sm">{formatDisplay(p.confirmed_by_name)}</td>
                    <td className="text-sm text-muted">{new Date(p.confirmed_at).toLocaleString()}</td>
                  </tr>
                ))}
              </tbody>
              </table>
            </div>
            <div style={{ padding: '0 16px 16px' }}>
              <PaginationControls t={t} page={pagedPayments.currentPage} totalPages={pagedPayments.totalPages} onChange={setPage} />
            </div>
          </>
          </div>
        </>
    );
  }

  // ── Dépenses tab ────────────────────────────────────────────────────────────
  function DepensesTab() {
    const total = filteredExpenses.reduce((s, e) => s + (e.amount || 0), 0);
    return (
      <>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 16 }}>
          <div style={{ fontSize: 13, color: 'var(--text-2)' }}>
            <span style={{ fontWeight: 700, color: 'var(--red)', fontSize: 18 }}>{total.toLocaleString()} {currency}</span>
            <span style={{ marginLeft: 8 }}>· {filteredExpenses.length} dépense{filteredExpenses.length !== 1 ? 's' : ''}</span>
          </div>
          <div style={{ display: 'flex', gap: 10, alignItems: 'center' }}>
            <select
              className="input"
              value={expenseCategoryFilter}
              onChange={(event) => {
                setExpenseCategoryFilter(event.target.value);
                setPage(1);
              }}
              style={{ minWidth: 210 }}
            >
              <option value="all">Toutes les catégories</option>
              {EXPENSE_CATEGORIES.map((category) => (
                <option key={category.value} value={category.value}>{category.label}</option>
              ))}
            </select>
            {canAddExpense ? (
              <button className="btn btn-primary" onClick={() => setShowAddExpense(true)}>
                + Nouvelle dépense
              </button>
            ) : null}
          </div>
        </div>
        <div className="card" style={{ padding: 0 }}>
          <>
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Libellé</th>
                  <th>Catégorie</th>
                  <th>Montant</th>
                  <th>Note</th>
                  <th>Enregistré par</th>
                  <th>Date</th>
                  <th></th>
                </tr>
              </thead>
              <tbody>
                {filteredExpenses.length === 0 ? (
                  <tr><td colSpan={7} style={{ textAlign: 'center', color: 'var(--text-3)', padding: 32 }}>Aucune dépense</td></tr>
                ) : pagedExpenses.pageItems.map(e => (
                  <tr key={e.id}>
                    <td className="font-bold">{formatDisplay(e.label)}</td>
                    <td>
                      <span style={{ fontSize: 11, fontWeight: 700, color: catColor(e.category), padding: '2px 8px', borderRadius: 5, background: catColor(e.category) + '18' }}>
                        {catLabel(e.category)}
                      </span>
                    </td>
                     <td><span style={{ color: 'var(--red)', fontWeight: 700 }}>{(e.amount || 0).toLocaleString()} {currency}</span></td>
                     <td className="text-sm text-muted" style={{ maxWidth: 200 }}>{formatDisplay(e.note)}</td>
                     <td className="text-sm">{formatDisplay(e.recorded_by_name)}</td>
                     <td className="text-sm text-muted">{new Date(e.created_at).toLocaleString()}</td>
                     <td>
                      <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end' }}>
                       <button
                         className="btn btn-ghost btn-sm"
                         onClick={() => openExpenseDetails(e)}
                       >
                         Voir
                       </button>
                       {canEditExpense ? (
                         <button
                           className="btn btn-ghost btn-sm"
                           onClick={() => openExpenseEdit(e)}
                         >
                           Modifier
                         </button>
                       ) : null}
                       {canEditExpense ? (
                         <button
                           className="btn btn-ghost btn-sm"
                           style={{ color: 'var(--red)' }}
                           disabled={deletingId === e.id}
                           onClick={() => handleDeleteExpense(e.id)}
                         >
                           🗑
                         </button>
                       ) : null}
                      </div>
                     </td>
                   </tr>
                 ))}
              </tbody>
              </table>
            </div>
            <div style={{ padding: '0 16px 16px' }}>
              <PaginationControls t={t} page={pagedExpenses.currentPage} totalPages={pagedExpenses.totalPages} onChange={setPage} />
            </div>
          </>
          </div>
        </>
    );
  }

  // ── Remboursements tab ──────────────────────────────────────────────────────
  function RemboursementsTab() {
    const total = filteredRefunds.reduce((s, r) => s + (r.amount || 0), 0);
    return (
      <>
        <div style={{ marginBottom: 16, fontSize: 13, color: 'var(--text-2)' }}>
          <span style={{ fontWeight: 700, color: 'var(--red)', fontSize: 18 }}>{total.toLocaleString()} {currency}</span>
          <span style={{ marginLeft: 8 }}>remboursé{total !== 1 ? 's' : ''} · {filteredRefunds.length} dossier{filteredRefunds.length !== 1 ? 's' : ''}</span>
        </div>
        <div className="card" style={{ padding: 0 }}>
          <>
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Tâche</th>
                  <th>Client</th>
                  <th>Montant remboursé</th>
                  <th>Raison d'annulation</th>
                  <th>Statut tâche</th>
                  <th>Remboursé par</th>
                  <th>Date</th>
                </tr>
              </thead>
              <tbody>
                {filteredRefunds.length === 0 ? (
                  <tr><td colSpan={7} style={{ textAlign: 'center', color: 'var(--text-3)', padding: 32 }}>Aucun remboursement</td></tr>
                ) : pagedRefunds.pageItems.map(r => (
                  <tr key={r.id} style={{ cursor: 'pointer' }} onClick={() => navigate(`/tasks/${r.task_id}`)}>
                    <td className="text-sm text-muted">#{String(r.task_id).padStart(4, '0')}</td>
                    <td className="font-bold">{formatDisplay(r.client_name)}</td>
                    <td><span style={{ color: 'var(--red)', fontWeight: 700 }}>{(r.amount || 0).toLocaleString()} {currency}</span></td>
                    <td className="text-sm" style={{ maxWidth: 260 }}>
                      <span style={{ color: 'var(--text-1)' }}>{formatDisplay(r.reason)}</span>
                    </td>
                    <td><StatusBadge status={r.task_status} /></td>
                    <td className="text-sm">{formatDisplay(r.refunded_by_name)}</td>
                    <td className="text-sm text-muted">{new Date(r.refunded_at).toLocaleString()}</td>
                  </tr>
                ))}
              </tbody>
              </table>
            </div>
            <div style={{ padding: '0 16px 16px' }}>
              <PaginationControls t={t} page={pagedRefunds.currentPage} totalPages={pagedRefunds.totalPages} onChange={setPage} />
            </div>
          </>
          </div>
        </>
    );
  }

  const TABS = [
    { key: 'caisse',          label: '🏦 Caisse',           count: null },
    { key: 'recettes',        label: '💰 Recettes',         count: payments.length },
    { key: 'depenses',        label: `🧾 ${t('reports.expenses')}`,         count: expenses.length },
    { key: 'remboursements',  label: '↩ Remboursements',   count: refunds.length },
  ];

  return (
    <>
      <div className="topbar">
        <span className="topbar-title">Caisse & Finances</span>
        <div className="topbar-actions">
          <div className="search-bar">
            <span style={{ color: 'var(--text-3)' }}>🔍</span>
            <input
              placeholder="Rechercher..."
              value={search}
              onChange={e => setSearch(e.target.value)}
            />
          </div>
          <button className="btn btn-ghost btn-sm" onClick={fetchAll}>↻ Actualiser</button>
        </div>
      </div>

      <div className="page-body">
        <div style={{ marginBottom: 16 }}>
          <DateRangeFilter
            t={t}
            preset={datePreset}
            from={from}
            to={to}
            onPresetChange={handlePresetChange}
            onFromChange={(value) => { setDatePreset('custom'); setFrom(value); setPage(1); }}
            onToChange={(value) => { setDatePreset('custom'); setTo(value); setPage(1); }}
          />
        </div>

        {loading && !summary ? (
          <div className="empty-state"><p>{t('common.loading')}</p></div>
        ) : (
          <>
            <div className="tabs">
              {TABS.map(tb => (
                <button
                  key={tb.key}
                  className={`tab${tab === tb.key ? ' active' : ''}`}
                  onClick={() => setTab(tb.key)}
                >
                  {tb.label}
                  {tb.count !== null && (
                    <span className="tab-count">{tb.count}</span>
                  )}
                </button>
              ))}
            </div>

            {tab === 'caisse'         && <CaisseTab />}
            {tab === 'recettes'       && <RecettesTab />}
            {tab === 'depenses'       && <DepensesTab />}
            {tab === 'remboursements' && <RemboursementsTab />}
          </>
        )}
      </div>

      {showAddExpense && (
        <ExpenseModal
          onClose={() => setShowAddExpense(false)}
          onSaved={fetchAll}
          addToast={addToast}
          currency={currency}
          t={t}
        />
      )}

      {expenseModal.open && (
        <ExpenseModal
          expense={expenseModal.expense}
          readOnly={expenseModal.readOnly}
          onClose={() => setExpenseModal({ open: false, expense: null, readOnly: false })}
          onSaved={fetchAll}
          addToast={addToast}
          currency={currency}
          t={t}
        />
      )}
    </>
  );
}
