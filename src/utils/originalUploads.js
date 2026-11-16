import { api } from '../api';
import { createEmptyDocumentEntry, getDocumentEntryFiles } from './documentTypes';

const MAX_FILES_PER_REQUEST = 20;
const MAX_FILE_BYTES = 25 * 1024 * 1024;
const TARGET_BATCH_BYTES = 100 * 1024 * 1024;
const pendingIds = new WeakMap();

function makeUploadId() {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

function identifyEntries(entries) {
  const positions = new Map();
  return entries.map(({ file, document_type_id }) => {
    const ids = pendingIds.get(file) || [];
    if (!pendingIds.has(file)) pendingIds.set(file, ids);
    const position = positions.get(file) || 0;
    positions.set(file, position + 1);
    const id = ids[position] ||= makeUploadId();
    return { file, document_type_id, id, ids };
  });
}

export function getOversizedOriginalFile(entries) {
  return entries.find(({ file }) => file.size > MAX_FILE_BYTES)?.file;
}

export async function uploadOriginalBatches(taskId, entries, { onProgress } = {}) {
  let uploaded = 0;
  const total = entries.length;
  try {
    const identified = identifyEntries(entries);
    onProgress?.({ uploaded, total });
    while (uploaded < total) {
      const batch = [];
      let batchBytes = 0;
      for (let i = uploaded; i < total && batch.length < MAX_FILES_PER_REQUEST; i++) {
        const entry = identified[i];
        if (batch.length && batchBytes + entry.file.size > TARGET_BATCH_BYTES) break;
        batch.push(entry);
        batchBytes += entry.file.size;
      }

      const payload = new FormData();
      payload.append('document_entries', JSON.stringify(batch.map(({ document_type_id, id }) => ({
        document_type_id,
        upload_id: id,
      }))));
      for (const { file } of batch) payload.append('files', file);

      const result = await api.uploadOriginals(taskId, payload);
      if (result?.ok !== true || result.count !== batch.length) {
        throw new Error('The server did not confirm all files in this batch.');
      }

      for (const { id, ids } of batch) {
        const index = ids.indexOf(id);
        if (index !== -1) ids.splice(index, 1);
      }
      uploaded += batch.length;
      onProgress?.({ uploaded, total });
    }
    return uploaded;
  } catch (cause) {
    const error = new Error(cause?.message || 'Could not upload the originals.', { cause });
    error.uploadedCount = uploaded;
    throw error;
  }
}

export function removeUploadedOriginalFiles(rows, uploadedCount) {
  let remainingToRemove = uploadedCount;
  const remainingRows = rows.flatMap((row) => {
    if (remainingToRemove <= 0) return [row];
    const files = getDocumentEntryFiles(row);
    if (!files.length) return [row];
    const removed = Math.min(files.length, remainingToRemove);
    remainingToRemove -= removed;
    return removed === files.length ? [] : [{ ...row, files: files.slice(removed) }];
  });
  return remainingRows.length ? remainingRows : [createEmptyDocumentEntry()];
}
