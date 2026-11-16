import { DATE_PRESETS, getPresetRange } from './dateFilters';

export function readPageFilters(page, defaults) {
  let stored;
  try {
    stored = JSON.parse(window.localStorage.getItem(`tc_${page}_filters_v1`) || 'null');
  } catch {}

  const filters = { ...defaults };
  for (const key of Object.keys(defaults)) {
    if (stored && typeof stored[key] === typeof defaults[key]) filters[key] = stored[key];
    if (typeof defaults[key] === 'number' && (!Number.isSafeInteger(filters[key]) || filters[key] < 1)) {
      filters[key] = defaults[key];
    }
  }

  if ('sort' in filters && !['date_desc', 'date_asc', 'name_asc', 'name_desc', 'language_asc', 'delivery_first', 'no_delivery_first'].includes(filters.sort)) {
    filters.sort = defaults.sort;
  }
  if ('dateBasis' in filters && !['created', 'assigned', 'updated', 'assigned_or_updated'].includes(filters.dateBasis)) {
    filters.dateBasis = defaults.dateBasis;
  }
  if ('datePreset' in filters) {
    if (!DATE_PRESETS.includes(filters.datePreset)) filters.datePreset = defaults.datePreset;
    if (filters.datePreset !== 'custom') {
      Object.assign(filters, getPresetRange(filters.datePreset));
    } else {
      for (const key of ['from', 'to']) {
        if (filters[key] && !/^\d{4}-\d{2}-\d{2}$/.test(filters[key])) filters[key] = defaults[key];
      }
    }
  }
  return filters;
}

export function writePageFilters(page, filters) {
  try {
    window.localStorage.setItem(`tc_${page}_filters_v1`, JSON.stringify(filters));
  } catch {}
}
