const { app, BrowserWindow, ipcMain, dialog, shell } = require('electron');
const path = require('path');
const fs   = require('fs');
const { execFileSync } = require('child_process');
const { startServer } = require('./server');
const { ActivationManager } = require('./activation');
const { getInstallMode, isServiceInstallMode } = require('./installMode');

const isDev = process.env.NODE_ENV === 'development' || !app.isPackaged;
const isWindows = process.platform === 'win32';
const useEmbeddedLanServerMode = !isDev && !isWindows;
const APP_URL = 'http://127.0.0.1:3001';
const WINDOWS_SERVICE_NAME = 'TranslationCenterService';
const installMode = getInstallMode();
const serviceManagedMode = !isDev && isWindows && isServiceInstallMode(installMode);

process.env.ELECTRON_RENDERER_MODE = isDev ? 'dev' : 'prod';

const gotSingleInstanceLock = app.requestSingleInstanceLock();
if (!gotSingleInstanceLock) {
  app.quit();
}

let mainWindow;
let serverInstance; // http.Server reference so we can close it on quit
// Map of taskId → chokidar watcher (so we can stop old ones)
const watchers = new Map();

function sanitizeLocalFileName(fileName) {
  return path.basename(String(fileName || 'document.docx')).replace(/[<>:"/\\|?*\x00-\x1f]/g, '_');
}

function getClientFilesDir() {
  const baseDir = app.isReady() ? app.getPath('userData') : path.join(require('os').tmpdir(), 'translation-center-app');
  return path.join(baseDir, 'client-files');
}

function getClientTaskDir(taskId) {
  const safeTaskId = String(taskId || 'task').replace(/[^a-z0-9_-]/gi, '_');
  return path.join(getClientFilesDir(), `task-${safeTaskId}`);
}

function isInsideClientFilesDir(absPath) {
  const root = path.resolve(getClientFilesDir());
  const target = path.resolve(String(absPath || ''));
  return target === root || target.startsWith(`${root}${path.sep}`);
}

function bufferFromIpcBytes(bytes) {
  if (!bytes) return Buffer.alloc(0);
  if (Buffer.isBuffer(bytes)) return bytes;
  if (bytes instanceof ArrayBuffer) return Buffer.from(bytes);
  if (ArrayBuffer.isView(bytes)) return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (Array.isArray(bytes)) return Buffer.from(bytes);
  if (Array.isArray(bytes.data)) return Buffer.from(bytes.data);
  return Buffer.from(bytes);
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function escapeHtml(value) {
  return String(value || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function getStartupScreenUrl(title, detail) {
  const html = `<!doctype html>
  <html>
    <head>
      <meta charset="utf-8" />
      <title>${escapeHtml(title)}</title>
      <style>
        :root {
          color-scheme: light dark;
          --bg-a: #081120;
          --bg-b: #10263b;
          --card: rgba(11, 28, 45, 0.78);
          --border: rgba(143, 191, 230, 0.18);
          --text: #eef6ff;
          --muted: rgba(238, 246, 255, 0.72);
          --accent: #65b3ff;
        }
        * { box-sizing: border-box; }
        body {
          margin: 0;
          min-height: 100vh;
          display: grid;
          place-items: center;
          font-family: "Segoe UI", Arial, sans-serif;
          background:
            radial-gradient(circle at top left, rgba(101,179,255,0.18), transparent 28%),
            linear-gradient(180deg, var(--bg-a), var(--bg-b));
          color: var(--text);
        }
        .shell {
          width: min(560px, calc(100vw - 48px));
          padding: 28px 30px;
          border-radius: 24px;
          background: var(--card);
          border: 1px solid var(--border);
          box-shadow: 0 24px 80px rgba(0,0,0,0.28);
        }
        .eyebrow {
          color: var(--accent);
          font-size: 12px;
          font-weight: 700;
          letter-spacing: 0.14em;
          text-transform: uppercase;
          margin-bottom: 12px;
        }
        h1 {
          margin: 0 0 10px;
          font-size: 30px;
          line-height: 1.08;
          font-weight: 800;
          letter-spacing: -0.04em;
        }
        p {
          margin: 0;
          color: var(--muted);
          font-size: 15px;
          line-height: 1.6;
        }
        .meter {
          margin-top: 22px;
          height: 8px;
          border-radius: 999px;
          overflow: hidden;
          background: rgba(255,255,255,0.08);
        }
        .meter::before {
          content: "";
          display: block;
          width: 34%;
          height: 100%;
          border-radius: inherit;
          background: linear-gradient(90deg, rgba(101,179,255,0.25), var(--accent), rgba(101,179,255,0.25));
          animation: slide 1.2s ease-in-out infinite;
        }
        @keyframes slide {
          0% { transform: translateX(-120%); }
          100% { transform: translateX(360%); }
        }
      </style>
    </head>
    <body>
      <main class="shell">
        <div class="eyebrow">Translation Center</div>
        <h1>${escapeHtml(title)}</h1>
        <p>${escapeHtml(detail)}</p>
        <div class="meter"></div>
      </main>
    </body>
  </html>`;

  return `data:text/html;charset=UTF-8,${encodeURIComponent(html)}`;
}

function showStartupScreen(title, detail) {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  const nextUrl = getStartupScreenUrl(title, detail);
  if (mainWindow.webContents.getURL() === nextUrl) return;
  mainWindow.loadURL(nextUrl).catch(() => {});
}

function readWindowsServiceState() {
  if (!isWindows) return '';
  try {
    const out = execFileSync('sc', ['query', WINDOWS_SERVICE_NAME], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    });
    const line = out.split(/\r?\n/).find((entry) => entry.includes('STATE')) || '';
    const match = line.match(/STATE\s*:\s*\d+\s+(\w+)/i);
    return match ? match[1].toUpperCase() : '';
  } catch {
    return '';
  }
}

function tryStartWindowsService() {
  if (!isWindows) return false;
  try {
    execFileSync('sc', ['start', WINDOWS_SERVICE_NAME], {
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    });
    return true;
  } catch {
    return false;
  }
}

async function waitForServer(url, timeoutMs = 20000) {
  const deadline = Date.now() + timeoutMs;
  let lastError;

  while (Date.now() < deadline) {
    try {
      const res = await fetch(`${url}/api/health`);
      if (res.ok) return;
      lastError = new Error(`HTTP ${res.status}`);
    } catch (error) {
      lastError = error;
    }
    await new Promise((resolve) => setTimeout(resolve, 500));
  }

  throw new Error(`Timed out waiting for the Translation Center service at ${url}: ${lastError?.message || 'unknown error'}`);
}

async function startEmbeddedServiceFallback(error) {
  process.env.TRANSLATION_CENTER_SERVICE_MODE = '1';
  serverInstance = await startServer();
  dialog.showMessageBox(mainWindow || undefined, {
    type: 'warning',
    title: 'Service Startup Warning',
    message: 'The Windows service did not respond in time. Translation Center started the backend inside the desktop app for this session.',
    detail: error?.message || String(error),
  }).catch(() => {});
}

async function ensureManagedBackendReady() {
  showStartupScreen(
    'Starting Translation Center',
    installMode === 'both'
      ? 'Connecting to the Windows service. If it is unavailable, the desktop app will start its built-in server automatically.'
      : 'Connecting to the Windows service.'
  );

  let serviceState = readWindowsServiceState();
  if (!['RUNNING', 'START_PENDING'].includes(serviceState)) {
    tryStartWindowsService();
    await sleep(1500);
    serviceState = readWindowsServiceState();
  }

  const timeoutMs = installMode === 'both'
    ? (['RUNNING', 'START_PENDING'].includes(serviceState) ? 15000 : 4000)
    : 45000;

  try {
    await waitForServer(APP_URL, timeoutMs);
  } catch (error) {
    const latestServiceState = readWindowsServiceState();
    if (installMode === 'both' && !['RUNNING', 'START_PENDING'].includes(latestServiceState)) {
      showStartupScreen(
        'Starting Local Server',
        'The Windows service is not responding. Translation Center is switching to the built-in server for this session.'
      );
      await startEmbeddedServiceFallback(error);
      return;
    }
    throw error;
  }
}

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1400,
    height: 900,
    minWidth: 1100,
    minHeight: 700,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
    },
    // titleBarStyle: 'hiddenInset' is macOS-only — use default on Windows
    ...(isWindows ? {} : { titleBarStyle: 'hiddenInset' }),
    backgroundColor: '#0f172a',
    show: false,
  });

  showStartupScreen('Starting Translation Center', 'Preparing the desktop app…');

  mainWindow.once('ready-to-show', () => mainWindow.show());

  mainWindow.on('closed', () => {
    mainWindow = null;
  });
}

