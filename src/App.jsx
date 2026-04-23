import React from 'react';
import { BrowserRouter, Routes, Route, Navigate } from 'react-router-dom';
import { AuthProvider, useAuth } from './context/AuthContext';
import { SocketProvider } from './context/SocketContext';
import ConnectionGate from './components/ConnectionGate';
import ActivationGate from './components/ActivationGate';
import AppLayout from './components/AppLayout';
import LoginPage from './pages/LoginPage';
import DashboardPage from './pages/DashboardPage';
import TasksPage from './pages/TasksPage';
import TaskDetailPage from './pages/TaskDetailPage';
import NewTaskPage from './pages/NewTaskPage';
import EditorPage from './pages/EditorPage';
import ValidationQueuePage from './pages/ValidationQueuePage';
import UsersPage from './pages/UsersPage';
import ReportsPage from './pages/ReportsPage';
import CaissePage from './pages/CaissePage';
import ParametersPage from './pages/ParametersPage';
import ToastContainer from './components/ToastContainer';

function PrivateRoute({ children, roles }) {
  const { user, loading } = useAuth();
  if (loading) return <div className="empty-state"><p>Loading...</p></div>;
  if (!user) return <Navigate to="/login" replace />;
  if (roles && !roles.includes(user.role)) {
    // Redirect to the role's home instead of looping back to /
    if (user.role === 'senior') return <Navigate to="/validation-queue" replace />;
    if (user.role === 'reception') return <Navigate to="/tasks" replace />;
    return <Navigate to="/tasks" replace />;
  }
  return children;
}

// Returns the correct home path for a given role
function homeFor(role) {
  if (role === 'admin')     return '/';
  if (role === 'senior')    return '/validation-queue';
  return '/tasks'; // translator + reception
}

function AppRoutes() {
  const { user } = useAuth();
  return (
    <>
      <Routes>
        <Route path="/login" element={user ? <Navigate to={homeFor(user.role)} replace /> : <LoginPage />} />
        <Route path="/" element={<PrivateRoute><AppLayout /></PrivateRoute>}>
          {/* Index: admin → Dashboard, others → their home */}
          <Route index element={
            user?.role === 'admin'      ? <DashboardPage /> :
            user?.role === 'senior'     ? <Navigate to="/validation-queue" replace /> :
                                          <Navigate to="/tasks" replace />
          } />
          <Route path="tasks" element={<TasksPage />} />
          <Route path="tasks/new" element={<PrivateRoute roles={['admin','reception']}><NewTaskPage /></PrivateRoute>} />
          <Route path="tasks/:id" element={<TaskDetailPage />} />
          <Route path="tasks/:id/editor" element={<PrivateRoute roles={['translator','senior','admin','reception']}><EditorPage /></PrivateRoute>} />
          <Route path="validation-queue" element={<PrivateRoute roles={['senior','admin','reception']}><ValidationQueuePage /></PrivateRoute>} />
          <Route path="users" element={<PrivateRoute roles={['admin']}><UsersPage /></PrivateRoute>} />
          <Route path="reports" element={<PrivateRoute roles={['admin']}><ReportsPage /></PrivateRoute>} />
          <Route path="caisse" element={<PrivateRoute roles={['admin']}><CaissePage /></PrivateRoute>} />
          <Route path="settings" element={<PrivateRoute roles={['admin']}><ParametersPage /></PrivateRoute>} />
        </Route>
        <Route path="*" element={<Navigate to={user ? homeFor(user.role) : '/login'} replace />} />
      </Routes>
      <ToastContainer />
    </>
  );
}

export default function App() {
  return (
    <BrowserRouter>
      <ConnectionGate>
        <ActivationGate>
          <AuthProvider>
            <SocketProvider>
              <AppRoutes />
            </SocketProvider>
          </AuthProvider>
        </ActivationGate>
      </ConnectionGate>
    </BrowserRouter>
  );
}
