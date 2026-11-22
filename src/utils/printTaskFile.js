import { api, apiFetch } from '../api';
import { normalizeServerFilePath } from './translationWorkspace';

export async function printTaskFile(taskId, fileId) {
  if (!window.electronAPI?.printDocument) throw new Error('Open Tradexa desktop to print this document.');
  const task = await api.getTask(taskId);
  const file = task.files?.find((entry) => entry.id === fileId);
  if (!file?.file_path || !file.file_hash || file.file_exists === false) {
    throw new Error('The latest server document is unavailable.');
  }
  const path = normalizeServerFilePath(file.file_path).split('/').map(encodeURIComponent).join('/');
  const response = await apiFetch(`/files/${path}`);
  if (!response.ok) throw new Error('The latest document could not be downloaded for printing.');
  const result = await window.electronAPI.printDocument({
    fileName: file.file_name, bytes: await response.arrayBuffer(), expectedHash: file.file_hash,
  });
  if (!result?.ok) throw new Error(result?.error || 'Could not open the print dialog.');
  return result;
}
