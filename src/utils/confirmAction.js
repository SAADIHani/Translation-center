import i18n from '../i18n';

// Chromium's synchronous confirm dialog can leave Windows keyboard focus
// detached from the page. Keep native desktop dialogs on the async IPC route.
export async function confirmAction(message) {
  if (window.electronAPI?.confirmAction) {
    return window.electronAPI.confirmAction({
      message,
      confirmLabel: i18n.t('common.confirm'),
      cancelLabel: i18n.t('common.cancel'),
    });
  }
  return window.confirm(message);
}
