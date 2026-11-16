import React, { createContext, useContext, useEffect, useRef, useState, useCallback } from 'react';
import { io } from 'socket.io-client';
import { api } from '../api';
import i18n from '../i18n';
import { useAuth } from './AuthContext';
import { getSocketBaseUrl, getInstallSecret } from '../utils/serverConfig';

const SocketContext = createContext(null);

export function SocketProvider({ children }) {
  const { user } = useAuth();
  const socketRef = useRef(null);
  const [toasts, setToasts] = useState([]);
  const [overdueCount, setOverdueCount] = useState(0);

  // Registry of external listeners: { eventName: Set<callback> }
  const listenersRef = useRef({});

  // Stable toast function — never changes identity
  const addToast = useCallback((message, type = 'info') => {
    const id = Date.now();
    setToasts((t) => [...t, { id, message, type }]);
    setTimeout(() => setToasts((t) => t.filter((x) => x.id !== id)), 5000);
  }, []);

  const dismissToast = useCallback((id) => {
    setToasts((t) => t.filter((x) => x.id !== id));
  }, []);

  // Subscribe a component to a socket event; returns unsubscribe fn
  const subscribe = useCallback((event, callback) => {
    if (!listenersRef.current[event]) listenersRef.current[event] = new Set();
    listenersRef.current[event].add(callback);
    return () => listenersRef.current[event]?.delete(callback);
  }, []);

  // Dispatch to all external subscribers for an event
  const dispatch = useCallback((event, data) => {
    listenersRef.current[event]?.forEach(cb => cb(data));
  }, []);

  const emit = useCallback((event, data) => {
    socketRef.current?.emit(event, data);
  }, []);

  useEffect(() => {
    setOverdueCount(0);
    if (!user) return;
    let active = true;
    let countTimer;
    let countRequest = 0;
    const updateDeadlineCount = () => {
      clearTimeout(countTimer);
      countTimer = setTimeout(async () => {
        const request = ++countRequest;
        try {
          const alerts = await api.getAlerts('overdue');
          if (active && request === countRequest) {
            setOverdueCount(new Set(alerts.filter((alert) => alert.alert_type === 'overdue').map((alert) => alert.task_id)).size);
          }
        } catch {}
      }, 150);
    };
    const socketBase = getSocketBaseUrl();
    const token = (() => {
      try { return localStorage.getItem('tc_token') || ''; } catch { return ''; }
    })();
    const socket = io(socketBase, {
      transports: ['websocket'],
      auth: { token, installSecret: getInstallSecret() },
      extraHeaders: { 'X-Install-Secret': getInstallSecret() },
    });
    socketRef.current = socket;
    socket.on('connect', updateDeadlineCount);
    const countInterval = setInterval(updateDeadlineCount, 60 * 1000);

    const activationRequired = (data) => {
      window.dispatchEvent(new CustomEvent('activation:required', { detail: data }));
    };
    socket.on('activation_required', activationRequired);
    socket.on('connect_error', (error) => {
      if (['activation_required', 'activation_unavailable'].includes(error.data?.code)) {
        activationRequired({ error: error.data.code });
      }
    });

    socket.on('overdue_alert', ({ taskId, clientName, urgency }) => {
      updateDeadlineCount();
      addToast(urgency === 'due_soon'
        ? i18n.t('tasks.pickupSoonAlert', { clientName, taskId, defaultValue: 'Pickup approaching: {{clientName}} (task #{{taskId}})' })
        : i18n.t('tasks.pickupOverdueAlert', { clientName, taskId, defaultValue: 'Overdue: {{clientName}} (task #{{taskId}})' }),
      urgency === 'due_soon' ? 'warning' : 'error');
      dispatch('overdue_alert', { taskId, clientName, urgency });
    });

    socket.on('task_assigned', (data) => {
      updateDeadlineCount();
      if (
        ['translator', 'senior', 'admin'].includes(user.role)
        && Number(data.assignedTo) === Number(user.id)
      ) {
        addToast(`New task assigned: #${data.taskId}`, 'info');
      }
      dispatch('task_assigned', data);
    });

    socket.on('task_updated', (data) => {
      updateDeadlineCount();
      dispatch('task_updated', data);
    });

    socket.on('task_created', (data) => {
      if (['admin', 'reception', 'senior'].includes(user.role)) {
        addToast(`New task received: ${data.clientName}`, 'info');
      }
      dispatch('task_created', data);
    });

    socket.on('task_submitted', (data) => {
      if (user.role === 'senior' || user.role === 'admin' || user.role === 'reception') {
        addToast(`Task #${data.taskId} submitted for review`, 'info');
      }
      dispatch('task_submitted', data);
    });

    socket.on('task_claimed', (data) => {
      dispatch('task_claimed', data);
    });

    socket.on('task_validated', (data) => {
      updateDeadlineCount();
      addToast(`Task #${data.taskId} validated`, 'success');
      dispatch('task_validated', data);
    });

    socket.on('task_returned', (data) => {
      if (
        ['translator', 'senior', 'admin'].includes(user.role)
        && Number(data.assignedTo) === Number(user.id)
      ) {
        addToast(`Task #${data.taskId} returned with feedback`, 'warning');
      }
      dispatch('task_returned', data);
    });

    socket.on('task_deleted', (data) => {
      updateDeadlineCount();
      if (['admin', 'reception', 'senior'].includes(user.role)) {
        addToast(`Task #${data.taskId} deleted`, 'warning');
      }
      dispatch('task_deleted', data);
    });

    updateDeadlineCount();
    return () => {
      active = false;
      clearInterval(countInterval);
      clearTimeout(countTimer);
      socket.disconnect();
    };
  }, [user, addToast, dispatch]);

  return (
    <SocketContext.Provider value={{ toasts, dismissToast, overdueCount, setOverdueCount, emit, addToast, subscribe }}>
      {children}
    </SocketContext.Provider>
  );
}

export function useSocket() {
  return useContext(SocketContext);
}
