import React, { useMemo, useState } from 'react';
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

export default function SavedClientPicker({ clients = [], value, onSelect, error }) {
  const { t } = useTranslation();
  const [search, setSearch] = useState('');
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
    <div className={`saved-client-picker${error ? ' saved-client-picker-error' : ''}`}>
      <div className="saved-client-search">
        <span className="saved-client-search-icon"><SearchIcon /></span>
        <input
          type="search"
          value={search}
          onChange={(event) => setSearch(event.target.value)}
          placeholder={t('clients.search', 'Search clients')}
          aria-label={t('clients.search', 'Search clients')}
          autoComplete="off"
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

      <div className="saved-client-picker-count">{countLabel}</div>

      {filteredClients.length > 0 ? (
        <div className="saved-client-results" aria-label={t('clients.selectExisting', 'Choose a saved client')}>
          {filteredClients.map((client) => {
            const isSelected = String(client.id) === String(value);
            const contactDetails = [client.phone, client.phone2, client.email].filter(Boolean);

            return (
              <button
                key={client.id}
                type="button"
                className={`saved-client-option${isSelected ? ' selected' : ''}${client.is_blacklisted ? ' blocked' : ''}`}
                onClick={() => onSelect(String(client.id))}
                aria-pressed={isSelected}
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
        <div className="saved-client-no-results">
          <SearchIcon />
          <span>{t('clients.empty', 'No clients found')}</span>
        </div>
      )}
    </div>
  );
}
