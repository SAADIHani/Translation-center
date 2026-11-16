const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const cors = require('cors');
const helmet = require('helmet');
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
require('./logger'); // installs rotating file logger over console.* (idempotent)
const { initDb, getDb } = require('./db');
const { DATA_DIR, STORAGE_DIR } = require('./paths');
const authRoutes = require('./routes/auth');
const userRoutes = require('./routes/users');
const clientRoutes = require('./routes/clients');
const postRoutes = require('./routes/posts');
const taskRoutes = require('./routes/tasks');
const paymentRoutes = require('./routes/payments');
const reportRoutes = require('./routes/reports');
const alertRoutes = require('./routes/alerts');
const caisseRoutes = require('./routes/caisse');
const adminRoutes = require('./routes/admin');
const deliveryCompanyRoutes = require('./routes/deliveryCompanies');
const documentTypeRoutes = require('./routes/documentTypes');
const { ActivationManager } = require('./activation');
const { getActivationAccess, requireActivation, clearActivationCache } = require('./activationGuard');
const { canAccessTask, hashToken } = require('./middleware');
const { requireInstallSecret, getOrCreateSecret } = require('./installSecret');
const { getDataAbsolutePath, hasUnsafeRelativeStoragePath, normalizeRelativeStoragePath } = require('./taskHelpers');
const { getTaskDeadlineUrgency } = require('./deadlineUrgency');

const PORT = Number(process.env.TRANSLATION_CENTER_PORT) || 3001;
// Service mode → bind to all interfaces so other LAN PCs can connect.
// Electron-only mode → bind to loopback (single-machine usage).
const SERVICE_MODE = process.env.TRANSLATION_CENTER_SERVICE_MODE === '1';
const BIND_ADDR = process.env.TRANSLATION_CENTER_BIND || (SERVICE_MODE ? '0.0.0.0' : '127.0.0.1');
let ioInstance;
const isDev = process.env.ELECTRON_RENDERER_MODE === 'dev';

