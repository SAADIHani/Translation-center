const { app, BrowserWindow, ipcMain, dialog, shell, Menu, Tray, nativeImage } = require('electron');
const path = require('path');
const fs   = require('fs');
const crypto = require('crypto');
require('./logger');
const net = require('net');
const { execFileSync, spawn } = require('child_process');
const { pathToFileURL } = require('url');
const { ActivationManager } = require('./activation');
const { clearActivationCache } = require('./activationGuard');
const { getInstallMode, hasStoredInstallMode, isServiceInstallMode, setInstallMode } = require('./installMode');

const isDev = process.env.NODE_ENV === 'development' || !app.isPackaged;
const isWindows = process.platform === 'win32';
const APP_DISPLAY_NAME = 'Tradexa';
const APP_URL = 'http://127.0.0.1:3001';
const APP_EXECUTABLE_NAME = 'Tradexa';
const APP_ICON_PATH = path.join(__dirname, 'assets', 'my-translator-icon.png');
// node-windows derives this service ID from the display name
// "TranslationCenterService". Windows service-control commands require the ID,
// not the display name shown in services.msc.
const WINDOWS_SERVICE_NAME = 'translationcenterservice.exe';
const EDITOR_FRIENDLY_EXTENSIONS = new Set(['.doc', '.docx', '.odt', '.rtf']);

process.env.ELECTRON_RENDERER_MODE = isDev ? 'dev' : 'prod';
app.setName(APP_DISPLAY_NAME);

const gotSingleInstanceLock = app.requestSingleInstanceLock();
if (!gotSingleInstanceLock) {
  app.quit();
}

let mainWindow;
let serverInstance; // http.Server reference so we can close it on quit
let tray = null;
let isQuitting = false;
let hasShownBackgroundBalloon = false;
let documentPrintActive = false;
// Map of task IDs to working file watches.
const watchers = new Map();
let installMode = 'client';
let serviceManagedMode = false;
let awaitingInstallModeSelection = false;
let resolveInstallModeSelection = null;
let startServer;

function logMain(scope, payload = {}, level = 'info') {
  const logger =
    level === 'error'
      ? console.error
      : level === 'warn'
        ? console.warn
        : console.info;
  logger(`[main:${scope}]`, payload);
}

function formatErrorForLogs(error) {
  return {
    message: error?.message || String(error || ''),
    stack: error?.stack || '',
  };
}

function getProductionStartupErrorCopy() {
  return {
    title: `${APP_DISPLAY_NAME} couldn't start`,
    message: `${APP_DISPLAY_NAME} couldn't finish opening.`,
    detail: 'Please restart the app. If the problem continues, contact support. The technical details were saved to the app logs.',
  };
}

function getProductionFileWatchErrorMessage() {
  return 'Tradexa could not start watching the Word file. Try opening the translation again.';
}

async function showStartupErrorDialog(error) {
  logMain('app:startup-error', formatErrorForLogs(error), 'error');

  if (isDev) {
    dialog.showErrorBox('Startup Error', error?.stack || String(error));
    return;
  }

  const copy = getProductionStartupErrorCopy();
  await dialog.showMessageBox(mainWindow || undefined, {
    type: 'error',
    title: copy.title,
    message: copy.message,
    detail: copy.detail,
    buttons: ['OK'],
    defaultId: 0,
    noLink: true,
  }).catch(() => {});
}

function getStartServer() {
  if (!startServer) {
    ({ startServer } = require('./server'));
  }
  return startServer;
}

function showMainWindow() {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.setSkipTaskbar(false);
  if (!mainWindow.isVisible()) mainWindow.show();
  mainWindow.focus();
}

function hideMainWindowToBackground() {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  if (process.platform !== 'darwin') {
    mainWindow.setSkipTaskbar(true);
  }
  mainWindow.hide();

  if (!hasShownBackgroundBalloon && process.platform === 'win32' && tray?.displayBalloon) {
    tray.displayBalloon({
      title: `${APP_DISPLAY_NAME} is still running`,
      content: 'Use the tray icon to reopen the app or quit it completely.',
    });
    hasShownBackgroundBalloon = true;
  }
}

async function getTrayIcon() {
  const bundledIcon = nativeImage.createFromPath(APP_ICON_PATH);
  if (bundledIcon && !bundledIcon.isEmpty()) {
    return bundledIcon;
  }

  try {
    const icon = await app.getFileIcon(process.execPath, { size: 'normal' });
    if (icon && !icon.isEmpty()) return icon;
  } catch (error) {
    logMain('tray:icon-fallback', { message: error?.message || String(error) }, 'warn');
  }
  return nativeImage.createEmpty();
}

async function ensureTray() {
  if (tray) return tray;

  const trayIcon = await getTrayIcon();
  tray = new Tray(trayIcon);
  tray.setToolTip(APP_DISPLAY_NAME);
  tray.setContextMenu(Menu.buildFromTemplate([
    {
      label: `Open ${APP_DISPLAY_NAME}`,
      click: () => showMainWindow(),
    },
    {
      type: 'separator',
    },
    {
      label: 'Quit',
      click: () => {
        isQuitting = true;
        app.quit();
      },
    },
  ]));
  tray.on('click', () => showMainWindow());
  tray.on('double-click', () => showMainWindow());

  return tray;
}

function refreshInstallModeState() {
  installMode = getInstallMode();
  serviceManagedMode = !isDev && isWindows && isServiceInstallMode(installMode);
  logMain('install-mode:refresh', {
    installMode,
    serviceManagedMode,
    isDev,
    isWindows,
    isPackaged: app.isPackaged,
  });
}

function isPackagedNonWindowsRuntime() {
  return !isDev && !isWindows;
}

function shouldPromptForInstallMode() {
  return isPackagedNonWindowsRuntime() && !hasStoredInstallMode();
}

function shouldUseEmbeddedLanServerMode() {
  return isPackagedNonWindowsRuntime() && installMode === 'both';
}

function applyInstallModeEnvironment() {
  if (shouldUseEmbeddedLanServerMode()) {
    process.env.TRANSLATION_CENTER_SERVICE_MODE = '1';
    return;
  }
  delete process.env.TRANSLATION_CENTER_SERVICE_MODE;
}

function isFrontendOnlyRuntime() {
  return !isDev && installMode === 'client';
}

function shouldStartStandaloneBackend() {
  return !isFrontendOnlyRuntime();
}

function getPackagedRendererEntryPath() {
  return path.join(__dirname, '..', 'dist', 'index.html');
}

refreshInstallModeState();

