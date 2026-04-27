const { app, BrowserWindow, ipcMain, dialog, shell } = require('electron');
const path = require('path');
const fs   = require('fs');
const { startServer } = require('./server');
const { ActivationManager } = require('./activation');
const { getInstallMode, isServiceInstallMode } = require('./installMode');

const isDev = process.env.NODE_ENV === 'development' || !app.isPackaged;
const isWindows = process.platform === 'win32';
const APP_URL = 'http://127.0.0.1:3001';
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

  if (isDev) {
    mainWindow.loadURL('http://localhost:5173');
    // Only open DevTools in dev, and don't open them on Windows by default
    // mainWindow.webContents.openDevTools();
  } else {
    mainWindow.loadURL(APP_URL);
  }

  mainWindow.once('ready-to-show', () => mainWindow.show());

  mainWindow.on('closed', () => {
    mainWindow = null;
  });
}

app.whenReady().then(async () => {
  try {
    if (serviceManagedMode) {
      await waitForServer(APP_URL);
    } else {
      serverInstance = await startServer();
    }
    createWindow();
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

  watcher.on('change', () => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('file:changed', { taskId, absPath });
    }
  });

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
    serviceManagedMode,
    appUrl: APP_URL,
  };
});
