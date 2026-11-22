import { confirmAction } from '../utils/confirmAction';
import { printTaskFile } from '../utils/printTaskFile';
import React, { useEffect, useMemo, useRef, useState, useCallback } from 'react';
import { useParams, useNavigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { api } from '../api';
import { refreshTranslationWorkspace, submitTaskForReview } from '../utils/translationWorkspace';
import { useAuth } from '../context/AuthContext';
import { useSocket } from '../context/SocketContext';
import { canAccessFinance } from '../utils/permissions';
import DocumentEntriesField from '../components/DocumentEntriesField';
import PasswordInput from '../components/PasswordInput';
import SavedClientPicker from '../components/SavedClientPicker';
import ClientNameInput from '../components/ClientNameInput';
import StatusBadge from '../components/StatusBadge';
import {
  SUPPORTED_LANGUAGES,
  createEmptyTranslationPair,
  summarizeTranslationPairs,
} from '../utils/translationPairs';
import {
  buildDocumentTypeGroups,
  createEmptyDocumentEntry,
  getExpandedDocumentUploadEntries,
  hasPartialDocumentEntry,
} from '../utils/documentTypes';
import {
  getOversizedOriginalFile,
  removeUploadedOriginalFiles,
  uploadOriginalBatches,
} from '../utils/originalUploads';
import {
  formatDeadlineForDateInput,
  formatDeadlineForDisplay,
  formatDeadlineForStorage,
  getTodayDateInputValue,
} from '../utils/deadlines';
import { capitalizeFirst } from '../utils/textFormat';
import { clearTaskEditDraft, readTaskEditDraft, writeTaskEditDraft } from '../utils/taskDrafts';

import { isValidPhoneNumber } from '../utils/phone';

function isValidEmail(value) {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(value || '').trim());
}

function TrashIcon() {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false">
      <path
        d="M4 7h16"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.8"
        strokeLinecap="round"
      />
      <path
        d="M9 7V5.8c0-.7.5-1.3 1.2-1.3h3.6c.7 0 1.2.6 1.2 1.3V7"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.8"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <path
        d="M7.5 7 8.2 18c.1.9.8 1.5 1.7 1.5h4.2c.9 0 1.6-.6 1.7-1.5L16.5 7"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.8"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <path
        d="M10 10.5v5.5M14 10.5v5.5"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.8"
        strokeLinecap="round"
      />
    </svg>
  );
}

function parsePaymentAmount(value) {
  const normalized = String(value)
    .replace(/[٠-٩]/g, (digit) => String(digit.charCodeAt(0) - 0x0660))
    .replace(/[۰-۹]/g, (digit) => String(digit.charCodeAt(0) - 0x06f0))
    .replace(/[\s\u066c]/g, '')
    .replace(/[،,٫]/g, '.');
  if (!/^\d+(?:\.\d+)?$/.test(normalized)) return NaN;
  return Number(normalized);
}

function ValidationNoteCard({ task, canEdit, busy, onSave }) {
  const { t, i18n } = useTranslation();
  const [draft, setDraft] = useState(null);
  const savedNote = task.validation_note || '';
  const value = draft ?? savedNote;
  const titleId = `validation-note-title-${task.id}`;
  const helpId = `validation-note-help-${task.id}`;
  const editedAt = task.validation_note_updated_at
    ? new Date(task.validation_note_updated_at).toLocaleString(i18n.resolvedLanguage)
    : '';

  async function saveNote(note) {
    if (!canEdit || busy || note === savedNote) return;
    if (await onSave(note)) setDraft(null);
  }

  return (
    <section className="card" aria-labelledby={titleId}>
      <div className="card-title" id={titleId}>{t('tasks.validationNote')}</div>
      {canEdit ? (
        <form onSubmit={(event) => { event.preventDefault(); saveNote(value.trim()); }}>
          <p id={helpId} style={{ color: 'var(--text-2)', fontSize: 13, marginBottom: 10 }}>
            {t('tasks.validationNoteHelp')}
          </p>
          <textarea
            className="input"
            aria-labelledby={titleId}
            aria-describedby={helpId}
            rows={3}
            maxLength={2000}
            value={value}
            placeholder={t('tasks.validationNotePlaceholder')}
            onChange={(event) => setDraft(event.target.value)}
            style={{ resize: 'vertical' }}
            dir="auto"
            disabled={busy}
          />
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, marginTop: 10 }}>
            <button className="btn btn-primary btn-sm" type="submit" disabled={busy || value.trim() === savedNote}>
              {t('tasks.validationNoteSave')}
            </button>
            {savedNote && (
              <button className="btn btn-ghost btn-sm" type="button" onClick={() => saveNote('')} disabled={busy}>
                {t('tasks.validationNoteClear')}
              </button>
            )}
          </div>
        </form>
      ) : (
        <p dir="auto" style={{ color: savedNote ? 'var(--text-1)' : 'var(--text-3)', fontSize: 13, whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>
          {savedNote || t('tasks.validationNoteEmpty')}
        </p>
      )}
      {savedNote && (task.validation_note_by_name || editedAt) && (
        <p style={{ color: 'var(--text-3)', fontSize: 12, marginTop: 8 }}>
          {[task.validation_note_by_name, editedAt].filter(Boolean).join(' · ')}
        </p>
      )}
    </section>
  );
}

