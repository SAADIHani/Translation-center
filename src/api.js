import { getApiBaseUrl, getInstallSecret } from './utils/serverConfig';
import { debugLog, serializeError } from './utils/debugLog';

function getToken() {
  return localStorage.getItem('tc_token');
}

function buildHeaders(extra = {}) {
  const headers = { ...extra };
  const token = getToken();
  if (token) headers['Authorization'] = `Bearer ${token}`;
  const secret = getInstallSecret();
  if (secret) headers['X-Install-Secret'] = secret;
  return headers;
}

function notifyActivationError(error) {
  if (error === 'activation_required' || error === 'activation_unavailable') {
    window.dispatchEvent(new CustomEvent('activation:required', { detail: { error } }));
  }
}

async function request(method, path, body, isFormData = false, options = {}) {
  const headers = buildHeaders();
  if (body && !isFormData) headers['Content-Type'] = 'application/json';
  const url = `${getApiBaseUrl()}${path}`;

  if (path === '/auth/me' || path === '/activation-info') {
    debugLog('info', 'api:request', {
      method,
      path,
      url,
      hasToken: Boolean(getToken()),
      hasInstallSecret: Boolean(getInstallSecret()),
    });
  }

  const res = await fetch(url, {
    method,
    headers,
    body: body ? (isFormData ? body : JSON.stringify(body)) : undefined,
    cache: 'no-store',
    signal: options.signal,
  });

  if (!res.ok) {
    const err = await res.json().catch(() => ({ error: res.statusText }));
    const e = new Error(err.message || err.error || 'Request failed');
    e.code = err.error;
    e.status = res.status;
    // The status check handles its own failure; redispatching it would loop.
    if (path !== '/activation-info') notifyActivationError(err.error);
    debugLog('warn', 'api:response', {
      method,
      path,
      url,
      status: res.status,
      error: err,
    });
    // If the install secret no longer matches the server (rotated, or this
    // client was pointed at a different server), force the connection wizard
    // to reappear so the user can re-enter it.
    if (res.status === 401 && (e.code === 'install_secret_invalid' || e.code === 'install_secret_required')) {
      try {
        localStorage.removeItem('tc_connectionConfigured');
        localStorage.removeItem('tc_token');
      } catch {}
      // Defer reload so the caller can finish unwinding cleanly.
      setTimeout(() => { try { window.location.reload(); } catch {} }, 50);
    }
    throw e;
  }

  if (path === '/auth/me' || path === '/activation-info') {
    debugLog('info', 'api:response', {
      method,
      path,
      url,
      status: res.status,
    });
  }
  return res.json();
}

