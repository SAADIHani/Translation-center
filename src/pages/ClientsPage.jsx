import { confirmAction } from '../utils/confirmAction';
import React, { useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { api, apiFetch } from '../api';
import { useSocket } from '../context/SocketContext';
import StatusBadge from '../components/StatusBadge';
import ClientNameInput from '../components/ClientNameInput';
import PaginationControls from '../components/PaginationControls';
import usePageFilters from '../hooks/usePageFilters';
import { paginate } from '../utils/dateFilters';
import { summarizeTranslationPairs } from '../utils/translationPairs';
import { formatDeadlineForDisplay } from '../utils/deadlines';
import {
  ensureFreshTranslationLocalCopy,
  getTranslationWorkspaceName,
  normalizeServerFilePath,
  watchTranslationWorkspace,
} from '../utils/translationWorkspace';

import { isValidPhoneNumber } from '../utils/phone';

const DIRECTORY_PAGE_SIZE = 8;
const HISTORY_PAGE_SIZE = 6;

function getSharedTranslationTask(tasks = []) {
  const newest = [...tasks].sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at) || Number(b.id) - Number(a.id));
  return newest.find((task) => !['completed', 'cancelled'].includes(task.status))
    || newest.find((task) => task.status !== 'cancelled')
    || newest[0] || null;
}

function ClientModal({ client, clients, onSelectExisting, onClose, onSave }) {
  const { t } = useTranslation();
  const [form, setForm] = useState({
    full_name: client?.full_name || '',
    phone: client?.phone || '',
    phone2: client?.phone2 || '',
    email: client?.email || '',
    is_blacklisted: Boolean(client?.is_blacklisted),
    blacklist_note: client?.blacklist_note || '',
  });

  function handleSubmit(event) {
    event.preventDefault();
    onSave(form);
  }

  return (
    <div className="modal-overlay" onClick={onClose}>
      <div className="modal" onClick={(event) => event.stopPropagation()} style={{ maxWidth: 520 }}>
        <div className="modal-header">
          <h3>{client ? t('clients.edit', 'Edit Client') : t('clients.create', 'Create Client')}</h3>
          <button className="modal-close" onClick={onClose}>✕</button>
        </div>
        <form onSubmit={handleSubmit}>
          <div className="modal-body" style={{ display: 'grid', gap: 14 }}>
            <div>
              <label className="form-label">{t('clients.fullName', 'Full Name')}</label>
              <ClientNameInput
                clients={clients}
                suggestionsEnabled={!client}
                onSelect={onSelectExisting}
                aria-label={t('clients.fullName', 'Full Name')}
                className="input"
                value={form.full_name}
                onChange={(event) => setForm((current) => ({ ...current, full_name: event.target.value }))}
              />
            </div>
            <div>
              <label className="form-label">{t('clients.phone', 'Phone Number')} {t('common.optional', '(optional)')}</label>
              <input
                className="input"
                value={form.phone}
                onChange={(event) => setForm((current) => ({ ...current, phone: event.target.value }))}
              />
            </div>
            <div>
              <label className="form-label">{t('clients.phone2')} {t('common.optional')}</label>
              <input className="input" type="tel" value={form.phone2}
                onChange={e => setForm(current => ({ ...current, phone2: e.target.value }))} placeholder="+33 6 12 34 56 78" />
            </div>
            <div>
              <label className="form-label">{t('clients.email', 'Email')}</label>
              <input
                className="input"
                type="email"
                value={form.email}
                onChange={(event) => setForm((current) => ({ ...current, email: event.target.value }))}
              />
            </div>
            <div style={{ display: 'grid', gap: 10 }}>
              <label style={{ display: 'flex', alignItems: 'center', gap: 10, fontSize: 13, fontWeight: 700, color: 'var(--text-1)' }}>
                <input
                  type="checkbox"
                  checked={form.is_blacklisted}
                  onChange={(event) => setForm((current) => ({
                    ...current,
                    is_blacklisted: event.target.checked,
                  }))}
                />
                <span>{t('clients.blacklistToggle', 'Blocked client')}</span>
              </label>
              <div className="form-hint">{t('clients.blacklistHint', 'This client will be flagged automatically during future task intake.')}</div>
              <div>
                <label className="form-label">{t('clients.blacklistReason', 'Block reason')}</label>
                <textarea
                  className="input"
                  rows={3}
                  value={form.blacklist_note}
                  onChange={(event) => setForm((current) => ({ ...current, blacklist_note: event.target.value }))}
                  placeholder={t('clients.blacklistReasonPlaceholder', 'Unpaid balance, abusive behavior, fraudulent documents...')}
                  style={{ resize: 'vertical' }}
                />
                {!form.is_blacklisted ? (
                  <div className="form-hint">
                    {t('clients.blacklistReasonInactiveHint', 'Check blocked client to save this reason.')}
                  </div>
                ) : null}
              </div>
            </div>
          </div>
          <div className="modal-footer">
            <button type="button" className="btn btn-ghost" onClick={onClose}>{t('common.cancel')}</button>
            <button type="submit" className="btn btn-primary">{t('common.save')}</button>
          </div>
        </form>
      </div>
    </div>
  );
}

