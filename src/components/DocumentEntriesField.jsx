import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useSocket } from '../context/SocketContext';
import {
  DOCUMENT_FILE_ACCEPT,
  getDocumentEntryFiles,
  getDocumentEntryQuantity,
} from '../utils/documentTypes';
import { getPreferredScanner, setPreferredScanner as persistPreferredScanner } from '../utils/scannerConfig';

function getIpcBytes(bytes) {
  if (!bytes) return new Uint8Array();
  if (bytes instanceof Uint8Array) return bytes;
  if (bytes instanceof ArrayBuffer) return new Uint8Array(bytes);
  if (Array.isArray(bytes)) return new Uint8Array(bytes);
  if (bytes?.buffer instanceof ArrayBuffer) {
    return new Uint8Array(bytes.buffer, bytes.byteOffset || 0, bytes.byteLength || bytes.length || 0);
  }
  if (Array.isArray(bytes?.data)) return new Uint8Array(bytes.data);
  return new Uint8Array();
}

function appendIndexToFileName(fileName, index) {
  const safeName = String(fileName || 'scan.jpg');
  const dotIndex = safeName.lastIndexOf('.');
  if (dotIndex <= 0) return `${safeName}-${index + 1}`;
  return `${safeName.slice(0, dotIndex)}-${index + 1}${safeName.slice(dotIndex)}`;
}

