import React, { useEffect, useState, useCallback } from 'react';
import { useTranslation } from 'react-i18next';
import { api } from '../api';
import { useSocket } from '../context/SocketContext';

const ROLES = ['translator', 'senior', 'reception', 'admin'];

const EMPTY_FORM = {
  name: '', email: '', password: '', role: 'translator', post_id: '', preferred_language: 'en', is_active: 1
};

export default function UsersPage() {
  const { t } = useTranslation();
  const { addToast } = useSocket();

  const [users, setUsers] = useState([]);
  const [posts, setPosts] = useState([]);
  const [loading, setLoading] = useState(true);
  const [showModal, setShowModal] = useState(false);
  const [editUser, setEditUser] = useState(null);
  const [form, setForm] = useState(EMPTY_FORM);
  const [errors, setErrors] = useState({});
  const [saving, setSaving] = useState(false);
  const [search, setSearch] = useState('');
  const [filterRole, setFilterRole] = useState('all');

  const fetchAll = useCallback(() => {
    setLoading(true);
    Promise.all([api.getUsers(), api.getPosts()])
      .then(([u, p]) => { setUsers(u); setPosts(p); })
      .catch(() => addToast(t('common.loadError'), 'error'))
      .finally(() => setLoading(false));
  }, [addToast, t]);

  useEffect(() => { fetchAll(); }, [fetchAll]);

  function openCreate() {
    setEditUser(null);
    setForm(EMPTY_FORM);
    setErrors({});
    setShowModal(true);
  }

  function openEdit(user) {
    setEditUser(user);
    setForm({
      name: user.name,
      email: user.email,
      password: '',
      role: user.role,
      post_id: user.post_id || '',
      preferred_language: user.preferred_language || 'en',
      is_active: user.is_active
    });
    setErrors({});
    setShowModal(true);
  }

  function setField(key, value) {
    setForm(f => ({ ...f, [key]: value }));
    setErrors(e => ({ ...e, [key]: undefined }));
  }

  function validate() {
    const errs = {};
    if (!form.name.trim()) errs.name = t('validation.required');
    if (!form.email.trim()) errs.email = t('validation.required');
    if (!editUser && !form.password.trim()) errs.password = t('validation.required');
    if (form.password.trim() && form.password.trim().length < 6) errs.password = t('parameters.pwTooShort');
    if (!form.role) errs.role = t('validation.required');
    return errs;
  }

  async function handleSave() {
    const errs = validate();
    if (Object.keys(errs).length > 0) { setErrors(errs); return; }

    setSaving(true);
    try {
      const payload = { ...form };
      payload.password = payload.password?.trim() || '';
      if (!payload.password) delete payload.password;
      if (!payload.post_id) payload.post_id = null;

      if (editUser) {
        await api.updateUser(editUser.id, payload);
        addToast(t('users.userUpdated'), 'success');
      } else {
        await api.createUser(payload);
        addToast(t('users.userCreated'), 'success');
      }
      setShowModal(false);
      fetchAll();
    } catch (err) {
      addToast(err.message, 'error');
    } finally {
      setSaving(false);
    }
  }

  async function handleToggleActive(user) {
    try {
      await api.updateUser(user.id, { is_active: user.is_active ? 0 : 1 });
      addToast(user.is_active ? t('users.deactivated') : t('users.activated'), 'success');
      fetchAll();
    } catch (err) {
      addToast(err.message, 'error');
    }
  }

  const filtered = users.filter(u => {
    const matchRole = filterRole === 'all' || u.role === filterRole;
    const q = search.toLowerCase();
    const matchSearch = !q || u.name?.toLowerCase().includes(q) || u.email?.toLowerCase().includes(q);
    return matchRole && matchSearch;
  });

  function postName(postId) {
    return posts.find(p => p.id === postId)?.name || '—';
  }

  function roleLabel(role) {
    return { admin: t('roles.admin'), reception: t('roles.reception'), translator: t('roles.translator'), senior: t('roles.senior') }[role] || role;
  }

  return (
    <>
      <div className="topbar">
        <span className="topbar-title">{t('nav.users')}</span>
        <div className="topbar-actions">
          <div className="search-bar">
            <span style={{ color: 'var(--text-3)' }}>🔍</span>
            <input
              placeholder={t('users.searchPlaceholder')}
              value={search}
              onChange={e => setSearch(e.target.value)}
            />
          </div>
          <select className="input" style={{ width: 140 }} value={filterRole} onChange={e => setFilterRole(e.target.value)}>
            <option value="all">{t('common.all')}</option>
            {ROLES.map(r => <option key={r} value={r}>{roleLabel(r)}</option>)}
          </select>
          <button className="btn btn-primary" onClick={openCreate}>
            + {t('users.addUser')}
          </button>
        </div>
      </div>

      <div className="page-body">
        {loading ? (
          <div className="empty-state"><p>{t('common.loading')}</p></div>
        ) : filtered.length === 0 ? (
          <div className="empty-state">
            <div className="empty-icon">👥</div>
            <p>{t('users.noUsers')}</p>
          </div>
        ) : (
          <div className="card" style={{ padding: 0 }}>
            <div className="table-wrap">
              <table>
                <thead>
                  <tr>
                    <th>#</th>
                    <th>{t('users.name')}</th>
                    <th>{t('users.email')}</th>
                    <th>{t('users.role')}</th>
                    <th>{t('users.post')}</th>
                    <th>{t('users.language')}</th>
                    <th>{t('users.status')}</th>
                    <th>{t('common.actions')}</th>
                  </tr>
                </thead>
                <tbody>
                  {filtered.map(user => (
                    <tr key={user.id}>
                      <td className="text-sm text-muted">{user.id}</td>
                      <td>
                        <div className="font-bold">{user.name}</div>
                      </td>
                      <td className="text-sm text-muted">{user.email}</td>
                      <td>
                        <span style={{
                          fontSize: 11, padding: '2px 8px', borderRadius: 4, fontWeight: 600,
                          background: user.role === 'admin'      ? 'rgba(139,92,246,0.15)' :
                                      user.role === 'reception'  ? 'rgba(249,115,22,0.15)' :
                                      user.role === 'senior'     ? 'rgba(16,185,129,0.15)' : 'var(--accent-dim)',
                          color: user.role === 'admin'      ? '#a78bfa' :
                                 user.role === 'reception'  ? 'var(--orange)' :
                                 user.role === 'senior'     ? 'var(--green)' : 'var(--accent)'
                        }}>
                          {roleLabel(user.role)}
                        </span>
                      </td>
                      <td className="text-sm text-muted">{postName(user.post_id)}</td>
                      <td className="text-sm text-muted">{user.preferred_language?.toUpperCase()}</td>
                      <td>
                        <span style={{
                          fontSize: 11, padding: '2px 8px', borderRadius: 4, fontWeight: 600,
                          background: user.is_active ? 'rgba(16,185,129,0.15)' : 'rgba(239,68,68,0.12)',
                          color: user.is_active ? 'var(--green)' : 'var(--red)'
                        }}>
                          {user.is_active ? t('users.active') : t('users.inactive')}
                        </span>
                      </td>
                      <td>
                        <div style={{ display: 'flex', gap: 6 }}>
                          <button className="btn btn-ghost btn-sm" onClick={() => openEdit(user)}>
                            {t('common.edit')}
                          </button>
                          <button
                            className="btn btn-ghost btn-sm"
                            style={{ color: user.is_active ? 'var(--red)' : 'var(--green)' }}
                            onClick={() => handleToggleActive(user)}
                          >
                            {user.is_active ? t('users.deactivate') : t('users.activate')}
                          </button>
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )}
      </div>

      {/* Create / Edit Modal */}
      {showModal && (
        <div className="modal-overlay" onClick={() => setShowModal(false)}>
          <div className="modal" style={{ maxWidth: 500 }} onClick={e => e.stopPropagation()}>
            <div className="modal-header">
              <h3>{editUser ? t('users.editUser') : t('users.createUser')}</h3>
              <button className="modal-close" onClick={() => setShowModal(false)}>✕</button>
            </div>
            <div className="modal-body">
              <div className="form-group">
                <label className="form-label">{t('users.name')} *</label>
                <input className={`input${errors.name ? ' input-error' : ''}`} type="text"
                  value={form.name} onChange={e => setField('name', e.target.value)} />
                {errors.name && <div className="form-error">{errors.name}</div>}
              </div>

              <div className="form-group">
                <label className="form-label">{t('users.email')} *</label>
                <input className={`input${errors.email ? ' input-error' : ''}`} type="email"
                  value={form.email} onChange={e => setField('email', e.target.value)} />
                {errors.email && <div className="form-error">{errors.email}</div>}
              </div>

              <div className="form-group">
                <label className="form-label">{t('users.password')} {editUser ? t('users.passwordOptional') : '*'}</label>
                <input className={`input${errors.password ? ' input-error' : ''}`} type="password"
                  placeholder={editUser ? t('users.passwordLeaveBlank') : ''}
                  value={form.password} onChange={e => setField('password', e.target.value)} />
                {errors.password && <div className="form-error">{errors.password}</div>}
              </div>

              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12 }}>
                <div className="form-group" style={{ margin: 0 }}>
                  <label className="form-label">{t('users.role')} *</label>
                  <select className="input" value={form.role} onChange={e => setField('role', e.target.value)}>
                    {ROLES.map(r => <option key={r} value={r}>{roleLabel(r)}</option>)}
                  </select>
                </div>
                <div className="form-group" style={{ margin: 0 }}>
                  <label className="form-label">{t('users.language')}</label>
                  <select className="input" value={form.preferred_language} onChange={e => setField('preferred_language', e.target.value)}>
                    <option value="en">English</option>
                    <option value="ar">Arabic</option>
                    <option value="fr">Français</option>
                  </select>
                </div>
              </div>
            </div>

            <div className="modal-footer">
              <button className="btn btn-ghost" onClick={() => setShowModal(false)}>{t('common.cancel')}</button>
              <button className="btn btn-primary" onClick={handleSave} disabled={saving}>
                {saving ? t('common.saving') : (editUser ? t('common.save') : t('users.createUser'))}
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  );
}
