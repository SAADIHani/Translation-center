import React from 'react';
import { useTranslation } from 'react-i18next';
import {
  DOCUMENT_FILE_ACCEPT,
  getDocumentEntryFiles,
  getDocumentEntryQuantity,
} from '../utils/documentTypes';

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
                      files: [],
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
                    className="input"
                    type="file"
                    accept={DOCUMENT_FILE_ACCEPT}
                    multiple={quantity > 1}
                    disabled={disabled}
                    onChange={(event) => onChangeEntry(index, {
                      files: Array.from(event.target.files || []),
                    })}
                  />
                  {quantity > 1 ? (
                    <div className="form-hint" style={{ marginTop: 6 }}>
                      {t('tasks.documentMultiFileHint', { count: quantity, defaultValue: `Select ${quantity} files for this document` })}
                    </div>
                  ) : null}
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
        {t('tasks.documentEntryHint', 'Each row can represent one document type with a quantity. When the quantity is greater than 1, select the same number of files.')}
      </div>
      {error ? <div className="form-error" style={{ marginTop: 8 }}>{error}</div> : null}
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
