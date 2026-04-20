const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const cors = require('cors');
const path = require('path');
const fs = require('fs');
const { initDb, getDb } = require('./db');
const { DATA_DIR, STORAGE_DIR } = require('./paths');
const authRoutes = require('./routes/auth');
const userRoutes = require('./routes/users');
const postRoutes = require('./routes/posts');
const taskRoutes = require('./routes/tasks');
const paymentRoutes = require('./routes/payments');
const reportRoutes = require('./routes/reports');
const alertRoutes = require('./routes/alerts');
const caisseRoutes = require('./routes/caisse');
const { canAccessTask } = require('./middleware');

const PORT = 3001;
let ioInstance;
const isDev = process.env.ELECTRON_RENDERER_MODE === 'dev';

async function startServer() {
  await initDb();

  const app = express();
  const server = http.createServer(app);

  ioInstance = new Server(server, {
    cors: { origin: ['http://localhost:5173', 'http://127.0.0.1:5173', 'http://127.0.0.1:3001'] },
  });

  app.use(cors({ origin: ['http://localhost:5173', 'http://127.0.0.1:5173', 'http://127.0.0.1:3001'] }));
  app.use(express.json({ limit: '2mb' }));

  // Authenticated file serving for editor
  const { requireAuth } = require('./middleware');
  app.use('/api/files', requireAuth, (req, res, next) => {
    const relPath = req.path.replace(/^\//, ''); // strip leading slash
    if (!relPath) return res.status(400).json({ error: 'No path specified' });
    const absPath = path.join(DATA_DIR, relPath);
    if (!absPath.startsWith(DATA_DIR)) return res.status(403).json({ error: 'Forbidden' });
    if (!fs.existsSync(absPath)) return res.status(404).json({ error: 'File not found' });
    const db = getDb();
    const file = db.prepare('SELECT task_id FROM task_files WHERE file_path=?').get(relPath);
    if (!file) return res.status(404).json({ error: 'File not registered' });
    const task = db.prepare('SELECT id, assigned_to, validated_by, status, created_by FROM tasks WHERE id=?').get(file.task_id);
    if (!task || !canAccessTask(req.user, task)) return res.status(403).json({ error: 'Forbidden' });
    res.sendFile(absPath);
  });

  // attach io to every request
  app.use((req, _res, next) => {
    req.io = ioInstance;
    if (isDev) console.log(`[${req.method}] ${req.path}`);
    next();
  });

  app.use('/api/auth', authRoutes);
  app.use('/api/users', userRoutes);
  app.use('/api/posts', postRoutes);
  app.use('/api/tasks', taskRoutes);
  app.use('/api/payments', paymentRoutes);
  app.use('/api/reports', reportRoutes);
  app.use('/api/alerts', alertRoutes);
  app.use('/api/caisse', caisseRoutes);

  if (!isDev) {
    const distDir = path.join(__dirname, '..', 'dist');
    app.use(express.static(distDir));
    app.get('*', (req, res, next) => {
      if (req.path.startsWith('/api/') || req.path.startsWith('/socket.io/') || req.path.startsWith('/storage/')) {
        return next();
      }
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  // Catch-all: log any unmatched routes so we can debug 404s
  app.use((req, res) => {
    console.error(`[404] No route matched: ${req.method} ${req.originalUrl}`);
    res.status(404).json({ error: `No route: ${req.method} ${req.path}` });
  });

  // Socket.io
  ioInstance.on('connection', (socket) => {
    console.log('Socket connected:', socket.id);
    socket.on('disconnect', () => console.log('Socket disconnected:', socket.id));
  });

  // Overdue checker — every 5 minutes
  setInterval(() => {
    const db = getDb();
    const now = new Date().toISOString();
    const overdue = db.prepare(`
      SELECT id, client_name FROM tasks
      WHERE deadline < ? AND status NOT IN ('completed','cancelled')
    `).all(now);

    overdue.forEach((task) => {
      const existing = db.prepare(`
        SELECT id FROM alerts WHERE task_id=? AND alert_type='overdue' AND resolved=0
      `).get(task.id);
      if (!existing) {
        db.prepare(`
          INSERT INTO alerts (task_id, alert_type, resolved, created_at)
          VALUES (?, 'overdue', 0, ?)
        `).run(task.id, now);
        ioInstance.emit('overdue_alert', { taskId: task.id, clientName: task.client_name });
      }
    });
  }, 5 * 60 * 1000);

  return new Promise((resolve) => {
    server.listen(PORT, '0.0.0.0', () => {
      console.log(`Translation Center server running on port ${PORT}`);
      resolve(server); // return the http.Server instance
    });
  });
}

function getIo() {
  return ioInstance;
}

module.exports = { startServer, getIo };