export const api = {
  getActivationStatus: (options) => request('GET', '/activation-info', undefined, false, options),

  // Auth
  getLoginUsers: () => request('GET', '/auth/login-users'),
  login: (credentials, password) =>
    request(
      'POST',
      '/auth/login',
      typeof credentials === 'object'
        ? credentials
        : { email: credentials, password }
    ),
  logout: () => request('POST', '/auth/logout'),
  me: () => request('GET', '/auth/me'),
  changePassword: (currentPassword, newPassword) =>
    request('POST', '/auth/change-password', { currentPassword, newPassword }),

  // Users
  getUsers: () => request('GET', '/users'),
  getUser: (id) => request('GET', `/users/${id}`),
  createUser: (data) => request('POST', '/users', data),
  updateUser: (id, data) => request('PUT', `/users/${id}`, data),
  setLanguage: (id, lang) => request('PUT', `/users/${id}/language`, { preferred_language: lang }),
  setTheme: (id, theme) => request('PUT', `/users/${id}/theme`, { theme_preference: theme }),

  // Clients
  getClients: () => request('GET', '/clients'),
  getClient: (id) => request('GET', `/clients/${id}`),
  createClient: (data) => request('POST', '/clients', data),
  updateClient: (id, data) => request('PUT', `/clients/${id}`, data),
  deleteClient: (id) => request('DELETE', `/clients/${id}`),
  uploadClientMasterDocument: (id, formData) => request('POST', `/clients/${id}/upload-master-document`, formData, true),
  rebuildClientMasterDocument: (id) => request('POST', `/clients/${id}/rebuild-master-document`),

  // Document catalog
  getDocumentTypes: () => request('GET', '/document-types'),
  createDocumentType: (data) => request('POST', '/document-types', data),
  updateDocumentType: (id, data) => request('PUT', `/document-types/${id}`, data),
  deleteDocumentType: (id) => request('DELETE', `/document-types/${id}`),

  // Tasks
  undoTaskAction: (id, actionId) => request('PATCH', `/tasks/${id}/undo`, { action_id: actionId }),
  getTasks: (params = {}) => {
    const qs = new URLSearchParams(params).toString();
    return request('GET', `/tasks${qs ? '?' + qs : ''}`);
  },
  getTask: (id, options) => request('GET', `/tasks/${id}`, undefined, false, options),
  researchTasks: (query, options) => request('GET', `/tasks/research?${new URLSearchParams({ q: query })}`, undefined, false, options),
  getTranslationVersions: (id, options) => request('GET', `/tasks/${id}/translation-versions`, undefined, false, options),
  downloadTranslationVersion: (id, versionId) => apiFetch(`/tasks/${id}/translation-versions/${encodeURIComponent(versionId)}`),
  getValidationQueue: () => request('GET', '/tasks/validation-queue'),
  createTask: (formData) => request('POST', '/tasks', formData, true),
  updateTask: (id, data) => request('PUT', `/tasks/${id}`, data),
  uploadOriginals: (id, formData) => request('POST', `/tasks/${id}/upload-originals`, formData, true),
  updateTaskFile: (taskId, fileId, data) => request('PATCH', `/tasks/${taskId}/files/${fileId}`, data),
  deleteTaskFile: (taskId, fileId) => request('DELETE', `/tasks/${taskId}/files/${fileId}`),
  confirmPayment: (id, amount, note) => request('PATCH', `/tasks/${id}/confirm-payment`, { amount, note }),
  addTaskPayment: (id, amount, note) => request('PATCH', `/tasks/${id}/add-payment`, { amount, note }),
  updateTaskPayment: (taskId, paymentId, data) => request('PATCH', `/tasks/${taskId}/payments/${paymentId}`, data),
  deleteTaskPayment: (taskId, paymentId) => request('DELETE', `/tasks/${taskId}/payments/${paymentId}`),
  assignTask: (id, user_id) => request('PATCH', `/tasks/${id}/assign`, { user_id }),
  startTask: (id) => request('PATCH', `/tasks/${id}/start`),
  pauseTask: (id) => request('PATCH', `/tasks/${id}/pause`),
  resumeTask: (id) => request('PATCH', `/tasks/${id}/resume`),
  reworkTask: (id) => request('PATCH', `/tasks/${id}/rework`),
  submitTask: (id) => request('PATCH', `/tasks/${id}/submit`),
  claimTask: (id) => request('PATCH', `/tasks/${id}/claim`),
  updateValidationNote: (id, note) => request('PATCH', `/tasks/${id}/validation-note`, { note }),
  approveTask: (id) => request('PATCH', `/tasks/${id}/approve`),
  completeTask: (id, data) => request('PATCH', `/tasks/${id}/complete`, data),
  returnTask: (id, feedback) => request('PATCH', `/tasks/${id}/return`, { feedback }),
  cancelTask: (id, reason) => request('PATCH', `/tasks/${id}/cancel`, { reason }),
  deleteTask: (id, password) => request('DELETE', `/tasks/${id}`, { password }),
  uploadTranslation: (id, formData, options) => request('POST', `/tasks/${id}/upload-translation`, formData, true, options),
  prepareTranslation: (id, options) => request('POST', `/tasks/${id}/prepare-translation`, undefined, false, options),
  getTranslationAbsPath: (id) => request('GET', `/tasks/${id}/translation-abspath`),
  getNewFolderAbsPath: (id) => request('GET', `/tasks/${id}/new-folder-abspath`),
  getOriginalAbsPath: (id) => request('GET', `/tasks/${id}/original-abspath`),

  // Payments
  getPayments: () => request('GET', '/payments'),

  // Caisse
  getCaisseSummary: () => request('GET', '/caisse/summary'),
  getCaissePayments: () => request('GET', '/caisse/payments'),
  getCaisseExpenses: () => request('GET', '/caisse/expenses'),
  getCaisseRefunds: () => request('GET', '/caisse/refunds'),
  addExpense: (data) => request('POST', '/caisse/expenses', data, data instanceof FormData),
  updateExpense: (id, data) => request('PUT', `/caisse/expenses/${id}`, data, data instanceof FormData),
  deleteExpense: (id) => request('DELETE', `/caisse/expenses/${id}`),

  // Delivery companies
  getDeliveryCompanies: () => request('GET', '/delivery-companies'),
  createDeliveryCompany: (data) => request('POST', '/delivery-companies', data),
  updateDeliveryCompany: (id, data) => request('PUT', `/delivery-companies/${id}`, data),
  deleteDeliveryCompany: (id) => request('DELETE', `/delivery-companies/${id}`),

  // Reports
  getReportWorkers: () => request('GET', '/reports/workers'),
  getUnpaidClientsReport: () => request('GET', '/reports/unpaid-clients'),
  getMonthlyDeliveryReport: (month) => request('GET', `/reports/delivery?${new URLSearchParams({ month })}`),
  getReportOverview: (from, to) => request('GET', `/reports/overview?${new URLSearchParams({ from: from || '', to: to || '' })}`),
  getReportByPeriod: (from, to) => request('GET', `/reports/by-period?from=${from}&to=${to}`),
  getReportByLanguage: (from, to) => request('GET', `/reports/by-language?${new URLSearchParams({ from: from || '', to: to || '' })}`),
  getTranslatorProductivity: (from, to) => request('GET', `/reports/translator-productivity${from && to ? `?from=${from}&to=${to}` : ''}`),
  getSeniorProductivity: (from, to) => request('GET', `/reports/senior-productivity${from && to ? `?from=${from}&to=${to}` : ''}`),

  // Alerts
  getAlerts: (type) => request('GET', type ? `/alerts?type=${encodeURIComponent(type)}` : '/alerts'),
  resolveAlert: (id) => request('PATCH', `/alerts/${id}/resolve`),
  resolveAllAlerts: () => request('PATCH', '/alerts/resolve-all'),

  // Admin / system
  getDiagnostics: () => request('GET', '/admin/diagnostics'),
  getInstallSecretValue: () => request('GET', '/admin/install-secret'),
  rotateInstallSecret: () => request('POST', '/admin/rotate-secret'),
  // Backup is a binary download — handled via apiFetch.
  // Restore is multipart upload — handled via apiFetch.
};

