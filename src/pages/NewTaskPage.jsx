import React, { useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { api } from '../api';
import { useSocket } from '../context/SocketContext';
import DocumentEntriesField from '../components/DocumentEntriesField';
import {
  SUPPORTED_LANGUAGES,
  createEmptyTranslationPair,
  summarizeTranslationPairs,
} from '../utils/translationPairs';
import {
  buildDocumentTypeGroups,
  createEmptyDocumentEntry,
  getExpandedDocumentUploadEntries,
  getFilledDocumentEntries,
  hasDocumentEntryFileCountMismatch,
  hasPartialDocumentEntry,
} from '../utils/documentTypes';
import {
  formatDeadlineForStorage,
  getTodayDateInputValue,
} from '../utils/deadlines';
import { capitalizeFirst } from '../utils/textFormat';

function isValidAlgerianPhone(value) {
  return /^(0)(5|6|7)\d{8}$/.test(String(value || '').replace(/\s+/g, ''));
}

function isValidEmail(value) {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(value || '').trim());
}

function normalizeClientLookupValue(value) {
  return String(value || '').trim().toLowerCase();
}

function normalizeClientLookupPhone(value) {
  return String(value || '').replace(/\s+/g, '');
}

function findMatchingClientRecord(clients, { fullName, phone, email }) {
  const normalizedPhone = normalizeClientLookupPhone(phone);
  const normalizedEmail = normalizeClientLookupValue(email);
  const normalizedFullName = normalizeClientLookupValue(fullName);

  if (normalizedPhone) {
    const matchedByPhone = clients.find((client) => normalizeClientLookupPhone(client.phone) === normalizedPhone);
    if (matchedByPhone) return matchedByPhone;
  }

  if (normalizedEmail) {
    const matchedByEmail = clients.find((client) => normalizeClientLookupValue(client.email) === normalizedEmail);
    if (matchedByEmail) return matchedByEmail;
  }

  if (normalizedFullName) {
    const matchedByName = clients.find((client) => normalizeClientLookupValue(client.full_name) === normalizedFullName);
    if (matchedByName) return matchedByName;
  }

  return null;
}