export default function ClientsPage() {
  const { t } = useTranslation();
  const { addToast, subscribe } = useSocket();
  const navigate = useNavigate();
  const [clients, setClients] = useState([]);
  const { selectedId, setSelectedId, directoryPage, setDirectoryPage, historyPage, setHistoryPage } = usePageFilters('clients', {
    selectedId: '', directoryPage: 1, historyPage: 1,
  });
  const [selectedClient, setSelectedClient] = useState(null);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState('all');
  const [modalClient, setModalClient] = useState(undefined);

  async function loadClients(nextSelectedId) {
    setLoading(true);
    try {
      const data = await api.getClients();
      setClients(data);
      const preferredId = nextSelectedId || selectedId;
      const resolvedSelectedId = data.find((entry) => String(entry.id) === String(preferredId))?.id || data[0]?.id || null;
      setSelectedId(resolvedSelectedId ? String(resolvedSelectedId) : '');
      if (String(resolvedSelectedId || '') !== String(selectedId)) setHistoryPage(1);
      if (nextSelectedId && String(nextSelectedId) !== String(selectedId)) {
        setDirectoryPage(Math.floor(data.findIndex((entry) => entry.id === resolvedSelectedId) / DIRECTORY_PAGE_SIZE) + 1);
      }
      if (resolvedSelectedId) {
        const detail = await api.getClient(resolvedSelectedId);
        setSelectedClient(detail);
      } else {
        setSelectedClient(null);
      }
    } catch (error) {
      addToast(error.message, 'error');
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    loadClients();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    const events = ['task_created', 'task_updated', 'task_deleted'];
    const unsubs = events.map((eventName) => subscribe(eventName, () => {
      loadClients(selectedId);
    }));
    return () => unsubs.forEach((unsub) => unsub());
  }, [selectedId, subscribe]);

  async function selectClient(id) {
    if (String(id) !== String(selectedId)) setHistoryPage(1);
    setSelectedId(String(id));
    try {
      const detail = await api.getClient(id);
      setSelectedClient(detail);
    } catch (error) {
      addToast(error.message, 'error');
    }
  }

  async function handleSaveClient(form) {
    if (!form.full_name.trim()) {
      addToast(t('clients.requiredName', 'Client name is required'), 'error');
      return;
    }
    if ([form.phone, form.phone2].some(number => number.trim() && !isValidPhoneNumber(number))) {
      addToast(t('clients.phoneInvalid', 'Use a valid Algerian phone number'), 'error');
      return;
    }

    try {
      if (modalClient?.id) {
        await api.updateClient(modalClient.id, form);
        addToast(t('clients.updated', 'Client updated'), 'success');
        await loadClients(modalClient.id);
      } else {
        const response = await api.createClient(form);
        addToast(t('clients.created', 'Client created'), 'success');
        await loadClients(response.id);
      }
      setModalClient(undefined);
    } catch (error) {
      addToast(error.message, 'error');
    }
  }

  async function handleDeleteClient(client) {
    if (!await confirmAction(t('clients.deleteConfirm', { name: client.full_name }))) return;
    try {
      await api.deleteClient(client.id);
      addToast(t('clients.deleted', 'Client deleted'), 'success');
      await loadClients();
    } catch (error) {
      addToast(error.message, 'error');
    }
  }

  async function handleOpenTranslationFile(task) {
    if (!task) {
      addToast(t('clients.noHistory', 'No task history yet'), 'error');
      return;
    }

    try {
      if (window.electronAPI) {
        const localCopy = await ensureFreshTranslationLocalCopy({
          taskId: task.id,
          workspaceName: getTranslationWorkspaceName(task),
        });
        const absPath = localCopy?.absPath;
        if (!absPath) throw new Error(t('editor.openFileLocationFailed', 'Could not prepare the local translation file'));
        await watchTranslationWorkspace({ taskId: task.id, absPath });

        const result = await window.electronAPI.openInWord(absPath);
        if (result?.error) throw new Error(result.error);
        addToast(t('clients.translationFileOpened', 'Translation file opened'), 'success');
        return;
      }

      const prepared = await api.prepareTranslation(task.id);
      const fileName = prepared.fileName || `${task.client_name || 'translation'}.doc`;
      const response = await apiFetch(`/files/${normalizeServerFilePath(prepared.filePath)}`);
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const blob = await response.blob();
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement('a');
      anchor.href = url;
      anchor.download = fileName;
      document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();
      URL.revokeObjectURL(url);
    } catch (error) {
      addToast(error.message, 'error');
    }
  }

  const filteredClients = useMemo(() => {
    const query = search.trim().toLowerCase();
    return clients.filter((client) => {
      const matchesStatus = statusFilter !== 'blocked' || Boolean(client.is_blacklisted);
      const matchesQuery = !query
        || (client.full_name || '').toLowerCase().includes(query)
        || (client.phone || '').toLowerCase().includes(query)
        || (client.phone2 || '').toLowerCase().includes(query)
        || (client.email || '').toLowerCase().includes(query)
        || (client.blacklist_note || '').toLowerCase().includes(query);
      return matchesStatus && matchesQuery;
    });
  }, [clients, search, statusFilter]);

  const pagedClients = paginate(filteredClients, directoryPage, DIRECTORY_PAGE_SIZE);
  const pagedHistory = paginate(selectedClient?.tasks || [], historyPage, HISTORY_PAGE_SIZE);

  useEffect(() => {
    if (loading) return undefined;

    const selectedVisible = filteredClients.some((client) => String(client.id) === String(selectedId));
    if (selectedVisible) return undefined;

    const nextSelectedId = filteredClients[0]?.id || null;
    if (!nextSelectedId) {
      setSelectedId('');
      setSelectedClient(null);
      setHistoryPage(1);
      return undefined;
    }

    let cancelled = false;
    api.getClient(nextSelectedId)
      .then((detail) => {
        if (!cancelled) {
          setSelectedId(String(nextSelectedId));
          setSelectedClient(detail);
          setHistoryPage(1);
        }
      })
      .catch((error) => {
        if (!cancelled) addToast(error.message, 'error');
      });

    return () => {
      cancelled = true;
    };
  }, [addToast, filteredClients, loading, selectedId]);

  const sharedTranslationTask = useMemo(
    () => getSharedTranslationTask(selectedClient?.tasks || []),
    [selectedClient],
  );
  const clientRecordsLabel = filteredClients.length === 1
    ? t('clients.recordsOne', '1 record')
    : t('clients.recordsMany', { count: filteredClients.length, defaultValue: '{{count}} records' });

  return (
    <>
      <div className="topbar tasks-topbar">
        <span className="topbar-title">{t('nav.clients', 'Clients')}</span>
        <div className="topbar-actions tasks-topbar-actions">
          <div className="search-bar">
            <span style={{ color: 'var(--text-3)' }}>🔍</span>
            <input
              placeholder={t('clients.search', 'Search clients')}
              value={search}
              onChange={(event) => { setSearch(event.target.value); setDirectoryPage(1); }}
            />
          </div>
          <select
            className="input"
            style={{ width: 180 }}
            aria-label={t('clients.filterStatus', 'Filter clients')}
            value={statusFilter}
            onChange={(event) => { setStatusFilter(event.target.value); setDirectoryPage(1); }}
          >
            <option value="all">{t('clients.filterAll', 'All clients')}</option>
            <option value="blocked">{t('clients.filterBlocked', 'Blocked only')}</option>
          </select>
          <button className="btn btn-primary" onClick={() => setModalClient(null)}>
            + {t('clients.create', 'Create Client')}
          </button>
        </div>
      </div>

      <div className="page-body clients-page">
        <div className="clients-layout">
          <div className="card clients-directory-card">
            <div className="card-header clients-directory-head">
              <div>
                <div className="card-title">{t('clients.directory', 'Client Directory')}</div>
                <div className="card-subtitle">{clientRecordsLabel}</div>
              </div>
            </div>

            <div className="clients-directory-list">
              {loading ? (
                <div className="empty-state"><p>{t('common.loading')}</p></div>
              ) : filteredClients.length === 0 ? (
                <div className="empty-state"><p>{t('clients.empty', 'No clients found')}</p></div>
              ) : (
                pagedClients.pageItems.map((client) => (
                  <button
                    key={client.id}
                    type="button"
                    className={`client-list-item${String(selectedId) === String(client.id) ? ' active' : ''}`}
                    aria-pressed={String(selectedId) === String(client.id)}
                    onClick={() => selectClient(client.id)}
                  >
                    <div className="clients-directory-copy">
                      <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                        <div style={{ fontSize: 14, fontWeight: 700, color: 'var(--text-1)' }}>{client.full_name}</div>
                        {client.is_blacklisted ? (
                          <span className="badge badge-returned">{t('clients.blacklistedShort', 'Blocked')}</span>
                        ) : null}
                      </div>
                      <div style={{ fontSize: 12, color: 'var(--text-3)', marginTop: 1 }}>{client.phone || t('common.notAvailable', 'No phone')}</div>
                    </div>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', justifyContent: 'flex-end' }}>
                      <span className="badge badge-assigned">{client.tasks_count || 0}</span>
                    </div>
                  </button>
                ))
              )}
            </div>
            {!loading && <div className="clients-pagination">
              <PaginationControls t={t} page={pagedClients.currentPage} totalPages={pagedClients.totalPages} onChange={setDirectoryPage} />
            </div>}
          </div>

          <div className="clients-profile-column">
            {!selectedClient ? (
              <div className="card empty-state">
                <p>{t('clients.selectPrompt', 'Select a client to view details')}</p>
              </div>
            ) : (
              <>
                <div className="card clients-profile-card">
                  <div className="card-header clients-profile-head">
                    <div>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
                        <div className="card-title">{selectedClient.full_name}</div>
                        <span className="badge badge-assigned">{selectedClient.tasks_count || 0} {t('nav.tasks')}</span>
                        {selectedClient.is_blacklisted ? (
                          <span className="badge badge-returned">{t('clients.blacklisted', 'Blocked Client')}</span>
                        ) : null}
                      </div>
                      <div className="card-subtitle">{t('clients.createdAt', 'Created')} {new Date(selectedClient.created_at).toLocaleDateString()}</div>
                    </div>
                    <div className="clients-profile-actions">
                      <button className="btn btn-ghost btn-sm" onClick={() => setModalClient(selectedClient)}>
                        {t('common.edit')}
                      </button>
                      <button
                        className="btn btn-ghost btn-sm"
                        onClick={() => handleOpenTranslationFile(sharedTranslationTask)}
                        disabled={!sharedTranslationTask}
                      >
                        {t('clients.openTranslationFile', 'Open Translation File')}
                      </button>
                      <button
                        className="btn btn-ghost btn-sm"
                        style={{ color: 'var(--red)' }}
                        onClick={() => handleDeleteClient(selectedClient)}
                      >
                        {t('common.delete')}
                      </button>
                    </div>
                  </div>

                  {selectedClient.is_blacklisted ? (
                    <div className="alert-banner">
                      <span aria-hidden="true">⛔</span>
                      <span>
                        {t('clients.blacklistWarning', 'This client is on the blacklist.')}
                        {selectedClient.blacklist_note ? ` ${t('clients.blacklistReasonInline', { reason: selectedClient.blacklist_note, defaultValue: `Reason: ${selectedClient.blacklist_note}` })}` : ''}
                      </span>
                    </div>
                  ) : null}

                  <div className="clients-profile-contacts">
                    <div className="data-panel">
                      <div className="hero-meta-label">{t('clients.phone', 'Phone Number')}</div>
                      <div className="hero-meta-value" style={{ fontSize: 16 }}>{selectedClient.phone || '—'}</div>
                      {selectedClient.phone2 && <div className="hero-meta-value" style={{ fontSize: 16 }}>{selectedClient.phone2}</div>}
                    </div>
                    <div className="data-panel">
                      <div className="hero-meta-label">{t('clients.email', 'Email')}</div>
                      <div className="hero-meta-value" style={{ fontSize: 16 }}>{selectedClient.email || '—'}</div>
                    </div>
                  </div>
                </div>

                <div className="card clients-history-card">
                  <div className="card-header">
                    <div>
                      <div className="card-title">{t('clients.history', 'Translation History')}</div>
                      <div className="card-subtitle">{t('clients.historySubtitle', 'Every task previously submitted by this client')}</div>
                    </div>
                  </div>

                  {selectedClient.tasks?.length ? (
                    <div className="table-wrap">
                      <table>
                        <thead>
                          <tr>
                            <th>#</th>
                            <th>{t('tasks.languages')}</th>
                            <th>{t('tasks.status')}</th>
                            <th>{t('tasks.creationDate')}</th>
                            <th>{t('tasks.deadline')}</th>
                            <th>{t('common.actions')}</th>
                          </tr>
                        </thead>
                        <tbody>
                          {pagedHistory.pageItems.map((task) => (
                            <tr key={task.id}>
                              <td className="font-bold">#{String(task.id).padStart(4, '0')}</td>
                              <td>{summarizeTranslationPairs(task)}</td>
                              <td><StatusBadge status={task.status} /></td>
                              <td>{formatDeadlineForDisplay(task.created_at)}</td>
                              <td>{formatDeadlineForDisplay(task.deadline)}</td>
                              <td>
                                <button className="btn btn-ghost btn-sm" onClick={() => navigate(`/tasks/${task.id}`)}>
                                  {t('tasks.task')}
                                </button>
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  ) : (
                    <div className="empty-state"><p>{t('clients.noHistory', 'No task history yet')}</p></div>
                  )}
                  <PaginationControls t={t} page={pagedHistory.currentPage} totalPages={pagedHistory.totalPages} onChange={setHistoryPage} />
                </div>
              </>
            )}
          </div>
        </div>
      </div>

      {modalClient !== undefined && (
        <ClientModal
          client={modalClient}
          clients={clients}
          onSelectExisting={(clientId) => {
            setModalClient(undefined);
            setSearch('');
            setStatusFilter('all');
            setDirectoryPage(Math.floor(clients.findIndex((entry) => String(entry.id) === String(clientId)) / DIRECTORY_PAGE_SIZE) + 1);
            selectClient(clientId);
          }}
          onClose={() => setModalClient(undefined)}
          onSave={handleSaveClient}
        />
      )}
    </>
  );
}
