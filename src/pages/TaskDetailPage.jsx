import React, { useEffect, useMemo, useState, useCallback } from 'react';
import { useParams, useNavigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { api } from '../api';
import { useAuth } from '../context/AuthContext';
import { useSocket } from '../context/SocketContext';
import DocumentEntriesField from '../components/DocumentEntriesField';
import StatusBadge from '../components/StatusBadge';
import {
  SUPPORTED_LANGUAGES,
  createEmptyTranslationPair,
  summarizeTranslationPairs,
} from '../utils/translationPairs';
import {
  buildDocumentTypeGroups,
  createEmptyDocumentEntry,
  getFilledDocumentEntries,
  hasPartialDocumentEntry,
} from '../utils/documentTypes';
import {
  formatDeadlineForDateInput,
  formatDeadlineForDisplay,
  formatDeadlineForStorage,
  getTodayDateInputValue,
} from '../utils/deadlines';

export default function TaskDetailPage() {
  const { id } = useParams();
  const { t } = useTranslation();
  const { user } = useAuth();
  const { addToast, subscribe } = useSocket();
  const navigate = useNavigate();
  const currency = t('common.currency');

  const [task, setTask] = useState(null);
  const [loading, setLoading] = useState(true);
  const [translators, setTranslators] = useState([]);
  const [selectedTranslator, setSelectedTranslator] = useState('');
  const [confirmAmount, setConfirmAmount] = useState('');
  const [paymentNote, setPaymentNote] = useState('');
  const [extraPaymentAmount, setExtraPaymentAmount] = useState('');
  const [extraPaymentNote, setExtraPaymentNote] = useState('');
  const [showEditModal, setShowEditModal] = useState(false);
  const [editForm, setEditForm] = useState({
    client_id: '',
    client_name: '',
    client_phone: '',
    client_email: '',
    brought_by: '',
    deadline: '',
    notes: '',
    total_price: '',
    advance_amount: '',
    translation_pairs: [createEmptyTranslationPair()],
  });
  const [feedbackText, setFeedbackText] = useState('');
  const [showFeedbackModal, setShowFeedbackModal] = useState(false);
  const [showCancelModal, setShowCancelModal] = useState(false);
  const [showCompleteModal, setShowCompleteModal] = useState(false);
  const [showPaymentModal, setShowPaymentModal] = useState(false);
  const [showAssignModal, setShowAssignModal] = useState(false);
  const [cancelReason, setCancelReason] = useState('');
  const [actionLoading, setActionLoading] = useState(false);
  const [deliveryCompanies, setDeliveryCompanies] = useState([]);
  const [completionForm, setCompletionForm] = useState({
    recipient_type: 'client',
    recipient_name: '',
    delivery_company_id: '',
  });
  const [documentCatalog, setDocumentCatalog] = useState({ categories: [], items: [] });
  const [originalDocumentEntries, setOriginalDocumentEntries] = useState([createEmptyDocumentEntry()]);
  const minDeadlineDate = getTodayDateInputValue();
  const documentTypesByCategory = useMemo(
    () => buildDocumentTypeGroups(documentCatalog),
    [documentCatalog],
  );

  const fetchTask = useCallback(() => {
    api.getTask(id)
      .then(setTask)
      .catch(() => navigate('/tasks'))
      .finally(() => setLoading(false));
  }, [id, navigate]);

  useEffect(() => {
    fetchTask();
    // Load active workers who can take translation tasks
    api.getUsers().then(users => {
      setTranslators(users.filter(u => ['translator', 'admin'].includes(u.role) && u.is_active));
    }).catch(() => {});
    api.getDeliveryCompanies().then(setDeliveryCompanies).catch(() => {});
    api.getDocumentTypes().then(setDocumentCatalog).catch(() => {});
  }, [fetchTask]);

  // Refresh on socket events for this specific task
  useEffect(() => {
    const handler = (data) => { if (String(data.taskId) === String(id)) fetchTask(); };
    const events = ['task_assigned', 'task_updated', 'task_submitted', 'task_claimed', 'task_validated', 'task_returned'];
    const unsubs = events.map(ev => subscribe(ev, handler));
    return () => unsubs.forEach(fn => fn());
  }, [id, fetchTask, subscribe]);

  useEffect(() => {
    if (!task) return;
    setCompletionForm({
      recipient_type: 'client',
      recipient_name: task.client_name || '',
      delivery_company_id: '',
    });
  }, [task]);

  useEffect(() => {
    setSelectedTranslator(task?.assigned_to ? String(task.assigned_to) : '');
  }, [task?.assigned_to]);

  async function doAction(fn, successMsg) {
    setActionLoading(true);
    try {
      await fn();
      addToast(successMsg, 'success');
      fetchTask();
      return true;
    } catch (err) {
      addToast(err.message, 'error');
      return false;
    } finally {
      setActionLoading(false);
    }
  }

  async function handleConfirmPayment() {
    const amount = parseFloat(confirmAmount) || task.advance_amount;
    const ok = await doAction(() => api.confirmPayment(id, amount, paymentNote), t('tasks.paymentConfirmed'));
    if (ok) {
      setShowPaymentModal(false);
      setConfirmAmount('');
      setPaymentNote('');
    }
  }

  async function handleAddPayment() {
    const amount = parseFloat(extraPaymentAmount);
    if (!amount || amount <= 0) { addToast(t('tasks.validPaymentRequired'), 'error'); return; }
    const ok = await doAction(() => api.addTaskPayment(id, amount, extraPaymentNote), t('tasks.additionalPaymentAdded'));
    if (ok) {
      setShowPaymentModal(false);
      setExtraPaymentAmount('');
      setExtraPaymentNote('');
    }
  }

  async function handleAssign() {
    if (!selectedTranslator) { addToast(t('tasks.selectTranslator'), 'error'); return; }
    const ok = await doAction(() => api.assignTask(id, selectedTranslator), t('tasks.taskAssigned'));
    if (ok) {
      setShowAssignModal(false);
    }
  }

  function handleStart() {
    doAction(() => api.startTask(id), t('tasks.taskStarted'));
  }

  function handleRework() {
    doAction(() => api.reworkTask(id), t('tasks.taskStarted'));
  }

  function handleSubmit() {
    doAction(() => api.submitTask(id), t('tasks.taskSubmitted'));
  }

  function handleClaim() {
    doAction(() => api.claimTask(id), t('tasks.taskClaimed'));
  }

  function handleApprove() {
    doAction(() => api.approveTask(id), t('tasks.taskApproved'));
  }

  async function handleComplete() {
    if (completionForm.recipient_type === 'client' && !completionForm.recipient_name.trim()) {
      addToast(t('tasks.recipientNameRequired', 'Collector name is required'), 'error');
      return;
    }
    if (completionForm.recipient_type === 'delivery_company' && !completionForm.delivery_company_id) {
      addToast(t('tasks.deliveryCompanyRequired', 'Select a delivery company'), 'error');
      return;
    }
    const ok = await doAction(() => api.completeTask(id, completionForm), t('tasks.taskCompletedFinal'));
    if (ok) setShowCompleteModal(false);
  }

  async function handleReturn() {
    if (!feedbackText.trim()) { addToast(t('tasks.feedbackRequired'), 'error'); return; }
    const ok = await doAction(() => api.returnTask(id, feedbackText), t('tasks.taskReturned'));
    if (ok) {
      setShowFeedbackModal(false);
      setFeedbackText('');
    }
  }

  async function handleCancel() {
    if (!cancelReason.trim()) { addToast(t('tasks.cancelReasonRequired'), 'error'); return; }
    const ok = await doAction(() => api.cancelTask(id, cancelReason), t('tasks.taskCancelled'));
    if (ok) {
      setShowCancelModal(false);
      setCancelReason('');
    }
  }

  function openEditModal() {
    const deadlineValue = formatDeadlineForDateInput(task.deadline);
    setEditForm({
      client_name: task.client_name || '',
      client_id: task.client_id || '',
      client_phone: task.client_phone || task.client_directory_phone || '',
      client_email: task.client_email || task.client_directory_email || '',
      brought_by: task.brought_by || '',
      deadline: deadlineValue,
      notes: task.notes || '',
      total_price: task.total_price || '',
      advance_amount: task.advance_amount || '',
      translation_pairs: task.translation_pairs?.length ? task.translation_pairs : [createEmptyTranslationPair()],
    });
    setShowEditModal(true);
  }

  function setEditField(key, value) {
    setEditForm(f => ({ ...f, [key]: value }));
  }

  function setEditPair(index, key, value) {
    setEditForm((current) => ({
      ...current,
      translation_pairs: current.translation_pairs.map((pair, pairIndex) => (
        pairIndex === index ? { ...pair, [key]: value } : pair
      )),
    }));
  }

  function addEditPair() {
    setEditForm((current) => ({
      ...current,
      translation_pairs: [...current.translation_pairs, createEmptyTranslationPair()],
    }));
  }

  function removeEditPair(index) {
    setEditForm((current) => ({
      ...current,
      translation_pairs: current.translation_pairs.length === 1
        ? [createEmptyTranslationPair()]
        : current.translation_pairs.filter((_, pairIndex) => pairIndex !== index),
    }));
  }

  async function handleSaveEdit() {
    if (!editForm.client_name.trim() || !editForm.client_phone?.trim() || !editForm.client_email?.trim() || !editForm.deadline) {
      addToast(t('validation.required'), 'error');
      return;
    }
    if (!editForm.total_price || parseFloat(editForm.total_price) <= 0) {
      addToast(t('tasks.totalPriceRequired'), 'error');
      return;
    }
    const hasInvalidPair = editForm.translation_pairs?.some((pair) => (
      !pair.source_language || !pair.target_language || pair.source_language === pair.target_language
    ));
    if (hasInvalidPair) {
      addToast(t('tasks.translationPairsInvalid', 'Every translation pair must use two different supported languages'), 'error');
      return;
    }
    const ok = await doAction(() => api.updateTask(id, {
      ...editForm,
      deadline: formatDeadlineForStorage(editForm.deadline),
    }), t('tasks.taskUpdated'));
    if (ok) setShowEditModal(false);
  }

  if (loading) return <div className="empty-state"><p>{t('common.loading')}</p></div>;
  if (!task) return null;

  const isOverdue = new Date(task.deadline) < new Date() && !['completed', 'cancelled'].includes(task.status);
  const isAdmin      = user.role === 'admin';
  const isReception  = user.role === 'reception';
  const isTranslator = user.role === 'translator';
  const isSenior     = user.role === 'senior';
  const isReviewController = isSenior || isAdmin;
  const isAdminOrReception = isAdmin || isReception;
  const isAssignedWorker = (isTranslator || isAdmin) && Number(task.assigned_to) === Number(user.id);
  const canAdminTakeOverWork = isAdmin;
  const canAdminSubmitDirectly = isAdmin && ['assigned', 'in_progress', 'returned'].includes(task.status);
  const isFullyPaid = (task.remaining_amount || 0) <= 0;

  // History entries visible per role
  const TRANSLATOR_HISTORY_STATUSES = new Set([
    'assigned', 'in_progress', 'in_review', 'validating', 'validated', 'completed', 'returned', 'cancelled',
  ]);
  const SENIOR_HISTORY_STATUSES = new Set([
    'in_review', 'validating', 'validated', 'completed', 'returned', 'cancelled',
  ]);

  const visibleHistory = (() => {
    if (!task.history) return [];
    if (isAdminOrReception) return task.history;
    if (isTranslator) return task.history.filter(h =>
      TRANSLATOR_HISTORY_STATUSES.has(h.new_status)
    );
    if (isSenior) return task.history.filter(h =>
      SENIOR_HISTORY_STATUSES.has(h.new_status)
    );
    return [];
  })();

  const originalFiles = task.files?.filter(f => f.file_type === 'original') || [];
  const canOpenEditor = originalFiles.length > 0 && (
    isAdminOrReception ||
    ((isTranslator || isSenior) && ['assigned', 'in_progress', 'validating'].includes(task.status))
  );
  const canManagePayments = isAdminOrReception
    && !['completed', 'cancelled'].includes(task.status)
    && (task.status === 'received' || Boolean(task.advance_confirmed));
  const canAssignWorker = isAdminOrReception
    && ['advance_paid', 'assigned', 'in_progress', 'returned'].includes(task.status);
  const canCancelTask = isAdminOrReception && !['completed', 'cancelled'].includes(task.status);
  const quickFacts = [
    { label: t('tasks.assignedTo'), value: task.assigned_to_name || t('tasks.unassigned') },
    { label: t('tasks.remaining'), value: `${(task.remaining_amount || 0).toLocaleString()} ${currency}` },
    { label: t('tasks.filesCount'), value: String(task.files?.length || 0) },
    { label: t('tasks.updated'), value: new Date(task.updated_at).toLocaleDateString() },
  ];

  function updateOriginalDocumentEntry(index, patch) {
    setOriginalDocumentEntries((current) => current.map((entry, entryIndex) => (
      entryIndex === index ? { ...entry, ...patch } : entry
    )));
  }

  function addOriginalDocumentEntry() {
    setOriginalDocumentEntries((current) => [...current, createEmptyDocumentEntry()]);
  }

  function removeOriginalDocumentEntry(index) {
    setOriginalDocumentEntries((current) => (
      current.length === 1
        ? [createEmptyDocumentEntry()]
        : current.filter((_, entryIndex) => entryIndex !== index)
    ));
  }

  async function handleUploadOriginals() {
    const filledEntries = getFilledDocumentEntries(originalDocumentEntries);
    if (filledEntries.length === 0) {
      addToast(t('tasks.documentEntriesRequired', 'Add at least one document'), 'error');
      return;
    }
    if (originalDocumentEntries.some((entry) => hasPartialDocumentEntry(entry))) {
      addToast(t('tasks.documentEntriesIncomplete', 'Each document row needs a type, a document name, and a file'), 'error');
      return;
    }

    setActionLoading(true);
    try {
      const payload = new FormData();
      payload.append('document_entries', JSON.stringify(
        filledEntries.map((entry) => ({
          document_type_id: Number(entry.document_type_id),
        })),
      ));
      filledEntries.forEach((entry) => payload.append('files', entry.file));
      await api.uploadOriginals(id, payload);
      addToast(t('tasks.originalsUploaded', 'Original documents uploaded'), 'success');
      setOriginalDocumentEntries([createEmptyDocumentEntry()]);
      fetchTask();
    } catch (error) {
      addToast(error.message, 'error');
    } finally {
      setActionLoading(false);
    }
  }

  return (
    <>
      <div className="topbar">
        <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
          <button className="btn btn-ghost btn-sm" onClick={() => navigate(user.role === 'senior' ? '/validation-queue' : '/tasks')}>
            ← {t('common.back')}
          </button>
          <span className="topbar-title">
            {t('tasks.task')} #{String(task.id).padStart(4, '0')} — {task.client_name}
          </span>
          {isOverdue && (
            <span style={{ background: 'var(--red)', color: '#fff', borderRadius: 6, padding: '2px 8px', fontSize: 11, fontWeight: 700 }}>
              ⚠ OVERDUE
            </span>
          )}
        </div>
        <div className="topbar-actions">
          <StatusBadge status={task.status} />
        </div>
      </div>

      <div className="page-body">
        <div style={{ display: 'grid', gridTemplateColumns: '1fr 340px', gap: 20 }}>

          {/* LEFT COLUMN */}
          <div style={{ display: 'flex', flexDirection: 'column', gap: 20 }}>

            {/* Task Info */}
            <div className="card">
              <div className="card-title">{t('tasks.taskInfo')}</div>
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '12px 24px' }}>
                <InfoRow label={t('tasks.client')} value={task.client_name} />
                <InfoRow label={t('tasks.languages')} value={summarizeTranslationPairs(task)} />
                <InfoRow label={t('clients.phone', 'Phone Number')} value={task.client_phone || task.client_directory_phone || '—'} />
                <InfoRow label={t('clients.email', 'Email')} value={task.client_email || task.client_directory_email || '—'} />
                <InfoRow label={t('tasks.deadline')} value={formatDeadlineForDisplay(task.deadline)} />
                <InfoRow label={t('tasks.broughtBy', 'Person Who Brought the Documents')} value={task.brought_by || '—'} />
                {isAdminOrReception && <InfoRow label={t('tasks.createdBy')} value={task.created_by_name || '—'} />}
                {!isTranslator && <InfoRow label={t('tasks.assignedTo')} value={task.assigned_to_name || '—'} />}
                {(isAdminOrReception || isSenior) && <InfoRow label={t('tasks.validatedBy')} value={task.validated_by_name || '—'} />}
                {isAdminOrReception && <InfoRow label={t('tasks.totalPrice')} value={`${(task.total_price || 0).toLocaleString()} ${currency}`} />}
                {isAdminOrReception && <InfoRow label={t('tasks.paidTotal')} value={`${(task.credited_paid || task.payments_total || 0).toLocaleString()} ${currency}`} />}
                {isAdminOrReception && <InfoRow label={t('tasks.remaining')} value={<span style={{ color: (task.remaining_amount || 0) > 0 ? 'var(--yellow)' : 'var(--green)', fontWeight: 600 }}>{(task.remaining_amount || 0).toLocaleString()} {currency}</span>} />}
                {task.status === 'completed' && (
                  <InfoRow
                    label={t('tasks.collectedBy', 'Collected By')}
                    value={
                      task.completion_recipient_type === 'delivery_company'
                        ? task.delivery_company_name || '—'
                        : task.completion_recipient_name || '—'
                    }
                  />
                )}
              </div>
              {task.notes && (
                <div style={{ marginTop: 16, padding: '10px 14px', background: 'var(--bg-3)', borderRadius: 8 }}>
                  <div style={{ fontSize: 11, color: 'var(--text-3)', fontWeight: 600, marginBottom: 4 }}>{t('tasks.notes')}</div>
                  <div style={{ fontSize: 13, color: 'var(--text-1)' }}>{task.notes}</div>
                </div>
              )}
            </div>

            {/* Files */}
            <div className="card">
              <div className="card-title">{t('tasks.files')}</div>
              {task.files && task.files.length > 0 ? (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                  {task.files.map(file => (
                    <div key={file.id} style={{
                      display: 'flex', alignItems: 'center', justifyContent: 'space-between',
                      padding: '8px 12px', background: 'var(--bg-3)', borderRadius: 8
                    }}>
                      <div>
                        <span style={{ fontSize: 13, color: 'var(--text-1)', fontWeight: 600 }}>{file.file_name}</span>
                        <span style={{
                          marginLeft: 8, fontSize: 10, padding: '2px 6px', borderRadius: 4,
                          background: file.file_type === 'original' ? 'var(--accent-dim)' : 'rgba(16,185,129,0.15)',
                          color: file.file_type === 'original' ? 'var(--accent)' : 'var(--green)'
                        }}>
                          {file.file_type === 'original' ? t('tasks.original') : t('tasks.translated')}
                        </span>
                        {file.file_type === 'original' && file.document_type_category_label ? (
                          <span className="editor-doc-tag" style={{ marginLeft: 8 }}>
                            {file.document_type_category_label}
                          </span>
                        ) : null}
                        {file.file_type === 'original' && file.document_type_name ? (
                          <span className="editor-doc-tag" style={{ marginLeft: 8 }}>
                            {file.document_type_name}
                          </span>
                        ) : null}
                      </div>
                      <div style={{ fontSize: 11, color: 'var(--text-3)' }}>
                        {new Date(file.uploaded_at).toLocaleDateString()}
                      </div>
                    </div>
                  ))}
                </div>
              ) : (
                <p style={{ color: 'var(--text-3)', fontSize: 13 }}>{t('tasks.noFiles')}</p>
              )}

              {(isAdminOrReception || isSenior) && (
                <div style={{ marginTop: 16 }}>
                  <DocumentEntriesField
                    title={t('tasks.uploadMoreOriginals', 'Upload More Originals')}
                    subtitle={t('tasks.uploadMoreOriginalsSubtitle', 'Keep each original linked to its exact type and document name')}
                    entries={originalDocumentEntries}
                    categories={documentCatalog.categories}
                    itemsByCategory={documentTypesByCategory}
                    onAddEntry={addOriginalDocumentEntry}
                    onRemoveEntry={removeOriginalDocumentEntry}
                    onChangeEntry={updateOriginalDocumentEntry}
                    disabled={actionLoading}
                    addLabel={t('tasks.addDocumentRow', 'Add another document')}
                    embedded
                  />
                  <div style={{ display: 'flex', justifyContent: 'flex-end', marginTop: 12 }}>
                    <button
                      className="btn btn-primary"
                      onClick={handleUploadOriginals}
                      disabled={actionLoading}
                    >
                      {actionLoading ? t('common.saving') : t('tasks.uploadMoreOriginals', 'Upload More Originals')}
                    </button>
                  </div>
                </div>
              )}
            </div>

            {/* Feedback */}
            {task.payments && task.payments.length > 0 && (
              <div className="card">
                <div className="card-title">{t('nav.payments')}</div>
                <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                  {task.payments.map(payment => (
                    <div key={payment.id} style={{ display: 'flex', justifyContent: 'space-between', gap: 12, padding: '10px 12px', background: 'var(--bg-3)', borderRadius: 8 }}>
                      <div>
                        <div style={{ fontSize: 13, fontWeight: 600, color: 'var(--text-1)' }}>{payment.payment_type === 'advance' ? t('tasks.initialPayment', 'Initial Payment') : t('tasks.additionalPayment')}</div>
                        <div style={{ fontSize: 11, color: 'var(--text-3)' }}>{payment.note || '—'}</div>
                      </div>
                      <div style={{ textAlign: 'right' }}>
                        <div style={{ fontSize: 13, fontWeight: 700, color: 'var(--green)' }}>{(payment.amount || 0).toLocaleString()} {currency}</div>
                        <div style={{ fontSize: 11, color: 'var(--text-3)' }}>{new Date(payment.confirmed_at).toLocaleString()}</div>
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {/* Feedback */}
            {task.feedbacks && task.feedbacks.length > 0 && (
              <div className="card">
                <div className="card-title">{t('tasks.feedback')}</div>
                <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                  {task.feedbacks.map(fb => (
                    <div key={fb.id} style={{
                      padding: '10px 14px', background: 'rgba(239,68,68,0.08)',
                      border: '1px solid rgba(239,68,68,0.2)', borderRadius: 8
                    }}>
                      <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 4 }}>
                        <span style={{ fontSize: 12, fontWeight: 600, color: 'var(--red)' }}>{fb.from_name}</span>
                        <span style={{ fontSize: 11, color: 'var(--text-3)' }}>{new Date(fb.created_at).toLocaleString()}</span>
                      </div>
                      <div style={{ fontSize: 13, color: 'var(--text-1)' }}>{fb.message}</div>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {/* History */}
            <div className="card">
              <div className="card-title">{t('tasks.history')}</div>
              {visibleHistory.length > 0 ? (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 0 }}>
                  {visibleHistory.map((h, i) => (
                    <div key={h.id} style={{
                      display: 'flex', gap: 12, paddingBottom: i < visibleHistory.length - 1 ? 16 : 0,
                    }}>
                      <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center' }}>
                        <div style={{ width: 10, height: 10, borderRadius: '50%', background: 'var(--accent)', marginTop: 4, flexShrink: 0 }} />
                        {i < visibleHistory.length - 1 && (
                          <div style={{ width: 1, flex: 1, background: 'var(--border)', marginTop: 4 }} />
                        )}
                      </div>
                      <div style={{ paddingBottom: i < visibleHistory.length - 1 ? 16 : 0 }}>
                        <div style={{ fontSize: 13, color: 'var(--text-1)', fontWeight: 500 }}>{h.note}</div>
                        <div style={{ fontSize: 11, color: 'var(--text-3)', marginTop: 2 }}>
                          {isAdminOrReception && h.changed_by_name && <span>{h.changed_by_name} · </span>}
                          {new Date(h.changed_at).toLocaleString()}
                        </div>
                        {h.old_status && h.new_status && (
                          <div style={{ fontSize: 11, marginTop: 2 }}>
                            <StatusBadge status={h.old_status} /> → <StatusBadge status={h.new_status} />
                          </div>
                        )}
                      </div>
                    </div>
                  ))}
                </div>
              ) : (
                <p style={{ color: 'var(--text-3)', fontSize: 13 }}>{t('tasks.noHistory')}</p>
              )}
            </div>
          </div>

          {/* RIGHT COLUMN — Workflow Hub */}
          <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
            <div className="card task-workflow-hub">
              <div className="task-workflow-hub-header">
                <div className="card-title">{t('common.actions')}</div>
                <div className="card-subtitle">
                  {t('tasks.workflowHubSubtitle', 'Keep the next step in one place so the workflow feels easy to follow.')}
                </div>
              </div>

              <div className="task-workflow-facts">
                {quickFacts.map((fact) => (
                  <div key={fact.label} className="task-workflow-fact">
                    <span className="task-workflow-fact-label">{fact.label}</span>
                    <strong className={`task-workflow-fact-value${fact.label === t('tasks.remaining') ? ' is-balance' : ''}`}>
                      {fact.value}
                    </strong>
                  </div>
                ))}
              </div>

              <div className="task-workflow-stack">
                {canOpenEditor && (
                  <button
                    className="btn btn-primary btn-submit-review"
                    onClick={() => navigate(`/tasks/${id}/editor`)}
                    disabled={actionLoading}
                  >
                    {t('tasks.openEditor')}
                  </button>
                )}

                {isAdminOrReception && (
                  <button className="btn btn-ghost" onClick={openEditModal} disabled={actionLoading}>
                    {t('tasks.editTask')}
                  </button>
                )}

                {canManagePayments && (
                  <button className="btn btn-ghost" onClick={() => setShowPaymentModal(true)} disabled={actionLoading}>
                    {task.status === 'received' ? t('tasks.confirmPayment') : t('tasks.addPayment')}
                  </button>
                )}

                {canAssignWorker && (
                  <button className="btn btn-ghost" onClick={() => setShowAssignModal(true)} disabled={actionLoading}>
                    {task.assigned_to ? t('tasks.assignTranslator', 'Change Assigned Worker') : t('tasks.assign')}
                  </button>
                )}

                {(isAssignedWorker || canAdminTakeOverWork) && task.status === 'assigned' && (
                  <div className="task-workflow-inline-actions">
                    <button className="btn btn-primary" onClick={handleStart} disabled={actionLoading}>
                      {t('tasks.startTask')}
                    </button>
                    {canAdminSubmitDirectly && (
                      <button className="btn btn-secondary btn-submit-review" onClick={handleSubmit} disabled={actionLoading}>
                        {t('tasks.submitForReview')}
                      </button>
                    )}
                  </div>
                )}

                {(isAssignedWorker || canAdminTakeOverWork) && task.status === 'in_progress' && (
                  <button className="btn btn-primary btn-submit-review" onClick={handleSubmit} disabled={actionLoading}>
                    {t('tasks.submitForReview')}
                  </button>
                )}

                {(isAssignedWorker || canAdminTakeOverWork) && task.status === 'returned' && (
                  <div className="task-workflow-inline-actions">
                    <button className="btn btn-primary" onClick={handleRework} disabled={actionLoading}>
                      {t('tasks.rework')}
                    </button>
                    {canAdminSubmitDirectly && (
                      <button className="btn btn-secondary btn-submit-review" onClick={handleSubmit} disabled={actionLoading}>
                        {t('tasks.submitForReview')}
                      </button>
                    )}
                  </div>
                )}

                {isReviewController && task.status === 'in_review' && !task.validated_by && (
                  <button className="btn btn-primary" onClick={handleClaim} disabled={actionLoading}>
                    {t('tasks.claimTask')}
                  </button>
                )}

                {isReviewController && task.status === 'validating' && (isAdmin || task.validated_by === user.id) && (
                  <div className="task-workflow-inline-actions">
                    <button
                      className="btn btn-success"
                      onClick={handleApprove}
                      disabled={actionLoading}
                      style={{ background: 'var(--green)', color: '#fff', border: 'none' }}
                    >
                      {t('tasks.approve')}
                    </button>
                    <button
                      className="btn btn-danger"
                      onClick={() => setShowFeedbackModal(true)}
                      disabled={actionLoading}
                      style={{ background: 'var(--red)', color: '#fff', border: 'none' }}
                    >
                      {t('tasks.returnTask')}
                    </button>
                  </div>
                )}

                {isAdminOrReception && task.status === 'validated' && (
                  <button className="btn btn-success" onClick={() => setShowCompleteModal(true)} disabled={actionLoading}>
                    {t('tasks.completeTask')}
                  </button>
                )}

                {task.status === 'completed' && (
                  <p className="task-workflow-done">✓ {t('tasks.completed')}</p>
                )}

                {!isAdminOrReception && !isTranslator && !isReviewController && (
                  <p style={{ color: 'var(--text-3)', fontSize: 13 }}>{t('tasks.noActions')}</p>
                )}
              </div>

              {canCancelTask && (
                <div className="task-workflow-danger">
                  <button
                    className="btn task-workflow-cancel-btn"
                    onClick={() => setShowCancelModal(true)}
                    disabled={actionLoading}
                  >
                    {t('tasks.cancelTask')}
                  </button>
                </div>
              )}
            </div>
          </div>
        </div>
      </div>

      {/* Payment Modal */}
      {showPaymentModal && (
        <div className="modal-overlay" onClick={() => setShowPaymentModal(false)}>
          <div className="modal" onClick={e => e.stopPropagation()} style={{ maxWidth: 560 }}>
            <div className="modal-header">
              <h3>{t('nav.payments')}</h3>
              <button className="modal-close" onClick={() => setShowPaymentModal(false)}>✕</button>
            </div>
            <div className="modal-body" style={{ display: 'grid', gap: 18 }}>
              <div className="task-modal-summary">
                <div className="task-modal-summary-item">
                  <span>{t('tasks.paidTotal')}</span>
                  <strong style={{ color: 'var(--green)' }}>{(task.credited_paid || task.payments_total || 0).toLocaleString()} {currency}</strong>
                </div>
                <div className="task-modal-summary-item">
                  <span>{t('tasks.remaining')}</span>
                  <strong style={{ color: (task.remaining_amount || 0) > 0 ? 'var(--yellow)' : 'var(--green)' }}>
                    {(task.remaining_amount || 0).toLocaleString()} {currency}
                  </strong>
                </div>
              </div>

              {task.status === 'received' && (
                <div className="task-modal-panel">
                  <label className="form-label">{t('tasks.initialPayment', 'Initial Payment')}</label>
                  <input
                    className="input"
                    type="number"
                    placeholder={t('tasks.totalPaid')}
                    value={confirmAmount}
                    onChange={e => setConfirmAmount(e.target.value)}
                  />
                  <input
                    className="input"
                    placeholder={t('tasks.notes')}
                    value={paymentNote}
                    onChange={e => setPaymentNote(e.target.value)}
                  />
                  <button className="btn btn-primary" onClick={handleConfirmPayment} disabled={actionLoading}>
                    {t('tasks.confirmPayment')}
                  </button>
                </div>
              )}

              {Boolean(task.advance_confirmed) && (
                <div className="task-modal-panel">
                  <label className="form-label">{t('tasks.additionalPayment')}</label>
                  <input
                    className="input"
                    type="number"
                    placeholder={t('tasks.additionalPayment')}
                    value={extraPaymentAmount}
                    onChange={e => setExtraPaymentAmount(e.target.value)}
                    disabled={isFullyPaid}
                  />
                  <input
                    className="input"
                    placeholder={t('tasks.notes')}
                    value={extraPaymentNote}
                    onChange={e => setExtraPaymentNote(e.target.value)}
                    disabled={isFullyPaid}
                  />
                  <button className="btn btn-secondary" onClick={handleAddPayment} disabled={actionLoading || isFullyPaid}>
                    {t('tasks.addPayment')}
                  </button>
                </div>
              )}
            </div>
            <div className="modal-footer">
              <button className="btn btn-ghost" onClick={() => setShowPaymentModal(false)}>{t('common.cancel')}</button>
            </div>
          </div>
        </div>
      )}

      {/* Assignment Modal */}
      {showAssignModal && (
        <div className="modal-overlay" onClick={() => setShowAssignModal(false)}>
          <div className="modal" onClick={e => e.stopPropagation()} style={{ maxWidth: 560 }}>
            <div className="modal-header">
              <h3>{t('tasks.assignTranslator')}</h3>
              <button className="modal-close" onClick={() => setShowAssignModal(false)}>✕</button>
            </div>
            <div className="modal-body" style={{ display: 'grid', gap: 18 }}>
              <div className="task-modal-summary">
                <div className="task-modal-summary-item">
                  <span>{t('tasks.assignedTo')}</span>
                  <strong>{task.assigned_to_name || t('tasks.unassigned')}</strong>
                </div>
                <div className="task-modal-summary-item">
                  <span>{t('tasks.remaining')}</span>
                  <strong style={{ color: (task.remaining_amount || 0) > 0 ? 'var(--yellow)' : 'var(--green)' }}>
                    {(task.remaining_amount || 0).toLocaleString()} {currency}
                  </strong>
                </div>
              </div>

              <div className="task-modal-panel">
                <label className="form-label">{t('tasks.assignTo')}</label>
                <select
                  className="input"
                  value={selectedTranslator}
                  onChange={e => setSelectedTranslator(e.target.value)}
                >
                  <option value="">{t('tasks.selectTranslator')}</option>
                  {translators.map(tr => (
                    <option key={tr.id} value={tr.id}>
                      {tr.name}{tr.role === 'admin' ? ` (${t('roles.admin')})` : ''}
                    </option>
                  ))}
                </select>
                <button className="btn btn-primary" onClick={handleAssign} disabled={actionLoading}>
                  {task.assigned_to ? t('tasks.assignTranslator', 'Change Assigned Worker') : t('tasks.assign')}
                </button>
              </div>
            </div>
            <div className="modal-footer">
              <button className="btn btn-ghost" onClick={() => setShowAssignModal(false)}>{t('common.cancel')}</button>
            </div>
          </div>
        </div>
      )}

      {/* Edit Task Modal */}
      {showEditModal && (
        <div className="modal-overlay" onClick={() => setShowEditModal(false)}>
          <div className="modal" onClick={e => e.stopPropagation()} style={{ maxWidth: 640 }}>
            <div className="modal-header">
              <h3>{t('tasks.editTask')}</h3>
              <button className="modal-close" onClick={() => setShowEditModal(false)}>✕</button>
            </div>
            <div className="modal-body" style={{ display: 'grid', gap: 14 }}>
              <div style={{ display: 'grid', gridTemplateColumns: '1.2fr 1fr 1fr', gap: 12 }}>
                <div>
                  <label className="form-label">{t('tasks.clientName')} *</label>
                  <input className="input" value={editForm.client_name} onChange={e => setEditField('client_name', e.target.value)} />
                </div>
                <div>
                  <label className="form-label">{t('clients.phone', 'Phone Number')} *</label>
                  <input className="input" value={editForm.client_phone} onChange={e => setEditField('client_phone', e.target.value)} placeholder={t('clients.phonePlaceholder', 'Enter the client phone number')} />
                </div>
                <div>
                  <label className="form-label">{t('clients.email', 'Email')} *</label>
                  <input className="input" type="email" value={editForm.client_email} onChange={e => setEditField('client_email', e.target.value)} placeholder={t('clients.emailPlaceholder', 'Enter the client email address')} />
                </div>
              </div>
              <div>
                <label className="form-label">{t('tasks.broughtBy', 'Person Who Brought the Documents')} *</label>
                <input className="input" value={editForm.brought_by} onChange={e => setEditField('brought_by', e.target.value)} placeholder={t('tasks.broughtByPlaceholder', 'Name of the person who dropped off the documents')} />
              </div>
              <div style={{ display: 'grid', gap: 10 }}>
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                  <label className="form-label">{t('tasks.translationPairs', 'Translation Pairs')}</label>
                  <button type="button" className="btn btn-ghost btn-sm" onClick={addEditPair}>
                    + {t('tasks.addPair', 'Add Pair')}
                  </button>
                </div>
                {editForm.translation_pairs.map((pair, index) => (
                  <div key={`${index}-${pair.source_language}-${pair.target_language}`} className="translation-pair-row">
                    <select className="input" value={pair.source_language} onChange={e => setEditPair(index, 'source_language', e.target.value)}>
                      <option value="">{t('tasks.selectLanguage')}</option>
                      {SUPPORTED_LANGUAGES.map((language) => <option key={language} value={language}>{language}</option>)}
                    </select>
                    <div className="translation-pair-arrow">→</div>
                    <select className="input" value={pair.target_language} onChange={e => setEditPair(index, 'target_language', e.target.value)}>
                      <option value="">{t('tasks.selectLanguage')}</option>
                      {SUPPORTED_LANGUAGES.map((language) => <option key={language} value={language}>{language}</option>)}
                    </select>
                    <button type="button" className="btn btn-ghost btn-sm" onClick={() => removeEditPair(index)} disabled={editForm.translation_pairs.length === 1}>✕</button>
                  </div>
                ))}
              </div>
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr', gap: 12 }}>
                  <div>
                    <label className="form-label">{t('tasks.deadline')} *</label>
                  <div className="datetime-field">
                    <span className="datetime-field-icon" aria-hidden="true">🗓</span>
                    <input className="input datetime-input" type="date" min={minDeadlineDate} value={editForm.deadline} onChange={e => setEditField('deadline', e.target.value)} />
                  </div>
                  </div>
                  <div>
                    <label className="form-label">{t('tasks.totalPrice')} ({currency}) *</label>
                    <input className="input" type="number" min="0" value={editForm.total_price} onChange={e => setEditField('total_price', e.target.value)} />
                  </div>
                  <div>
                    <label className="form-label">{t('tasks.totalPaid')} ({currency})</label>
                    <input className="input" type="number" min="0" value={editForm.advance_amount} onChange={e => setEditField('advance_amount', e.target.value)} />
                  </div>
                </div>
              <div>
                <label className="form-label">{t('tasks.notes')}</label>
                <textarea className="input" rows={4} value={editForm.notes} onChange={e => setEditField('notes', e.target.value)} style={{ resize: 'vertical' }} />
              </div>
            </div>
            <div className="modal-footer">
              <button className="btn btn-ghost" onClick={() => setShowEditModal(false)}>{t('common.cancel')}</button>
              <button className="btn btn-primary" onClick={handleSaveEdit} disabled={actionLoading}>{t('common.save')}</button>
            </div>
          </div>
        </div>
      )}

      {/* Complete Task Modal */}
      {showCompleteModal && (
        <div className="modal-overlay" onClick={() => setShowCompleteModal(false)}>
          <div className="modal" onClick={e => e.stopPropagation()}>
            <div className="modal-header">
              <h3>{t('tasks.completeTaskConfirm')}</h3>
              <button className="modal-close" onClick={() => setShowCompleteModal(false)}>✕</button>
            </div>
            <div className="modal-body">
              <div style={{ fontSize: 13, color: 'var(--text-2)', marginBottom: 14 }}>
                {t('tasks.completeTaskAutoPayment', { amount: (task.remaining_amount || 0).toLocaleString() })}
              </div>
              <div style={{ display: 'grid', gap: 12 }}>
                <label className="form-label">{t('tasks.recipientType', 'Who collected the translated documents?')}</label>
                <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
                  <button
                    type="button"
                    className={`btn ${completionForm.recipient_type === 'client' ? 'btn-primary' : 'btn-ghost'}`}
                    onClick={() => setCompletionForm((current) => ({ ...current, recipient_type: 'client', delivery_company_id: '' }))}
                  >
                    {t('tasks.recipientClient', 'Client')}
                  </button>
                  <button
                    type="button"
                    className={`btn ${completionForm.recipient_type === 'delivery_company' ? 'btn-primary' : 'btn-ghost'}`}
                    onClick={() => setCompletionForm((current) => ({ ...current, recipient_type: 'delivery_company', recipient_name: '' }))}
                  >
                    {t('tasks.recipientDeliveryCompany', 'Delivery Company')}
                  </button>
                </div>

                {completionForm.recipient_type === 'client' ? (
                  <div>
                    <label className="form-label">{t('tasks.recipientName', 'Collector Name')}</label>
                    <input
                      className="input"
                      value={completionForm.recipient_name}
                      onChange={(event) => setCompletionForm((current) => ({ ...current, recipient_name: event.target.value }))}
                    />
                  </div>
                ) : (
                  <div>
                    <label className="form-label">{t('tasks.deliveryCompany', 'Delivery Company')}</label>
                    <select
                      className="input"
                      value={completionForm.delivery_company_id}
                      onChange={(event) => setCompletionForm((current) => ({ ...current, delivery_company_id: event.target.value }))}
                    >
                      <option value="">{t('tasks.selectDeliveryCompany', 'Select a delivery company')}</option>
                      {deliveryCompanies.map((company) => (
                        <option key={company.id} value={company.id}>{company.name}</option>
                      ))}
                    </select>
                  </div>
                )}
              </div>
            </div>
            <div className="modal-footer">
              <button className="btn btn-ghost" onClick={() => setShowCompleteModal(false)}>{t('common.cancel')}</button>
              <button className="btn btn-success" onClick={handleComplete} disabled={actionLoading}>{t('tasks.confirmComplete')}</button>
            </div>
          </div>
        </div>
      )}

      {/* Cancel Task Modal */}
      {showCancelModal && (
        <div className="modal-overlay" onClick={() => setShowCancelModal(false)}>
          <div className="modal" onClick={e => e.stopPropagation()}>
            <div className="modal-header">
              <h3>{t('tasks.cancelTaskConfirm')}</h3>
              <button className="modal-close" onClick={() => setShowCancelModal(false)}>✕</button>
            </div>
            <div className="modal-body">
              {task.advance_confirmed && (
                <div style={{
                  padding: '10px 14px', marginBottom: 14,
                  background: 'rgba(239,68,68,0.08)',
                  border: '1px solid rgba(239,68,68,0.25)',
                  borderRadius: 8, fontSize: 13, color: 'var(--red)',
                }}>
                  ⚠ {t('tasks.cancelRefundNotice', { amount: task.advance_amount?.toLocaleString() })}
                </div>
              )}
              <label className="form-label">{t('tasks.cancelReason')} *</label>
              <textarea
                className="input"
                rows={4}
                placeholder={t('tasks.cancelReasonPlaceholder')}
                value={cancelReason}
                onChange={e => setCancelReason(e.target.value)}
                style={{ resize: 'vertical' }}
              />
            </div>
            <div className="modal-footer">
              <button className="btn btn-ghost" onClick={() => setShowCancelModal(false)}>{t('common.cancel')}</button>
              <button
                className="btn"
                style={{ background: 'var(--red)', color: '#fff', border: 'none' }}
                onClick={handleCancel}
                disabled={actionLoading}
              >
                {t('tasks.confirmCancel')}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Return Feedback Modal */}
      {showFeedbackModal && (
        <div className="modal-overlay" onClick={() => setShowFeedbackModal(false)}>
          <div className="modal" onClick={e => e.stopPropagation()}>
            <div className="modal-header">
              <h3>{t('tasks.returnTask')}</h3>
              <button className="modal-close" onClick={() => setShowFeedbackModal(false)}>✕</button>
            </div>
            <div className="modal-body">
              <label className="form-label">{t('tasks.feedbackMessage')}</label>
              <textarea
                className="input"
                rows={5}
                placeholder={t('tasks.feedbackPlaceholder')}
                value={feedbackText}
                onChange={e => setFeedbackText(e.target.value)}
                style={{ resize: 'vertical' }}
              />
            </div>
            <div className="modal-footer">
              <button className="btn btn-ghost" onClick={() => setShowFeedbackModal(false)}>{t('common.cancel')}</button>
              <button
                className="btn"
                style={{ background: 'var(--red)', color: '#fff', border: 'none' }}
                onClick={handleReturn}
                disabled={actionLoading}
              >
                {t('tasks.sendReturn')}
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  );
}

function InfoRow({ label, value }) {
  return (
    <div>
      <div style={{ fontSize: 11, color: 'var(--text-3)', fontWeight: 600, marginBottom: 2 }}>{label}</div>
      <div style={{ fontSize: 13, color: 'var(--text-1)' }}>{value}</div>
    </div>
  );
}