export default function DocumentEntriesField({
  title,
  subtitle,
  entries,
  categories,
  itemsByCategory,
  onAddEntry,
  onRemoveEntry,
  onChangeEntry,
  error,
  disabled = false,
  addLabel = 'Add another document',
  embedded = false,
}) {
  const { t } = useTranslation();
  const { addToast } = useSocket();
  const fileInputRefs = useRef(new Map());
  const [pickerEntryIndex, setPickerEntryIndex] = useState(null);
  const [scanners, setScanners] = useState([]);
  const [scannersLoading, setScannersLoading] = useState(false);
  const [scannerError, setScannerError] = useState('');
  const [scanning, setScanning] = useState(false);
  const [scanSessionCount, setScanSessionCount] = useState(0);
  const [preferredScanner, setPreferredScannerState] = useState(() => getPreferredScanner());

  const canUseScannerCapture = Boolean(window.electronAPI?.listScanners && window.electronAPI?.scanDocument);
  const activePreferredScanner = useMemo(() => {
    if (!preferredScanner?.id) return null;
    return scanners.find((scanner) => String(scanner.id) === String(preferredScanner.id)) || preferredScanner;
  }, [preferredScanner, scanners]);

  useEffect(() => {
    if (pickerEntryIndex === null || !canUseScannerCapture) return;

    let cancelled = false;
    async function loadScanners() {
      setScannersLoading(true);
      setScannerError('');
      try {
        const result = await window.electronAPI.listScanners();
        if (cancelled) return;
        if (!result?.ok) {
          setScanners([]);
          setScannerError(result?.error || result?.message || t('tasks.scannerLoadFailed', 'Could not load scanners right now.'));
          return;
        }
        setScanners(Array.isArray(result.scanners) ? result.scanners : []);
        if (!result.supported) {
          setScannerError(result?.message || t('tasks.scannerUnsupported', 'Scanner capture is available only in the Windows desktop app.'));
        }
      } catch (loadError) {
        if (!cancelled) {
          setScanners([]);
          setScannerError(loadError.message || t('tasks.scannerLoadFailed', 'Could not load scanners right now.'));
        }
      } finally {
        if (!cancelled) setScannersLoading(false);
      }
    }

    loadScanners();
    return () => { cancelled = true; };
  }, [pickerEntryIndex, canUseScannerCapture, t]);

  function setFileInputRef(index, node) {
    if (node) {
      fileInputRefs.current.set(index, node);
      return;
    }
    fileInputRefs.current.delete(index);
  }

  function closePicker() {
    if (scanning) return;
    setPickerEntryIndex(null);
    setScannerError('');
    setScanSessionCount(0);
  }

  function openPicker(index) {
    setPreferredScannerState(getPreferredScanner());
    setPickerEntryIndex(index);
    setScannerError('');
    setScanSessionCount(0);
  }

  function handleScannerChange(event) {
    const scanner = scanners.find((item) => String(item.id) === String(event.target.value));
    if (!scanner) return;
    persistPreferredScanner(scanner);
    setPreferredScannerState(scanner);
    setScannerError('');
  }

  function handleComputerUpload() {
    if (pickerEntryIndex === null) return;
    const input = fileInputRefs.current.get(pickerEntryIndex);
    if (input) input.value = '';
    input?.click();
    closePicker();
  }

  async function handleScanUpload() {
    if (pickerEntryIndex === null || !window.electronAPI?.scanDocument) return;

    if (!preferredScanner?.id) {
      setScannerError(t('tasks.scannerChooseInSettings', 'Choose a scanner before starting.'));
      return;
    }

    setScanning(true);
    try {
      const result = await window.electronAPI.scanDocument({
        scannerId: preferredScanner.id,
        scannerName: preferredScanner.name,
      });

      if (!result?.ok) {
        throw new Error(
          result?.cancelled
            ? t('tasks.scanCancelled', 'The scan was cancelled.')
            : (result?.error || t('tasks.scanFailed', 'The scan did not finish successfully.')),
        );
      }

      const fileBytes = getIpcBytes(result.bytes);
      const existingFiles = getDocumentEntryFiles(entries[pickerEntryIndex]);
      const nextFile = new File(
        [fileBytes],
        result.fileName || appendIndexToFileName('scan.jpg', existingFiles.length),
        {
          type: result.mimeType || 'image/jpeg',
          lastModified: Date.now(),
        },
      );

      onChangeEntry(pickerEntryIndex, { files: [...existingFiles, nextFile] });
      setScanSessionCount((count) => count + 1);
      addToast(t('tasks.scanSuccess', 'Scanned file added'), 'success');
    } catch (scanError) {
      addToast(scanError.message, 'error');
    } finally {
      setScanning(false);
    }
  }

  const content = (
    <>
      <div className="card-header" style={{ marginBottom: 14 }}>
        <div>
          <div className="card-title">{title}</div>
          {subtitle ? <div className="card-subtitle">{subtitle}</div> : null}
        </div>
        <button type="button" className="btn btn-ghost btn-sm" onClick={onAddEntry} disabled={disabled}>
          + {addLabel}
        </button>
      </div>

      <div className="document-entry-stack">
        {entries.map((entry, index) => {
          const documentOptions = itemsByCategory.get(entry.category_key) || [];
          const selectedFiles = getDocumentEntryFiles(entry);
          const quantity = getDocumentEntryQuantity(entry) || 1;
          const isUploadReady = Boolean(entry.category_key && entry.document_type_id && quantity);

          return (
            <div key={`document-entry-${index}`} className="document-entry-row">
              <div className="document-entry-head">
                <strong>{t('tasks.documentEntryNumber', { index: index + 1, defaultValue: `Document ${index + 1}` })}</strong>
                <button
                  type="button"
                  className="btn btn-ghost btn-sm"
                  onClick={() => onRemoveEntry(index)}
                  disabled={disabled || entries.length === 1}
                >
                  {t('tasks.removeDocumentRow', 'Retirer')}
                </button>
              </div>

              <div className="document-entry-grid">
                <div className="form-group" style={{ margin: 0 }}>
                  <label className="form-label">{t('tasks.documentTypeLabel', 'Type de document')}</label>
                  <select
                    className="input"
                    value={entry.category_key}
                    onChange={(event) => onChangeEntry(index, {
                      category_key: event.target.value,
                      document_type_id: '',
                    })}
                    disabled={disabled}
                  >
                    <option value="">{t('tasks.chooseType', 'Choisir un type')}</option>
                    {categories.map((category) => (
                      <option key={category.key} value={category.key}>{category.label}</option>
                    ))}
                  </select>
                </div>

                <div className="form-group" style={{ margin: 0 }}>
                  <label className="form-label">{t('tasks.documentNameLabel', 'Nom du document')}</label>
                  <select
                    className="input"
                    value={entry.document_type_id}
                    onChange={(event) => onChangeEntry(index, {
                      document_type_id: event.target.value,
                    })}
                    disabled={disabled || !entry.category_key}
                  >
                    <option value="">
                      {entry.category_key
                        ? t('tasks.chooseDocument', 'Choisir un document')
                        : t('tasks.chooseTypeFirst', 'Choisir d’abord un type')}
                    </option>
                    {documentOptions.map((item) => (
                      <option key={item.id} value={item.id}>{item.name}</option>
                    ))}
                  </select>
                </div>

                <div className="form-group" style={{ margin: 0 }}>
                  <label className="form-label">{t('tasks.documentQuantityLabel', 'Nombre')}</label>
                  <input
                    className="input"
                    type="number"
                    min="1"
                    step="1"
                    value={quantity}
                    onChange={(event) => onChangeEntry(index, {
                      quantity: event.target.value,
                    })}
                    disabled={disabled}
                  />
                </div>

                <div className="form-group" style={{ margin: 0 }}>
                  <label className="form-label">
                    {quantity > 1 ? t('tasks.filesLabel', 'Fichiers') : t('tasks.fileLabel', 'Fichier')}
                  </label>
                  <input
                    key={`document-entry-file-${index}-${quantity}`}
                    ref={(node) => setFileInputRef(index, node)}
                    className="sr-only-file-input"
                    type="file"
                    accept={DOCUMENT_FILE_ACCEPT}
                    multiple
                    disabled={disabled}
                    onChange={(event) => onChangeEntry(index, {
                      files: Array.from(event.target.files || []),
                    })}
                  />
                  <div className="document-entry-upload-row">
                    <button
                      type="button"
                      className="btn btn-ghost btn-sm"
                      onClick={() => openPicker(index)}
                      disabled={disabled || !isUploadReady}
                    >
                      {selectedFiles.length > 0
                        ? t('tasks.changeSelectedFiles', 'Change selected files')
                        : t('tasks.scanOrUpload', 'Scan or upload')}
                    </button>
                    {selectedFiles.length > 0 ? (
                      <button
                        type="button"
                        className="btn btn-ghost btn-sm"
                        onClick={() => onChangeEntry(index, { files: [] })}
                        disabled={disabled}
                      >
                        {t('common.clear', 'Clear')}
                      </button>
                    ) : null}
                  </div>
                  <div className="form-hint" style={{ marginTop: 6 }}>
                    {!isUploadReady
                      ? t('tasks.completeDocumentBeforeUpload', 'Choose the type and document name before adding files.')
                      : selectedFiles.length > 0
                        ? t('tasks.filesSelectedCount', { count: selectedFiles.length, defaultValue: '{{count}} file(s) selected' })
                        : t('tasks.uploadSourceHint', 'Choose files from the computer or scan them from the configured printer.')}
                  </div>
                </div>
              </div>

              {selectedFiles.length > 0 ? (
                <div className="document-entry-files">
                  {selectedFiles.map((file, fileIndex) => (
                    <div
                      key={`${file.name}-${file.size}-${file.lastModified || fileIndex}`}
                      className="document-entry-file"
                    >
                      <span>{file.name}</span>
                      <span>{`${(file.size / 1024).toFixed(1)} KB`}</span>
                    </div>
                  ))}
                </div>
              ) : null}
            </div>
          );
        })}
      </div>

      <div className="form-hint" style={{ marginTop: 12 }}>
        {t('tasks.documentEntryHint', 'Each row can hold one document type. Files are optional, and one row can contain several PDF or image scans.')}
      </div>
      {error ? <div className="form-error" style={{ marginTop: 8 }}>{error}</div> : null}

      {pickerEntryIndex !== null ? (
        <div className="modal-overlay" onClick={closePicker}>
          <div className="modal" onClick={(event) => event.stopPropagation()} style={{ maxWidth: 560 }}>
            <div className="modal-header">
              <div>
                <div className="modal-title">{t('tasks.chooseUploadSourceTitle', 'Choose how to add the file')}</div>
                <div className="card-subtitle">
                  {t('tasks.chooseUploadSourceSubtitle', 'Choose files from the computer, or scan as many pages and sides as needed.')}
                </div>
              </div>
              <button className="modal-close" type="button" onClick={closePicker}>✕</button>
            </div>

            <div className="modal-body document-upload-modal-body">
              <div className="document-upload-choice">
                <div>
                  <strong>{t('tasks.uploadFromComputer', 'Upload from computer')}</strong>
                  <p>{t('tasks.uploadFromComputerHint', 'Keep the current behavior and choose the file from this PC.')}</p>
                </div>
                <button className="btn btn-primary" type="button" onClick={handleComputerUpload} disabled={scanning}>
                  {t('tasks.selectFromComputer', 'Choose files')}
                </button>
              </div>

              <div className="document-upload-choice">
                <div>
                  <strong>{t('tasks.scanFromScanner', 'Scan from printer')}</strong>
                  <p>
                    {activePreferredScanner?.name
                      ? t('tasks.scanFromScannerHint', { name: activePreferredScanner.name, defaultValue: `Use the configured scanner: ${activePreferredScanner.name}` })
                      : t('tasks.scanFromScannerNeedsConfig', 'Choose a connected scanner below before starting.')}
                  </p>
                  {scannersLoading ? (
                    <div className="form-hint">{t('tasks.loadingScanners', 'Loading scanners...')}</div>
                  ) : scanners.length > 0 ? (
                    <div className="form-group" style={{ marginTop: 12, marginBottom: 0 }}>
                      <label className="form-label" htmlFor={`task-scanner-${pickerEntryIndex}`}>
                        {t('tasks.chooseScanner', 'Scanner')}
                      </label>
                      <select
                        id={`task-scanner-${pickerEntryIndex}`}
                        className="input"
                        value={preferredScanner?.id || ''}
                        onChange={handleScannerChange}
                        disabled={scanning}
                      >
                        {!preferredScanner?.id ? (
                          <option value="" disabled>{t('tasks.selectScanner', 'Choose a scanner')}</option>
                        ) : null}
                        {!scanners.some((scanner) => String(scanner.id) === String(preferredScanner?.id)) && preferredScanner?.id ? (
                          <option value={preferredScanner.id}>{preferredScanner.name || preferredScanner.id}</option>
                        ) : null}
                        {scanners.map((scanner) => (
                          <option key={scanner.id || scanner.name} value={scanner.id}>
                            {scanner.name || t('parameters.unnamedScanner', 'Unnamed scanner')}
                          </option>
                        ))}
                      </select>
                      <div className="form-hint" style={{ marginTop: 6 }}>
                        {t('tasks.scannerDetectedCount', { count: scanners.length, defaultValue: '{{count}} scanner(s) detected on this computer' })}
                      </div>
                    </div>
                  ) : null}
                  {scanSessionCount > 0 ? (
                    <div className="form-hint" style={{ marginTop: 10 }}>
                      {t('tasks.scanSessionHint', {
                        count: scanSessionCount,
                        defaultValue: '{{count}} page(s) added. Place the next page or turn the document over, then scan again.',
                      })}
                    </div>
                  ) : null}
                  {scannerError ? <div className="form-error" style={{ marginTop: 8 }}>{scannerError}</div> : null}
                </div>
                <button
                  className="btn btn-secondary"
                  type="button"
                  onClick={handleScanUpload}
                  disabled={!canUseScannerCapture || scannersLoading || scanning || !preferredScanner?.id}
                >
                  {scanning
                    ? t('tasks.scanning', 'Scanning...')
                    : scanSessionCount > 0
                      ? t('tasks.scanAnotherPage', 'Scan another page')
                      : t('tasks.startScan', 'Start scan')}
                </button>
              </div>
            </div>

            <div className="modal-footer">
              <button className="btn btn-ghost" type="button" onClick={closePicker} disabled={scanning}>
                {scanSessionCount > 0 ? t('tasks.finishScanning', 'Finish scanning') : t('common.cancel')}
              </button>
            </div>
          </div>
        </div>
      ) : null}
    </>
  );

  if (embedded) {
    return <div>{content}</div>;
  }

  return (
    <div className="card" style={{ padding: 18 }}>
      {content}
    </div>
  );
}
