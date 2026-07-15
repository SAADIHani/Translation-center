import React from 'react';
import { DOCUMENT_FILE_ACCEPT } from '../utils/documentTypes';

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
          return (
            <div key={`document-entry-${index}`} className="document-entry-row">
              <div className="document-entry-head">
                <strong>{`Document ${index + 1}`}</strong>
                <button
                  type="button"
                  className="btn btn-ghost btn-sm"
                  onClick={() => onRemoveEntry(index)}
                  disabled={disabled || entries.length === 1}
                >
                  Remove
                </button>
              </div>

              <div className="document-entry-grid">
                <div className="form-group" style={{ margin: 0 }}>
                  <label className="form-label">Document type</label>
                  <select
                    className="input"
                    value={entry.category_key}
                    onChange={(event) => onChangeEntry(index, {
                      category_key: event.target.value,
                      document_type_id: '',
                    })}
                    disabled={disabled}
                  >
                    <option value="">Choose a type</option>
                    {categories.map((category) => (
                      <option key={category.key} value={category.key}>{category.label}</option>
                    ))}
                  </select>
                </div>

                <div className="form-group" style={{ margin: 0 }}>
                  <label className="form-label">Document name</label>
                  <select
                    className="input"
                    value={entry.document_type_id}
                    onChange={(event) => onChangeEntry(index, {
                      document_type_id: event.target.value,
                    })}
                    disabled={disabled || !entry.category_key}
                  >
                    <option value="">
                      {entry.category_key ? 'Choose a document' : 'Choose a type first'}
                    </option>
                    {documentOptions.map((item) => (
                      <option key={item.id} value={item.id}>{item.name}</option>
                    ))}
                  </select>
                </div>

                <div className="form-group" style={{ margin: 0 }}>
                  <label className="form-label">File</label>
                  <input
                    className="input"
                    type="file"
                    accept={DOCUMENT_FILE_ACCEPT}
                    disabled={disabled}
                    onChange={(event) => onChangeEntry(index, {
                      file: event.target.files?.[0] || null,
                    })}
                  />
                </div>
              </div>

              {entry.file ? (
                <div className="document-entry-file">
                  <span>{entry.file.name}</span>
                  <span>{`${(entry.file.size / 1024).toFixed(1)} KB`}</span>
                </div>
              ) : null}
            </div>
          );
        })}
      </div>

      <div className="form-hint" style={{ marginTop: 12 }}>
        One row = one uploaded original document. Choose the type first, then the document name, then the file.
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