export default function TaskDetailPage() {
  const { id } = useParams();
  const { t } = useTranslation();
  const { user } = useAuth();
  const { addToast, subscribe } = useSocket();
  const navigate = useNavigate();
  const currency = t('common.currency');

  const [task, setTask] = useState(null);
  const [loading, setLoading] = useState(true);
  const [clients, setClients] = useState([]);
  const [translators, setTranslators] = useState([]);
  const [selectedTranslator, setSelectedTranslator] = useState('');
  const [confirmAmount, setConfirmAmount] = useState('');
  const [paymentNote, setPaymentNote] = useState('');
  const [extraPaymentAmount, setExtraPaymentAmount] = useState('');
  const [extraPaymentNote, setExtraPaymentNote] = useState('');
  const [editingPaymentId, setEditingPaymentId] = useState(null);
  const [paymentEditAmount, setPaymentEditAmount] = useState('');
  const [paymentEditNote, setPaymentEditNote] = useState('');
  const [paymentPendingDeletionId, setPaymentPendingDeletionId] = useState(null);
  const [editingOriginalFile, setEditingOriginalFile] = useState(null);
  const [originalFileEditForm, setOriginalFileEditForm] = useState({ category_key: '', document_type_id: '' });
  const [originalFileEditError, setOriginalFileEditError] = useState('');
  const [showEditModal, setShowEditModal] = useState(false);
  const [editClientMode, setEditClientMode] = useState('new');
  const [editForm, setEditForm] = useState({
    client_id: '',
    client_name: '',
    client_phone: '',
    client_phone2: '',
    client_email: '',
    brought_by: '',
    deadline: '',
    notes: '',
    total_price: '',
    translation_pairs: [createEmptyTranslationPair()],
  });
  const [editErrors, setEditErrors] = useState({});
  const [feedbackText, setFeedbackText] = useState('');
  const [showFeedbackModal, setShowFeedbackModal] = useState(false);
  const [showCancelModal, setShowCancelModal] = useState(false);
  const [showCompleteModal, setShowCompleteModal] = useState(false);
  const [showPaymentModal, setShowPaymentModal] = useState(false);
  const [showAssignModal, setShowAssignModal] = useState(false);
  const [showDeleteModal, setShowDeleteModal] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [cancelReason, setCancelReason] = useState('');
  const [deletePassword, setDeletePassword] = useState('');
  const [actionLoading, setActionLoading] = useState(false);
  const [printingFileId, setPrintingFileId] = useState(null);
  const printBusy = useRef(false);

  async function handlePrintFile(fileId) {
    if (printBusy.current) return;
    printBusy.current = true;
    setPrintingFileId(fileId);
    try {
      const result = await printTaskFile(id, fileId);
      if (result.mode === 'viewer') addToast(t('editor.printViewerHelp', {
        shortcut: window.electronAPI.platform === 'darwin' ? '⌘+P' : 'Ctrl+P',
      }), 'info');
    } catch (error) { addToast(error.message, 'error'); }
    finally { printBusy.current = false; setPrintingFileId(null); }
  }
  const [deliveryCompanies, setDeliveryCompanies] = useState([]);
  const [completionForm, setCompletionForm] = useState({
    recipient_type: 'client',
    recipient_name: '',
    delivery_company_id: '',
  });
  const [documentCatalog, setDocumentCatalog] = useState({ categories: [], items: [] });
  const [originalDocumentEntries, setOriginalDocumentEntries] = useState([createEmptyDocumentEntry()]);
  const [originalUploadProgress, setOriginalUploadProgress] = useState(null);
  const [originalUploadError, setOriginalUploadError] = useState(null);
  const uploadingOriginals = useRef(false);
  const minDeadlineDate = getTodayDateInputValue();
  const documentTypesByCategory = useMemo(
    () => buildDocumentTypeGroups(documentCatalog),
    [documentCatalog],
  );
  const sortedClients = useMemo(
    () => [...clients].sort((left, right) => (
      String(left.full_name || '').localeCompare(String(right.full_name || ''), undefined, { sensitivity: 'base' })
    )),
    [clients],
  );
  const selectedEditClient = useMemo(
    () => sortedClients.find((entry) => String(entry.id) === String(editForm.client_id)) || null,
    [sortedClients, editForm.client_id],
  );

  useEffect(() => {
    if (!showEditModal) return;
    writeTaskEditDraft(id, editForm);
  }, [showEditModal, id, editForm]);

  const fetchTask = useCallback(async ({ stayOnError = false } = {}) => {
    try {
      const data = await api.getTask(id);
      setTask(data);
      return data;
    } catch (error) {
      if (!stayOnError || error.status === 404 || error.status === 403) navigate('/tasks');
      return null;
    } finally {
      setLoading(false);
    }
  }, [id, navigate]);

  useEffect(() => {
    fetchTask();
    api.getClients().then(setClients).catch(() => {});
    // Load active workers who can take translation tasks
    api.getUsers().then(users => {
      setTranslators(users.filter(u => ['translator', 'senior', 'admin'].includes(u.role) && u.is_active));
    }).catch(() => {});
    api.getDeliveryCompanies().then(setDeliveryCompanies).catch(() => {});
    api.getDocumentTypes().then(setDocumentCatalog).catch(() => {});
  }, [fetchTask]);

  // Refresh on socket events for this specific task
  useEffect(() => {
    const events = ['task_assigned', 'task_updated', 'task_submitted', 'task_claimed', 'task_validated', 'task_returned', 'task_deleted', 'overdue_alert'];
    const unsubs = events.map((eventName) => subscribe(eventName, (data) => {
      if (eventName === 'task_updated' && uploadingOriginals.current) return;
      if (String(data.taskId) === String(id)) fetchTask({ stayOnError: true });
    }));
    return () => unsubs.forEach(fn => fn());
  }, [id, fetchTask, subscribe]);

  useEffect(() => {
    if (!task) return;
    setCompletionForm({
      recipient_type: task.completion_recipient_type || 'client',
      recipient_name: task.completion_recipient_name || task.client_name || '',
      delivery_company_id: task.completion_delivery_company_id ? String(task.completion_delivery_company_id) : '',
    });
  }, [task]);

  useEffect(() => {
    setSelectedTranslator(task?.assigned_to ? String(task.assigned_to) : '');
  }, [task?.assigned_to]);

  const isExistingEditClientMode = editClientMode === 'existing' && sortedClients.length > 0;
  const editClientFieldsLocked = isExistingEditClientMode && !editForm.client_id;

  async function doAction(fn, successMsg) {
    setActionLoading(true);
    try {
      await fn();
      addToast(successMsg, 'success');
      await fetchTask();
      return true;
    } catch (err) {
      addToast(err.message, 'error');
      return false;
    } finally {
      setActionLoading(false);
    }
  }

  async function handleConfirmPayment() {
    const amount = confirmAmount.trim() ? parsePaymentAmount(confirmAmount) : Number(task.advance_amount);
    if (!Number.isFinite(amount) || amount <= 0) {
      addToast(t('tasks.validPaymentRequired'), 'error');
      return;
    }
    const ok = await doAction(() => api.confirmPayment(id, amount, capitalizeFirst(paymentNote.trim())), t('tasks.paymentConfirmed'));
    if (ok) {
      setShowPaymentModal(false);
      setConfirmAmount('');
      setPaymentNote('');
    }
  }

  async function handleAddPayment() {
    const amount = parsePaymentAmount(extraPaymentAmount);
    if (!Number.isFinite(amount) || amount <= 0) { addToast(t('tasks.validPaymentRequired'), 'error'); return; }
    const ok = await doAction(() => api.addTaskPayment(id, amount, capitalizeFirst(extraPaymentNote.trim())), t('tasks.additionalPaymentAdded'));
    if (ok) {
      setShowPaymentModal(false);
      setExtraPaymentAmount('');
      setExtraPaymentNote('');
    }
  }

  function resetPaymentEditor() {
    setEditingPaymentId(null);
    setPaymentEditAmount('');
    setPaymentEditNote('');
  }

  function closePaymentModal() {
    setShowPaymentModal(false);
    setConfirmAmount('');
    setPaymentNote('');
    setExtraPaymentAmount('');
    setExtraPaymentNote('');
    setPaymentPendingDeletionId(null);
    resetPaymentEditor();
  }

  function openPaymentEditor(payment) {
    setPaymentPendingDeletionId(null);
    setEditingPaymentId(payment.id);
    setPaymentEditAmount(String(payment.amount ?? ''));
    setPaymentEditNote(payment.note || '');
  }

  async function handleUpdatePayment(payment) {
    const amount = parsePaymentAmount(paymentEditAmount);
    if (!Number.isFinite(amount) || amount <= 0) {
      addToast(t('tasks.validPaymentRequired'), 'error');
      return;
    }

    const ok = await doAction(
      () => api.updateTaskPayment(id, payment.id, { amount, note: capitalizeFirst(paymentEditNote.trim()) }),
      t('tasks.paymentUpdated', 'Payment updated'),
    );
    if (ok) {
      resetPaymentEditor();
    }
  }

  async function handleDeletePayment(payment) {
    const ok = await doAction(
      () => api.deleteTaskPayment(id, payment.id),
      t('tasks.paymentDeleted', 'Payment deleted'),
    );
    if (ok) {
      setPaymentPendingDeletionId(null);
      if (editingPaymentId === payment.id) resetPaymentEditor();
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

  function handlePause() {
    doAction(() => api.pauseTask(id), t('tasks.taskPaused', 'Translation paused'));
  }

  function handleResume() {
    doAction(() => api.resumeTask(id), t('tasks.taskResumed', 'Translation resumed'));
  }

  function handleRework() {
    doAction(() => api.reworkTask(id), t('tasks.taskStarted'));
  }

  function handleSubmit() {
    doAction(() => submitTaskForReview(id), t('tasks.taskSubmitted'));
  }

  function handleClaim() {
    doAction(() => api.claimTask(id), t('tasks.taskClaimed'));
  }

  function handleApprove() {
    doAction(() => api.approveTask(id), t('tasks.taskApproved'));
  }

  function handleSaveValidationNote(note) {
    return doAction(
      () => api.updateValidationNote(id, note),
      t(note ? 'tasks.validationNoteSaved' : 'tasks.validationNoteCleared'),
    );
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
    const ok = await doAction(() => api.completeTask(id, {
      ...completionForm,
      recipient_name: capitalizeFirst(completionForm.recipient_name.trim()),
    }), t('tasks.taskCompletedFinal'));
    if (ok) setShowCompleteModal(false);
  }

  async function handleReturn() {
    if (!feedbackText.trim()) { addToast(t('tasks.feedbackRequired'), 'error'); return; }
    const ok = await doAction(() => api.returnTask(id, capitalizeFirst(feedbackText.trim())), t('tasks.taskReturned'));
    if (ok) {
      setShowFeedbackModal(false);
      setFeedbackText('');
    }
  }

  async function handleCancel() {
    if (!cancelReason.trim()) { addToast(t('tasks.cancelReasonRequired'), 'error'); return; }
    const ok = await doAction(() => api.cancelTask(id, capitalizeFirst(cancelReason.trim())), t('tasks.taskCancelled'));
    if (ok) {
      setShowCancelModal(false);
      setCancelReason('');
    }
  }

  async function handleDeleteTask() {
    if (!deletePassword.trim()) {
      addToast(t('tasks.deleteTaskPasswordRequired', 'Enter the admin password to delete this task.'), 'error');
      return;
    }

    setActionLoading(true);
    try {
      await api.deleteTask(id, deletePassword);
      setShowDeleteModal(false);
      setDeletePassword('');
      addToast(t('tasks.taskDeleted', 'Task deleted permanently'), 'success');
      navigate('/tasks');
    } catch (error) {
      addToast(error.message, 'error');
    } finally {
      setActionLoading(false);
    }
  }

  function openEditModal() {
    const currentTaskForm = {
      client_name: task.client_name || '',
      client_id: task.client_id || '',
      client_phone: task.client_phone || task.client_directory_phone || '',
      client_phone2: task.client_phone2 || task.client_directory_phone2 || '',
      document_count: task.document_count ?? '',
      delivery_fee: task.delivery_fee || '',
      client_email: task.client_email || task.client_directory_email || '',
      brought_by: task.brought_by || '',
      deadline: formatDeadlineForDateInput(task.deadline),
      notes: task.notes || '',
      total_price: Number(task.total_price || 0) - Number(task.delivery_fee || 0),
      translation_pairs: task.translation_pairs?.length ? task.translation_pairs : [createEmptyTranslationPair()],
    };
    const draftForm = readTaskEditDraft(id)?.form;
    const nextForm = draftForm && typeof draftForm === 'object'
      ? {
          ...currentTaskForm,
          ...draftForm,
          translation_pairs: Array.isArray(draftForm.translation_pairs) && draftForm.translation_pairs.length > 0
            ? draftForm.translation_pairs
            : currentTaskForm.translation_pairs,
        }
      : currentTaskForm;

    setEditClientMode(nextForm.client_id && sortedClients.length > 0 ? 'existing' : 'new');
    setEditForm(nextForm);
    setEditErrors({});
    setShowEditModal(true);
    if (draftForm) addToast(t('tasks.draftRestored', 'Unsaved task draft restored'), 'info');
  }

  function setEditField(key, value) {
    setEditForm(f => ({ ...f, [key]: value }));
    setEditErrors((current) => ({ ...current, [key]: undefined }));
  }

  function handleEditClientModeChange(nextMode) {
    if (nextMode === 'existing' && sortedClients.length === 0) return;

    setEditClientMode(nextMode);
    setEditForm((current) => ({
      ...current,
      client_id: '',
      client_name: '',
      client_phone: '',
      client_phone2: '',
      client_email: '',
    }));
    setEditErrors((current) => ({
      ...current,
      client_id: undefined,
      client_name: undefined,
      client_phone: undefined,
      client_email: undefined,
    }));
  }

  function handleEditClientSelect(clientId) {
    const client = clients.find((entry) => String(entry.id) === String(clientId));
    setEditClientMode('existing');
    setEditForm((current) => ({
      ...current,
      client_id: clientId,
      client_name: client?.full_name || '',
      client_phone: client?.phone || '',
      client_phone2: client?.phone2 || '',
      client_email: client?.email || '',
    }));
    setEditErrors((current) => ({
      ...current,
      client_id: undefined,
      client_name: undefined,
      client_phone: undefined,
      client_email: undefined,
    }));
  }

  function setEditPair(index, key, value) {
    setEditForm((current) => ({
      ...current,
      translation_pairs: current.translation_pairs.map((pair, pairIndex) => (
        pairIndex === index ? { ...pair, [key]: value } : pair
      )),
    }));
    setEditErrors((current) => ({ ...current, translation_pairs: undefined }));
  }

  function addEditPair() {
    setEditForm((current) => ({
      ...current,
      translation_pairs: [...current.translation_pairs, createEmptyTranslationPair()],
    }));
    setEditErrors((current) => ({ ...current, translation_pairs: undefined }));
  }

  function removeEditPair(index) {
    setEditForm((current) => ({
      ...current,
      translation_pairs: current.translation_pairs.length === 1
        ? [createEmptyTranslationPair()]
        : current.translation_pairs.filter((_, pairIndex) => pairIndex !== index),
    }));
    setEditErrors((current) => ({ ...current, translation_pairs: undefined }));
  }

  async function handleSaveEdit() {
    const nextErrors = {};
    if (isExistingEditClientMode && !editForm.client_id) nextErrors.client_id = t('validation.required');
    if (!editForm.client_name.trim()) nextErrors.client_name = t('validation.required');
    if (editForm.client_phone?.trim() && !isValidPhoneNumber(editForm.client_phone)) {
      nextErrors.client_phone = t('clients.phoneInvalid', 'Use a valid Algerian phone number');
    }
    if (editForm.client_phone2?.trim() && !isValidPhoneNumber(editForm.client_phone2)) nextErrors.client_phone2 = t('clients.phoneInvalid');
    if (!Number.isSafeInteger(Number(editForm.document_count)) || Number(editForm.document_count) < 1) nextErrors.document_count = t('tasks.documentCountInvalid');
    if (!Number.isFinite(Number(editForm.delivery_fee)) || Number(editForm.delivery_fee) < 0) nextErrors.delivery_fee = t('tasks.deliveryFeeInvalid');
    if (editForm.client_email?.trim() && !isValidEmail(editForm.client_email)) {
      nextErrors.client_email = t('clients.emailInvalid', 'Use a valid email address');
    }
    if (!editForm.brought_by?.trim()) nextErrors.brought_by = t('validation.required');
    if (!editForm.total_price || parseFloat(editForm.total_price) <= 0) nextErrors.total_price = t('tasks.totalPriceRequired');

    const hasInvalidPair = editForm.translation_pairs?.some((pair) => (
      !pair.source_language || !pair.target_language || pair.source_language === pair.target_language
    ));
    if (hasInvalidPair) {
      nextErrors.translation_pairs = t('tasks.translationPairsInvalid', 'Every translation pair must use two different supported languages');
    }

    if (Object.keys(nextErrors).length > 0) {
      setEditErrors(nextErrors);
      return;
    }

    const ok = await doAction(() => api.updateTask(id, {
      ...editForm,
      client_name: capitalizeFirst(editForm.client_name.trim()),
      brought_by: capitalizeFirst(editForm.brought_by.trim()),
      notes: editForm.notes.trim(),
      deadline: editForm.deadline ? formatDeadlineForStorage(editForm.deadline) : '',
    }), t('tasks.taskUpdated'));
    if (ok) {
      clearTaskEditDraft(id);
      setShowEditModal(false);
    }
  }

  if (loading) return <div className="empty-state"><p>{t('common.loading')}</p></div>;
  if (!task) return null;

  const deadlineUrgency = task.deadline_urgency;
  const isAdmin      = user.role === 'admin';
  const isTranslator = user.role === 'translator';
  const isSenior     = user.role === 'senior';
  const isReviewController = isSenior || isAdmin;
  const isAdminOrReception = canAccessFinance(user.role);
  const canEditValidationNote = isAdmin || (isSenior && Number(task.validated_by) === Number(user.id));
  const canManageTaskFiles = isAdminOrReception || isSenior;
  const isAssignedWorker = (isTranslator || isSenior || isAdmin) && Number(task.assigned_to) === Number(user.id);
  const canAdminTakeOverWork = isAdmin;
  const canAdminSubmitDirectly = isAdmin && ['assigned', 'in_progress', 'returned'].includes(task.status);
  const isFullyPaid = (task.remaining_amount || 0) <= 0;

  // History entries visible per role
  const TRANSLATOR_HISTORY_STATUSES = new Set([
    'assigned', 'in_progress', 'paused', 'in_review', 'validating', 'validated', 'completed', 'returned', 'cancelled',
  ]);
  const SENIOR_HISTORY_STATUSES = new Set([
    'assigned', 'in_progress', 'paused', 'in_review', 'validating', 'validated', 'completed', 'returned', 'cancelled',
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
  const originalFileDocumentOptions = documentTypesByCategory.get(originalFileEditForm.category_key) || [];
  const canOpenEditor = isAdminOrReception || isSenior || isAssignedWorker;
  const canManagePayments = isAdminOrReception
    && !['completed', 'cancelled'].includes(task.status)
    && (task.status === 'received' || Boolean(task.advance_confirmed));
  const canAssignWorker = (isAdminOrReception || isSenior)
    && ['advance_paid', 'assigned', 'in_progress', 'paused', 'returned'].includes(task.status);
  const canCancelTask = isAdminOrReception && !['completed', 'cancelled'].includes(task.status);
  const quickFacts = [
    { label: t('tasks.assignedTo'), value: capitalizeFirst(task.assigned_to_name || t('tasks.unassigned')) },
    ...(isAdminOrReception ? [{ label: t('tasks.remaining'), value: `${(task.remaining_amount || 0).toLocaleString()} ${currency}` }] : []),
    { label: t('tasks.filesCount'), value: String(task.files?.length || 0) },
    { label: t('tasks.updated'), value: new Date(task.updated_at).toLocaleDateString() },
  ];

  function updateOriginalDocumentEntry(index, patch) {
    setOriginalUploadError(null);
    setOriginalDocumentEntries((current) => current.map((entry, entryIndex) => (
      entryIndex === index ? { ...entry, ...patch } : entry
    )));
  }

  function addOriginalDocumentEntry() {
    setOriginalUploadError(null);
    setOriginalDocumentEntries((current) => [...current, createEmptyDocumentEntry()]);
  }

  function removeOriginalDocumentEntry(index) {
    setOriginalUploadError(null);
    setOriginalDocumentEntries((current) => (
      current.length === 1
        ? [createEmptyDocumentEntry()]
        : current.filter((_, entryIndex) => entryIndex !== index)
    ));
  }

  function openOriginalFileEditor(fileEntry) {
    const catalogEntry = documentCatalog.items.find((item) => String(item.id) === String(fileEntry.document_type_id));
    const categoryKey = catalogEntry?.category_key || fileEntry.document_type_category_key || '';
    setEditingOriginalFile(fileEntry);
    setOriginalFileEditForm({
      category_key: categoryKey,
      document_type_id: fileEntry.document_type_id ? String(fileEntry.document_type_id) : '',
    });
    setOriginalFileEditError('');
  }

  function closeOriginalFileEditor() {
    setEditingOriginalFile(null);
    setOriginalFileEditForm({ category_key: '', document_type_id: '' });
    setOriginalFileEditError('');
  }

  async function handleUpdateOriginalFile() {
    if (!editingOriginalFile) return;
    if (!originalFileEditForm.document_type_id) {
      setOriginalFileEditError(t('tasks.documentFileTypeRequired', 'Choose a document type and name'));
      return;
    }

    const ok = await doAction(
      () => api.updateTaskFile(id, editingOriginalFile.id, { document_type_id: Number(originalFileEditForm.document_type_id) }),
      t('tasks.documentFileUpdated', 'Document file updated'),
    );
    if (ok) closeOriginalFileEditor();
  }

  async function handleDeleteOriginalFile(fileEntry) {
    if (!await confirmAction(t('tasks.deleteFileConfirm', { name: fileEntry.file_name, defaultValue: 'Delete ' + fileEntry.file_name + '?' }))) {
      return;
    }

    const ok = await doAction(
      () => api.deleteTaskFile(id, fileEntry.id),
      t('tasks.documentFileDeleted', 'Document file deleted'),
    );
    if (ok && editingOriginalFile?.id === fileEntry.id) closeOriginalFileEditor();
  }

  async function handleUploadOriginals() {
    if (actionLoading || uploadingOriginals.current) return;
    setOriginalUploadError(null);
    const expandedEntries = getExpandedDocumentUploadEntries(originalDocumentEntries);
    if (expandedEntries.length === 0) {
      addToast(t('tasks.documentEntriesRequired', 'Add at least one document'), 'error');
      return;
    }
    if (originalDocumentEntries.some((entry) => hasPartialDocumentEntry(entry))) {
      addToast(t('tasks.documentEntriesIncomplete', 'Rows with files need a type, document name, and quantity'), 'error');
      return;
    }

    const oversizedFile = getOversizedOriginalFile(expandedEntries);
    if (oversizedFile) {
      setOriginalUploadError({
        message: t('tasks.originalFileTooLarge', {
          name: oversizedFile.name,
          defaultValue: '{{name}} is over the 25 MB limit per file.',
        }),
      });
      return;
    }

    uploadingOriginals.current = true;
    setActionLoading(true);
    setOriginalUploadProgress({ uploaded: 0, total: expandedEntries.length });
    try {
      await uploadOriginalBatches(id, expandedEntries, { onProgress: setOriginalUploadProgress });
      addToast(t('tasks.originalsUploaded', 'Original documents uploaded'), 'success');
      setOriginalDocumentEntries([createEmptyDocumentEntry()]);
    } catch (error) {
      const uploadedCount = error.uploadedCount || 0;
      if (uploadedCount > 0) {
        setOriginalDocumentEntries(removeUploadedOriginalFiles(originalDocumentEntries, uploadedCount));
      }
      setOriginalUploadError({
        message: t('tasks.originalUploadInterrupted', {
          remaining: expandedEntries.length - uploadedCount,
          defaultValue: 'Upload interrupted. {{remaining}} files still need to be uploaded. Try again to continue.',
        }),
        detail: error.message,
      });
    } finally {
      uploadingOriginals.current = false;
      void fetchTask({ stayOnError: true });
      setOriginalUploadProgress(null);
      setActionLoading(false);
    }
  }

  async function handleRefresh() {
    setRefreshing(true);
    try {
      await refreshTranslationWorkspace(id);
      const refreshedTask = await fetchTask();
      if (refreshedTask) {
        addToast(t('tasks.refreshReady', 'Task data refreshed'), 'success');
      }
    } catch (error) {
      addToast(error.message || t('common.loadError'), 'error');
    } finally {
      setRefreshing(false);
    }
  }

  return (
    <>
      <div className="topbar">
        <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
          <button className="btn btn-ghost btn-sm" onClick={() => navigate('/tasks')}>
            ← {t('common.back')}
          </button>
          <span className="topbar-title">
            {t('tasks.task')} #{String(task.id).padStart(4, '0')} — {capitalizeFirst(task.client_name)}
          </span>
          {deadlineUrgency && (
            <span style={{
              background: deadlineUrgency === 'overdue' ? 'var(--red-soft)' : 'var(--yellow-soft)',
              color: deadlineUrgency === 'overdue' ? 'var(--red)' : 'var(--yellow)',
              borderRadius: 6, padding: '2px 8px', fontSize: 11, fontWeight: 700,
            }}>
              ⚠ {deadlineUrgency === 'overdue' ? t('tasks.overdue', 'Overdue') : t('tasks.pickupSoon', 'Pickup soon')}
            </span>
          )}
        </div>
        <div className="topbar-actions">
          <button
            className="btn btn-ghost btn-sm"
            onClick={handleRefresh}
            disabled={refreshing}
          >
            ↻ {refreshing ? t('common.loading') : t('common.refresh')}
          </button>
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
                <InfoRow label={t('tasks.creationDate')} value={formatDeadlineForDisplay(task.created_at)} />
                <InfoRow label={t('tasks.broughtBy', 'Person Who Brought the Documents')} value={task.brought_by || '—'} />
                {isAdminOrReception && <InfoRow label={t('tasks.createdBy')} value={task.created_by_name || '—'} />}
                <InfoRow label={t('tasks.documentCount')} value={task.document_count ?? t('tasks.countUnknown')} />
                <InfoRow label={t('clients.phone2')} value={task.client_phone2 || task.client_directory_phone2 || '—'} />
                {isAdminOrReception && <InfoRow label={t('tasks.translationFee')} value={`${(Number(task.total_price || 0) - Number(task.delivery_fee || 0)).toLocaleString()} ${currency}`} />}
                {isAdminOrReception && <InfoRow label={t('tasks.deliveryFee')} value={`${Number(task.delivery_fee || 0).toLocaleString()} ${currency}`} />}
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
                        : task.completion_recipient_type === 'email'
                          ? t('tasks.recipientEmail', 'Email')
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

            {task.status === 'validating' && (isReviewController || user.role === 'reception') && (
              <ValidationNoteCard
                key={task.id}
                task={task}
                canEdit={canEditValidationNote}
                busy={actionLoading}
                onSave={handleSaveValidationNote}
              />
            )}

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
                        <span style={{ fontSize: 13, color: 'var(--text-1)', fontWeight: 600 }}>{capitalizeFirst(file.file_name)}</span>
                        <span style={{
                          marginLeft: 8, fontSize: 10, padding: '2px 6px', borderRadius: 4,
                          background: file.file_type === 'original' ? 'var(--accent-dim)' : 'rgba(16,185,129,0.15)',
                          color: file.file_type === 'original' ? 'var(--accent)' : 'var(--green)'
                        }}>
                          {file.file_type === 'original' ? t('tasks.original') : t('tasks.translated')}
                        </span>
                        {file.file_type === 'original' && file.document_type_category_label ? (
                          <span className="editor-doc-tag" style={{ marginLeft: 8 }}>
                            {capitalizeFirst(file.document_type_category_label)}
                          </span>
                        ) : null}
                        {file.file_type === 'original' && file.document_type_name ? (
                          <span className="editor-doc-tag" style={{ marginLeft: 8 }}>
                            {capitalizeFirst(file.document_type_name)}
                          </span>
                        ) : null}
                      </div>
                      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'flex-end', gap: 8, flexWrap: 'wrap' }}>
                        {user.role === 'reception' && (
                          <button className="btn btn-primary btn-sm" type="button"
                            disabled={printingFileId !== null || !window.electronAPI?.printDocument}
                            title={!window.electronAPI?.printDocument ? t('editor.printDesktopOnly') : undefined}
                            onClick={() => handlePrintFile(file.id)}>
                            {printingFileId === file.id ? t('common.loading') : t('editor.print', 'Print')}
                          </button>
                        )}
                        <span style={{ fontSize: 11, color: 'var(--text-3)' }}>
                          {new Date(file.uploaded_at).toLocaleDateString()}
                        </span>
                        {canManageTaskFiles && file.file_type === 'original' ? (
                          <>
                            <button className="btn btn-ghost btn-sm" type="button" onClick={() => openOriginalFileEditor(file)} disabled={actionLoading}>
                              {t('common.edit')}
                            </button>
                            <button className="btn btn-ghost btn-sm" type="button" style={{ color: 'var(--red)' }} onClick={() => handleDeleteOriginalFile(file)} disabled={actionLoading}>
                              {t('common.delete')}
                            </button>
                          </>
                        ) : null}
                      </div>
                    </div>
                  ))}
                </div>
              ) : (
                <p style={{ color: 'var(--text-3)', fontSize: 13 }}>{t('tasks.noFiles')}</p>
              )}

              {canManageTaskFiles && (
                <div style={{ marginTop: 16 }}>
                  <DocumentEntriesField
                    title={t('common.upload', 'Upload')}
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
                      type="button"
                      onClick={handleUploadOriginals}
                      disabled={actionLoading}
                    >
                      {originalUploadError?.detail
                        ? t('tasks.retryOriginalUpload', 'Retry upload')
                        : t('common.upload', 'Upload')}
                    </button>
                  </div>
                  {originalUploadProgress && (
                    <div className="form-hint" role="status">
                      {t('tasks.originalUploadProgress', {
                        ...originalUploadProgress,
                        defaultValue: 'Uploaded {{uploaded}} of {{total}} files',
                      })}
                    </div>
                  )}
                  {originalUploadError && (
                    <div className="form-error" role="alert">
                      {originalUploadError.message}
                      {originalUploadError.detail && <div>{originalUploadError.detail}</div>}
                    </div>
                  )}
                </div>
              )}
            </div>

            {/* Feedback */}
            {isAdminOrReception && task.payments && task.payments.length > 0 && (
              <div className="card">
                <div className="card-header">
                  <div>
                    <div className="card-title">{t('tasks.paymentInfoTitle', 'Payment information')}</div>
                    <div className="card-subtitle">{t('tasks.paymentsSubtitle', 'Track every amount received for this task in one place.')}</div>
                  </div>
                  {canManagePayments && (
                    <button className="btn btn-ghost btn-sm" type="button" onClick={() => setShowPaymentModal(true)} disabled={actionLoading}>
                      {t('tasks.managePayments', 'Manage Payments')}
                    </button>
                  )}
                </div>
                <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                  {task.payments.map(payment => (
                    <div key={payment.id} style={{ display: 'flex', justifyContent: 'space-between', gap: 12, padding: '10px 12px', background: 'var(--bg-3)', borderRadius: 8 }}>
                      <div>
                        <div style={{ fontSize: 13, fontWeight: 600, color: 'var(--text-1)' }}>{payment.payment_type === 'advance' ? t('tasks.initialPayment', 'Initial Payment') : t('tasks.additionalPayment')}</div>
                        <div style={{ fontSize: 11, color: 'var(--text-3)' }}>{capitalizeFirst(payment.note) || '—'}</div>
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
                        <span style={{ fontSize: 12, fontWeight: 600, color: 'var(--red)' }}>{capitalizeFirst(fb.from_name)}</span>
                        <span style={{ fontSize: 11, color: 'var(--text-3)' }}>{new Date(fb.created_at).toLocaleString()}</span>
                      </div>
                      <div style={{ fontSize: 13, color: 'var(--text-1)' }}>{capitalizeFirst(fb.message)}</div>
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
                        <div style={{ fontSize: 13, color: 'var(--text-1)', fontWeight: 500 }}>{capitalizeFirst(h.note)}</div>
                        <div style={{ fontSize: 11, color: 'var(--text-3)', marginTop: 2 }}>
                          {isAdminOrReception && h.changed_by_name && <span>{capitalizeFirst(h.changed_by_name)} · </span>}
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

              {task.undo_action && (
                <div className="data-panel" style={{ marginBottom: 12 }}>
                  <div className="form-hint">{t('tasks.undoHint')}</div>
                  <button className="btn btn-ghost" disabled={actionLoading}
                    onClick={() => doAction(() => api.undoTaskAction(id, task.undo_action.id), t('tasks.actionUndone'))}>
                    ↶ {t('tasks.undoAction')}: {t(`tasks.undoActions.${task.undo_action.action.split('/')[0]}`, task.undo_action.action)}
                  </button>
                </div>
              )}
              <div className="task-workflow-stack">
                {canOpenEditor && (
                  <button
                    className="btn btn-primary btn-submit-review"
                    onClick={() => navigate(`/tasks/${id}/editor`)}
                    disabled={actionLoading}
                  >
                    {user.role === 'reception' ? t('editor.printTranslation', 'Print translation') : t('tasks.openEditor')}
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
                  <div className="task-workflow-inline-actions">
                    <button className="btn btn-primary btn-submit-review" onClick={handleSubmit} disabled={actionLoading}>
                      {t('tasks.submitForReview')}
                    </button>
                    <button className="btn btn-ghost" onClick={handlePause} disabled={actionLoading}>
                      {t('tasks.pauseTask', 'Pause translation')}
                    </button>
                  </div>
                )}

                {(isAssignedWorker || canAdminTakeOverWork) && task.status === 'paused' && (
                  <button className="btn btn-primary" onClick={handleResume} disabled={actionLoading}>
                    {t('tasks.resumeTask', 'Resume translation')}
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

              {(canCancelTask || isAdmin) && (
                <div className="task-workflow-danger">
                  {canCancelTask ? (
                    <button
                      className="btn task-workflow-cancel-btn"
                      onClick={() => setShowCancelModal(true)}
                      disabled={actionLoading}
                    >
                      {t('tasks.cancelTask')}
                    </button>
                  ) : null}
                  {isAdmin ? (
                    <button
                      className="btn task-delete-trigger"
                      onClick={() => setShowDeleteModal(true)}
                      disabled={actionLoading}
                    >
                      <span className="task-delete-trigger-icon" aria-hidden="true">
                        <TrashIcon />
                      </span>
                      <span className="task-delete-trigger-copy">
                        <strong>{t('tasks.deleteTask', 'Delete Task')}</strong>
                        <small>{t('tasks.confirmDeleteTask', 'Delete permanently')}</small>
                      </span>
                    </button>
                  ) : null}
                </div>
              )}
            </div>
          </div>
        </div>
      </div>

      {/* Edit Original File Modal */}
      {editingOriginalFile && (
        <div className="modal-overlay" onClick={closeOriginalFileEditor}>
          <div className="modal" onClick={e => e.stopPropagation()} style={{ maxWidth: 560 }}>
            <div className="modal-header">
              <h3>{t('tasks.editDocumentFile', 'Edit document file')}</h3>
              <button className="modal-close" onClick={closeOriginalFileEditor}>✕</button>
            </div>
            <div className="modal-body" style={{ display: 'grid', gap: 14 }}>
              <div className="data-panel">
                <div className="hero-meta-label">{t('tasks.files')}</div>
                <div className="hero-meta-value" style={{ fontSize: 15 }}>{capitalizeFirst(editingOriginalFile.file_name)}</div>
              </div>
              <div className="form-group" style={{ marginBottom: 0 }}>
                <label className="form-label">{t('tasks.documentTypeLabel', 'Document type')}</label>
                <select
                  className="input"
                  value={originalFileEditForm.category_key}
                  onChange={(event) => {
                    setOriginalFileEditForm({ category_key: event.target.value, document_type_id: '' });
                    setOriginalFileEditError('');
                  }}
                >
                  <option value="">{t('tasks.chooseType', 'Choose a type')}</option>
                  {documentCatalog.categories.map((category) => (
                    <option key={category.key} value={category.key}>{capitalizeFirst(category.label)}</option>
                  ))}
                </select>
              </div>
              <div className="form-group" style={{ marginBottom: 0 }}>
                <label className="form-label">{t('tasks.documentNameLabel', 'Document name')}</label>
                <select
                  className="input"
                  value={originalFileEditForm.document_type_id}
                  onChange={(event) => {
                    setOriginalFileEditForm((current) => ({ ...current, document_type_id: event.target.value }));
                    setOriginalFileEditError('');
                  }}
                  disabled={!originalFileEditForm.category_key}
                >
                  <option value="">{originalFileEditForm.category_key ? t('tasks.chooseDocument', 'Choose a document') : t('tasks.chooseTypeFirst', 'Choose a type first')}</option>
                  {originalFileDocumentOptions.map((item) => (
                    <option key={item.id} value={item.id}>{capitalizeFirst(item.name)}</option>
                  ))}
                </select>
                {originalFileEditError && <div className="form-error">{originalFileEditError}</div>}
              </div>
            </div>
            <div className="modal-footer">
              <button className="btn btn-ghost" onClick={closeOriginalFileEditor}>{t('common.cancel')}</button>
              <button className="btn btn-primary" onClick={handleUpdateOriginalFile} disabled={actionLoading}>
                {t('tasks.saveDocumentFile', 'Save document file')}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Payment Modal */}
      {showPaymentModal && isAdminOrReception && (
        <div className="modal-overlay" onClick={closePaymentModal}>
          <div className="modal" onClick={e => e.stopPropagation()} style={{ maxWidth: 560 }}>
            <div className="modal-header">
              <h3>{t('tasks.paymentInfoTitle', 'Payment information')}</h3>
              <button className="modal-close" onClick={closePaymentModal}>✕</button>
            </div>
            <div className="modal-body" style={{ display: 'grid', gap: 18 }}>
              <div className="task-modal-summary">
                <div className="task-modal-summary-item">
                  <span>{t('tasks.paidTotal')}</span>
                  <strong style={{ color: 'var(--green)' }}>{(task.credited_paid || task.payments_total || 0).toLocaleString()} {currency}</strong>
                </div>
                {isAdminOrReception && (
                  <div className="task-modal-summary-item">
                    <span>{t('tasks.remaining')}</span>
                    <strong style={{ color: (task.remaining_amount || 0) > 0 ? 'var(--yellow)' : 'var(--green)' }}>
                      {(task.remaining_amount || 0).toLocaleString()} {currency}
                    </strong>
                  </div>
                )}
              </div>

              {task.payments && task.payments.length > 0 && (
                <div className="task-modal-panel">
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12 }}>
                    <label className="form-label" style={{ margin: 0 }}>{t('tasks.recordedPayments', 'Recorded Payments')}</label>
                    {editingPaymentId ? (
                      <button className="btn btn-ghost btn-sm" type="button" onClick={resetPaymentEditor}>
                        {t('common.cancel')}
                      </button>
                    ) : null}
                  </div>
                  <div className="task-payment-list">
                    {task.payments.map((payment) => {
                      const isEditingPayment = editingPaymentId === payment.id;
                      return (
                        <div key={payment.id} className="task-payment-item">
                          {isEditingPayment ? (
                            <div className="task-payment-editor">
                              <div className="task-payment-item-head">
                                <strong>{payment.payment_type === 'advance' ? t('tasks.initialPayment', 'Initial Payment') : t('tasks.additionalPayment')}</strong>
                                <span>{new Date(payment.confirmed_at).toLocaleString()}</span>
                              </div>
                              <div style={{ display: 'grid', gap: 10 }}>
                                <input
                                  className="input"
                                  type="text"
                                  inputMode="decimal"
                                  aria-label={t('tasks.paymentAmount', 'Payment amount')}
                                  autoFocus
                                  value={paymentEditAmount}
                                  onChange={(event) => setPaymentEditAmount(event.target.value)}
                                  placeholder={t('tasks.paymentAmount', 'Payment amount')}
                                />
                                <input
                                  className="input input-capitalize-first"
                                  value={paymentEditNote}
                                  onChange={(event) => setPaymentEditNote(event.target.value)}
                                  placeholder={t('tasks.paymentNotePlaceholder')}
                                />
                                <div className="task-payment-actions">
                                  <button className="btn btn-primary btn-sm" type="button" onClick={() => handleUpdatePayment(payment)} disabled={actionLoading}>
                                    {t('common.save')}
                                  </button>
                                  <button className="btn btn-ghost btn-sm" type="button" onClick={resetPaymentEditor}>
                                    {t('common.cancel')}
                                  </button>
                                </div>
                              </div>
                            </div>
                          ) : (
                            <>
                              <div className="task-payment-copy">
                                <div className="task-payment-item-head">
                                  <strong>{payment.payment_type === 'advance' ? t('tasks.initialPayment', 'Initial Payment') : t('tasks.additionalPayment')}</strong>
                                  <span>{new Date(payment.confirmed_at).toLocaleString()}</span>
                                </div>
                                <p>{capitalizeFirst(payment.note) || '—'}</p>
                                {payment.confirmed_by_name ? (
                                  <small>{capitalizeFirst(payment.confirmed_by_name)}</small>
                                ) : null}
                              </div>
                              <div className="task-payment-side">
                                <strong>{(payment.amount || 0).toLocaleString()} {currency}</strong>
                                <div className="task-payment-actions">
                                  <button className="btn btn-ghost btn-sm" type="button" onClick={() => openPaymentEditor(payment)} disabled={actionLoading}>
                                    {t('common.edit')}
                                  </button>
                                  <button className="btn btn-ghost btn-sm" type="button" style={{ color: 'var(--red)' }} onClick={() => setPaymentPendingDeletionId(payment.id)} disabled={actionLoading}>
                                    {t('common.delete')}
                                  </button>
                                </div>
                              </div>
                            </>
                          )}
                          {paymentPendingDeletionId === payment.id && (
                            <div className="task-payment-editor" role="group" aria-label={t('common.confirm')}>
                              <p>{t('tasks.deletePaymentConfirm', { amount: `${(payment.amount || 0).toLocaleString()} ${currency}` })}</p>
                              <div className="task-payment-actions">
                                <button className="btn btn-danger btn-sm" type="button" onClick={() => handleDeletePayment(payment)} disabled={actionLoading}>
                                  {t('common.confirm')}
                                </button>
                                <button className="btn btn-ghost btn-sm" type="button" onClick={() => setPaymentPendingDeletionId(null)} disabled={actionLoading}>
                                  {t('common.cancel')}
                                </button>
                              </div>
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}

              {task.status === 'received' && (
                <div className="task-modal-panel">
                  <label className="form-label">{t('tasks.initialPayment', 'Initial Payment')}</label>
                  <input
                    className="input"
                    type="text"
                    inputMode="decimal"
                    aria-label={t('tasks.totalPaid')}
                    placeholder={t('tasks.totalPaid')}
                    value={confirmAmount}
                    onChange={e => setConfirmAmount(e.target.value)}
                  />
                  <input
                    className="input input-capitalize-first"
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
                    type="text"
                    inputMode="decimal"
                    aria-label={t('tasks.additionalPayment')}
                    placeholder={t('tasks.additionalPayment')}
                    value={extraPaymentAmount}
                    onChange={e => setExtraPaymentAmount(e.target.value)}
                    disabled={isFullyPaid}
                  />
                  <input
                    className="input input-capitalize-first"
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
              <button className="btn btn-ghost" onClick={closePaymentModal}>{t('common.cancel')}</button>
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
                {isAdminOrReception && (
                  <div className="task-modal-summary-item">
                    <span>{t('tasks.remaining')}</span>
                    <strong style={{ color: (task.remaining_amount || 0) > 0 ? 'var(--yellow)' : 'var(--green)' }}>
                      {(task.remaining_amount || 0).toLocaleString()} {currency}
                    </strong>
                  </div>
                )}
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
                      {tr.name}{['admin', 'senior'].includes(tr.role) ? ` (${t(`roles.${tr.role}`)})` : ''}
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
      {showEditModal && isAdminOrReception && (
        <div className="modal-overlay" onClick={() => setShowEditModal(false)}>
          <div className="modal" onClick={e => e.stopPropagation()} style={{ maxWidth: 860 }}>
            <div className="modal-header">
              <h3>{t('tasks.editTask')}</h3>
              <button className="modal-close" onClick={() => setShowEditModal(false)}>✕</button>
            </div>
            <div className="modal-body" style={{ display: 'grid', gap: 14 }}>
              <div className="client-mode-card">
                <div className="client-mode-card-head">
                  <div className="client-mode-copy">
                    <div className="task-static-label">{t('tasks.client', 'Client')}</div>
                    <div className="client-mode-title-row">
                      <div className="client-mode-title">{t('clients.modeTitle', 'Choose client')}</div>
                    </div>
                  </div>
                </div>

                <div className="client-mode-switch" role="tablist" aria-label={t('tasks.client', 'Client')}>
                  <button
                    type="button"
                    className={`client-mode-option${isExistingEditClientMode ? ' active' : ''}`}
                    onClick={() => handleEditClientModeChange('existing')}
                    disabled={sortedClients.length === 0}
                  >
                    <span className="client-mode-option-title">{t('clients.pickExisting', 'Saved Client')}</span>
                  </button>
                  <button
                    type="button"
                    className={`client-mode-option${!isExistingEditClientMode ? ' active' : ''}`}
                    onClick={() => handleEditClientModeChange('new')}
                  >
                    <span className="client-mode-option-title">{t('clients.addNew', 'New Client')}</span>
                  </button>
                </div>
              </div>

              {isExistingEditClientMode && (
                <div className="client-intake-banner">
                  <div className="form-group" style={{ marginBottom: 0 }}>
                    <label className="form-label">{t('clients.selectExisting', 'Choose a saved client')}</label>
                    <SavedClientPicker
                      clients={sortedClients}
                      value={editForm.client_id}
                      onSelect={handleEditClientSelect}
                      error={editErrors.client_id}
                    />
                    {editErrors.client_id && <div className="form-error">{editErrors.client_id}</div>}
                  </div>

                  {selectedEditClient ? (
                    <div className="client-directory-preview">
                      <div>
                        <div className="client-directory-preview-kicker">{t('clients.selectionReady', 'Active profile')}</div>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                          <div className="client-directory-preview-name">{selectedEditClient.full_name}</div>
                          {selectedEditClient.is_blacklisted ? (
                            <span className="badge badge-returned">{t('clients.blacklistedShort', 'Blocked')}</span>
                          ) : null}
                        </div>
                      </div>

                      <div className="client-directory-preview-meta">
                        {selectedEditClient.phone && <span className="client-directory-pill">☎ {selectedEditClient.phone}</span>}
                        {selectedEditClient.email && <span className="client-directory-pill">✉ {selectedEditClient.email}</span>}
                      </div>
                    </div>
                  ) : (
                    <div className="client-directory-empty">
                      <strong>{t('clients.noExistingYet', 'Choose a client')}</strong>
                    </div>
                  )}
                </div>
              )}

              <div className="client-fields-grid">
                <div className="form-group">
                  <label className="form-label">{t('tasks.clientName')} *</label>
                  <ClientNameInput
                    clients={sortedClients}
                    suggestionsEnabled={!isExistingEditClientMode}
                    onSelect={handleEditClientSelect}
                    aria-label={t('tasks.clientName')}
                    className={`input input-capitalize-first${editErrors.client_name ? ' input-error' : ''}`}
                    disabled={editClientFieldsLocked}
                    value={editForm.client_name}
                    onChange={(event) => setEditField('client_name', event.target.value)}
                    placeholder={editClientFieldsLocked ? t('clients.noExistingYet', 'Choose a client') : t('tasks.clientNamePlaceholder', 'Enter the client name')}
                  />
                  {editErrors.client_name && <div className="form-error">{editErrors.client_name}</div>}
                </div>
                <div className="form-group">
                  <label className="form-label">{t('clients.phone', 'Phone Number')} {t('common.optional', '(optional)')}</label>
                  <input
                    className={`input${editErrors.client_phone ? ' input-error' : ''}`}
                    disabled={editClientFieldsLocked}
                    value={editForm.client_phone}
                    onChange={(event) => setEditField('client_phone', event.target.value)}
                    placeholder={editClientFieldsLocked ? t('clients.noExistingYet', 'Choose a client') : t('clients.phonePlaceholder', 'Enter the client phone number')}
                  />
                  {editErrors.client_phone && <div className="form-error">{editErrors.client_phone}</div>}
                </div>
                <div className="form-group">
                  <label className="form-label">{t('clients.phone2')} {t('common.optional')}</label>
                  <input className="input" type="tel" disabled={editClientFieldsLocked} value={editForm.client_phone2 || ''}
                    onChange={e => setEditField('client_phone2', e.target.value)} />
                  {editErrors.client_phone2 && <div className="form-error">{editErrors.client_phone2}</div>}
                </div>
                <div className="form-group">
                  <label className="form-label">{t('clients.email', 'Email')} {t('common.optional', '(optional)')}</label>
                  <input
                    className={`input${editErrors.client_email ? ' input-error' : ''}`}
                    disabled={editClientFieldsLocked}
                    type="email"
                    value={editForm.client_email}
                    onChange={(event) => setEditField('client_email', event.target.value)}
                    placeholder={editClientFieldsLocked ? t('clients.noExistingYet', 'Choose a client') : t('clients.emailPlaceholder', 'Enter the client email address')}
                  />
                  {editErrors.client_email && <div className="form-error">{editErrors.client_email}</div>}
                </div>
              </div>

              <div className="task-form-two-up">
                <div className="form-group">
                  <label className="form-label">{t('tasks.broughtBy', 'Person Who Brought the Documents')} *</label>
                  <input
                    className={`input input-capitalize-first${editErrors.brought_by ? ' input-error' : ''}`}
                    value={editForm.brought_by}
                    onChange={(event) => setEditField('brought_by', event.target.value)}
                    placeholder={t('tasks.broughtByPlaceholder', 'Name of the person who dropped off the documents')}
                  />
                  {editErrors.brought_by && <div className="form-error">{editErrors.brought_by}</div>}
                </div>
                <div className="form-group">
                  <label className="form-label">{t('tasks.deadline')} {t('common.optional', '(optional)')}</label>
                  <div className={`datetime-field${editErrors.deadline ? ' datetime-field-error' : ''}`}>
                    <span className="datetime-field-icon" aria-hidden="true">🗓</span>
                    <input
                      className={`input datetime-input${editErrors.deadline ? ' input-error' : ''}`}
                      type="date"
                      min={minDeadlineDate}
                      value={editForm.deadline}
                      onChange={(event) => setEditField('deadline', event.target.value)}
                    />
                  </div>
                  {editErrors.deadline && <div className="form-error">{editErrors.deadline}</div>}
                </div>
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
                {editErrors.translation_pairs && <div className="form-error">{editErrors.translation_pairs}</div>}
              </div>
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12 }}>
                <div className="form-group" style={{ marginBottom: 0 }}>
                  <label className="form-label">{t('tasks.translationFee')} ({currency}) *</label>
                  <input
                    className={`input${editErrors.total_price ? ' input-error' : ''}`}
                    type="number"
                    min="0"
                    value={editForm.total_price}
                    onChange={(event) => setEditField('total_price', event.target.value)}
                  />
                  {editErrors.total_price && <div className="form-error">{editErrors.total_price}</div>}
                </div>
                <div className="data-panel" style={{ alignSelf: 'end' }}>
                  <div className="hero-meta-label">{t('tasks.totalPrice')}</div>
                  <div className="hero-meta-value" style={{ fontSize: 16 }}>
                    {((parseFloat(editForm.total_price) || 0) + Number(editForm.delivery_fee || 0)).toLocaleString()} {currency}
                  </div>
                </div>
              </div>
              <div className="task-form-two-up">
                <div className="form-group">
                  <label className="form-label">{t('tasks.documentCount')}</label>
                  <input className="input" type="number" min="1" step="1" value={editForm.document_count ?? ''}
                    onChange={e => setEditField('document_count', e.target.value)} />
                  <div className="form-hint">{t('tasks.documentCountHint')}</div>
                  {editErrors.document_count && <div className="form-error">{editErrors.document_count}</div>}
                </div>
                <div className="form-group">
                  <label className="form-label">{t('tasks.deliveryFee')} ({currency})</label>
                  <input className="input" type="number" min="0" value={editForm.delivery_fee || ''}
                    onChange={e => setEditField('delivery_fee', e.target.value)} />
                  {editErrors.delivery_fee && <div className="form-error">{editErrors.delivery_fee}</div>}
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
      {showCompleteModal && isAdminOrReception && (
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
                  <button
                    type="button"
                    className={`btn ${completionForm.recipient_type === 'email' ? 'btn-primary' : 'btn-ghost'}`}
                    onClick={() => setCompletionForm((current) => ({ ...current, recipient_type: 'email', recipient_name: '', delivery_company_id: '' }))}
                  >
                    {t('tasks.recipientEmail', 'Email')}
                  </button>
                </div>

                {completionForm.recipient_type === 'client' ? (
                  <div>
                    <label className="form-label">{t('tasks.recipientName', 'Collector Name')}</label>
                    <input
                      className="input input-capitalize-first"
                      value={completionForm.recipient_name}
                      onChange={(event) => setCompletionForm((current) => ({ ...current, recipient_name: event.target.value }))}
                    />
                  </div>
                ) : completionForm.recipient_type === 'delivery_company' ? (
                  <div>
                    <label className="form-label">{t('tasks.deliveryCompany', 'Delivery Company')}</label>
                    <select
                      className="input"
                      value={completionForm.delivery_company_id}
                      onChange={(event) => setCompletionForm((current) => ({ ...current, delivery_company_id: event.target.value }))}
                    >
                      <option value="">{t('tasks.selectDeliveryCompany', 'Select a delivery company')}</option>
                      {deliveryCompanies.map((company) => (
                        <option key={company.id} value={company.id}>{capitalizeFirst(company.name)}</option>
                      ))}
                    </select>
                  </div>
                ) : (
                  <div className="form-hint">{t('tasks.recipientEmailHint', 'The translated documents were sent by email, so no collector name is required.')}</div>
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
                className="input input-capitalize-first"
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

      {showDeleteModal && (
        <div className="modal-overlay" onClick={() => { if (!actionLoading) { setShowDeleteModal(false); setDeletePassword(''); } }}>
          <div className="modal task-delete-modal" onClick={e => e.stopPropagation()} style={{ maxWidth: 520 }}>
            <div className="modal-header">
              <div>
                <div className="modal-title">{t('tasks.deleteTask', 'Delete Task')}</div>
              </div>
              <button
                className="modal-close"
                type="button"
                onClick={() => { if (!actionLoading) { setShowDeleteModal(false); setDeletePassword(''); } }}
              >
                ✕
              </button>
            </div>
            <div className="modal-body task-delete-modal-body">
              <div className="task-delete-modal-alert">
                <div className="task-delete-modal-badge" aria-hidden="true">
                  <TrashIcon />
                </div>
                <div className="task-delete-modal-copy">
                  <span className="task-delete-modal-kicker">
                    {t('tasks.confirmDeleteTask', 'Delete permanently')}
                  </span>
                  <p>
                    {t('tasks.deleteTaskWarning', 'This permanently removes the task, its files, payments, refunds, and history from the system.')}
                  </p>
                </div>
              </div>
              <div className="data-panel task-delete-task-panel">
                <div className="hero-meta-label">{t('tasks.task')}</div>
                <div className="hero-meta-value" style={{ fontSize: 16 }}>
                  #{String(task.id).padStart(4, '0')} · {capitalizeFirst(task.client_name)}
                </div>
              </div>
              <div className="form-group" style={{ marginBottom: 0 }}>
                <label className="form-label">{t('tasks.adminPassword', 'Admin password')}</label>
                <PasswordInput
                  className="input"
                  autoComplete="current-password"
                  value={deletePassword}
                  onChange={(event) => setDeletePassword(event.target.value)}
                />
              </div>
            </div>
            <div className="modal-footer">
              <button
                className="btn btn-ghost"
                type="button"
                onClick={() => { setShowDeleteModal(false); setDeletePassword(''); }}
                disabled={actionLoading}
              >
                {t('common.cancel')}
              </button>
              <button
                className="btn btn-danger task-delete-confirm-btn"
                type="button"
                onClick={handleDeleteTask}
                disabled={actionLoading || !deletePassword.trim()}
              >
                <TrashIcon />
                {actionLoading ? t('common.loading') : t('tasks.confirmDeleteTask', 'Delete permanently')}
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
                className="input input-capitalize-first"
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
  const displayValue = typeof value === 'string' ? capitalizeFirst(value) : value;
  return (
    <div>
      <div style={{ fontSize: 11, color: 'var(--text-3)', fontWeight: 600, marginBottom: 2 }}>{label}</div>
      <div style={{ fontSize: 13, color: 'var(--text-1)' }}>{displayValue}</div>
    </div>
  );
}