export async function apiFetch(path, options = {}) {
  const headers = { ...buildHeaders(), ...(options.headers || {}) };
  const url = `${getApiBaseUrl()}${path}`;
  debugLog('info', 'api:fetch', {
    path,
    url,
    method: options.method || 'GET',
  });
  const response = await fetch(url, { ...options, headers, cache: options.cache ?? 'no-store' });
  if (response.status === 403 || response.status === 503) {
    const error = await response.clone().json().catch(() => ({}));
    notifyActivationError(error.error);
  }
  return response;
}

// Health check that does not require auth or install secret. Used by the
// connection wizard to validate the server URL before asking for the secret.
export async function pingServer(baseUrl) {
  const url = (baseUrl || '').replace(/\/+$/, '');
  const healthUrl = `${url}/api/health`;
  debugLog('info', 'api:ping-server', {
    healthUrl,
  });
  try {
    const res = await fetch(healthUrl, { method: 'GET' });
    if (!res.ok) {
      debugLog('warn', 'api:ping-server', {
        healthUrl,
        status: res.status,
      });
      throw new Error(`HTTP ${res.status}`);
    }
    const body = await res.json();
    debugLog('info', 'api:ping-server', {
      healthUrl,
      status: res.status,
      body,
    });
    return body;
  } catch (error) {
    debugLog('error', 'api:ping-server', {
      healthUrl,
      error: serializeError(error),
    });
    throw error;
  }
}
