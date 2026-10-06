import React, { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { apiFetch } from '../api';
import { getPreferredScanner, setPreferredScanner } from '../utils/scannerConfig';

export function expenseFormData(form, files, removedIds = []) {
  const data = new FormData();
  Object.entries(form).forEach(([key, value]) => data.append(key, value));
  files.forEach(file => data.append('files', file));
  data.append('removed_file_ids', JSON.stringify(removedIds));
  return data;
}

export default function InvoiceAttachments({ files, onChange, existing = [], removedIds = [], onRemoveExisting,
  expenseId, readOnly = false, disabled = false }) {
  const { t } = useTranslation();
  const [scanners, setScanners] = useState([]);
  const [selected, setSelected] = useState(() => getPreferredScanner()?.id || '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const desktopScanner = Boolean(window.electronAPI?.listScanners && window.electronAPI?.scanDocument);
  useEffect(() => {
    if (readOnly || !desktopScanner) return;
    let active = true;
    window.electronAPI.listScanners().then(result => {
      if (!active) return;
      setScanners(result.scanners || []);
      if (!result.supported) setError(result.message || t('tasks.scannerUnsupported'));
      else if (!result.ok) setError(result.error || t('tasks.scannerLoadFailed'));
    }).catch(err => { if (active) setError(err.message); });
    return () => { active = false; };
  }, [desktopScanner, readOnly, t]);

  async function scan() {
    setBusy(true); setError('');
    try {
      const scanner = scanners.find(item => String(item.id) === String(selected));
      if (!scanner) throw new Error(t('tasks.selectScanner'));
      setPreferredScanner(scanner);
      const result = await window.electronAPI.scanDocument({ scannerId: scanner.id, scannerName: scanner.name });
      if (!result.ok) { if (result.cancelled) return; throw new Error(result.error || t('tasks.scanFailed')); }
      const bytes = Array.isArray(result.bytes?.data) ? new Uint8Array(result.bytes.data) : new Uint8Array(result.bytes);
      onChange([...files, new File([bytes], result.fileName || `invoice-${Date.now()}.jpg`, { type: result.mimeType || 'image/jpeg' })]);
    } catch (err) { setError(err.message); }
    finally { setBusy(false); }
  }

  async function download(file) {
    setError('');
    try {
      const response = await apiFetch(`/caisse/expenses/${expenseId}/files/${file.id}`);
      if (!response.ok) throw new Error(t('common.loadError'));
      const url = URL.createObjectURL(await response.blob());
      const link = document.createElement('a'); link.href = url; link.download = file.file_name;
      document.body.appendChild(link); link.click(); link.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (err) { setError(err.message); }
  }

  return <div className="invoice-attachments">
    <label className="form-label">{t('expenses.invoices')}</label>
    {existing.filter(file => !removedIds.includes(file.id)).map(file => <div className="document-entry-file" key={file.id}>
      <button type="button" className="btn btn-ghost btn-sm" onClick={() => download(file)}>{file.file_name} ↓</button>
      {!readOnly && <button type="button" className="btn btn-ghost btn-sm" disabled={disabled || busy}
        onClick={() => onRemoveExisting?.(file.id)} aria-label={t('common.remove')}>✕</button>}
    </div>)}
    {files.map((file, index) => <div className="document-entry-file" key={`${index}-${file.name}`}>
      <span>{file.name}</span><button type="button" className="btn btn-ghost btn-sm" disabled={disabled || busy}
        onClick={() => onChange(files.filter((_, i) => i !== index))} aria-label={t('common.remove')}>✕</button>
    </div>)}
    {!readOnly && <>
      <input className="input" type="file" multiple accept=".pdf,.jpg,.jpeg,.png,.tif,.tiff,.bmp,.webp"
        disabled={disabled || busy} onChange={e => { onChange([...files, ...Array.from(e.target.files || [])]); e.target.value = ''; }} />
      {desktopScanner && scanners.length > 0 && <div style={{ display: 'flex', gap: 8, marginTop: 8 }}>
        <select className="input" aria-label={t('tasks.selectScanner')} value={selected} disabled={disabled || busy}
          onChange={e => setSelected(e.target.value)}>
          <option value="">{t('tasks.selectScanner')}</option>
          {scanners.map(scanner => <option key={scanner.id} value={scanner.id}>{scanner.name}</option>)}
        </select>
        <button type="button" className="btn btn-ghost" onClick={scan} disabled={disabled || busy || !selected}>
          {busy ? t('tasks.scanning') : t('tasks.scanFromScanner')}
        </button>
      </div>}
      <div className="form-hint">{t('expenses.invoiceHint')}</div>
    </>}
    {readOnly && !existing.length && <div className="form-hint">{t('expenses.noInvoices')}</div>}
    {error && <div role="alert" className="form-error">{error}</div>}
  </div>;
}