function isWindowsServiceHealthyState(state) {
  return state === 'RUNNING' || state === 'START_PENDING';
}

function sanitizeLocalFileName(fileName) {
  return path.basename(String(fileName || 'document.doc')).replace(/[<>:"/\\|?*\x00-\x1f]/g, '_');
}

function getLegacyClientFilesDir() {
  const baseDir = app.isReady() ? app.getPath('userData') : path.join(require('os').tmpdir(), 'translation-center-app');
  return path.join(baseDir, 'client-files');
}

function getClientFilesDir() {
  // Resolve lazily so Electron has finalized its app identity and install mode first.
  return require('./paths').STORAGE_DIR;
}

function sanitizeLocalWorkspaceName(workspaceName) {
  return String(workspaceName || '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '_')
    .replace(/_+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 80) || 'item';
}

function sanitizeLegacyLocalWorkspaceName(workspaceName) {
  return String(workspaceName || '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-+|-+$/g, '') || 'client';
}

function getClientWorkspaceDir(workspaceName, taskId, serverKey) {
  const safeTaskId = String(taskId || 'task').replace(/[^a-z0-9_-]/gi, '_');
  if (serverKey) {
    const serverFolder = computeBufferHash(String(serverKey)).slice(0, 24);
    return path.join(getLegacyClientFilesDir(), 'workspaces', serverFolder, `task-${safeTaskId}`);
  }
  if (workspaceName) {
    return path.join(getClientFilesDir(), sanitizeLocalWorkspaceName(workspaceName));
  }
  return path.join(getClientFilesDir(), `task-${safeTaskId}`);
}

function hydrateLegacyClientFile(folderPath, safeName, { workspaceName, taskId, legacyBase } = {}) {
  const targetPath = path.join(folderPath, safeName);
  const safeTaskId = String(taskId || 'task').replace(/[^a-z0-9_-]/gi, '_');
  const roots = [...new Set([getLegacyClientFilesDir(), getClientFilesDir()])];
  const candidatePaths = [];

  roots.forEach((rootDir) => {
    if (!fs.existsSync(rootDir)) return;

    if (workspaceName) {
      candidatePaths.push(path.join(rootDir, sanitizeLocalWorkspaceName(workspaceName), safeName));
      candidatePaths.push(path.join(rootDir, sanitizeLegacyLocalWorkspaceName(workspaceName), safeName));
    }
    candidatePaths.push(path.join(rootDir, `task-${safeTaskId}`, safeName));

  });

  // Older workspaces could share a filename across jobs. Recover an edited file
  // only when the sidecar identifies the exact server revision it came from.
  const candidate = [...new Set(candidatePaths)]
    .filter((absPath) => path.resolve(absPath) !== path.resolve(targetPath) && fs.existsSync(absPath))
    .map((absPath) => ({ absPath, meta: readClientFileMeta(absPath), hash: computeFileHash(absPath) }))
    .filter(({ meta, hash }) => meta?.serverHash === legacyBase.hash
      && (meta.syncedHash || meta.serverHash) === legacyBase.hash
      && Date.parse(meta.serverUploadedAt) === Date.parse(legacyBase.uploadedAt)
      && hash !== legacyBase.hash);
  if (candidate.length === 0 || new Set(candidate.map(({ hash }) => hash)).size !== 1) return null;

  fs.mkdirSync(folderPath, { recursive: true });
  fs.copyFileSync(candidate[0].absPath, targetPath, fs.constants.COPYFILE_EXCL);
  writeClientFileMeta(targetPath, candidate[0].meta);
  return targetPath;
}

function isInsideClientFilesDir(absPath) {
  const target = path.resolve(String(absPath || ''));
  return [getClientFilesDir(), getLegacyClientFilesDir()].some((dir) => (
    target.startsWith(`${path.resolve(dir)}${path.sep}`)
  ));
}

function hasWordOwnerFile(absPath) {
  const dir = path.dirname(absPath);
  const name = path.basename(absPath);
  return [`~$${name}`, `~$${name.slice(2)}`].some((owner) => fs.existsSync(path.join(dir, owner)));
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

function computeBufferHash(buffer) {
  return crypto.createHash('sha256').update(buffer).digest('hex');
}

function computeFileHash(absPath) {
  return computeBufferHash(fs.readFileSync(absPath));
}

function getClientFileMetaPath(absPath) {
  return `${absPath}.tcmeta.json`;
}

function readClientFileMeta(absPath) {
  const metaPath = getClientFileMetaPath(absPath);
  if (!fs.existsSync(metaPath)) return null;
  try {
    return JSON.parse(fs.readFileSync(metaPath, 'utf8'));
  } catch {
    return null;
  }
}

function writeClientFileMeta(absPath, nextMeta = {}) {
  const metaPath = getClientFileMetaPath(absPath);
  const normalized = {
    version: 1,
    serverHash: nextMeta.serverHash || null,
    syncedHash: nextMeta.syncedHash || null,
    pendingUploadHash: nextMeta.pendingUploadHash || null,
    serverUploadedAt: nextMeta.serverUploadedAt || null,
    lastSyncedAt: nextMeta.lastSyncedAt || new Date().toISOString(),
    source: nextMeta.source || 'unknown',
  };
  writeClientFileAtomically(metaPath, JSON.stringify(normalized, null, 2));
  return normalized;
}

function writeClientFileAtomically(absPath, bytes) {
  const tempPath = path.join(path.dirname(absPath), `.tradexa-${crypto.randomUUID()}.tmp`);
  try {
    fs.writeFileSync(tempPath, bytes, { flag: 'wx', mode: 0o600 });
    fs.renameSync(tempPath, absPath);
  } finally {
    try { fs.unlinkSync(tempPath); } catch {}
  }
}

function readStableClientFile(absPath) {
  const before = fs.statSync(absPath);
  const bytes = fs.readFileSync(absPath);
  const stats = fs.statSync(absPath);
  if (!bytes.length || bytes.length !== stats.size || before.ino !== stats.ino
    || before.ctimeMs !== stats.ctimeMs || before.mtimeMs !== stats.mtimeMs) {
    throw new Error('Word is still writing the file. Wait for the save to finish and try again.');
  }
  return { bytes, hash: computeBufferHash(bytes), mtimeMs: stats.mtimeMs, meta: readClientFileMeta(absPath) };
}

const MAX_LOCAL_SAVED_COPIES = 20;
const LOCAL_SAVED_COPY_NAME = /^Word save \d{4}(?:-\d{2}){2}T(?:\d{2}-){3}\d{3}Z [\da-f]{12}\.[a-z0-9]+$/i;

function keepLocalWordSave(absPath) {
  const ext = path.extname(absPath).toLowerCase();
  if (!EDITOR_FRIENDLY_EXTENSIONS.has(ext)) return;
  const { bytes, hash, mtimeMs, meta } = readStableClientFile(absPath);
  if (hash === meta?.syncedHash) return;

  // Capture the disk save before involving the network. A second offline save
  // can then replace the working file without erasing the earlier edits.
  const folder = path.join(path.dirname(absPath), 'Saved copies');
  const stamp = new Date(mtimeMs).toISOString().replace(/[:.]/g, '-');
  const copy = path.join(folder, `Word save ${stamp} ${hash.slice(0, 12)}${ext}`);
  fs.mkdirSync(folder, { recursive: true });
  if (fs.existsSync(copy)) return;
  writeClientFileAtomically(copy, bytes);

  const oldCopies = fs.readdirSync(folder).filter((name) => LOCAL_SAVED_COPY_NAME.test(name)).sort().reverse();
  for (const name of oldCopies.slice(MAX_LOCAL_SAVED_COPIES)) {
    try { fs.unlinkSync(path.join(folder, name)); } catch {}
  }
}

function buildClientFileState(absPath, folderPath, fileName) {
  if (!fs.existsSync(absPath)) {
    return { ok: false, exists: false, absPath, folderPath, fileName };
  }

  const stats = fs.statSync(absPath);
  return {
    ok: true,
    exists: true,
    absPath,
    folderPath,
    fileName,
    hash: computeFileHash(absPath),
    mtimeMs: stats.mtimeMs,
    size: stats.size,
    meta: readClientFileMeta(absPath),
  };
}

function createClientFileBackup(absPath, reason = 'backup') {
  const folderPath = path.dirname(absPath);
  const ext = path.extname(absPath);
  const baseName = path.basename(absPath, ext);
  const safeReason = String(reason || 'backup').replace(/[^a-z0-9_-]+/gi, '-').replace(/-+/g, '-').replace(/^-+|-+$/g, '') || 'backup';
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const backupName = `${baseName}.${safeReason}.${stamp}${ext}`;
  const backupPath = path.join(folderPath, backupName);
  fs.copyFileSync(absPath, backupPath);
  return backupPath;
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function isEditorFriendlyDocument(absPath) {
  return EDITOR_FRIENDLY_EXTENSIONS.has(path.extname(String(absPath || '')).toLowerCase());
}

function uniquePaths(values = []) {
  return [...new Set(values.filter(Boolean).map((value) => path.normalize(String(value))))];
}

function firstExistingPath(values = []) {
  return uniquePaths(values).find((value) => fs.existsSync(value)) || '';
}

function resolveExecutableWithWhere(binaryName) {
  if (!binaryName) return '';
  try {
    const output = execFileSync('where', [binaryName], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
      windowsHide: true,
    });
    return output
      .split(/\r?\n/)
      .map((entry) => entry.trim())
      .find((entry) => entry && fs.existsSync(entry)) || '';
  } catch {
    return '';
  }
}

function getWindowsDocumentLaunchers(absPath) {
  const programRoots = uniquePaths([
    process.env.ProgramFiles,
    process.env['ProgramFiles(x86)'],
    process.env.LOCALAPPDATA,
  ]);
  const officeRoots = ['root/Office16', 'root/Office15', 'Office16', 'Office15', 'Office14', 'Office13', 'Office12'];

  const wordCandidates = [];
  programRoots.forEach((root) => {
    officeRoots.forEach((officeRoot) => {
      wordCandidates.push(path.join(root, 'Microsoft Office', officeRoot, 'WINWORD.EXE'));
    });
  });

  const libreOfficeCandidates = [];
  const openOfficeCandidates = [];
  const wpsCandidates = [];
  const onlyOfficeCandidates = [];
  programRoots.forEach((root) => {
    libreOfficeCandidates.push(path.join(root, 'LibreOffice', 'program', 'soffice.exe'));
    openOfficeCandidates.push(path.join(root, 'OpenOffice 4', 'program', 'swriter.exe'));
    wpsCandidates.push(path.join(root, 'WPS Office', 'office6', 'wps.exe'));
    wpsCandidates.push(path.join(root, 'Kingsoft', 'WPS Office', 'office6', 'wps.exe'));
    onlyOfficeCandidates.push(path.join(root, 'ONLYOFFICE', 'DesktopEditors', 'DesktopEditors.exe'));
  });

  return [
    {
      label: 'Microsoft Word',
      command: resolveExecutableWithWhere('WINWORD.EXE') || firstExistingPath(wordCandidates),
      args: ['/n', absPath],
    },
    {
      label: 'LibreOffice Writer',
      command: resolveExecutableWithWhere('soffice.exe') || firstExistingPath(libreOfficeCandidates),
      args: ['--writer', absPath],
    },
    {
      label: 'OpenOffice Writer',
      command: resolveExecutableWithWhere('swriter.exe') || firstExistingPath(openOfficeCandidates),
      args: [absPath],
    },
    {
      label: 'WPS Writer',
      command: resolveExecutableWithWhere('wps.exe') || firstExistingPath(wpsCandidates),
      args: [absPath],
    },
    {
      label: 'ONLYOFFICE Desktop Editors',
      command: resolveExecutableWithWhere('DesktopEditors.exe') || firstExistingPath(onlyOfficeCandidates),
      args: [absPath],
    },
  ].filter((launcher) => launcher.command);
}

function spawnDetached(command, args = []) {
  return new Promise((resolve, reject) => {
    try {
      const child = spawn(command, args, {
        detached: true,
        stdio: 'ignore',
        windowsHide: true,
      });
      child.once('error', reject);
      child.once('spawn', () => {
        child.unref();
        resolve();
      });
    } catch (error) {
      reject(error);
    }
  });
}

async function tryLaunchWithCandidates(candidates = []) {
  const failures = [];
  for (const candidate of candidates) {
    try {
      await spawnDetached(candidate.command, candidate.args);
      return { ok: true, launcher: candidate.label };
    } catch (error) {
      failures.push(`${candidate.label}: ${error.message}`);
    }
  }
  return {
    ok: false,
    attempted: candidates.length > 0,
    failures,
  };
}

async function openDocumentPath(absPath) {
  if (!fs.existsSync(absPath)) return { error: 'File not found: ' + absPath };

  if (isWindows && isEditorFriendlyDocument(absPath)) {
    const launchResult = await tryLaunchWithCandidates(getWindowsDocumentLaunchers(absPath));
    if (launchResult.ok) return { error: null, launcher: launchResult.launcher };

    const err = await shell.openPath(absPath);
    if (!err) return { error: null };

    if (launchResult.attempted) {
      return {
        error: `${err}. ${APP_DISPLAY_NAME} also tried Word/LibreOffice/WPS/ONLYOFFICE automatically.`,
      };
    }

    return {
      error: `${err}. No compatible document editor was detected automatically. Install or repair Microsoft Word, LibreOffice, WPS Office, or ONLYOFFICE.`,
    };
  }

  const err = await shell.openPath(absPath);
  return { error: err || null };
}

function runPowerShellCommand(script) {
  return new Promise((resolve) => {
    if (!isWindows) {
      resolve({ ok: false, error: 'Direct scanner capture is available only on Windows.' });
      return;
    }

    const child = spawn('powershell.exe', [
      '-NoProfile',
      '-NonInteractive',
      '-ExecutionPolicy',
      'Bypass',
      '-Command',
      script,
    ], {
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    });

    let stdout = '';
    let stderr = '';

    child.stdout.on('data', (chunk) => {
      stdout += chunk.toString();
    });

    child.stderr.on('data', (chunk) => {
      stderr += chunk.toString();
    });

    child.on('error', (error) => {
      resolve({ ok: false, error: error.message, stdout, stderr });
    });

    child.on('close', (code) => {
      if (code !== 0) {
        resolve({
          ok: false,
          error: stderr.trim() || `PowerShell exited with code ${code}`,
          stdout,
          stderr,
        });
        return;
      }

      resolve({ ok: true, stdout, stderr });
    });
  });
}

function toPowerShellString(value) {
  return `'${String(value || '').replace(/'/g, "''")}'`;
}

async function listAvailableScanners() {
  if (!isWindows) {
    return {
      ok: true,
      supported: false,
      scanners: [],
      message: 'Direct scanner capture is available only in the Windows desktop app.',
    };
  }

  const script = `
    $items = @()
    try {
      $manager = New-Object -ComObject WIA.DeviceManager
      foreach ($info in $manager.DeviceInfos) {
        try {
          if ([int]$info.Type -ne 1) { continue }
          $name = ''
          try { $name = [string]$info.Properties['Name'].Value } catch { $name = [string]$info.DeviceID }
          $items += [pscustomobject]@{
            id = [string]$info.DeviceID
            name = $name
          }
        } catch {}
      }
    } catch {}
    [pscustomobject]@{ scanners = $items } | ConvertTo-Json -Compress -Depth 4
  `;

  const result = await runPowerShellCommand(script);
  if (!result.ok) {
    return {
      ok: false,
      supported: true,
      scanners: [],
      error: result.error,
    };
  }

  try {
    const parsed = JSON.parse(result.stdout || '{}');
    return {
      ok: true,
      supported: true,
      scanners: Array.isArray(parsed.scanners) ? parsed.scanners : [],
    };
  } catch (error) {
    return {
      ok: false,
      supported: true,
      scanners: [],
      error: error.message,
    };
  }
}

async function scanFromConfiguredScanner({ scannerId, scannerName } = {}) {
  if (!isWindows) {
    return { ok: false, error: 'Direct scanner capture is available only on Windows.' };
  }

  if (!scannerId) {
    return { ok: false, error: 'Choose a scanner first in Settings.' };
  }

  const script = `
    $scannerId = ${toPowerShellString(scannerId)}
    $scannerName = ${toPowerShellString(scannerName)}
    $format = '{B96B3CAE-0728-11D3-9D7B-0000F81EF32E}'
    try {
      $manager = New-Object -ComObject WIA.DeviceManager
      $deviceInfo = $null
      foreach ($info in $manager.DeviceInfos) {
        if ([string]$info.DeviceID -eq $scannerId) {
          $deviceInfo = $info
          break
        }
      }
      if ($null -eq $deviceInfo) {
        throw "The configured scanner was not found: $scannerName"
      }

      $device = $deviceInfo.Connect()
      $item = $device.Items.Item(1)
      $dialog = New-Object -ComObject WIA.CommonDialog
      $image = $dialog.ShowTransfer($item, $format, $false)
      if ($null -eq $image) {
        [pscustomobject]@{ cancelled = $true } | ConvertTo-Json -Compress
        exit 0
      }

      $tempPath = Join-Path $env:TEMP ('tradexa-scan-' + [guid]::NewGuid().ToString() + '.jpg')
      $image.SaveFile($tempPath)
      [pscustomobject]@{
        cancelled = $false
        path = $tempPath
        fileName = [System.IO.Path]::GetFileName($tempPath)
        mimeType = 'image/jpeg'
      } | ConvertTo-Json -Compress -Depth 4
    } catch {
      $message = $_.Exception.Message
      if ($message -match 'cancel') {
        [pscustomobject]@{
          cancelled = $true
          error = $message
        } | ConvertTo-Json -Compress -Depth 4
        exit 0
      }
      Write-Error $message
      exit 1
    }
  `;

  const result = await runPowerShellCommand(script);
  if (!result.ok) {
    return { ok: false, error: result.error };
  }

  let parsed;
  try {
    parsed = JSON.parse(result.stdout || '{}');
  } catch (error) {
    return { ok: false, error: error.message };
  }

  if (parsed.cancelled) {
    return { ok: false, cancelled: true, error: parsed.error || 'The scan was cancelled.' };
  }

  if (!parsed.path || !fs.existsSync(parsed.path)) {
    return { ok: false, error: 'The scanned file could not be read.' };
  }

  try {
    const bytes = fs.readFileSync(parsed.path);
    return {
      ok: true,
      fileName: parsed.fileName || path.basename(parsed.path),
      mimeType: parsed.mimeType || 'image/jpeg',
      bytes,
    };
  } finally {
    try { fs.unlinkSync(parsed.path); } catch (_) {}
  }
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
        <div class="eyebrow">${escapeHtml(APP_DISPLAY_NAME)}</div>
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

function getInstallModeSelectionUrl() {
  const html = `<!doctype html>
  <html>
    <head>
      <meta charset="utf-8" />
      <title>Choose Setup Mode</title>
      <style>
        :root {
          color-scheme: light dark;
          --bg-a: #081120;
          --bg-b: #10263b;
          --card: rgba(11, 28, 45, 0.82);
          --card-hover: rgba(17, 40, 61, 0.95);
          --border: rgba(143, 191, 230, 0.18);
          --text: #eef6ff;
          --muted: rgba(238, 246, 255, 0.72);
          --accent: #65b3ff;
          --accent-strong: #8ac5ff;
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
          padding: 28px;
        }
        .shell {
          width: min(920px, 100%);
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
          font-size: 34px;
          line-height: 1.05;
          font-weight: 800;
          letter-spacing: -0.04em;
        }
        p {
          margin: 0;
          color: var(--muted);
          font-size: 15px;
          line-height: 1.6;
        }
        .grid {
          display: grid;
          grid-template-columns: repeat(2, minmax(0, 1fr));
          gap: 16px;
          margin-top: 22px;
        }
        button.mode {
          text-align: left;
          border: 1px solid var(--border);
          border-radius: 20px;
          padding: 20px 18px;
          background: rgba(8, 17, 32, 0.42);
          color: var(--text);
          cursor: pointer;
          transition: transform 140ms ease, border-color 140ms ease, background 140ms ease;
        }
        button.mode:hover:not(:disabled) {
          transform: translateY(-1px);
          border-color: rgba(138, 197, 255, 0.5);
          background: var(--card-hover);
        }
        button.mode:disabled {
          opacity: 0.72;
          cursor: progress;
        }
        .mode-title {
          display: block;
          font-size: 20px;
          font-weight: 800;
          margin-bottom: 8px;
          letter-spacing: -0.02em;
        }
        .mode-copy {
          display: block;
          color: var(--muted);
          font-size: 14px;
          line-height: 1.6;
        }
        .note {
          margin-top: 18px;
          padding: 14px 16px;
          border-radius: 16px;
          border: 1px solid rgba(138, 197, 255, 0.18);
          background: rgba(101,179,255,0.08);
          color: var(--muted);
          font-size: 14px;
          line-height: 1.6;
        }
        .status {
          margin-top: 14px;
          min-height: 20px;
          color: var(--accent-strong);
          font-size: 14px;
          font-weight: 600;
        }
        @media (max-width: 820px) {
          .grid { grid-template-columns: 1fr; }
          h1 { font-size: 30px; }
        }
      </style>
    </head>
    <body>
      <main class="shell">
        <div class="eyebrow">${escapeHtml(APP_DISPLAY_NAME)}</div>
        <h1>Choose How This Computer Should Run</h1>
        <p>Select the setup mode once. ${escapeHtml(APP_DISPLAY_NAME)} will remember it for future launches.</p>

        <div class="grid">
          <button class="mode" data-mode="client">
            <span class="mode-title">Frontend Only</span>
            <span class="mode-copy">Use this computer as a workstation that connects to another ${escapeHtml(APP_DISPLAY_NAME)} server app on your local network.</span>
          </button>
          <button class="mode" data-mode="both">
            <span class="mode-title">Server App</span>
            <span class="mode-copy">Run the full ${escapeHtml(APP_DISPLAY_NAME)} app on this computer with both frontend and backend together.</span>
          </button>
        </div>

        <div class="note">Use <strong>Server App</strong> on the main office computer. Use <strong>Frontend Only</strong> on the other computers, then enter the server address when they connect.</div>
        <div id="status" class="status" aria-live="polite"></div>
      </main>
      <script>
        const status = document.getElementById('status');
        const buttons = Array.from(document.querySelectorAll('button[data-mode]'));

        async function chooseMode(mode) {
          buttons.forEach((button) => {
            button.disabled = true;
            button.style.opacity = button.dataset.mode === mode ? '1' : '0.6';
          });
          status.textContent = 'Saving setup mode…';
          try {
            await window.electronAPI.setInstallMode(mode);
            status.textContent = 'Starting Tradexa…';
          } catch (error) {
            status.textContent = error?.message || 'Could not save the setup mode.';
            buttons.forEach((button) => {
              button.disabled = false;
              button.style.opacity = '1';
            });
          }
        }

        buttons.forEach((button) => {
          button.addEventListener('click', () => chooseMode(button.dataset.mode));
        });
      </script>
    </body>
  </html>`;

  return `data:text/html;charset=UTF-8,${encodeURIComponent(html)}`;
}

async function showInstallModeSelection() {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  await mainWindow.loadURL(getInstallModeSelectionUrl());
  if (!mainWindow.isVisible()) mainWindow.show();
}

async function ensureInstallModeSelected() {
  if (!shouldPromptForInstallMode()) return;
  awaitingInstallModeSelection = true;
  await showInstallModeSelection();
  await new Promise((resolve) => {
    resolveInstallModeSelection = resolve;
  });
  awaitingInstallModeSelection = false;
  refreshInstallModeState();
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

  throw new Error(`Timed out waiting for the ${APP_DISPLAY_NAME} service at ${url}: ${lastError?.message || 'unknown error'}`);
}

async function canBindToLocalPort(port, host = '127.0.0.1') {
  return new Promise((resolve) => {
    const probe = net.createServer();
    let settled = false;

    const finish = (result) => {
      if (settled) return;
      settled = true;
      resolve(result);
    };

    probe.once('error', () => finish(false));
    probe.once('listening', () => {
      probe.close(() => finish(true));
    });

    probe.listen(port, host);
  });
}

async function startEmbeddedServiceFallback(error, { warn = true } = {}) {
  logMain('backend:embedded-fallback', {
    installMode,
    warn,
    reason: error?.message || String(error || ''),
  }, warn ? 'warn' : 'info');
  process.env.TRANSLATION_CENTER_SERVICE_MODE = '1';
  serverInstance = await getStartServer()();
  if (!warn) return;
  dialog.showMessageBox(mainWindow || undefined, {
    type: 'warning',
    title: 'Service Startup Warning',
    message: `The Windows service did not respond in time. ${APP_DISPLAY_NAME} started the backend inside the desktop app for this session.`,
    detail: error?.message || String(error),
  }).catch(() => {});
}

async function startEmbeddedServiceIfPortIsFree(error, title, detail) {
  const portAvailable = await canBindToLocalPort(3001);
  if (!portAvailable) return false;

  showStartupScreen(title, detail);
  try {
    await startEmbeddedServiceFallback(error, { warn: false });
    return true;
  } catch (startError) {
    if (startError?.code === 'EADDRINUSE') {
      return false;
    }
    throw startError;
  }
}

async function ensureBothModeBackendReady() {
  showStartupScreen(
    `Starting ${APP_DISPLAY_NAME}`,
    'Checking the local Windows service. If it is not ready quickly, the desktop app will open with its built-in server.'
  );

  const initialServiceState = readWindowsServiceState();

  if (!isWindowsServiceHealthyState(initialServiceState)) {
    // Give the installed Windows service first ownership of port 3001. Starting
    // the embedded fallback before this attempt creates a permanent collision:
    // the fallback grabs the port and the service can no longer start.
    tryStartWindowsService();
    await sleep(1500);

    const startedServiceState = readWindowsServiceState();
    if (isWindowsServiceHealthyState(startedServiceState)) {
      try {
        await waitForServer(APP_URL, 6000);
        return;
      } catch (error) {
        logMain('backend:service-started-but-unreachable', {
          serviceState: startedServiceState,
          error: error?.message || String(error || ''),
        }, 'warn');
      }
    }

    const startedEmbedded = await startEmbeddedServiceIfPortIsFree(
      null,
      'Starting Local Server',
      'Opening the desktop app with its built-in server for a faster launch.'
    );
    if (startedEmbedded) return;
  }

  const quickWaitMs = initialServiceState === 'START_PENDING' ? 4000 : 2500;

  try {
    await waitForServer(APP_URL, quickWaitMs);
    return;
  } catch (error) {
    const startedEmbedded = await startEmbeddedServiceIfPortIsFree(
      error,
      'Starting Local Server',
      `The Windows service is taking too long. ${APP_DISPLAY_NAME} is switching to its built-in server.`
    );
    if (startedEmbedded) return;

    showStartupScreen(
      'Finishing Startup',
      'The local service is still busy. Waiting a little longer before giving up.'
    );

    try {
      await waitForServer(APP_URL, 3000);
      return;
    } catch (finalError) {
      const startedLateFallback = await startEmbeddedServiceIfPortIsFree(
        finalError,
        'Starting Local Server',
        `The Windows service is still unavailable. ${APP_DISPLAY_NAME} is switching to its built-in server.`
      );
      if (startedLateFallback) return;
      throw finalError;
    }
  }
}

async function ensureManagedBackendReady() {
  logMain('backend:managed-start', {
    installMode,
    appUrl: APP_URL,
    serviceManagedMode,
  });
  if (installMode === 'both') {
    await ensureBothModeBackendReady();
    return;
  }

  showStartupScreen(
    `Starting ${APP_DISPLAY_NAME}`,
    'Connecting to the Windows service.'
  );

  let serviceState = readWindowsServiceState();
  if (!isWindowsServiceHealthyState(serviceState)) {
    tryStartWindowsService();
    await sleep(1500);
    serviceState = readWindowsServiceState();
  }

  const timeoutMs = 45000;

  try {
    await waitForServer(APP_URL, timeoutMs);
  } catch (error) {
    const latestServiceState = readWindowsServiceState();
    if (installMode === 'both' && !isWindowsServiceHealthyState(latestServiceState)) {
      showStartupScreen(
        'Starting Local Server',
        `The Windows service is not responding. ${APP_DISPLAY_NAME} is switching to the built-in server for this session.`
      );
      await startEmbeddedServiceFallback(error);
      return;
    }
    throw error;
  }
}

function createWindow() {
  mainWindow = new BrowserWindow({
    title: APP_DISPLAY_NAME,
    width: 1400,
    height: 900,
    minWidth: 1100,
    minHeight: 700,
    icon: APP_ICON_PATH,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      // File sync and retry timers must keep running with Word in front.
      backgroundThrottling: false,
    },
    // titleBarStyle: 'hiddenInset' is macOS-only — use default on Windows
    ...(isWindows ? {} : { titleBarStyle: 'hiddenInset' }),
    backgroundColor: '#0f172a',
    show: false,
  });

  showStartupScreen(`Starting ${APP_DISPLAY_NAME}`, 'Preparing the desktop app…');

  mainWindow.webContents.on('did-finish-load', () => {
    logMain('window:did-finish-load', {
      url: mainWindow?.webContents.getURL(),
    });
  });

  mainWindow.webContents.on('context-menu', (_event, { isEditable, selectionText, editFlags }) => {
    const template = isEditable
      ? [
        { role: 'undo', enabled: editFlags.canUndo },
        { role: 'redo', enabled: editFlags.canRedo },
        { type: 'separator' },
        { role: 'cut', enabled: editFlags.canCut },
        { role: 'copy', enabled: editFlags.canCopy },
        { role: 'paste', enabled: editFlags.canPaste },
        { type: 'separator' },
        { role: 'selectAll', enabled: editFlags.canSelectAll },
      ]
      : selectionText && editFlags.canCopy ? [{ role: 'copy' }] : [];
    if (template.length && mainWindow && !mainWindow.isDestroyed()) {
      Menu.buildFromTemplate(template).popup({ window: mainWindow });
    }
  });

  mainWindow.webContents.on('did-fail-load', (_event, errorCode, errorDescription, validatedURL, isMainFrame) => {
    logMain('window:did-fail-load', {
      errorCode,
      errorDescription,
      validatedURL,
      isMainFrame,
      currentUrl: mainWindow?.webContents.getURL(),
    }, 'error');
  });

  mainWindow.webContents.on('did-navigate', (_event, url) => {
    logMain('window:did-navigate', { url });
  });

  mainWindow.webContents.on('console-message', (_event, level, message, line, sourceId) => {
    logMain('window:console-message', {
      level,
      message,
      line,
      sourceId,
    }, level >= 2 ? 'warn' : 'info');
  });

  mainWindow.once('ready-to-show', () => showMainWindow());

  mainWindow.on('close', (event) => {
    if (isQuitting || awaitingInstallModeSelection) return;
    event.preventDefault();
    hideMainWindowToBackground();
  });

  mainWindow.on('closed', () => {
    mainWindow = null;
    if (awaitingInstallModeSelection) {
      app.quit();
    }
  });
}

async function loadAppWindow() {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  if (isDev) {
    const targetUrl = 'http://localhost:5173';
    logMain('window:load-target', { mode: 'dev', targetUrl });
    if (mainWindow.webContents.getURL() === targetUrl) return;
    await mainWindow.loadURL(targetUrl);
  } else if (isFrontendOnlyRuntime()) {
    const entryPath = getPackagedRendererEntryPath();
    const targetUrl = pathToFileURL(entryPath).toString();
    logMain('window:load-target', { mode: 'frontend-only', targetUrl, entryPath });
    if (mainWindow.webContents.getURL() === targetUrl || mainWindow.webContents.getURL().startsWith(`${targetUrl}#`)) {
      return;
    }
    await mainWindow.loadFile(entryPath);
  } else {
    logMain('window:load-target', { mode: 'server-backed', targetUrl: APP_URL });
    if (mainWindow.webContents.getURL() === APP_URL) return;
    await mainWindow.loadURL(APP_URL);
  }
  showMainWindow();
}

async function loadPrimaryWindowForCurrentMode() {
  await loadAppWindow();
}

app.whenReady().then(async () => {
  require('./documentPrinting').cleanupPrintCopies().catch((error) => {
    logMain('document:print-copy-cleanup', formatErrorForLogs(error), 'warn');
  });
  if (app.dock?.setIcon && fs.existsSync(APP_ICON_PATH)) {
    app.dock.setIcon(APP_ICON_PATH);
  }
  createWindow();
  await ensureTray();
  try {
    logMain('app:startup', {
      platform: process.platform,
      isDev,
      isPackaged: app.isPackaged,
      initialInstallMode: installMode,
      serviceManagedMode,
      appUrl: APP_URL,
    });
    await ensureInstallModeSelected();
    if (serviceManagedMode) {
      await ensureManagedBackendReady();
    } else {
      applyInstallModeEnvironment();
      logMain('backend:mode-selection', {
        shouldStartStandaloneBackend: shouldStartStandaloneBackend(),
        frontendOnlyRuntime: isFrontendOnlyRuntime(),
        transport: shouldStartStandaloneBackend() ? 'embedded-server' : 'static-file',
        serviceModeEnv: process.env.TRANSLATION_CENTER_SERVICE_MODE || '',
      });
      if (shouldStartStandaloneBackend()) {
        serverInstance = await getStartServer()();
      }
    }
    await loadPrimaryWindowForCurrentMode();
  } catch (error) {
    await showStartupErrorDialog(error);
    app.exit(1);
    return;
  }

  app.on('activate', async () => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      showMainWindow();
      return;
    }
    createWindow();
    try {
      await loadPrimaryWindowForCurrentMode();
    } catch (error) {
      await showStartupErrorDialog(error);
    }
  });
});

app.on('second-instance', () => {
  if (mainWindow) {
    showMainWindow();
  }
});

app.on('window-all-closed', () => {
  if (isQuitting && process.platform !== 'darwin') app.quit();
});

app.on('before-quit', () => {
  isQuitting = true;
});

// Clean up everything before the process exits
app.on('will-quit', (event) => {
  if (tray) {
    tray.destroy();
    tray = null;
  }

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
ipcMain.handle('window:focusInput', (event) => {
  if (event.sender !== mainWindow?.webContents || event.senderFrame !== event.sender.mainFrame
    || mainWindow.isDestroyed() || !mainWindow.isFocused()) return false;
  // Repair the native/renderer focus disagreement left by older JS dialogs.
  if (isWindows) mainWindow.blur();
  mainWindow.focus();
  mainWindow.webContents.focus();
  return true;
});

let confirmationOpen = false;
ipcMain.handle('dialog:confirmAction', async (event, payload = {}) => {
  const owner = mainWindow;
  if (event.sender !== owner?.webContents || event.senderFrame !== event.sender.mainFrame
    || confirmationOpen || owner.isDestroyed() || typeof payload.message !== 'string') return false;
  confirmationOpen = true;
  try {
    const result = await dialog.showMessageBox(owner, {
      type: 'question',
      title: APP_DISPLAY_NAME,
      message: payload.message.slice(0, 8000),
      buttons: [
        String(payload.cancelLabel || 'Cancel').slice(0, 80),
        String(payload.confirmLabel || 'Confirm').slice(0, 80),
      ],
      defaultId: 0,
      cancelId: 0,
      noLink: true,
    });
    return result.response === 1;
  } catch (error) {
    logMain('dialog:confirmation-error', formatErrorForLogs(error), 'warn');
    return false;
  } finally {
    confirmationOpen = false;
    if (!owner.isDestroyed() && owner.isFocused()) owner.webContents.focus();
  }
});

ipcMain.handle('dialog:openFile', async (_event, filters) => {
  const result = await dialog.showOpenDialog(mainWindow, {
    properties: ['openFile'],
    filters: filters || [{ name: 'Documents', extensions: ['pdf', 'docx', 'doc', 'rtf', 'txt', 'odt', 'jpg', 'jpeg', 'png', 'tif', 'tiff', 'bmp', 'webp'] }],
  });
  return result;
});

ipcMain.handle('scanner:list', async () => {
  return listAvailableScanners();
});

ipcMain.handle('scanner:scan', async (_event, options) => {
  return scanFromConfiguredScanner(options);
});

// ── IPC: open a document in an available editor, with OS fallback
ipcMain.handle('shell:openFile', async (_event, absPath) => {
  return openDocumentPath(absPath);
});

ipcMain.handle('document:print', async (event, { fileName, bytes, expectedHash } = {}) => {
  if (event.sender !== mainWindow?.webContents || event.senderFrame !== event.sender.mainFrame) {
    return { ok: false, error: 'Printing is only available from the Tradexa task window.' };
  }
  if (documentPrintActive) return { ok: false, error: 'Close the current print dialog before printing another document.' };
  documentPrintActive = true;
  try {
    const { printDocument } = require('./documentPrinting');
    return await printDocument({
      fileName,
      bytes: bufferFromIpcBytes(bytes),
      expectedHash,
      owner: mainWindow,
      openDocument: openDocumentPath,
    });
  } catch (error) {
    logMain('document:print-error', formatErrorForLogs(error), 'error');
    return { ok: false, error: 'Could not prepare the document for printing.' };
  } finally {
    documentPrintActive = false;
  }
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
ipcMain.handle('client-file:save', async (_event, {
  taskId, workspaceName, serverKey, fileName, bytes, expectedLocalHash, expectedDownloadHash, protectOpenDocument, meta,
} = {}) => {
  let tempPath;
  try {
    const folderPath = getClientWorkspaceDir(workspaceName, taskId, serverKey);
    fs.mkdirSync(folderPath, { recursive: true });
    const safeName = sanitizeLocalFileName(fileName);
    const absPath = path.join(folderPath, safeName);
    const buffer = bufferFromIpcBytes(bytes);
    const hash = computeBufferHash(buffer);
    if (expectedDownloadHash && hash !== expectedDownloadHash) {
      throw new Error('The server file changed during download. Reopen the document to get the latest version.');
    }
    tempPath = path.join(folderPath, `.tradexa-${crypto.randomUUID()}.tmp`);
    fs.writeFileSync(tempPath, buffer, { flag: 'wx' });
    if (expectedLocalHash !== undefined) {
      const currentHash = fs.existsSync(absPath) ? computeFileHash(absPath) : null;
      if (currentHash !== expectedLocalHash) {
        throw new Error('The local document changed while opening it. Its edits were kept. Try opening it again.');
      }
      if (currentHash && protectOpenDocument && hasWordOwnerFile(absPath)) {
        throw new Error('A newer server version is available. Close this document in Word, then reopen it from Tradexa.');
      }
    }
    fs.renameSync(tempPath, absPath);
    if (meta) writeClientFileMeta(absPath, meta);
    return { ok: true, absPath, folderPath, fileName: safeName, hash };
  } catch (error) {
    return { ok: false, error: error.message };
  } finally {
    if (tempPath) {
      try { fs.unlinkSync(tempPath); } catch {}
    }
  }
});

ipcMain.handle('client-file:read', async (_event, absPath) => {
  try {
    if (!isInsideClientFilesDir(absPath)) return { ok: false, error: 'File is outside the client working folder' };
    if (!fs.existsSync(absPath)) return { ok: false, error: 'File not found: ' + absPath };
    return {
      ok: true,
      fileName: path.basename(absPath),
      ...readStableClientFile(absPath),
    };
  } catch (error) {
    return { ok: false, error: error.message };
  }
});

ipcMain.handle('client-file:get', async (_event, { taskId, workspaceName, serverKey, fileName, legacyBase } = {}) => {
  try {
    const folderPath = getClientWorkspaceDir(workspaceName, taskId, serverKey);
    const safeName = sanitizeLocalFileName(fileName);
    const absPath = path.join(folderPath, safeName);
    if (!fs.existsSync(absPath) && workspaceName && legacyBase?.hash && legacyBase.uploadedAt) {
      const restoredPath = hydrateLegacyClientFile(folderPath, safeName, { workspaceName, taskId, legacyBase });
      if (restoredPath && fs.existsSync(restoredPath)) {
        return buildClientFileState(restoredPath, folderPath, safeName);
      }
    }
    return buildClientFileState(absPath, folderPath, safeName);
  } catch (error) {
    return { ok: false, exists: false, error: error.message };
  }
});

ipcMain.handle('client-file:updateMeta', async (_event, { taskId, workspaceName, serverKey, fileName, meta } = {}) => {
  try {
    const folderPath = getClientWorkspaceDir(workspaceName, taskId, serverKey);
    const safeName = sanitizeLocalFileName(fileName);
    const absPath = path.join(folderPath, safeName);
    if (!fs.existsSync(absPath)) {
      return { ok: false, error: 'File not found: ' + absPath };
    }
    const nextMeta = writeClientFileMeta(absPath, meta || {});
    return { ok: true, absPath, folderPath, fileName: safeName, meta: nextMeta };
  } catch (error) {
    return { ok: false, error: error.message };
  }
});

ipcMain.handle('client-file:backup', async (_event, { absPath, reason } = {}) => {
  try {
    if (!isInsideClientFilesDir(absPath)) return { ok: false, error: 'File is outside the client working folder' };
    if (!fs.existsSync(absPath)) return { ok: false, error: 'File not found: ' + absPath };
    const backupPath = createClientFileBackup(absPath, reason);
    return { ok: true, backupPath };
  } catch (error) {
    return { ok: false, error: error.message };
  }
});

ipcMain.handle('client-file:openTaskFolder', async (_event, payload) => {
  try {
    const taskId = typeof payload === 'object' ? payload?.taskId : payload;
    const workspaceName = typeof payload === 'object' ? payload?.workspaceName : null;
    const folderPath = getClientWorkspaceDir(workspaceName, taskId);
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
  try {
    if (!absPath || !isInsideClientFilesDir(absPath) || !fs.existsSync(absPath)) {
      return { ok: false, error: 'Local working file not found' };
    }
    watchers.get(taskId)?.close();
    watchers.delete(taskId);
    const targetPath = path.resolve(absPath);
    let settleTimer;
    const captureLocalSave = () => {
      try {
        keepLocalWordSave(targetPath);
      } catch (error) {
        logMain('file:local-copy-unavailable', { taskId, ...formatErrorForLogs(error) }, 'warn');
      }
    };
    // Poll the path rather than the file handle. Word can delete and replace
    // that path on save, which can detach an inode-based filesystem watcher.
    const onFileChanged = (current) => {
      clearTimeout(settleTimer);
      if (current.nlink === 0 || current.size === 0) return;
      settleTimer = setTimeout(() => {
        captureLocalSave();
        if (mainWindow && !mainWindow.isDestroyed()) {
          mainWindow.webContents.send('file:changed', { taskId, absPath: targetPath });
        }
      }, 1000);
    };
    fs.watchFile(targetPath, { persistent: false, interval: 750 }, onFileChanged);
    watchers.set(taskId, {
      close() {
        clearTimeout(settleTimer);
        fs.unwatchFile(targetPath, onFileChanged);
        captureLocalSave();
      },
    });
    captureLocalSave();
    return { ok: true };
  } catch (error) {
    logMain('file:watch-setup-error', {
      taskId,
      absPath,
      ...formatErrorForLogs(error),
    }, 'error');
    return {
      ok: false,
      error: isDev ? (error?.stack || error?.message || String(error)) : getProductionFileWatchErrorMessage(),
    };
  }
});

// ── IPC: stop watching a file
ipcMain.handle('file:unwatch', async (_event, taskId) => {
  if (watchers.has(taskId)) {
    const watcher = watchers.get(taskId);
    watchers.delete(taskId);
    watcher.close();
  }
  return { ok: true };
});

ipcMain.handle('activation:get-info', async () => {
  return ActivationManager.getActivationInfo();
});

ipcMain.handle('activation:validate-key', async (_event, key) => {
  const activated = ActivationManager.setActivationKey(String(key || '').trim());
  clearActivationCache();
  return activated;
});

ipcMain.handle('install-mode:set', async (_event, mode) => {
  const nextMode = setInstallMode(mode);
  refreshInstallModeState();
  logMain('install-mode:set', { nextMode });
  if (resolveInstallModeSelection) {
    const resolve = resolveInstallModeSelection;
    resolveInstallModeSelection = null;
    resolve(nextMode);
  }
  return { ok: true, installMode: nextMode };
});

ipcMain.handle('app:get-runtime-info', async () => {
  const payload = {
    installMode,
    isPackaged: app.isPackaged,
    platform: process.platform,
    serviceManagedMode,
    embeddedServerMode: Boolean(serverInstance),
    appUrl: APP_URL,
  };
  logMain('runtime-info:requested', payload);
  return payload;
});

ipcMain.on('renderer:log', (_event, entry = {}) => {
  const level = String(entry.level || 'info').toLowerCase();
  const scope = entry.scope || 'renderer';
  logMain(`renderer:${scope}`, entry.payload || {}, level === 'error' ? 'error' : level === 'warn' ? 'warn' : 'info');
});
