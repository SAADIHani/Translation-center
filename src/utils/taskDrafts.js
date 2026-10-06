const NEW_TASK_DRAFT_KEY = 'tc_new_task_draft_v1';
const EDIT_TASK_DRAFT_PREFIX = 'tc_task_edit_draft_v1:';

function canUseStorage() {
  return typeof window !== 'undefined' && Boolean(window.localStorage);
}

function readJson(key) {
  if (!canUseStorage()) return null;
  try {
    const parsed = JSON.parse(window.localStorage.getItem(key) || 'null');
    return parsed && typeof parsed === 'object' ? parsed : null;
  } catch {
    return null;
  }
}

function writeJson(key, value) {
  if (!canUseStorage()) return;
  try {
    window.localStorage.setItem(key, JSON.stringify(value));
  } catch {}
}

function removeJson(key) {
  if (!canUseStorage()) return;
  try {
    window.localStorage.removeItem(key);
  } catch {}
}

function normalizeDraftDocumentEntries(entries = []) {
  if (!Array.isArray(entries) || entries.length === 0) return null;
  return entries.map((entry) => ({
    category_key: String(entry?.category_key || ''),
    document_type_id: entry?.document_type_id ? String(entry.document_type_id) : '',
    quantity: entry?.quantity || 1,
    files: [],
  }));
}

function stripDocumentEntryFiles(entries = []) {
  return (Array.isArray(entries) ? entries : []).map((entry) => ({
    category_key: String(entry?.category_key || ''),
    document_type_id: entry?.document_type_id ? String(entry.document_type_id) : '',
    quantity: entry?.quantity || 1,
  }));
}

function hasUsefulDocumentEntryDraft(entries = []) {
  return (Array.isArray(entries) ? entries : []).some((entry) => (
    entry?.category_key || entry?.document_type_id || Number(entry?.quantity || 1) !== 1
  ));
}

function hasUsefulFormDraft(form = {}) {
  const stringKeys = [
    'client_id',
    'client_name',
    'client_phone',
    'client_email',
    'brought_by',
    'deadline',
    'notes',
    'total_price',
    'completion_recipient_name',
    'completion_delivery_company_id',
  ];

  return stringKeys.some((key) => String(form?.[key] || '').trim())
    || form?.completion_recipient_type === 'delivery_company'
    || form?.completion_recipient_type === 'email'
    || (Array.isArray(form?.translation_pairs) && form.translation_pairs.some((pair) => (
      pair?.source_language || pair?.target_language
    )));
}

function buildDraftPayload({ form, documentEntries }) {
  return {
    form,
    documentEntries: stripDocumentEntryFiles(documentEntries),
    updatedAt: new Date().toISOString(),
  };
}

export function restoreDraftDocumentEntries(entries) {
  return normalizeDraftDocumentEntries(entries);
}

export function readNewTaskDraft() {
  return readJson(NEW_TASK_DRAFT_KEY);
}

export function writeNewTaskDraft({ form, documentEntries }) {
  if (!hasUsefulFormDraft(form) && !hasUsefulDocumentEntryDraft(documentEntries)) {
    removeJson(NEW_TASK_DRAFT_KEY);
    return;
  }
  writeJson(NEW_TASK_DRAFT_KEY, buildDraftPayload({ form, documentEntries }));
}

export function clearNewTaskDraft() {
  removeJson(NEW_TASK_DRAFT_KEY);
}

export function readTaskEditDraft(taskId) {
  return readJson(EDIT_TASK_DRAFT_PREFIX + taskId);
}

export function writeTaskEditDraft(taskId, form) {
  if (!taskId) return;
  if (!hasUsefulFormDraft(form)) {
    removeJson(EDIT_TASK_DRAFT_PREFIX + taskId);
    return;
  }
  writeJson(EDIT_TASK_DRAFT_PREFIX + taskId, {
    form,
    updatedAt: new Date().toISOString(),
  });
}

export function clearTaskEditDraft(taskId) {
  if (!taskId) return;
  removeJson(EDIT_TASK_DRAFT_PREFIX + taskId);
}