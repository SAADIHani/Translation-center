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
  getFilledDocumentEntries,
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

export default function NewTaskPage() {
  const { t } = useTranslation();
  const { addToast } = useSocket();
  const navigate = useNavigate();
  const currency = t('common.currency');
  const todayLabel = useMemo(() => new Date().toLocaleDateString(), []);

  const [clients, setClients] = useState([]);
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
    translation_pairs: [createEmptyTranslationPair()],
  });
  const [documentEntries, setDocumentEntries] = useState([createEmptyDocumentEntry()]);
  const [loading, setLoading] = useState(false);
  const [errors, setErrors] = useState({});

  useEffect(() => {
    api.getClients().then(setClients).catch(() => {});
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
  const documentTypesByCategory = useMemo(
    () => buildDocumentTypeGroups(documentCatalog),
    [documentCatalog],
  );

  const isExistingClientMode = clientMode === 'existing' && sortedClients.length > 0;
  const clientFieldsLocked = isExistingClientMode && !form.client_id;
  const availableClientLabel = sortedClients.length === 1
    ? t('clients.availableCountOne', '1 saved client available')
    : t('clients.availableCountMany', { count: sortedClients.length, defaultValue: '{{count}} saved clients available' });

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
    if (!form.client_email.trim()) nextErrors.client_email = t('validation.required');
    if (!form.brought_by.trim()) nextErrors.brought_by = t('validation.required');
    if (!form.deadline) nextErrors.deadline = t('validation.required');
    if (form.total_price === '' || parseFloat(form.total_price) <= 0) nextErrors.total_price = t('tasks.totalPriceRequired');

    const invalidPair = form.translation_pairs.some((pair) => (
      !pair.source_language || !pair.target_language || pair.source_language === pair.target_language
    ));
    if (invalidPair) nextErrors.translation_pairs = t('tasks.translationPairsInvalid', 'Every translation pair must use two different supported languages');

    const filledDocumentEntries = getFilledDocumentEntries(documentEntries);
    if (filledDocumentEntries.length === 0) {
      nextErrors.document_entries = t('tasks.documentEntriesRequired', 'Add at least one document');
    } else if (documentEntries.some((entry) => hasPartialDocumentEntry(entry))) {
      nextErrors.document_entries = t('tasks.documentEntriesIncomplete', 'Each document row needs a type, a document name, and a file');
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
      payload.append('notes', capitalizeFirst(form.notes.trim()));
      payload.append('total_price', form.total_price);
      payload.append('translation_pairs', JSON.stringify(form.translation_pairs));
      const filledDocumentEntries = getFilledDocumentEntries(documentEntries);
      payload.append('document_entries', JSON.stringify(
        filledDocumentEntries.map((entry) => ({
          document_type_id: Number(entry.document_type_id),
        })),
      ));
      filledDocumentEntries.forEach((entry) => payload.append('files', entry.file));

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
  const attachedDocumentCount = getFilledDocumentEntries(documentEntries).length;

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
                            <option key={client.id} value={client.id}>{client.full_name}</option>
                          ))}
                        </select>
                        <div className="form-hint">{availableClientLabel}</div>
                        {errors.client_id && <div className="form-error">{errors.client_id}</div>}
                      </div>

                      {selectedClient ? (
                        <div className="client-directory-preview">
                          <div>
                            <div className="client-directory-preview-kicker">{t('clients.selectionReady', 'Active profile')}</div>
                            <div className="client-directory-preview-name">{selectedClient.full_name}</div>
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
                      <label className="form-label">{t('clients.email', 'Email')} *</label>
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
                      className="input input-capitalize-first task-form-notes"
                      rows={5}
                      value={form.notes}
                      onChange={(event) => setField('notes', event.target.value)}
                      placeholder={t('tasks.notesPlaceholder', 'Special instructions, terminology, delivery details...')}
                    />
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
                  title={t('tasks.uploadFiles', 'Upload Documents')}
                  subtitle={t('tasks.documentEntriesSubtitle', 'Choose the type, the exact document, then attach the file for each original')}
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
