import React, { useId, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';

function normalizeSearchValue(value) {
  return String(value || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
}

function SearchIcon() {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false">
      <circle cx="10.8" cy="10.8" r="6.3" fill="none" stroke="currentColor" strokeWidth="1.9" />
      <path d="m15.5 15.5 4.1 4.1" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" />
    </svg>
  );
}

export default function SavedClientPicker({ clients = [], value, onSelect, error, compact = false }) {
  const { t } = useTranslation();
  const [search, setSearch] = useState('');
  const [open, setOpen] = useState(false);
  const resultsId = useId();
  const selectedClient = clients.find((client) => String(client.id) === String(value));
  const normalizedSearch = normalizeSearchValue(search);

  const filteredClients = useMemo(() => {
    if (!normalizedSearch) return clients;

    return clients.filter((client) => {
      const searchableText = normalizeSearchValue([
        client.full_name,
        client.phone,
        client.phone2,
        client.email,
      ].filter(Boolean).join(' '));
      const compactPhone = normalizeSearchValue(client.phone).replace(/\s+/g, '');
      return searchableText.includes(normalizedSearch)
        || compactPhone.includes(normalizedSearch.replace(/\s+/g, ''));
    });
  }, [clients, normalizedSearch]);

  const countLabel = normalizedSearch
    ? t('clients.searchResults', {
        count: filteredClients.length,
        total: clients.length,
        defaultValue: '{{count}} of {{total}} clients',
      })
    : clients.length === 1
      ? t('clients.availableCountOne', '1 saved client available')
      : t('clients.availableCountMany', {
          count: clients.length,
          defaultValue: '{{count}} saved clients available',
        });

  return (
    <div className={`saved-client-picker${compact ? ' saved-client-picker-compact' : ''}${error ? ' saved-client-picker-error' : ''}`}
      onBlur={(event) => {
        if (compact && !event.currentTarget.contains(event.relatedTarget)) setOpen(false);
      }}>
      <div className="saved-client-search">
        <span className="saved-client-search-icon"><SearchIcon /></span>
        <input
          type="search"
          value={compact && !open && selectedClient ? selectedClient.full_name : search}
          onChange={(event) => {
            setSearch(event.target.value);
            if (compact) setOpen(true);
          }}
          onFocus={() => setOpen(true)}
          onKeyDown={(event) => {
            if (compact && open && event.key === 'Escape') {
              event.preventDefault();
              event.stopPropagation();
              setOpen(false);
            }
          }}
          placeholder={t('clients.search', 'Search clients')}
          aria-label={t('clients.search', 'Search clients')}
          autoComplete="off"
          role={compact ? 'combobox' : undefined}
          aria-expanded={compact ? open : undefined}
          aria-controls={compact && open ? resultsId : undefined}
          aria-autocomplete={compact ? 'list' : undefined}
        />
        {search ? (
          <button
            type="button"
            className="saved-client-search-clear"
            onClick={() => setSearch('')}
            aria-label={t('common.clear', 'Clear')}
          >
            ×
          </button>
        ) : null}
      </div>

      {(!compact || open) && (
        <div className={compact ? 'saved-client-dropdown' : undefined}>
          <div className="saved-client-picker-count">{countLabel}</div>

          {filteredClients.length > 0 ? (
            <div id={resultsId} className="saved-client-results" role={compact ? 'listbox' : undefined} aria-label={t('clients.selectExisting', 'Choose a saved client')}>
              {filteredClients.map((client) => {
                const isSelected = String(client.id) === String(value);
                const contactDetails = [client.phone, client.phone2, client.email].filter(Boolean);

                return (
                  <button
                    key={client.id}
                    type="button"
                    className={`saved-client-option${isSelected ? ' selected' : ''}${client.is_blacklisted ? ' blocked' : ''}`}
                    onMouseDown={(event) => { if (compact) event.preventDefault(); }}
                    onClick={() => {
                      onSelect(String(client.id));
                      if (compact) {
                        setSearch('');
                        setOpen(false);
                      }
                    }}
                    role={compact ? 'option' : undefined}
                    aria-selected={compact ? isSelected : undefined}
                    aria-pressed={compact ? undefined : isSelected}
                  >
                    <span className="saved-client-option-marker" aria-hidden="true" />
                    <span className="saved-client-option-copy">
                      <span className="saved-client-option-name">{client.full_name}</span>
                      {contactDetails.length > 0 ? (
                        <span className="saved-client-option-meta">{contactDetails.join(' · ')}</span>
                      ) : null}
                    </span>
                    {client.is_blacklisted ? (
                      <span className="saved-client-blocked-badge">{t('clients.blacklistedShort', 'Blocked')}</span>
                    ) : null}
                    {isSelected ? <span className="saved-client-selected-mark" aria-hidden="true">✓</span> : null}
                  </button>
                );
              })}
            </div>
          ) : (
            <div id={resultsId} className="saved-client-no-results" role={compact ? 'listbox' : undefined} aria-label={t('clients.selectExisting', 'Choose a saved client')}>
              <SearchIcon />
              <span>{t('clients.empty', 'No clients found')}</span>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