// Browser-origin filtering is intentionally permissive. API/session security is
// enforced by the install secret and bearer-token middleware instead. This also
// covers packaged file:// clients (`Origin: null`) and LAN/private-network
// preflights without depending on the client's hostname or subnet.
const CORS_OPTIONS = {
  origin: '*',
  credentials: false,
  methods: ['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
  allowedHeaders: ['Authorization', 'Content-Type', 'X-Install-Secret'],
  maxAge: 86400,
};

function logServer(scope, payload = {}, level = 'info') {
  const logger =
    level === 'error'
      ? console.error
      : level === 'warn'
        ? console.warn
        : console.info;
  logger(`[server:${scope}]`, payload);
}

async function startServer() {
  await initDb();
  clearActivationCache();
  getActivationAccess();

  logServer('startup', {
    port: PORT,
    bindAddress: BIND_ADDR,
    serviceMode: SERVICE_MODE,
    rendererMode: process.env.ELECTRON_RENDERER_MODE || '',
    dataDir: DATA_DIR,
    storageDir: STORAGE_DIR,
  });

  const app = express();
  const server = http.createServer(app);

  ioInstance = new Server(server, {
    cors: CORS_OPTIONS,
  });

  // Authenticate every socket connection against the sessions table.
  // In service mode also verify the install secret (loopback exempt).
  ioInstance.use((socket, next) => {
    if (SERVICE_MODE) {
      const ip = (socket.handshake.address || '').replace('::ffff:', '');
      const isLoopback = ip === '127.0.0.1' || ip === '::1' || ip === 'localhost';
      if (!isLoopback) {
        const provided = socket.handshake.auth?.installSecret || socket.handshake.headers?.['x-install-secret'];
        if (!provided || provided !== getOrCreateSecret()) {
          return next(new Error('install_secret_invalid'));
        }
      }
    }
    const access = getActivationAccess();
    if (!access.allowed) {
      const error = new Error(access.error);
      error.data = { code: access.error };
      return next(error);
    }
    const token =
      socket.handshake.auth?.token ||
      socket.handshake.headers?.authorization?.replace(/^Bearer\s+/i, '');
    if (!token) return next(new Error('unauthorized'));
    try {
      const db = getDb();
      const tokenHash = hashToken(token);
      const session = db
        .prepare('SELECT user_id, expires_at FROM sessions WHERE token_hash=?')
        .get(tokenHash);
      if (!session) return next(new Error('unauthorized'));
      if (session.expires_at && new Date(session.expires_at) < new Date()) {
        return next(new Error('expired'));
      }
      socket.data.userId = session.user_id;
      next();
    } catch (e) {
      next(new Error('unauthorized'));
    }
  });

  // Security headers + CSP. Disable COEP so blob:/data: docs still load in editor.
  app.use(
    helmet({
      contentSecurityPolicy: {
        useDefaults: true,
        directives: {
          defaultSrc: ["'self'"],
          scriptSrc: ["'self'", "'unsafe-inline'", "'unsafe-eval'"], // Vite/PDF.js worker needs eval in dev
          styleSrc: ["'self'", "'unsafe-inline'"],
          imgSrc: ["'self'", 'data:', 'blob:'],
          fontSrc: ["'self'", 'data:'],
          // Client posts connect to plain HTTP LAN servers; if Helmet keeps its
          // default upgrade-insecure-requests directive, Chromium silently
          // rewrites those requests to HTTPS and the login/health calls fail.
          upgradeInsecureRequests: null,
          connectSrc: [
            "'self'",
            'ws:', 'wss:', 'http:', 'https:', // client may target any LAN backend
          ],
          workerSrc: ["'self'", 'blob:'],
          objectSrc: ["'none'"],
          frameAncestors: ["'none'"],
        },
      },
      crossOriginEmbedderPolicy: false,
      crossOriginResourcePolicy: { policy: 'cross-origin' },
    })
  );

  // Chromium may preflight requests from a local file:// app to a LAN address
  // using Private Network Access in addition to ordinary CORS.
  app.use((req, res, next) => {
    if (String(req.headers['access-control-request-private-network'] || '').toLowerCase() === 'true') {
      res.setHeader('Access-Control-Allow-Private-Network', 'true');
    }
    next();
  });
  app.use(cors(CORS_OPTIONS));

  app.use(express.json({ limit: '2mb' }));

  app.use((req, res, next) => {
    const startedAt = Date.now();
    res.on('finish', () => {
      const accept = String(req.headers.accept || '');
      const shouldTrace =
        res.statusCode >= 400 ||
        req.path === '/' ||
        req.path === '/index.html' ||
        req.path === '/login' ||
        req.path.startsWith('/tasks') ||
        req.path.startsWith('/validation-queue') ||
        req.path.startsWith('/api/health') ||
        req.path.startsWith('/api/auth/me') ||
        accept.includes('text/html');

      if (!shouldTrace) return;

      logServer('http', {
        method: req.method,
        path: req.path,
        originalUrl: req.originalUrl,
        status: res.statusCode,
        durationMs: Date.now() - startedAt,
        origin: req.headers.origin || '',
        referer: req.headers.referer || '',
        accept,
        userAgent: req.headers['user-agent'] || '',
        remoteAddress: req.ip || req.socket?.remoteAddress || '',
      }, res.statusCode >= 400 ? 'warn' : 'info');
    });
    next();
  });

  // Lightweight health check (no auth, no secret) so technicians can confirm
  // reachability from client machines: GET http://server:3001/api/health
  app.get('/api/health', (_req, res) => {
    res.json({ ok: true, service: 'translation-center', mode: SERVICE_MODE ? 'service' : 'standalone' });
  });

  app.get('/api/activation-info', SERVICE_MODE ? requireInstallSecret : (_req, _res, next) => next(), (_req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    try {
      clearActivationCache();
      res.json({ ...ActivationManager.getActivationInfo(), source: 'server', serverTime: Date.now() });
    } catch {
      res.status(503).json({ error: 'activation_unavailable' });
    }
  });

  // Install secret guard runs before any auth/file routes when in service mode.
  // In single-machine (Electron-only) mode the secret is unnecessary noise, so
  // we skip it. The middleware itself also bypasses loopback requests.
  if (SERVICE_MODE) {
    // Touch once at boot so the file is created and printable via service:show-secret
    try { getOrCreateSecret(); } catch (e) { console.error('[install-secret]', e.message); }
    app.use(requireInstallSecret);
  }

  // Health and activation recovery remain available without a licence. All
  // business routes, including login, files, backup and restore, are guarded.
  app.use('/api', requireActivation);

  // Authenticated file serving for editor
  const { requireAuth } = require('./middleware');
  app.use('/api/files', requireAuth, (req, res) => {
    res.setHeader('Cache-Control', 'private, no-store');
    let rawRelPath = req.path.replace(/^\//, ''); // strip leading slash
    try {
      rawRelPath = decodeURIComponent(rawRelPath);
    } catch (error) {
      logServer('files:decode-error', {
        requestPath: req.path,
        originalUrl: req.originalUrl,
        error: error.message,
      }, 'warn');
      return res.status(400).json({ error: 'Invalid file path encoding' });
    }
    if (!rawRelPath) return res.status(400).json({ error: 'No path specified' });
    if (hasUnsafeRelativeStoragePath(rawRelPath)) return res.status(403).json({ error: 'Forbidden' });
    const relPath = normalizeRelativeStoragePath(rawRelPath);
    const absPath = getDataAbsolutePath(relPath);
    const allowedRoots = [DATA_DIR, STORAGE_DIR]
      .map((entry) => path.resolve(entry));
    const resolvedPath = path.resolve(absPath);
    if (!allowedRoots.some((root) => resolvedPath === root || resolvedPath.startsWith(`${root}${path.sep}`))) {
      return res.status(403).json({ error: 'Forbidden' });
    }
    if (!fs.existsSync(absPath)) {
      logServer('files:not-found-on-disk', {
        requestPath: req.path,
        rawRelPath,
        relPath,
        absPath,
      }, 'warn');
      return res.status(404).json({ error: 'File not found' });
    }
    const db = getDb();
    const file = db.prepare(`
      SELECT task_id
      FROM task_files
      WHERE file_path=? OR REPLACE(file_path, '\\', '/')=?
      LIMIT 1
    `).get(relPath, relPath);
    if (!file) {
      logServer('files:not-registered', {
        requestPath: req.path,
        rawRelPath,
        relPath,
        absPath,
      }, 'warn');
      return res.status(404).json({ error: 'File not registered' });
    }
    const task = db.prepare('SELECT id, assigned_to, validated_by, status, created_by FROM tasks WHERE id=?').get(file.task_id);
    if (!task || !canAccessTask(req.user, task)) return res.status(403).json({ error: 'Forbidden' });
    res.sendFile(absPath, { cacheControl: false, etag: false, lastModified: false });
  });

  // attach io to every request
  app.use((req, _res, next) => {
    req.io = ioInstance;
    if (isDev) console.log(`[${req.method}] ${req.path}`);
    next();
  });

  app.use('/api/auth', authRoutes);
  app.use('/api/users', userRoutes);
  app.use('/api/clients', clientRoutes);
  app.use('/api/posts', postRoutes);
  app.use('/api/tasks', taskRoutes);
  app.use('/api/payments', paymentRoutes);
  app.use('/api/reports', reportRoutes);
  app.use('/api/alerts', alertRoutes);
  app.use('/api/caisse', caisseRoutes);
  app.use('/api/delivery-companies', deliveryCompanyRoutes);
  app.use('/api/document-types', documentTypeRoutes);
  app.use('/api/admin', adminRoutes);

  if (!isDev) {
    const distDir = path.join(__dirname, '..', 'dist');
    app.use(express.static(distDir));
    app.get('*', (req, res, next) => {
      if (req.path.startsWith('/api/') || req.path.startsWith('/socket.io/') || req.path.startsWith('/storage/')) {
        return next();
      }
      if (path.extname(req.path)) {
        logServer('static:asset-pass-through', {
          path: req.path,
          originalUrl: req.originalUrl,
        });
        return next();
      }
      if (req.path !== '/' && req.path !== '/index.html') {
        logServer('static:spa-redirect', {
          from: req.originalUrl,
          to: `/#${req.originalUrl}`,
        });
        return res.redirect(302, `/#${req.originalUrl}`);
      }
      logServer('static:index', {
        path: req.path,
        originalUrl: req.originalUrl,
        distDir,
      });
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  // Generic error handler — never leak stack traces in prod, but always log them locally
  app.use((err, _req, res, _next) => {
    console.error('[error]', err && err.stack ? err.stack : err);
    res.status(err.status || 500).json({ error: isDev ? String(err.message || err) : 'Server error' });
  });

  // Catch-all: log any unmatched routes so we can debug 404s
  app.use((req, res) => {
    logServer('404', {
      method: req.method,
      path: req.path,
      originalUrl: req.originalUrl,
      origin: req.headers.origin || '',
      referer: req.headers.referer || '',
      accept: req.headers.accept || '',
    }, 'warn');
    res.status(404).json({ error: `No route: ${req.method} ${req.path}` });
  });

  // Socket.io connection (already authenticated via middleware above)
  ioInstance.on('connection', (socket) => {
    if (isDev) console.log('Socket connected:', socket.id, 'user:', socket.data.userId);
    socket.on('disconnect', () => {
      if (isDev) console.log('Socket disconnected:', socket.id);
    });
  });

  // Existing sockets must also stop receiving data when their trial expires.
  const activationTimer = setInterval(() => {
    if (!ioInstance.engine.clientsCount) return;
    const access = getActivationAccess();
    if (!access.allowed) {
      ioInstance.emit('activation_required', { error: access.error });
      ioInstance.disconnectSockets(true);
    }
  }, 5000);

  // Pickup reminder — from two days before the date until work is validated.
  const checkDeadlines = () => {
    if (!getActivationAccess().allowed) return;
    const db = getDb();
    const now = new Date();
    const candidateTasks = db.prepare(`
      SELECT id, client_name, assigned_to, deadline, status FROM tasks
      WHERE deadline IS NOT NULL AND status NOT IN ('validated','completed','cancelled')
    `).all();
    const activeTasks = new Map(candidateTasks.flatMap((task) => {
      const urgency = getTaskDeadlineUrgency(task, now);
      return urgency ? [[task.id, { task, urgency }]] : [];
    }));
    const activeAlerts = new Set(db.prepare("SELECT task_id FROM alerts WHERE alert_type='overdue' AND resolved=0").all().map(({ task_id }) => task_id));
    const dismiss = db.prepare("UPDATE alerts SET resolved=1 WHERE task_id=? AND alert_type='overdue' AND resolved=0");
    for (const taskId of activeAlerts) {
      if (!activeTasks.has(taskId)) dismiss.run(taskId);
    }
    const findUser = db.prepare('SELECT id, role FROM users WHERE id=? AND is_active=1');
    for (const { task, urgency } of activeTasks.values()) {
      if (!activeAlerts.has(task.id)) {
        db.prepare(`
          INSERT INTO alerts (task_id, alert_type, resolved, created_at)
          VALUES (?, 'overdue', 0, ?)
        `).run(task.id, now.toISOString());
        for (const socket of ioInstance.sockets.sockets.values()) {
          if (canAccessTask(findUser.get(socket.data.userId), task)) {
            socket.emit('overdue_alert', { taskId: task.id, clientName: task.client_name, urgency });
          }
        }
      }
    }
  };
  const runDeadlineCheck = () => {
    try { checkDeadlines(); } catch (error) {
      logServer('deadline-alert-error', { message: error.message }, 'warn');
    }
  };
  const overdueTimer = setInterval(runDeadlineCheck, 5 * 60 * 1000);

  server.on('close', () => {
    clearInterval(activationTimer);
    clearInterval(overdueTimer);
  });

  return new Promise((resolve, reject) => {
    const handleError = (error) => {
      server.off('listening', handleListening);
      clearInterval(activationTimer);
      clearInterval(overdueTimer);
      reject(error);
    };

    const handleListening = () => {
      server.off('error', handleError);
      runDeadlineCheck();
      logServer('listening', {
        url: `http://${BIND_ADDR}:${PORT}`,
        serviceMode: SERVICE_MODE,
      });
      resolve(server);
    };

    server.once('error', handleError);
    server.once('listening', handleListening);
    server.listen(PORT, BIND_ADDR);
  });
}

function getIo() {
  return ioInstance;
}

module.exports = { startServer, getIo };
