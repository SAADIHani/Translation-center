import React, { useEffect, useState, useCallback } from 'react';
import { useParams, useNavigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { api } from '../api';
import { useAuth } from '../context/AuthContext';
import { useSocket } from '../context/SocketContext';
import StatusBadge from '../components/StatusBadge';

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
    client_name: '', source_language: '', target_language: '', deadline: '', notes: '', total_price: '', advance_amount: '',
  });
  const [feedbackText, setFeedbackText] = useState('');
  const [showFeedbackModal, setShowFeedbackModal] = useState(false);
  const [showCancelModal, setShowCancelModal] = useState(false);
  const [showCompleteModal, setShowCompleteModal] = useState(false);
  const [cancelReason, setCancelReason] = useState('');
  const [actionLoading, setActionLoading] = useState(false);

  const fetchTask = useCallback(() => {
    api.getTask(id)
      .then(setTask)
      .catch(() => navigate('/tasks'))
      .finally(() => setLoading(false));
  }, [id, navigate]);

  useEffect(() => {
    fetchTask();
    // Load translators for assignment
    api.getUsers().then(users => {
      setTranslators(users.filter(u => u.role === 'translator' && u.is_active));
    }).catch(() => {});
  }, [fetchTask]);

  // Refresh on socket events for this specific task
  useEffect(() => {
    const handler = (data) => { if (String(data.taskId) === String(id)) fetchTask(); };
    const events = ['task_assigned', 'task_updated', 'task_submitted', 'task_claimed', 'task_validated', 'task_returned'];
    const unsubs = events.map(ev => subscribe(ev, handler));
    return () => unsubs.forEach(fn => fn());
  }, [id, fetchTask, subscribe]);

  async function doAction(fn, successMsg) {
    setActionLoading(true);
    try {
      await fn();
      addToast(successMsg, 'success');
      fetchTask();
    } catch (err) {
      addToast(err.message, 'error');
    } finally {
      setActionLoading(false);
    }
  }

  function handleConfirmPayment() {
    const amount = parseFloat(confirmAmount) || task.advance_amount;
    doAction(() => api.confirmPayment(id, amount, paymentNote), t('tasks.paymentConfirmed'));
  }

  function handleAddPayment() {
    const amount = parseFloat(extraPaymentAmount);
    if (!amount || amount <= 0) { addToast(t('tasks.validPaymentRequired'), 'error'); return; }
    doAction(() => api.addTaskPayment(id, amount, extraPaymentNote), t('tasks.additionalPaymentAdded'));
    setExtraPaymentAmount('');
    setExtraPaymentNote('');
  }

  function handleAssign() {
    if (!selectedTranslator) { addToast(t('tasks.selectTranslator'), 'error'); return; }
    doAction(() => api.assignTask(id, selectedTranslator), t('tasks.taskAssigned'));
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

  function handleComplete() {
    doAction(() => api.completeTask(id), t('tasks.taskCompletedFinal'));
    setShowCompleteModal(false);
  }

  function handleReturn() {
    if (!feedbackText.trim()) { addToast(t('tasks.feedbackRequired'), 'error'); return; }
    doAction(() => api.returnTask(id, feedbackText), t('tasks.taskReturned'));
    setShowFeedbackModal(false);
    setFeedbackText('');
  }

  function handleCancel() {
    if (!cancelReason.trim()) { addToast(t('tasks.cancelReasonRequired'), 'error'); return; }
    doAction(() => api.cancelTask(id, cancelReason), t('tasks.taskCancelled'));
    setShowCancelModal(false);
    setCancelReason('');
  }

  function openEditModal() {
    const deadlineValue = task.deadline ? new Date(new Date(task.deadline).getTime() - new Date(task.deadline).getTimezoneOffset() * 60000).toISOString().slice(0, 16) : '';
    setEditForm({
      client_name: task.client_name || '',
      source_language: task.source_language || '',
      target_language: task.target_language || '',
      deadline: deadlineValue,
      notes: task.notes || '',
      total_price: task.total_price || '',
      advance_amount: task.advance_amount || '',
    });
    setShowEditModal(true);
  }

  function setEditField(key, value) {
    setEditForm(f => ({ ...f, [key]: value }));
  }

  function handleSaveEdit() {
    if (!editForm.client_name.trim() || !editForm.source_language || !editForm.target_language || !editForm.deadline) {
      addToast(t('validation.required'), 'error');
      return;
    }
    if (!editForm.total_price || parseFloat(editForm.total_price) <= 0) {
      addToast(t('tasks.totalPriceRequired'), 'error');
      return;
    }
    doAction(() => api.updateTask(id, editForm), t('tasks.taskUpdated'));
    setShowEditModal(false);
  }

  if (loading) return <div className="empty-state"><p>{t('common.loading')}</p></div>;
  if (!task) return null;

  const isOverdue = new Date(task.deadline) < new Date() && !['completed', 'cancelled'].includes(task.status);
  const isAdmin      = user.role === 'admin';
  const isReception  = user.role === 'reception';
  const isTranslator = user.role === 'translator';
  const isSenior     = user.role === 'senior';
  const isAdminOrReception = isAdmin || isReception;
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

  const originalFile = task.files?.find(f => f.file_type === 'original');
  const translatedFile = task.files?.find(f => f.file_type === 'translated');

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
                <InfoRow label={t('tasks.languages')} value={`${task.source_language} → ${task.target_language}`} />
                <InfoRow label={t('tasks.deadline')} value={new Date(task.deadline).toLocaleString()} />
                {isAdminOrReception && <InfoRow label={t('tasks.createdBy')} value={task.created_by_name || '—'} />}
                {!isTranslator && <InfoRow label={t('tasks.assignedTo')} value={task.assigned_to_name || '—'} />}
                {(isAdminOrReception || isSenior) && <InfoRow label={t('tasks.validatedBy')} value={task.validated_by_name || '—'} />}
                {isAdminOrReception && (
                  <InfoRow label={t('tasks.advance')} value={
                    task.advance_confirmed
                      ? <span style={{ color: 'var(--green)', fontWeight: 600 }}>✓ {task.advance_amount?.toLocaleString()} {currency}</span>
                      : <span style={{ color: 'var(--yellow)' }}>{task.advance_amount?.toLocaleString()} {currency} {t('tasks.pending')}</span>
                  } />
                )}
                {isAdminOrReception && <InfoRow label={t('tasks.totalPrice')} value={`${(task.total_price || 0).toLocaleString()} ${currency}`} />}
                {isAdminOrReception && <InfoRow label={t('tasks.paidTotal')} value={`${(task.credited_paid || task.payments_total || 0).toLocaleString()} ${currency}`} />}
                {isAdminOrReception && <InfoRow label={t('tasks.remaining')} value={<span style={{ color: (task.remaining_amount || 0) > 0 ? 'var(--yellow)' : 'var(--green)', fontWeight: 600 }}>{(task.remaining_amount || 0).toLocaleString()} {currency}</span>} />}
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

              {/* Open Editor button */}
              {/* Admin/Reception: always shown when original file exists (any status) */}
              {/* Translator/Senior: only shown on working statuses */}
              {originalFile && (
                (isAdminOrReception) ||
                ((isTranslator || isSenior) && ['assigned', 'in_progress', 'validating'].includes(task.status))
              ) && (
                <button
                  className="btn btn-primary"
                  style={{ marginTop: 12 }}
                  onClick={() => navigate(`/tasks/${id}/editor`)}
                >
                  {t('tasks.openEditor')}
                </button>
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
                        <div style={{ fontSize: 13, fontWeight: 600, color: 'var(--text-1)' }}>{payment.payment_type === 'advance' ? t('tasks.advancePayment') : t('tasks.additionalPayment')}</div>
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

          {/* RIGHT COLUMN — Actions */}
          <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
            {isAdminOrReception && !['completed', 'cancelled'].includes(task.status) && (
              <div className="card">
                <div className="card-title">{t('nav.payments')}</div>

                {task.status === 'received' && (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                    <label className="form-label">{t('tasks.advanceAmount')}</label>
                  <input
                    className="input"
                    type="number"
                    placeholder={t('tasks.advanceAmount')}
                    value={confirmAmount}
                    onChange={e => setConfirmAmount(e.target.value)}
                  />
                  <input
                    className="input"
                    placeholder={t('tasks.notes')}
                    value={paymentNote}
                    onChange={e => setPaymentNote(e.target.value)}
                  />
                    <div style={{ fontSize: 12, color: 'var(--text-3)' }}>
                      {t('tasks.remaining')}: <span style={{ color: 'var(--yellow)', fontWeight: 700 }}>{(task.remaining_amount || 0).toLocaleString()} {currency}</span>
                    </div>
                    <button className="btn btn-primary" onClick={handleConfirmPayment} disabled={actionLoading}>
                      {t('tasks.confirmPayment')}
                    </button>
                  </div>
                )}

                {Boolean(task.advance_confirmed) && (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 8, marginTop: task.status === 'received' ? 12 : 0, paddingTop: task.status === 'received' ? 12 : 0, borderTop: task.status === 'received' ? '1px solid var(--border)' : 'none' }}>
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
                    <div style={{ fontSize: 12, color: 'var(--text-3)' }}>
                      {t('tasks.paidTotal')}: <span style={{ color: 'var(--green)', fontWeight: 700 }}>{(task.credited_paid || task.payments_total || 0).toLocaleString()} {currency}</span>
                    </div>
                    <div style={{ fontSize: 12, color: 'var(--text-3)' }}>
                      {t('tasks.remaining')}: <span style={{ color: (task.remaining_amount || 0) > 0 ? 'var(--yellow)' : 'var(--green)', fontWeight: 700 }}>{(task.remaining_amount || 0).toLocaleString()} {currency}</span>
                    </div>
                    <button className="btn btn-secondary" onClick={handleAddPayment} disabled={actionLoading || isFullyPaid}>
                      {t('tasks.addPayment')}
                    </button>
                  </div>
                )}
              </div>
            )}

            {isAdminOrReception && task.status === 'advance_paid' && (
              <div className="card">
                <div className="card-title">{t('tasks.assignTranslator')}</div>
                <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                  <label className="form-label">{t('tasks.assignTo')}</label>
                  <select
                    className="input"
                    value={selectedTranslator}
                    onChange={e => setSelectedTranslator(e.target.value)}
                  >
                    <option value="">{t('tasks.selectTranslator')}</option>
                    {translators.map(tr => (
                      <option key={tr.id} value={tr.id}>{tr.name} ({tr.post_name || '-'})</option>
                    ))}
                  </select>
                  <div style={{ fontSize: 12, color: 'var(--text-3)' }}>
                    {t('tasks.remaining')}: <span style={{ color: (task.remaining_amount || 0) > 0 ? 'var(--yellow)' : 'var(--green)', fontWeight: 700 }}>{(task.remaining_amount || 0).toLocaleString()} {currency}</span>
                  </div>
                  <button className="btn btn-primary" onClick={handleAssign} disabled={actionLoading} style={{ justifyContent: 'center' }}>
                    {t('tasks.assign')}
                  </button>
                </div>
              </div>
            )}

            <div className="card">
              <div className="card-title">{t('common.actions')}</div>

              {isAdminOrReception && (
                <button className="btn btn-ghost" onClick={openEditModal} disabled={actionLoading} style={{ marginBottom: 10, width: '100%', justifyContent: 'center' }}>
                  {t('tasks.editTask')}
                </button>
              )}

              {isTranslator && task.status === 'assigned' && task.assigned_to === user.id && (
                <button className="btn btn-primary" onClick={handleStart} disabled={actionLoading}>
                  {t('tasks.startTask')}
                </button>
              )}

              {isTranslator && task.status === 'in_progress' && task.assigned_to === user.id && (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                  <button className="btn btn-ghost" onClick={() => navigate(`/tasks/${id}/editor`)} disabled={actionLoading}>
                    {t('tasks.openEditor')}
                  </button>
                  <button className="btn btn-primary" onClick={handleSubmit} disabled={actionLoading}>
                    {t('tasks.submitForReview')}
                  </button>
                </div>
              )}

              {isTranslator && task.status === 'returned' && task.assigned_to === user.id && (
                <button className="btn btn-primary" onClick={handleRework} disabled={actionLoading}>
                  {t('tasks.rework')}
                </button>
              )}

              {isSenior && task.status === 'in_review' && !task.validated_by && (
                <button className="btn btn-primary" onClick={handleClaim} disabled={actionLoading}>
                  {t('tasks.claimTask')}
                </button>
              )}

              {isSenior && task.status === 'validating' && task.validated_by === user.id && (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                  <button className="btn btn-primary" onClick={() => navigate(`/tasks/${id}/editor`)} disabled={actionLoading}>
                    {t('tasks.openEditor')}
                  </button>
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

              {!isAdminOrReception && !isTranslator && !isSenior && (
                <p style={{ color: 'var(--text-3)', fontSize: 13 }}>{t('tasks.noActions')}</p>
              )}

              {isAdminOrReception && task.status === 'validated' && (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                  <button className="btn btn-success" onClick={() => setShowCompleteModal(true)} disabled={actionLoading} style={{ width: '100%' }}>
                    {t('tasks.completeTask')}
                  </button>
                  <div style={{ fontSize: 12, color: (task.remaining_amount || 0) > 0 ? 'var(--yellow)' : 'var(--green)' }}>
                    {t('tasks.remaining')}: {(task.remaining_amount || 0).toLocaleString()} {currency}
                  </div>
                </div>
              )}

              {task.status === 'completed' && (
                <p style={{ color: 'var(--green)', fontSize: 13, fontWeight: 600 }}>✓ {t('tasks.completed')}</p>
              )}

              {isAdminOrReception && !['completed', 'cancelled'].includes(task.status) && (
                <div style={{ marginTop: 8, borderTop: '1px solid var(--border)', paddingTop: 12 }}>
                  <button
                    className="btn"
                    style={{ background: 'var(--red-soft)', color: 'var(--red)', border: '1px solid rgba(239,68,68,0.3)', width: '100%', justifyContent: 'center' }}
                    onClick={() => setShowCancelModal(true)}
                    disabled={actionLoading}
                  >
                    {t('tasks.cancelTask')}
                  </button>
                </div>
              )}
            </div>

            {/* Quick info card */}
            <div className="card">
              <div className="card-title">{t('tasks.quickInfo')}</div>
              <div style={{ fontSize: 12, color: 'var(--text-2)', lineHeight: 2 }}>
                <div><span style={{ color: 'var(--text-3)' }}>{t('tasks.created')}: </span>{new Date(task.created_at).toLocaleDateString()}</div>
                <div><span style={{ color: 'var(--text-3)' }}>{t('tasks.updated')}: </span>{new Date(task.updated_at).toLocaleDateString()}</div>
                <div><span style={{ color: 'var(--text-3)' }}>{t('tasks.filesCount')}: </span>{task.files?.length || 0}</div>
                <div><span style={{ color: 'var(--text-3)' }}>{t('tasks.historyEvents')}: </span>{visibleHistory.length}</div>
              </div>
            </div>
          </div>
        </div>
      </div>

      {/* Cancel Task Modal */}
      {showEditModal && (
        <div className="modal-overlay" onClick={() => setShowEditModal(false)}>
          <div className="modal" onClick={e => e.stopPropagation()} style={{ maxWidth: 640 }}>
            <div className="modal-header">
              <h3>{t('tasks.editTask')}</h3>
              <button className="modal-close" onClick={() => setShowEditModal(false)}>✕</button>
            </div>
            <div className="modal-body" style={{ display: 'grid', gap: 14 }}>
              <div>
                <label className="form-label">{t('tasks.clientName')} *</label>
                <input className="input" value={editForm.client_name} onChange={e => setEditField('client_name', e.target.value)} />
              </div>
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12 }}>
                <div>
                  <label className="form-label">{t('tasks.sourceLanguage')} *</label>
                  <input className="input" value={editForm.source_language} onChange={e => setEditField('source_language', e.target.value)} />
                </div>
                <div>
                  <label className="form-label">{t('tasks.targetLanguage')} *</label>
                  <input className="input" value={editForm.target_language} onChange={e => setEditField('target_language', e.target.value)} />
                </div>
              </div>
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr', gap: 12 }}>
                <div>
                  <label className="form-label">{t('tasks.deadline')} *</label>
                  <div className="datetime-field">
                    <span className="datetime-field-icon" aria-hidden="true">🗓</span>
                    <input className="input datetime-input" type="datetime-local" value={editForm.deadline} onChange={e => setEditField('deadline', e.target.value)} />
                  </div>
                </div>
                <div>
                  <label className="form-label">{t('tasks.totalPrice')} ({currency}) *</label>
                  <input className="input" type="number" min="0" value={editForm.total_price} onChange={e => setEditField('total_price', e.target.value)} />
                </div>
                <div>
                  <label className="form-label">{t('tasks.advanceAmount')} ({currency})</label>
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
              <div style={{ fontSize: 13, color: 'var(--text-2)' }}>
                {t('tasks.completeTaskAutoPayment', { amount: (task.remaining_amount || 0).toLocaleString() })}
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