async function loadAppWindow() {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  const targetUrl = isDev ? 'http://localhost:5173' : APP_URL;
  if (mainWindow.webContents.getURL() === targetUrl) return;
  await mainWindow.loadURL(targetUrl);
  if (!mainWindow.isVisible()) mainWindow.show();
}

app.whenReady().then(async () => {
  createWindow();
  try {
    if (serviceManagedMode) {
      await ensureManagedBackendReady();
    } else {
      if (useEmbeddedLanServerMode) {
        // On macOS/Linux there is no Windows service installer. Run the
        // bundled backend in LAN mode so this desktop machine can temporarily
        // act as the office server for client posts on the same network.
        process.env.TRANSLATION_CENTER_SERVICE_MODE = '1';
      }
      serverInstance = await startServer();
    }
    await loadAppWindow();
  } catch (error) {
    dialog.showErrorBox('Startup Error', error?.stack || String(error));
    app.exit(1);
    return;
  }

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('second-instance', () => {
  if (mainWindow) {
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.focus();
  }
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});

// Clean up everything before the process exits
app.on('will-quit', (event) => {
  // Close all file watchers
  watchers.forEach(w => w.close());
  watchers.clear();

  // Close the HTTP server so the event loop can drain
  if (serverInstance && serverInstance.close) {
    event.preventDefault(); // hold quit until server closes
    serverInstance.close(() => {
      app.exit(0);
    });
    // Force exit after 3 seconds if server doesn't close cleanly
    setTimeout(() => app.exit(0), 3000);
  }
});

// ── IPC: open file dialog ────────────────────────────────────────────────────
ipcMain.handle('dialog:openFile', async (_event, filters) => {
  const result = await dialog.showOpenDialog(mainWindow, {
    properties: ['openFile'],
    filters: filters || [{ name: 'Documents', extensions: ['pdf', 'docx', 'doc'] }],
  });
  return result;
});

// ── IPC: open a file in the system's default app (Word / LibreOffice / Preview)
ipcMain.handle('shell:openFile', async (_event, absPath) => {
  if (!fs.existsSync(absPath)) return { error: 'File not found: ' + absPath };
  const err = await shell.openPath(absPath);
  return { error: err || null }; // empty string means success
});

// ── IPC: open a folder in Explorer / Finder
ipcMain.handle('shell:openFolder', async (_event, absFolderPath) => {
  // If path doesn't exist yet, try to create it
  if (!fs.existsSync(absFolderPath)) {
    try { fs.mkdirSync(absFolderPath, { recursive: true }); } catch {}
  }
  if (!fs.existsSync(absFolderPath)) return { error: 'Folder not found: ' + absFolderPath };
  const err = await shell.openPath(absFolderPath);
  return { error: err || null };
});

// Save a server file as a local working copy on the client machine.
ipcMain.handle('client-file:save', async (_event, { taskId, fileName, bytes } = {}) => {
  try {
    const folderPath = getClientTaskDir(taskId);
    fs.mkdirSync(folderPath, { recursive: true });
    const safeName = sanitizeLocalFileName(fileName);
    const absPath = path.join(folderPath, safeName);
    fs.writeFileSync(absPath, bufferFromIpcBytes(bytes));
    return { ok: true, absPath, folderPath, fileName: safeName };
  } catch (error) {
    return { ok: false, error: error.message };
  }
});

ipcMain.handle('client-file:read', async (_event, absPath) => {
  try {
    if (!isInsideClientFilesDir(absPath)) return { ok: false, error: 'File is outside the client working folder' };
    if (!fs.existsSync(absPath)) return { ok: false, error: 'File not found: ' + absPath };
    return { ok: true, fileName: path.basename(absPath), bytes: fs.readFileSync(absPath) };
  } catch (error) {
    return { ok: false, error: error.message };
  }
});

ipcMain.handle('client-file:get', async (_event, { taskId, fileName } = {}) => {
  try {
    const folderPath = getClientTaskDir(taskId);
    const safeName = sanitizeLocalFileName(fileName);
    const absPath = path.join(folderPath, safeName);
    if (!fs.existsSync(absPath)) {
      return { ok: false, exists: false, absPath, folderPath, fileName: safeName };
    }
    return { ok: true, exists: true, absPath, folderPath, fileName: safeName };
  } catch (error) {
    return { ok: false, exists: false, error: error.message };
  }
});

ipcMain.handle('client-file:openTaskFolder', async (_event, taskId) => {
  try {
    const folderPath = getClientTaskDir(taskId);
    fs.mkdirSync(folderPath, { recursive: true });
    const err = await shell.openPath(folderPath);
    return { ok: !err, error: err || null, folderPath };
  } catch (error) {
    return { ok: false, error: error.message };
  }
});

// ── IPC: watch a file for external changes (translator saved in Word)
//   Sends 'file:changed' event back to renderer whenever the file is written.
ipcMain.handle('file:watch', async (_event, taskId, absPath) => {
  // Stop any existing watcher for this task
  if (watchers.has(taskId)) {
    watchers.get(taskId).close();
    watchers.delete(taskId);
  }
  if (!absPath || !fs.existsSync(absPath)) return { ok: false, error: 'File not found' };

  // Use chokidar for reliable cross-platform watching
  const chokidar = require('chokidar');
  const watcher = chokidar.watch(absPath, {
    persistent: true,
    ignoreInitial: true,
    awaitWriteFinish: { stabilityThreshold: 800, pollInterval: 100 },
  });

  const emitChanged = () => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('file:changed', { taskId, absPath });
    }
  };

  // Word often saves by replacing the file atomically, which can emit "add"
  // instead of a plain "change" depending on the platform and filesystem.
  watcher.on('change', emitChanged);
  watcher.on('add', emitChanged);

  watchers.set(taskId, watcher);
  return { ok: true };
});

// ── IPC: stop watching a file
ipcMain.handle('file:unwatch', async (_event, taskId) => {
  if (watchers.has(taskId)) {
    watchers.get(taskId).close();
    watchers.delete(taskId);
  }
  return { ok: true };
});

ipcMain.handle('activation:get-info', async () => {
  return ActivationManager.getActivationInfo();
});

ipcMain.handle('activation:validate-key', async (_event, key) => {
  return ActivationManager.setActivationKey(String(key || '').trim());
});

ipcMain.handle('app:get-runtime-info', async () => {
  return {
    installMode,
    isPackaged: app.isPackaged,
    platform: process.platform,
    serviceManagedMode,
    embeddedServerMode: Boolean(serverInstance),
    appUrl: APP_URL,
  };
});
