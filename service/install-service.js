/*
 * Install Tradexa as a Windows Service.
 *
 * Run as Administrator:
 *   node service/install-service.js
 *
 * What this does:
 *   1. Registers a Windows Service named "TranslationCenterService"
 *   2. Configures it to auto-start at boot and auto-restart on crash
 *   3. Adds a Windows Firewall rule allowing inbound TCP 3001 on private networks
 *   4. Starts the service immediately
 *
 * The NSIS installer calls this script in its post-install step when the user
 * selects the "Server app" install mode.
 */

if (process.platform !== 'win32') {
  console.error('This script only runs on Windows.');
  process.exit(1);
}

const path = require('path');
const fs = require('fs');
const { execSync } = require('child_process');
const { Service } = require('node-windows');

const SERVICE_NAME = 'TranslationCenterService';
// node-windows generates this internal Windows service ID from SERVICE_NAME.
// sc.exe requires the ID; services.msc displays SERVICE_NAME instead.
const SERVICE_ID = 'translationcenterservice.exe';
const APP_EXECUTABLE_NAME = 'Tradexa';
const SERVICE_DESC = 'Tradexa backend (LAN server). Provides API and database for desktop clients.';
const ENTRY_SCRIPT = path.resolve(__dirname, 'index.js');
const PORT = Number(process.env.TRANSLATION_CENTER_PORT) || 3001;
const FW_RULE_NAME = 'Tradexa Service (TCP 3001)';
const PROGRAM_DATA_DIR = process.env.PROGRAMDATA || process.env.ALLUSERSPROFILE || 'C:\\ProgramData';
const SERVICE_DATA_DIR = path.join(PROGRAM_DATA_DIR, 'TranslationCenter');
const SERVICE_LOG_DIR = path.join(SERVICE_DATA_DIR, 'logs');

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function readServiceState() {
  try {
    const out = execSync(`sc query "${SERVICE_ID}"`, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
    const line = out.split(/\r?\n/).find((entry) => entry.includes('STATE')) || '';
    const match = line.match(/STATE\s*:\s*\d+\s+(\w+)/i);
    return match ? match[1].toUpperCase() : '';
  } catch {
    return '';
  }
}

async function ensureServiceRunning() {
  const state = readServiceState();
  if (state !== 'RUNNING' && state !== 'START_PENDING') {
    try {
      execSync(`sc start "${SERVICE_ID}"`, { stdio: 'inherit' });
    } catch (err) {
      console.warn('[install] sc start failed (continuing):', err.message);
    }
  }

  const deadline = Date.now() + 30000;
  while (Date.now() < deadline) {
    const nextState = readServiceState();
    if (nextState === 'RUNNING') {
      console.log(`[install] service "${SERVICE_NAME}" is running`);
      return true;
    }
    await sleep(1000);
  }

  console.warn(`[install] service "${SERVICE_NAME}" did not reach RUNNING state within 30s`);
  return false;
}

// We must run the backend under the SAME Node ABI that better-sqlite3 was
// compiled against. The packaged Electron binary IS that runtime, so we use
// it as our "node interpreter" via ELECTRON_RUN_AS_NODE=1.
//
// At install time we look for the Electron exe shipped alongside this script.
// In a packaged install the layout is:
//   <InstallDir>/Tradexa.exe                        <-- Electron app
//   <InstallDir>/resources/app.asar                  <-- our code
//   <InstallDir>/resources/app/service/index.js      <-- this file (when not packed)
function findElectronExe() {
  const candidates = [
    path.resolve(__dirname, '..', '..', `${APP_EXECUTABLE_NAME}.exe`), // packaged: resources/service → <InstallDir>
    path.resolve(__dirname, '..', '..', 'MyTranslator.exe'),
    path.resolve(__dirname, '..', '..', 'TranslationCenterDesktop.exe'),
    path.resolve(__dirname, '..', '..', 'TranslationCenter.exe'),
    path.resolve(__dirname, '..', '..', '..', 'TranslationCenterDesktop.exe'),
    path.resolve(__dirname, '..', 'TranslationCenterDesktop.exe'),
    path.resolve(__dirname, '..', `${APP_EXECUTABLE_NAME}.exe`),
    path.resolve(__dirname, '..', 'MyTranslator.exe'),
    path.resolve(process.cwd(), `${APP_EXECUTABLE_NAME}.exe`),
    path.resolve(process.cwd(), 'MyTranslator.exe'),
    path.resolve(process.cwd(), 'TranslationCenterDesktop.exe'),
  ];
  for (const p of candidates) {
    if (fs.existsSync(p)) return p;
  }
  // Dev fallback: use local Electron binary
  try {
    const electronPath = require('electron');
    if (typeof electronPath === 'string' && fs.existsSync(electronPath)) return electronPath;
  } catch {}
  return null;
}

function addFirewallRule() {
  // Remove any stale rule first (idempotent)
  try { execSync(`netsh advfirewall firewall delete rule name="${FW_RULE_NAME}"`, { stdio: 'ignore' }); } catch {}
  const cmd = [
    `netsh advfirewall firewall add rule`,
    `name="${FW_RULE_NAME}"`,
    `dir=in action=allow protocol=TCP`,
    `localport=${PORT}`,
    `profile=private,domain`, // do NOT expose on public Wi-Fi
    `description="Tradexa backend"`,
  ].join(' ');
  try {
    execSync(cmd, { stdio: 'inherit' });
    console.log('[install] firewall rule added');
  } catch (err) {
    console.warn('[install] failed to add firewall rule (continuing):', err.message);
  }
}

function configureServiceStartup() {
  try {
    execSync(`sc config "${SERVICE_ID}" start= auto`, { stdio: 'inherit' });
  } catch (err) {
    console.warn('[install] failed to set startup type to automatic:', err.message);
  }

  try {
    execSync(`sc failure "${SERVICE_ID}" reset= 86400 actions= restart/5000/restart/15000/restart/30000`, { stdio: 'inherit' });
  } catch (err) {
    console.warn('[install] failed to configure service recovery:', err.message);
  }
}

const electronExe = findElectronExe();
if (!electronExe) {
  console.error(`[install] could not locate ${APP_EXECUTABLE_NAME}.exe (Electron runtime). Aborting.`);
  process.exit(1);
}
console.log('[install] using runtime:', electronExe);
fs.mkdirSync(SERVICE_LOG_DIR, { recursive: true });

const svc = new Service({
  name: SERVICE_NAME,
  description: SERVICE_DESC,
  script: ENTRY_SCRIPT,
  // Use the bundled Electron binary in node-mode so native modules
  // (better-sqlite3) match the ABI they were compiled for.
  execPath: electronExe,
  // Never inherit the NSIS temporary working directory: it is removed when
  // installation completes and WinSW then cannot launch the service.
  workingDirectory: path.dirname(electronExe),
  // LocalSystem can always write here, unlike a per-user installation folder.
  logpath: SERVICE_LOG_DIR,
  logmode: 'rotate',
  env: [
    { name: 'TRANSLATION_CENTER_SERVICE_MODE', value: '1' },
    { name: 'TRANSLATION_CENTER_PORT', value: String(PORT) },
    { name: 'NODE_ENV', value: 'production' },
    { name: 'ELECTRON_RUN_AS_NODE', value: '1' },
  ],
  // Restart settings (winsw)
  wait: 2,
  grow: 0.25,
  maxRestarts: 10,
});

svc.on('install', async () => {
  console.log(`[install] service "${SERVICE_NAME}" installed`);
  configureServiceStartup();
  addFirewallRule();
  try { svc.start(); } catch {}
  await ensureServiceRunning();
});

svc.on('alreadyinstalled', async () => {
  console.log(`[install] service "${SERVICE_NAME}" already installed; refreshing configuration and restarting`);
  try {
    // node-windows treats the presence of its daemon files as "installed" and
    // otherwise leaves the old XML untouched during upgrades. Refresh it so a
    // repaired runtime path, environment, working directory, or log path is
    // actually applied.
    fs.writeFileSync(path.join(svc.root, `${svc.id}.xml`), svc._xml, 'utf8');
  } catch (err) {
    console.warn('[install] failed to refresh service configuration:', err.message);
  }
  configureServiceStartup();
  addFirewallRule();
  try { svc.restart(); } catch { svc.start(); }
  await ensureServiceRunning();
});

svc.on('start', () => {
  console.log(`[install] service "${SERVICE_NAME}" started`);
});

svc.on('error', (err) => {
  console.error('[install] error:', err);
  process.exitCode = 1;
});

svc.install();
