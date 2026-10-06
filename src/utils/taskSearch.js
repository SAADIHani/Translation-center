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

export function sortTasks(tasks, sort) {
  return [...tasks].sort((left, right) => {
    if (sort.startsWith('name')) {
      const result = String(left.client_name || '').localeCompare(String(right.client_name || ''), undefined, { sensitivity: 'base', numeric: true });
      return (sort === 'name_desc' ? -result : result) || Number(left.id) - Number(right.id);
    }
    const result = new Date(left.created_at).getTime() - new Date(right.created_at).getTime();
    return (sort === 'date_desc' ? -result : result) || Number(left.id) - Number(right.id);
  });
}