export default function NewTaskPage() {
  const { t } = useTranslation();
  const { addToast } = useSocket();
  const navigate = useNavigate();
  const currency = t('common.currency');
  const todayLabel = useMemo(() => new Date().toLocaleDateString(), []);

  const [clients, setClients] = useState([]);
  const [deliveryCompanies, setDeliveryCompanies] = useState([]);
  const [documentCatalog, setDocumentCatalog] = useState({ categories: [], items: [] });
  const [clientMode, setClientMode] = useState('new');
  const [form, setForm] = useState({
    client_id: '',
    client_name: '',
    client_phone: '',
    client_email: '',
    brought_by: '',
    deadline: '',
    notes: '',
    total_price: '',
    completion_recipient_type: 'client',
    completion_recipient_name: '',
    completion_delivery_company_id: '',
    translation_pairs: [createEmptyTranslationPair()],
  });
  const [documentEntries, setDocumentEntries] = useState([createEmptyDocumentEntry()]);
  const [loading, setLoading] = useState(false);
  const [errors, setErrors] = useState({});

  useEffect(() => {
    api.getClients().then(setClients).catch(() => {});
    api.getDeliveryCompanies().then(setDeliveryCompanies).catch(() => {});
    api.getDocumentTypes().then(setDocumentCatalog).catch(() => {});
  }, []);

  useEffect(() => {
    if (clients.length === 0) {
      setClientMode('new');
      return;
    }

    if (!form.client_id && !form.client_name && !form.client_phone && !form.client_email) {
      setClientMode('existing');
    }
  }, [clients.length]);

  const sortedClients = useMemo(
    () => [...clients].sort((left, right) => (
      String(left.full_name || '').localeCompare(String(right.full_name || ''), undefined, { sensitivity: 'base' })
    )),
    [clients],
  );

  const selectedClient = useMemo(
    () => sortedClients.find((entry) => String(entry.id) === String(form.client_id)) || null,
    [sortedClients, form.client_id],
  );
  const isExistingClientMode = clientMode === 'existing' && sortedClients.length > 0;
  const clientFieldsLocked = isExistingClientMode && !form.client_id;
  const availableClientLabel = sortedClients.length === 1
    ? t('clients.availableCountOne', '1 saved client available')
    : t('clients.availableCountMany', { count: sortedClients.length, defaultValue: '{{count}} saved clients available' });
  const matchedClient = useMemo(() => (
    isExistingClientMode
      ? selectedClient
      : findMatchingClientRecord(sortedClients, {
        fullName: form.client_name,
        phone: form.client_phone,
        email: form.client_email,
      })
  ), [isExistingClientMode, selectedClient, sortedClients, form.client_name, form.client_phone, form.client_email]);
  const blockedClient = matchedClient?.is_blacklisted ? matchedClient : null;
  const documentTypesByCategory = useMemo(
    () => buildDocumentTypeGroups(documentCatalog),
    [documentCatalog],
  );

  function setField(key, value) {
    setForm((current) => ({ ...current, [key]: value }));
    setErrors((current) => ({ ...current, [key]: undefined }));
  }

  function handleClientModeChange(nextMode) {
    if (nextMode === 'existing' && sortedClients.length === 0) return;

    setClientMode(nextMode);
    setForm((current) => ({
      ...current,
      client_id: '',
      client_name: '',
      client_phone: '',
      client_email: '',
    }));
    setErrors((current) => ({
      ...current,
      client_id: undefined,
      client_name: undefined,
      client_phone: undefined,
      client_email: undefined,
    }));
  }

  function updatePair(index, key, value) {
    setForm((current) => ({
      ...current,
      translation_pairs: current.translation_pairs.map((pair, pairIndex) => (
        pairIndex === index ? { ...pair, [key]: value } : pair
      )),
    }));
    setErrors((current) => ({ ...current, translation_pairs: undefined }));
  }

  function addPair() {
    setForm((current) => ({
      ...current,
      translation_pairs: [...current.translation_pairs, createEmptyTranslationPair()],
    }));
  }

  function removePair(index) {
    setForm((current) => ({
      ...current,
      translation_pairs: current.translation_pairs.length === 1
        ? [createEmptyTranslationPair()]
        : current.translation_pairs.filter((_, pairIndex) => pairIndex !== index),
    }));
  }

  function handleClientSelect(clientId) {
    const client = clients.find((entry) => String(entry.id) === String(clientId));
    setForm((current) => ({
      ...current,
      client_id: clientId,
      client_name: client?.full_name || '',
      client_phone: client?.phone || '',
      client_email: client?.email || '',
    }));
    setErrors((current) => ({
      ...current,
      client_id: undefined,
      client_name: undefined,
      client_phone: undefined,
      client_email: undefined,
    }));
  }

  function updateDocumentEntry(index, patch) {
    setDocumentEntries((current) => current.map((entry, entryIndex) => (
      entryIndex === index ? { ...entry, ...patch } : entry
    )));
    setErrors((current) => ({ ...current, document_entries: undefined }));
  }

  function addDocumentEntry() {
    setDocumentEntries((current) => [...current, createEmptyDocumentEntry()]);
  }

  function removeDocumentEntry(index) {
    setDocumentEntries((current) => (
      current.length === 1
        ? [createEmptyDocumentEntry()]
        : current.filter((_, entryIndex) => entryIndex !== index)
    ));
  }

  function validate() {
    const nextErrors = {};
    if (isExistingClientMode && !form.client_id) nextErrors.client_id = t('validation.required');
    if (!form.client_name.trim()) nextErrors.client_name = t('validation.required');
    if (!form.client_phone.trim()) nextErrors.client_phone = t('validation.required');
    else if (!isValidAlgerianPhone(form.client_phone)) nextErrors.client_phone = t('clients.phoneInvalid', 'Use a valid Algerian phone number');
    if (form.client_email.trim() && !isValidEmail(form.client_email)) {
      nextErrors.client_email = t('clients.emailInvalid', 'Use a valid email address');
    }
    if (!form.brought_by.trim()) nextErrors.brought_by = t('validation.required');
    if (!form.deadline) nextErrors.deadline = t('validation.required');
    if (form.total_price === '' || parseFloat(form.total_price) <= 0) nextErrors.total_price = t('tasks.totalPriceRequired');
    if (form.completion_recipient_type === 'delivery_company' && !form.completion_delivery_company_id) {
      nextErrors.completion_delivery_company_id = t('tasks.deliveryCompanyRequired', 'Select a delivery company');
    }

    const invalidPair = form.translation_pairs.some((pair) => (
      !pair.source_language || !pair.target_language || pair.source_language === pair.target_language
    ));
    if (invalidPair) nextErrors.translation_pairs = t('tasks.translationPairsInvalid', 'Every translation pair must use two different supported languages');

    const filledDocumentEntries = getFilledDocumentEntries(documentEntries);
    if (documentEntries.some((entry) => hasPartialDocumentEntry(entry))) {
      nextErrors.document_entries = t('tasks.documentEntriesIncomplete', 'Each document row needs a type, a document name, a quantity, and at least one file');
    } else if (documentEntries.some((entry) => hasDocumentEntryFileCountMismatch(entry))) {
      nextErrors.document_entries = t('tasks.documentEntriesCountMismatch', 'The number of selected files must match the quantity for each document');
    } else if (getExpandedDocumentUploadEntries(documentEntries).length > 20) {
      nextErrors.document_entries = t('tasks.documentEntriesTooManyFiles', 'You can upload up to 20 original documents at once');
    }

    return nextErrors;
  }

  async function handleSubmit(event) {
    event.preventDefault();
    const nextErrors = validate();
    if (Object.keys(nextErrors).length > 0) {
      setErrors(nextErrors);
      return;
    }

    setLoading(true);
    try {
      const payload = new FormData();
      payload.append('client_id', form.client_id);
      payload.append('client_name', capitalizeFirst(form.client_name.trim()));
      payload.append('client_phone', form.client_phone);
      payload.append('client_email', form.client_email);
      payload.append('brought_by', capitalizeFirst(form.brought_by.trim()));
      payload.append('deadline', formatDeadlineForStorage(form.deadline));
      payload.append('notes', form.notes.trim());
      payload.append('total_price', form.total_price);
      payload.append('completion_recipient_type', form.completion_recipient_type);
      payload.append('completion_recipient_name', capitalizeFirst(form.completion_recipient_name.trim()));
      if (form.completion_delivery_company_id) {
        payload.append('completion_delivery_company_id', form.completion_delivery_company_id);
      }
      payload.append('translation_pairs', JSON.stringify(form.translation_pairs));
      const expandedDocumentEntries = getExpandedDocumentUploadEntries(documentEntries);
      if (expandedDocumentEntries.length > 0) {
        payload.append('document_entries', JSON.stringify(
          expandedDocumentEntries.map((entry) => ({
            document_type_id: Number(entry.document_type_id),
          })),
        ));
        expandedDocumentEntries.forEach((entry) => payload.append('files', entry.file));
      }

      const result = await api.createTask(payload);
      addToast(t('tasks.taskCreated'), 'success');
      navigate(`/tasks/${result.id}`);
    } catch (error) {
      addToast(error.message, 'error');
    } finally {
      setLoading(false);
    }
  }

  const minDeadlineDate = getTodayDateInputValue();
  const totalPrice = parseFloat(form.total_price) || 0;
  const attachedDocumentCount = getExpandedDocumentUploadEntries(documentEntries).length;

  return (
    <>
      <div className="topbar">
        <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
          <button className="btn btn-ghost btn-sm" onClick={() => navigate('/tasks')}>
            ← {t('common.back')}
          </button>
          <span className="topbar-title">{t('nav.newTask')}</span>
        </div>
      </div>

      <div className="page-body">
        <div style={{ maxWidth: 1220, margin: '0 auto' }}>
          <form className="card" onSubmit={handleSubmit}>
            <div className="card-header" style={{ marginBottom: 18 }}>
              <div>
                <div className="card-title">{t('tasks.newTaskTitle')}</div>
                <div className="card-subtitle">{t('tasks.newTaskSubtitle')}</div>
              </div>
            </div>

            <div className="task-form-main-grid">
              <div className="task-form-section-stack">
                <div className="card" style={{ padding: 18 }}>
                  <div className="card-title" style={{ marginBottom: 14 }}>{t('tasks.taskInfo')}</div>

                  <div className="task-intake-overview">
                    <div className="task-static-card">
                      <div className="task-static-label">{t('tasks.creationDate', 'Creation Date')}</div>
                      <div className="task-static-value">{todayLabel}</div>
                      <div className="form-hint">{t('tasks.creationDateHint', 'Automatically added when the task is saved.')}</div>
                    </div>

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
                          className={`client-mode-option${isExistingClientMode ? ' active' : ''}`}
                          onClick={() => handleClientModeChange('existing')}
                          disabled={sortedClients.length === 0}
                        >
                          <span className="client-mode-option-title">{t('clients.pickExisting', 'Saved Client')}</span>
                        </button>
                        <button
                          type="button"
                          className={`client-mode-option${!isExistingClientMode ? ' active' : ''}`}
                          onClick={() => handleClientModeChange('new')}
                        >
                          <span className="client-mode-option-title">{t('clients.addNew', 'New Client')}</span>
                        </button>
                      </div>
                    </div>
                  </div>

                  {isExistingClientMode && (
                    <div className="client-intake-banner">
                      <div className="form-group" style={{ marginBottom: 0 }}>
                        <label className="form-label">{t('clients.selectExisting', 'Choose a saved client')}</label>
                        <select
                          className={`input${errors.client_id ? ' input-error' : ''}`}
                          value={form.client_id}
                          onChange={(event) => handleClientSelect(event.target.value)}
                        >
                          <option value="">{t('clients.selectExisting', 'Choose a saved client')}</option>
                          {sortedClients.map((client) => (
                            <option key={client.id} value={client.id}>
                              {client.is_blacklisted
                                ? `${client.full_name} • ${t('clients.blacklistedShort', 'Blocked')}`
                                : client.full_name}
                            </option>
                          ))}
                        </select>
                        <div className="form-hint">{availableClientLabel}</div>
                        {errors.client_id && <div className="form-error">{errors.client_id}</div>}
                      </div>

                      {selectedClient ? (
                        <div className="client-directory-preview">
                          <div>
                            <div className="client-directory-preview-kicker">{t('clients.selectionReady', 'Active profile')}</div>
                            <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                              <div className="client-directory-preview-name">{selectedClient.full_name}</div>
                              {selectedClient.is_blacklisted ? (
                                <span className="badge badge-returned">{t('clients.blacklistedShort', 'Blocked')}</span>
                              ) : null}
                            </div>
                          </div>

                          <div className="client-directory-preview-meta">
                            {selectedClient.phone && <span className="client-directory-pill">☎ {selectedClient.phone}</span>}
                            {selectedClient.email && <span className="client-directory-pill">✉ {selectedClient.email}</span>}
                          </div>
                        </div>
                      ) : (
                        <div className="client-directory-empty">
                          <strong>{t('clients.noExistingYet', 'Choose a client')}</strong>
                        </div>
                      )}
                    </div>
                  )}

                  {blockedClient ? (
                    <div className="alert-banner" style={{ marginBottom: 14 }}>
                      <span aria-hidden="true">⛔</span>
                      <span>
                        {isExistingClientMode
                          ? t('clients.blacklistWarning', 'This client is on the blacklist.')
                          : t('clients.blacklistMatchWarning', 'This entry matches a saved blocked client profile.')}
                        {blockedClient.blacklist_note ? ` ${t('clients.blacklistReasonInline', { reason: blockedClient.blacklist_note, defaultValue: `Reason: ${blockedClient.blacklist_note}` })}` : ''}
                      </span>
                    </div>
                  ) : null}

                  <div className="client-fields-grid">
                    <div className="form-group">
                      <label className="form-label">{t('tasks.clientName')} *</label>
                      <input
                        className={`input input-capitalize-first${errors.client_name ? ' input-error' : ''}`}
                        disabled={clientFieldsLocked}
                        value={form.client_name}
                        onChange={(event) => setField('client_name', event.target.value)}
                        placeholder={clientFieldsLocked ? t('clients.noExistingYet', 'Choose a client') : t('tasks.clientNamePlaceholder', 'Enter the client name')}
                      />
                      {errors.client_name && <div className="form-error">{errors.client_name}</div>}
                    </div>
                    <div className="form-group">
                      <label className="form-label">{t('clients.phone', 'Phone Number')} *</label>
                      <input
                        className={`input${errors.client_phone ? ' input-error' : ''}`}
                        disabled={clientFieldsLocked}
                        value={form.client_phone}
                        onChange={(event) => setField('client_phone', event.target.value)}
                        placeholder={clientFieldsLocked ? t('clients.noExistingYet', 'Choose a client') : t('clients.phonePlaceholder', 'Enter the client phone number')}
                      />
                      {errors.client_phone && <div className="form-error">{errors.client_phone}</div>}
                    </div>
                    <div className="form-group">
                      <label className="form-label">{t('clients.email', 'Email')} {t('common.optional', '(optional)')}</label>
                      <input
                        className={`input${errors.client_email ? ' input-error' : ''}`}
                        disabled={clientFieldsLocked}
                        type="email"
                        value={form.client_email}
                        onChange={(event) => setField('client_email', event.target.value)}
                        placeholder={clientFieldsLocked ? t('clients.noExistingYet', 'Choose a client') : t('clients.emailPlaceholder', 'Enter the client email address')}
                      />
                      {errors.client_email && <div className="form-error">{errors.client_email}</div>}
                    </div>
                  </div>

                  <div className="task-form-two-up">
                    <div className="form-group">
                      <label className="form-label">{t('tasks.broughtBy', 'Person Who Brought the Documents')} *</label>
                      <input
                        className={`input input-capitalize-first${errors.brought_by ? ' input-error' : ''}`}
                        value={form.brought_by}
                        onChange={(event) => setField('brought_by', event.target.value)}
                        placeholder={t('tasks.broughtByPlaceholder', 'Name of the person who dropped off the documents')}
                      />
                      {errors.brought_by && <div className="form-error">{errors.brought_by}</div>}
                    </div>
                    <div className="form-group">
                      <label className="form-label">{t('tasks.deadline')} *</label>
                      <div className={`datetime-field${errors.deadline ? ' datetime-field-error' : ''}`}>
                        <span className="datetime-field-icon" aria-hidden="true">🗓</span>
                        <input
                          className={`input datetime-input${errors.deadline ? ' input-error' : ''}`}
                          type="date"
                          min={minDeadlineDate}
                          value={form.deadline}
                          onChange={(event) => setField('deadline', event.target.value)}
                        />
                      </div>
                      {errors.deadline && <div className="form-error">{errors.deadline}</div>}
                    </div>
                  </div>

                  <div className="form-group" style={{ marginBottom: 0 }}>
                    <label className="form-label">{t('tasks.notes')}</label>
                    <textarea
                      className="input task-form-notes"
                      rows={5}
                      value={form.notes}
                      onChange={(event) => setField('notes', event.target.value)}
                      placeholder={t('tasks.notesPlaceholder', 'Special instructions, terminology, delivery details...')}
                    />
                  </div>

                  <div className="card" style={{ padding: 16, marginTop: 18, background: 'var(--bg-2)' }}>
                    <div className="card-title" style={{ marginBottom: 6 }}>
                      {t('tasks.recipientPrefillTitle', 'Document Pickup Prefill')}
                    </div>
                    <div className="card-subtitle" style={{ marginBottom: 14 }}>
                      {t('tasks.recipientPrefillSubtitle', 'Save who should receive the translated documents so completion is filled automatically later.')}
                    </div>
                    <div style={{ display: 'grid', gap: 12 }}>
                      <label className="form-label">{t('tasks.recipientType', 'Who collected the translated documents?')}</label>
                      <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
                        <button
                          type="button"
                          className={`btn ${form.completion_recipient_type === 'client' ? 'btn-primary' : 'btn-ghost'}`}
                          onClick={() => setForm((current) => ({
                            ...current,
                            completion_recipient_type: 'client',
                            completion_delivery_company_id: '',
                          }))}
                        >
                          {t('tasks.recipientClient', 'Client')}
                        </button>
                        <button
                          type="button"
                          className={`btn ${form.completion_recipient_type === 'delivery_company' ? 'btn-primary' : 'btn-ghost'}`}
                          onClick={() => setForm((current) => ({
                            ...current,
                            completion_recipient_type: 'delivery_company',
                            completion_recipient_name: '',
                          }))}
                        >
                          {t('tasks.recipientDeliveryCompany', 'Delivery Company')}
                        </button>
                      </div>

                      {form.completion_recipient_type === 'client' ? (
                        <div className="form-group" style={{ marginBottom: 0 }}>
                          <label className="form-label">{t('tasks.recipientName', 'Collector Name')}</label>
                          <input
                            className="input input-capitalize-first"
                            value={form.completion_recipient_name}
                            onChange={(event) => setField('completion_recipient_name', event.target.value)}
                            placeholder={form.client_name || t('tasks.recipientNamePlaceholder', 'Defaults to the client name')}
                          />
                          <div className="form-hint">
                            {t('tasks.recipientNameDefaultHint', 'Leave blank to use the client name automatically when the task is completed.')}
                          </div>
                        </div>
                      ) : (
                        <div className="form-group" style={{ marginBottom: 0 }}>
                          <label className="form-label">{t('tasks.deliveryCompany', 'Delivery Company')}</label>
                          <select
                            className={`input${errors.completion_delivery_company_id ? ' input-error' : ''}`}
                            value={form.completion_delivery_company_id}
                            onChange={(event) => setField('completion_delivery_company_id', event.target.value)}
                          >
                            <option value="">{t('tasks.selectDeliveryCompany', 'Select a delivery company')}</option>
                            {deliveryCompanies.map((company) => (
                              <option key={company.id} value={company.id}>{capitalizeFirst(company.name)}</option>
                            ))}
                          </select>
                          <div className="form-hint">
                            {deliveryCompanies.length > 0
                              ? t('tasks.recipientPrefillHint', 'You can still change this when the task is completed.')
                              : t('parameters.noDeliveryCompanies', 'No delivery companies configured yet')}
                          </div>
                          {errors.completion_delivery_company_id && <div className="form-error">{errors.completion_delivery_company_id}</div>}
                        </div>
                      )}
                    </div>
                  </div>
                </div>

                <div className="card" style={{ padding: 18 }}>
                  <div className="card-header" style={{ marginBottom: 14 }}>
                    <div>
                      <div className="card-title">{t('tasks.translationPairs', 'Translation Pairs')}</div>
                      <div className="card-subtitle">{t('tasks.translationPairsSubtitle', 'Add every language combination required for this task')}</div>
                    </div>
                    <button type="button" className="btn btn-ghost btn-sm" onClick={addPair}>
                      + {t('tasks.addPair', 'Add Pair')}
                    </button>
                  </div>

                  <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
                    {form.translation_pairs.map((pair, index) => (
                      <div key={`${index}-${pair.source_language}-${pair.target_language}`} className="translation-pair-row">
                        <div className="form-group" style={{ margin: 0 }}>
                          <label className="form-label">{t('tasks.sourceLanguage')} *</label>
                          <select
                            className="input"
                            value={pair.source_language}
                            onChange={(event) => updatePair(index, 'source_language', event.target.value)}
                          >
                            <option value="">{t('tasks.selectLanguage')}</option>
                            {SUPPORTED_LANGUAGES.map((language) => (
                              <option key={language} value={language}>{language}</option>
                            ))}
                          </select>
                        </div>

                        <div className="translation-pair-arrow">→</div>

                        <div className="form-group" style={{ margin: 0 }}>
                          <label className="form-label">{t('tasks.targetLanguage')} *</label>
                          <select
                            className="input"
                            value={pair.target_language}
                            onChange={(event) => updatePair(index, 'target_language', event.target.value)}
                          >
                            <option value="">{t('tasks.selectLanguage')}</option>
                            {SUPPORTED_LANGUAGES.map((language) => (
                              <option key={language} value={language}>{language}</option>
                            ))}
                          </select>
                        </div>

                        <button
                          type="button"
                          className="btn btn-ghost btn-sm"
                          onClick={() => removePair(index)}
                          disabled={form.translation_pairs.length === 1}
                        >
                          ✕
                        </button>
                      </div>
                    ))}
                  </div>
                  {errors.translation_pairs && <div className="form-error" style={{ marginTop: 10 }}>{errors.translation_pairs}</div>}
                </div>

                <DocumentEntriesField
                  title={t('tasks.uploadFilesOptional', 'Upload Documents (Optional)')}
                  subtitle={t('tasks.documentEntriesOptionalSubtitle', 'You can leave this empty for now and add the originals later from the task details screen.')}
                  entries={documentEntries}
                  categories={documentCatalog.categories}
                  itemsByCategory={documentTypesByCategory}
                  onAddEntry={addDocumentEntry}
                  onRemoveEntry={removeDocumentEntry}
                  onChangeEntry={updateDocumentEntry}
                  error={errors.document_entries}
                  disabled={loading}
                  addLabel={t('tasks.addDocumentRow', 'Add another document')}
                />
              </div>

              <div className="task-form-sidebar">
                <div className="card" style={{ padding: 18 }}>
                  <div className="card-title" style={{ marginBottom: 14 }}>{t('tasks.pricing', 'Pricing')}</div>
                  <div className="form-group">
                    <label className="form-label">{t('tasks.totalPrice')} ({currency}) *</label>
                    <input
                      className={`input${errors.total_price ? ' input-error' : ''}`}
                      type="number"
                      min="0"
                      step="100"
                      value={form.total_price}
                      onChange={(event) => setField('total_price', event.target.value)}
                    />
                    {errors.total_price && <div className="form-error">{errors.total_price}</div>}
                  </div>

                  <div className="data-panel" style={{ marginTop: 16 }}>
                    <div className="hero-meta-label">{t('tasks.totalPrice')}</div>
                    <div className="hero-meta-value">{totalPrice.toLocaleString()} {currency}</div>
                  </div>
                </div>

                <div className="card" style={{ padding: 18 }}>
                  <div className="card-title" style={{ marginBottom: 14 }}>{t('tasks.readyToCreate')}</div>
                  <div className="card-subtitle" style={{ marginBottom: 16 }}>{t('tasks.readyToCreateSubtitle')}</div>

                  <div style={{ display: 'grid', gap: 10 }}>
                    <div className="data-panel">
                      <div className="hero-meta-label">{t('nav.clients', 'Clients')}</div>
                      <div className="hero-meta-value" style={{ fontSize: 16 }}>{capitalizeFirst(form.client_name) || '—'}</div>
                    </div>
                    <div className="data-panel">
                      <div className="hero-meta-label">{t('tasks.translationPairs', 'Translation Pairs')}</div>
                      <div className="hero-meta-value" style={{ fontSize: 16 }}>
                        {summarizeTranslationPairs(form.translation_pairs) || '—'}
                      </div>
                    </div>
                    <div className="data-panel">
                      <div className="hero-meta-label">{t('tasks.files')}</div>
                      <div className="hero-meta-value" style={{ fontSize: 16 }}>{attachedDocumentCount}</div>
                    </div>
                  </div>

                  <button
                    className="btn btn-primary"
                    type="submit"
                    disabled={loading}
                    style={{ width: '100%', justifyContent: 'center', marginTop: 18 }}
                  >
                    {loading ? t('common.saving') : t('tasks.createTask')}
                  </button>
                </div>
              </div>
            </div>
          </form>
        </div>
      </div>
    </>
  );
}
