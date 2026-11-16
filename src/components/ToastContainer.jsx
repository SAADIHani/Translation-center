import React, { useEffect } from 'react';
import { useSocket } from '../context/SocketContext';

export default function ToastContainer() {
  const { toasts, dismissToast, addToast } = useSocket();
  useEffect(() => {
    const onSaveError = ({ detail }) => addToast(`#${detail.taskId}: ${detail.message}`, 'error');
    window.addEventListener('translation-sync:error', onSaveError);
    return () => window.removeEventListener('translation-sync:error', onSaveError);
  }, [addToast]);
  if (!toasts.length) return null;
  return (
    <div className="toast-container">
      {toasts.map(t => (
        <div key={t.id} className={`toast toast-${t.type}`}>
          <span>{t.message}</span>
          <button className="toast-close" onClick={() => dismissToast(t.id)}>×</button>
        </div>
      ))}
    </div>
  );
}
