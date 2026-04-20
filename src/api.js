import { getApiBaseUrl } from './utils/serverConfig';

function getToken() {
  return localStorage.getItem('tc_token');
}

async function request(method, path, body, isFormData = false) {
  const headers = {};
  const token = getToken();
  if (token) headers['Authorization'] = `Bearer ${token}`;
  if (body && !isFormData) headers['Content-Type'] = 'application/json';

  const res = await fetch(`${getApiBaseUrl()}${path}`, {
    method,
    headers,
    body: body ? (isFormData ? body : JSON.stringify(body)) : undefined,
  });

  if (!res.ok) {
    const err = await res.json().catch(() => ({ error: res.statusText }));
    throw new Error(err.error || 'Request failed');
  }
  return res.json();
}

export const api = {
  // Auth
  login: (email, password) => request('POST', '/auth/login', { email, password }),
  logout: () => request('POST', '/auth/logout'),
  me: () => request('GET', '/auth/me'),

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
};

export async function apiFetch(path, options = {}) {
  const headers = { ...(options.headers || {}) };
  const token = getToken();
  if (token) headers.Authorization = `Bearer ${token}`;
  return fetch(`${getApiBaseUrl()}${path}`, { ...options, headers });
}
