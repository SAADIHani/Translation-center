import { getApiBaseUrl, getInstallSecret } from './utils/serverConfig';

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

async function request(method, path, body, isFormData = false) {
  const headers = buildHeaders();
  if (body && !isFormData) headers['Content-Type'] = 'application/json';

  const res = await fetch(`${getApiBaseUrl()}${path}`, {
    method,
    headers,
    body: body ? (isFormData ? body : JSON.stringify(body)) : undefined,
  });

  if (!res.ok) {
    const err = await res.json().catch(() => ({ error: res.statusText }));
    const e = new Error(err.message || err.error || 'Request failed');
    e.code = err.error;
    e.status = res.status;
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
  return res.json();
}

export const api = {
  // Auth
  login: (email, password) => request('POST', '/auth/login', { email, password }),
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

  // Posts
  getPosts: () => request('GET', '/posts'),
  createPost: (data) => request('POST', '/posts', data),

  // Tasks
  getTasks: (params = {}) => {
    const qs = new URLSearchParams(params).toString();
    return request('GET', `/tasks${qs ? '?' + qs : ''}`);
  },
  getTask: (id) => request('GET', `/tasks/${id}`),
  getValidationQueue: () => request('GET', '/tasks/validation-queue'),
  createTask: (formData) => request('POST', '/tasks', formData, true),
  updateTask: (id, data) => request('PUT', `/tasks/${id}`, data),
  confirmPayment: (id, amount, note) => request('PATCH', `/tasks/${id}/confirm-payment`, { amount, note }),
  addTaskPayment: (id, amount, note) => request('PATCH', `/tasks/${id}/add-payment`, { amount, note }),
  assignTask: (id, user_id) => request('PATCH', `/tasks/${id}/assign`, { user_id }),
  startTask: (id) => request('PATCH', `/tasks/${id}/start`),
  reworkTask: (id) => request('PATCH', `/tasks/${id}/rework`),
  submitTask: (id) => request('PATCH', `/tasks/${id}/submit`),
  claimTask: (id) => request('PATCH', `/tasks/${id}/claim`),
  approveTask: (id) => request('PATCH', `/tasks/${id}/approve`),
  completeTask: (id) => request('PATCH', `/tasks/${id}/complete`),
  returnTask: (id, feedback) => request('PATCH', `/tasks/${id}/return`, { feedback }),
  cancelTask: (id, reason) => request('PATCH', `/tasks/${id}/cancel`, { reason }),
  uploadTranslation: (id, formData) => request('POST', `/tasks/${id}/upload-translation`, formData, true),
  prepareTranslation: (id) => request('POST', `/tasks/${id}/prepare-translation`),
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
  addExpense: (data) => request('POST', '/caisse/expenses', data),
  updateExpense: (id, data) => request('PUT', `/caisse/expenses/${id}`, data),
  deleteExpense: (id) => request('DELETE', `/caisse/expenses/${id}`),

  // Reports
  getReportOverview: (from, to) => request('GET', `/reports/overview${from && to ? `?from=${from}&to=${to}` : ''}`),
  getReportByPeriod: (from, to) => request('GET', `/reports/by-period?from=${from}&to=${to}`),
  getReportByLanguage: (from, to) => request('GET', `/reports/by-language${from && to ? `?from=${from}&to=${to}` : ''}`),
  getTranslatorProductivity: (from, to) => request('GET', `/reports/translator-productivity${from && to ? `?from=${from}&to=${to}` : ''}`),
  getSeniorProductivity: (from, to) => request('GET', `/reports/senior-productivity${from && to ? `?from=${from}&to=${to}` : ''}`),

  // Alerts
  getAlerts: () => request('GET', '/alerts'),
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
  return fetch(`${getApiBaseUrl()}${path}`, { ...options, headers });
}

// Health check that does not require auth or install secret. Used by the
// connection wizard to validate the server URL before asking for the secret.
export async function pingServer(baseUrl) {
  const url = (baseUrl || '').replace(/\/+$/, '');
  const res = await fetch(`${url}/api/health`, { method: 'GET' });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
}
