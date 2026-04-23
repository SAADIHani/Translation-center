import React, { useState, useRef } from 'react';
import { useNavigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { api } from '../api';
import { useSocket } from '../context/SocketContext';

const LANGUAGES = [
  'Arabic', 'French', 'English', 'Spanish', 'German', 'Italian',
  'Portuguese', 'Russian', 'Chinese', 'Japanese', 'Turkish', 'Dutch'
];

export default function NewTaskPage() {
  const { t } = useTranslation();
  const { addToast } = useSocket();
  const navigate = useNavigate();
  const fileRef = useRef(null);
  const currency = t('common.currency');

  const [form, setForm] = useState({
    client_name: '',
    source_language: '',
    target_language: '',
    deadline: '',
    notes: '',
    total_price: '',
    advance_amount: '',
  });
  const [file, setFile] = useState(null);
  const [loading, setLoading] = useState(false);
  const [errors, setErrors] = useState({});

  const totalPrice = parseFloat(form.total_price) || 0;
  const advanceAmount = parseFloat(form.advance_amount) || 0;
  const remainingAmount = Math.max(totalPrice - advanceAmount, 0);

  function setField(key, value) {
    setForm(f => ({ ...f, [key]: value }));
    setErrors(e => ({ ...e, [key]: undefined }));
  }

  function validate() {
    const errs = {};
    if (!form.client_name.trim()) errs.client_name = t('validation.required');
    if (!form.source_language) errs.source_language = t('validation.required');
    if (!form.target_language) errs.target_language = t('validation.required');
    if (!form.deadline) errs.deadline = t('validation.required');
    if (form.total_price === '' || parseFloat(form.total_price) <= 0) errs.total_price = t('tasks.totalPriceRequired');
    if (form.source_language && form.target_language && form.source_language === form.target_language) {
      errs.target_language = t('validation.sameLanguage');
    }
    return errs;
  }

  async function handleSubmit(e) {
    e.preventDefault();
    const errs = validate();
    if (Object.keys(errs).length > 0) { setErrors(errs); return; }

    setLoading(true);
    try {
      const formData = new FormData();
      Object.entries(form).forEach(([k, v]) => formData.append(k, v));
      if (file) formData.append('file', file);

      const result = await api.createTask(formData);
      addToast(t('tasks.taskCreated'), 'success');
      navigate(`/tasks/${result.id}`);
    } catch (err) {
      addToast(err.message, 'error');
    } finally {
      setLoading(false);
    }
  }

  // Calculate min datetime for deadline (now)
  const now = new Date();
  now.setMinutes(now.getMinutes() - now.getTimezoneOffset());
  const minDatetime = now.toISOString().slice(0, 16);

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
        <div style={{ maxWidth: 1180, margin: '0 auto' }}>
          <form className="card" onSubmit={handleSubmit}>
            <div className="card-header" style={{ marginBottom: 18 }}>
              <div>
                <div className="card-title">{t('tasks.newTaskTitle')}</div>
                <div className="card-subtitle">{t('tasks.newTaskSubtitle')}</div>
              </div>
            </div>

            <div style={{ display: 'grid', gridTemplateColumns: 'minmax(0, 1.5fr) minmax(300px, 0.9fr)', gap: 22, alignItems: 'start' }}>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 18 }}>
                <div className="card" style={{ padding: 18 }}>
                  <div className="card-title" style={{ marginBottom: 14 }}>{t('tasks.taskInfo')}</div>

                  <div className="form-group">
                    <label className="form-label">{t('tasks.clientName')} *</label>
                    <input
                      className={`input${errors.client_name ? ' input-error' : ''}`}
                      type="text"
                      placeholder={t('tasks.clientName')}
                      value={form.client_name}
                      onChange={e => setField('client_name', e.target.value)}
                    />
                    {errors.client_name && <div className="form-error">{errors.client_name}</div>}
                  </div>

                  <div style={{ display: 'grid', gridTemplateColumns: '1fr auto 1fr', gap: 12, alignItems: 'end' }}>
                    <div className="form-group" style={{ margin: 0 }}>
                      <label className="form-label">{t('tasks.sourceLanguage')} *</label>
                      <select
                        className={`input${errors.source_language ? ' input-error' : ''}`}
                        value={form.source_language}
                        onChange={e => setField('source_language', e.target.value)}
                      >
                        <option value="">{t('tasks.selectLanguage')}</option>
                        {LANGUAGES.map(l => <option key={l} value={l}>{l}</option>)}
                      </select>
                      {errors.source_language && <div className="form-error">{errors.source_language}</div>}
                    </div>

                    <div style={{
                      color: 'var(--accent)', fontSize: 20, paddingBottom: 8, textAlign: 'center',
                      width: 44, height: 44, display: 'flex', alignItems: 'center', justifyContent: 'center',
                      borderRadius: 14, background: 'var(--accent-soft)', border: '1px solid rgba(101,179,255,0.22)'
                    }}>→</div>

                    <div className="form-group" style={{ margin: 0 }}>
                      <label className="form-label">{t('tasks.targetLanguage')} *</label>
                      <select
                        className={`input${errors.target_language ? ' input-error' : ''}`}
                        value={form.target_language}
                        onChange={e => setField('target_language', e.target.value)}
                      >
                        <option value="">{t('tasks.selectLanguage')}</option>
                        {LANGUAGES.map(l => <option key={l} value={l}>{l}</option>)}
                      </select>
                      {errors.target_language && <div className="form-error">{errors.target_language}</div>}
                    </div>
                  </div>

                  <div className="form-group" style={{ marginTop: 14 }}>
                    <label className="form-label">{t('tasks.deadline')} *</label>
                    <div className={`datetime-field${errors.deadline ? ' datetime-field-error' : ''}`}>
                      <span className="datetime-field-icon" aria-hidden="true">🗓</span>
                      <input
                        className={`input datetime-input${errors.deadline ? ' input-error' : ''}`}
                        type="datetime-local"
                        min={minDatetime}
                        value={form.deadline}
                        onChange={e => setField('deadline', e.target.value)}
                      />
                    </div>
                    {errors.deadline && <div className="form-error">{errors.deadline}</div>}
                  </div>

                  <div className="form-group" style={{ marginTop: 14, marginBottom: 0 }}>
                    <label className="form-label">{t('tasks.notes')}</label>
                    <textarea
                      className="input"
                      rows={4}
                      placeholder={t('tasks.notes')}
                      value={form.notes}
                      onChange={e => setField('notes', e.target.value)}
                      style={{ resize: 'vertical' }}
                    />
                  </div>
                </div>

                <div className="card" style={{ padding: 18 }}>
                  <div className="card-title" style={{ marginBottom: 14 }}>{t('tasks.uploadFile')}</div>
                  <div
                    className="file-drop"
                    style={{ minHeight: 220, display: 'flex', alignItems: 'center', justifyContent: 'center' }}
                    onClick={() => fileRef.current?.click()}
                    onDragOver={e => e.preventDefault()}
                    onDrop={e => {
                      e.preventDefault();
                      const dropped = e.dataTransfer.files[0];
                      if (dropped) setFile(dropped);
                    }}
                  >
                    {file ? (
                      <div style={{ display: 'flex', alignItems: 'center', gap: 14, width: '100%' }}>
                        <div style={{ width: 56, height: 56, borderRadius: 18, display: 'flex', alignItems: 'center', justifyContent: 'center', background: 'var(--accent-soft)', color: 'var(--accent)', fontSize: 24 }}>📄</div>
                        <div>
                          <div style={{ fontSize: 14, fontWeight: 700, color: 'var(--text-1)' }}>{file.name}</div>
                          <div style={{ fontSize: 12, color: 'var(--text-3)', marginTop: 2 }}>{(file.size / 1024).toFixed(1)} KB</div>
                        </div>
                        <button
                          type="button"
                          className="btn btn-ghost btn-sm"
                          style={{ marginLeft: 'auto' }}
                          onClick={e => { e.stopPropagation(); setFile(null); }}
                        >
                          ✕
                        </button>
                      </div>
                    ) : (
                      <div style={{ textAlign: 'center', maxWidth: 420 }}>
                        <div style={{ width: 72, height: 72, margin: '0 auto 14px', borderRadius: 22, display: 'flex', alignItems: 'center', justifyContent: 'center', background: 'var(--accent-soft)', color: 'var(--accent)', fontSize: 34 }}>⬆</div>
                        <div style={{ fontSize: 16, fontWeight: 700, color: 'var(--text-1)', marginBottom: 6 }}>{t('tasks.dropFile')}</div>
                        <div style={{ fontSize: 12, color: 'var(--text-3)' }}>{t('tasks.supportedFormats')}</div>
                      </div>
                    )}
                  </div>
                  <input
                    ref={fileRef}
                    type="file"
                    accept=".docx,.doc,.pdf,.txt,.odt"
                    style={{ display: 'none' }}
                    onChange={e => setFile(e.target.files[0])}
                  />
                </div>
              </div>

              <div style={{ display: 'flex', flexDirection: 'column', gap: 18, position: 'sticky', top: 12 }}>
                <div className="card" style={{ padding: 18 }}>
                  <div className="card-title" style={{ marginBottom: 14 }}>Pricing</div>
                  <div className="form-group">
                    <label className="form-label">{t('tasks.totalPrice')} ({currency}) *</label>
                    <input
                      className={`input${errors.total_price ? ' input-error' : ''}`}
                      type="number"
                      min="0"
                      step="100"
                      placeholder={t('tasks.totalPrice')}
                      value={form.total_price}
                      onChange={e => setField('total_price', e.target.value)}
                    />
                    {errors.total_price && <div className="form-error">{errors.total_price}</div>}
                  </div>

                  <div className="form-group" style={{ marginBottom: 0 }}>
                    <label className="form-label">{t('tasks.advanceAmount')} ({currency})</label>
                    <input
                      className="input"
                      type="number"
                      min="0"
                      step="100"
                      placeholder={t('tasks.advanceAmount')}
                      value={form.advance_amount}
                      onChange={e => setField('advance_amount', e.target.value)}
                    />
                  </div>

                  <div style={{ display: 'grid', gap: 10, marginTop: 16 }}>
                    <div className="data-panel">
                      <div className="hero-meta-label">{t('tasks.totalPrice')}</div>
                      <div className="hero-meta-value">{totalPrice.toLocaleString()} {currency}</div>
                    </div>
                    <div className="data-panel">
                      <div className="hero-meta-label">{t('tasks.advanceAmount')}</div>
                      <div className="hero-meta-value" style={{ color: 'var(--green)' }}>{advanceAmount.toLocaleString()} {currency}</div>
                    </div>
                    <div className="data-panel">
                      <div className="hero-meta-label">{t('tasks.remaining')}</div>
                      <div className="hero-meta-value" style={{ color: remainingAmount > 0 ? 'var(--yellow)' : 'var(--green)' }}>{remainingAmount.toLocaleString()} {currency}</div>
                    </div>
                  </div>
                </div>

                <div className="card" style={{ padding: 18 }}>
                  <div className="card-title" style={{ marginBottom: 12 }}>{t('tasks.readyToCreate')}</div>
                  <div style={{ fontSize: 13, color: 'var(--text-2)', lineHeight: 1.8, marginBottom: 16 }}>
                    {t('tasks.readyToCreateSubtitle')}
                  </div>
                  <div style={{ display: 'flex', gap: 12, justifyContent: 'flex-end' }}>
                    <button type="button" className="btn btn-ghost" onClick={() => navigate('/tasks')}>
                      {t('common.cancel')}
                    </button>
                    <button type="submit" className="btn btn-primary" disabled={loading}>
                      {loading ? t('common.saving') : t('tasks.createTask')}
                    </button>
                  </div>
                </div>
              </div>
            </div>
          </form>
        </div>
      </div>
    </>
  );
}
