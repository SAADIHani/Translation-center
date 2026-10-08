import React, { useId, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';

function normalizeName(value) {
  return String(value || '').normalize('NFD').replace(/[\u0300-\u036f\u064b-\u065f\u0670]/g, '')
    .toLowerCase().replace(/\s+/g, ' ').trim();
}

export default function ClientNameInput({ clients = [], onSelect, suggestionsEnabled = true, value, onChange, ...inputProps }) {
  const { t } = useTranslation();
  const listId = useId();
  const [open, setOpen] = useState(false);
  const [activeId, setActiveId] = useState(null);
  const matches = useMemo(() => {
    const query = normalizeName(value);
    if (!suggestionsEnabled || !query) return [];
    const words = query.split(' ');
    return clients.filter((client) => {
      const name = normalizeName(client.full_name);
      return words.every((word) => name.includes(word));
    });
  }, [clients, suggestionsEnabled, value]);
  const expanded = open && !inputProps.disabled && matches.length > 0;
  const activeIndex = matches.findIndex((client) => client.id === activeId);

  function select(client) {
    setOpen(false);
    setActiveId(null);
    onSelect(String(client.id));
  }

  function handleKeyDown(event) {
    if (event.nativeEvent.isComposing) return;
    if (event.key === 'Escape' && expanded) {
      event.preventDefault();
      event.stopPropagation();
      setOpen(false);
      setActiveId(null);
    } else if (matches.length && ['ArrowDown', 'ArrowUp'].includes(event.key)) {
      event.preventDefault();
      setOpen(true);
      const nextIndex = event.key === 'ArrowDown'
        ? (activeIndex + 1) % matches.length
        : (activeIndex < 0 ? matches.length - 1 : (activeIndex - 1 + matches.length) % matches.length);
      setActiveId(matches[nextIndex].id);
      document.getElementById(`${listId}-${matches[nextIndex].id}`)?.scrollIntoView({ block: 'nearest' });
    } else if (event.key === 'Enter' && expanded && activeIndex >= 0) {
      event.preventDefault();
      select(matches[activeIndex]);
    }
  }

  return (
    <div className="client-name-input" onBlur={(event) => {
      if (!event.currentTarget.contains(event.relatedTarget)) {
        setOpen(false);
        setActiveId(null);
      }
    }}>
      <input
        {...inputProps}
        value={value}
        onChange={(event) => {
          setOpen(true);
          setActiveId(null);
          onChange(event);
        }}
        onFocus={() => setOpen(true)}
        onKeyDown={handleKeyDown}
        autoComplete="off"
        role={suggestionsEnabled ? 'combobox' : undefined}
        aria-autocomplete={suggestionsEnabled ? 'list' : undefined}
        aria-expanded={suggestionsEnabled ? expanded : undefined}
        aria-controls={expanded ? listId : undefined}
        aria-activedescendant={expanded && activeIndex >= 0 ? `${listId}-${activeId}` : undefined}
      />
      {expanded && (
        <div className="saved-client-picker client-name-suggestions">
          <div className="client-name-suggestions-hint">
            {t('clients.nameMatchHint', 'A saved client matches this name. Select one to use their profile, or keep typing to create a new client.')}
          </div>
          <div id={listId} className="saved-client-results" role="listbox" aria-label={t('clients.selectExisting', 'Choose a saved client')}>
            {matches.map((client) => (
              <button
                key={client.id}
                id={`${listId}-${client.id}`}
                type="button"
                role="option"
                tabIndex={-1}
                aria-selected={client.id === activeId}
                className={`saved-client-option${client.id === activeId ? ' selected' : ''}${client.is_blacklisted ? ' blocked' : ''}`}
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => select(client)}
              >
                <span className="saved-client-option-marker" aria-hidden="true" />
                <span className="saved-client-option-copy">
                  <span className="saved-client-option-name">{client.full_name}</span>
                  <span className="saved-client-option-meta">{[client.phone, client.phone2, client.email].filter(Boolean).join(' · ')}</span>
                </span>
                {client.is_blacklisted && <span className="saved-client-blocked-badge">{t('clients.blacklistedShort', 'Blocked')}</span>}
              </button>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
