export const DOCUMENT_FILE_ACCEPT = '.docx,.doc,.rtf,.pdf,.txt,.odt,.html,.htm,.jpg,.jpeg,.png,.tif,.tiff,.bmp,.webp';

export function createEmptyDocumentEntry() {
  return {
    category_key: '',
    document_type_id: '',
    quantity: 1,
    files: [],
  };
}

export function getDocumentEntryFiles(entry) {
  if (Array.isArray(entry?.files)) {
    return entry.files.filter(Boolean);
  }
  if (entry?.file) {
    return [entry.file];
  }
  return [];
}

export function getDocumentEntryQuantity(entry) {
  const parsed = Number.parseInt(String(entry?.quantity ?? 1), 10);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : 0;
}

export function isBlankDocumentEntry(entry) {
  return !entry?.category_key && !entry?.document_type_id && getDocumentEntryFiles(entry).length === 0;
}

export function hasPartialDocumentEntry(entry) {
  const files = getDocumentEntryFiles(entry);
  if (files.length === 0) return false;
  return !entry?.category_key || !entry?.document_type_id || !getDocumentEntryQuantity(entry);
}

export function hasDocumentEntryFileCountMismatch() {
  return false;
}

export function getFilledDocumentEntries(entries = []) {
  return entries.filter((entry) => getDocumentEntryFiles(entry).length > 0);
}

export function getExpandedDocumentUploadEntries(entries = []) {
  return getFilledDocumentEntries(entries).flatMap((entry) => (
    getDocumentEntryFiles(entry).map((file) => ({
      document_type_id: Number(entry.document_type_id),
      file,
    }))
  ));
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
