import { summarizeTranslationPairs } from './translationPairs';

export function normalizeSearch(value) {
  return String(value ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLocaleLowerCase().trim();
}

export function matchesTaskSearch(task, query) {
  const tokens = normalizeSearch(query).replace(/^#/, '').split(/\s+/).filter(Boolean);
  const fields = [task.id, String(task.id).padStart(4, '0'), task.client_name, task.client_full_name,
    task.client_phone, task.client_phone2, task.client_email, task.file_search_text, task.notes,
    task.brought_by, task.assigned_to_name, task.validated_by_name, task.source_language,
    task.target_language, task.language_pairs_summary,
    ...(task.files || []).flatMap(file => [file.file_name, file.original_name, file.document_type_name])];
  const text = normalizeSearch(fields.filter(value => value != null).join(' '));
  return tokens.every(token => text.includes(token));
}

function hasDelivery(task) {
  if (task.completion_recipient_type === 'delivery_company') return true;
  // Completed tasks record how they were actually handed over.
  if (task.status === 'completed' && task.completion_recipient_type) return false;
  return Number(task.completion_delivery_company_id) > 0 || Number(task.delivery_fee) > 0;
}

export function sortTasks(tasks, sort) {
  const collator = new Intl.Collator(undefined, { sensitivity: 'base', numeric: true });
  const languageLabels = sort === 'language_asc'
    ? new Map(tasks.map((task) => [task, summarizeTranslationPairs(task)]))
    : null;
  return [...tasks].sort((left, right) => {
    if (sort === 'name_asc' || sort === 'name_desc') {
      const result = collator.compare(left.client_name || '', right.client_name || '');
      return (sort === 'name_desc' ? -result : result) || Number(left.id) - Number(right.id);
    }
    if (languageLabels) {
      const leftLabel = languageLabels.get(left);
      const rightLabel = languageLabels.get(right);
      const result = Number(!leftLabel) - Number(!rightLabel) || collator.compare(leftLabel, rightLabel);
      if (result) return result;
    }
    if (sort === 'delivery_first' || sort === 'no_delivery_first') {
      const result = Number(hasDelivery(left)) - Number(hasDelivery(right));
      if (result) return sort === 'delivery_first' ? -result : result;
    }
    const result = Date.parse(left.created_at) - Date.parse(right.created_at);
    return (sort === 'date_asc' ? result : -result) || Number(left.id) - Number(right.id);
  });
}
