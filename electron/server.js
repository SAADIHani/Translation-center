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
const { canAccessTask, hashToken } = require('./middleware');
const { requireInstallSecret, getOrCreateSecret } = require('./installSecret');
const { getDataAbsolutePath, hasUnsafeRelativeStoragePath, normalizeRelativeStoragePath } = require('./taskHelpers');

const PORT = Number(process.env.TRANSLATION_CENTER_PORT) || 3001;
// Service mode → bind to all interfaces so other LAN PCs can connect.
// Electron-only mode → bind to loopback (single-machine usage).
const SERVICE_MODE = process.env.TRANSLATION_CENTER_SERVICE_MODE === '1';
const BIND_ADDR = process.env.TRANSLATION_CENTER_BIND || (SERVICE_MODE ? '0.0.0.0' : '127.0.0.1');
let ioInstance;
const isDev = process.env.ELECTRON_RENDERER_MODE === 'dev';

// In dev we allow Vite (5173) + the Electron loader; in prod only the Electron loader.
const ALLOWED_ORIGINS = isDev
  ? ['http://localhost:5173', 'http://127.0.0.1:5173', 'http://127.0.0.1:3001', 'http://localhost:3001']
  : ['http://127.0.0.1:3001', 'http://localhost:3001'];

// Accept any loopback origin regardless of port. Safe because the HTTP server
// is bound to 127.0.0.1 in non-service mode — only this machine can reach it.
// In service mode we ALSO accept private LAN origins so client PCs can connect.
const PRIVATE_RANGES = [
  /^10\./,
  /^192\.168\./,
  /^172\.(1[6-9]|2\d|3[01])\./,
  /^169\.254\./, // link-local
];

function logServer(scope, payload = {}, level = 'info') {
  const logger =
    level === 'error'
      ? console.error
      : level === 'warn'
        ? console.warn
        : console.info;
  logger(`[server:${scope}]`, payload);
}

function isLoopbackOrigin(origin) {
  if (!origin) return true;
  try {
    const u = new URL(origin);
    if (u.hostname === 'localhost' || u.hostname === '127.0.0.1' || u.hostname === '[::1]') return true;
    if (SERVICE_MODE && PRIVATE_RANGES.some((rx) => rx.test(u.hostname))) return true;
    // Hostnames without dots (NetBIOS / mDNS) are typically intranet — allow in service mode.
    if (SERVICE_MODE && !u.hostname.includes('.')) return true;
    return false;
  } catch {
    return false;
  }
}

async function startServer() {
  await initDb();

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
    cors: {
      origin: (origin, cb) => cb(null, isLoopbackOrigin(origin)),
      credentials: false,
    },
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
      crossOriginResourcePolicy: { policy: 'same-origin' },
    })
  );

  app.use(
    cors({
      origin: (origin, cb) => {
        if (isLoopbackOrigin(origin)) return cb(null, true);
        return cb(null, false);
      },
      credentials: false,
    })
  );

  // Origin guard for state-changing requests (defense-in-depth vs CSRF if cookies are ever introduced).
  // Server is bound to loopback, so any non-loopback origin is illegitimate.
  app.use((req, res, next) => {
    if (req.method === 'GET' || req.method === 'HEAD' || req.method === 'OPTIONS') return next();
    if (!isLoopbackOrigin(req.headers.origin)) {
      return res.status(403).json({ error: 'Forbidden origin' });
    }
    next();
  });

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
    res.json({
      ...ActivationManager.getActivationInfo(),
      source: 'server',
    });
  });

  // Install secret guard runs before any auth/file routes when in service mode.
  // In single-machine (Electron-only) mode the secret is unnecessary noise, so
  // we skip it. The middleware itself also bypasses loopback requests.
  if (SERVICE_MODE) {
    // Touch once at boot so the file is created and printable via service:show-secret
    try { getOrCreateSecret(); } catch (e) { console.error('[install-secret]', e.message); }
    app.use(requireInstallSecret);
  }

  // Authenticated file serving for editor
  const { requireAuth } = require('./middleware');
  app.use('/api/files', requireAuth, (req, res, next) => {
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

  // Overdue checker — every 5 minutes
  setInterval(() => {
    const db = getDb();
    const now = new Date().toISOString();
    const overdue = db.prepare(`
      SELECT id, client_name FROM tasks
      WHERE datetime(deadline) < datetime(?) AND status NOT IN ('completed','cancelled')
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

  return new Promise((resolve, reject) => {
    const handleError = (error) => {
      server.off('listening', handleListening);
      reject(error);
    };

    const handleListening = () => {
      server.off('error', handleError);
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
