export const DOCUMENT_FILE_ACCEPT = '.docx,.doc,.pdf,.txt,.odt,.html,.htm';

export function createEmptyDocumentEntry() {
  return {
    category_key: '',
    document_type_id: '',
    file: null,
  };
}

export function isBlankDocumentEntry(entry) {
  return !entry?.category_key && !entry?.document_type_id && !entry?.file;
}

export function hasPartialDocumentEntry(entry) {
  const hasAnyValue = Boolean(entry?.category_key || entry?.document_type_id || entry?.file);
  if (!hasAnyValue) return false;
  return !entry?.category_key || !entry?.document_type_id || !entry?.file;
}

export function getFilledDocumentEntries(entries = []) {
  return entries.filter((entry) => !isBlankDocumentEntry(entry));
}

export function buildDocumentTypeGroups(catalog) {
  const groups = new Map();
  (catalog?.categories || []).forEach((category) => {
    groups.set(category.key, []);
  });
  (catalog?.items || []).forEach((item) => {
    if (!groups.has(item.category_key)) {
      groups.set(item.category_key, []);
    }
    groups.get(item.category_key).push(item);
  });
  return groups;
}
