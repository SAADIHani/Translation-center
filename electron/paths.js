const os = require('os');
const path = require('path');
const { isServiceInstallMode } = require('./installMode');

const APP_DATA_FOLDER = 'translation-center-app';
const STORAGE_ROOT_FOLDER = 'Tradexa';

function getLegacyProjectDataDir() {
  return path.resolve(__dirname, '..');
}

function getFallbackUserDataDir() {
  const home = os.homedir();

  if (process.platform === 'darwin') {
    return path.join(home, 'Library', 'Application Support', APP_DATA_FOLDER);
  }

  if (process.platform === 'win32') {
    return path.join(process.env.APPDATA || path.join(home, 'AppData', 'Roaming'), APP_DATA_FOLDER);
  }

  return path.join(process.env.XDG_CONFIG_HOME || path.join(home, '.config'), APP_DATA_FOLDER);
}

function getDocumentsBaseDir() {
  const home = os.homedir();

  if (process.platform === 'win32' || process.platform === 'darwin') {
    return path.join(home, 'Documents');
  }

  return process.env.XDG_DOCUMENTS_DIR || path.join(home, 'Documents');
}

function getServiceDataDir() {
  // When running as a Windows Service under LocalSystem, use ProgramData so
  // that data is shared regardless of which user opens the desktop UI later.
  if (process.platform === 'win32') {
    const programData = process.env.PROGRAMDATA || process.env.ALLUSERSPROFILE;
    if (programData) return path.join(programData, 'TranslationCenter');
  }
  return null;
}

function getDataDir() {
  if (process.env.TRANSLATION_CENTER_DATA_DIR) {
    return process.env.TRANSLATION_CENTER_DATA_DIR;
  }

  // Service mode (no Electron) → use a system-wide location on Windows.
  if (process.env.TRANSLATION_CENTER_SERVICE_MODE === '1' || isServiceInstallMode()) {
    const svc = getServiceDataDir();
    if (svc) return svc;
  }

  try {
    const { app } = require('electron');
    if (app && app.getPath) {
      return app.getPath('userData');
    }
  } catch (_) {
    // Ignore and fall back to a stable writable location.
  }

  return getFallbackUserDataDir();
}

function getStorageDir(dataDir) {
  if (process.env.TRANSLATION_CENTER_STORAGE_DIR) {
    return process.env.TRANSLATION_CENTER_STORAGE_DIR;
  }

  const documentsDir = getDocumentsBaseDir();
  if (documentsDir) {
    return path.join(documentsDir, STORAGE_ROOT_FOLDER, 'documents');
  }

  return path.join(dataDir, 'storage');
}

const DATA_DIR = getDataDir();
const LEGACY_DATA_DIR = getLegacyProjectDataDir();
const INTERNAL_STORAGE_DIR = path.join(DATA_DIR, 'storage');
const STORAGE_DIR = getStorageDir(DATA_DIR);

module.exports = {
  DATA_DIR,
  LEGACY_DATA_DIR,
  DB_PATH: path.join(DATA_DIR, 'translation_center.db'),
  STORAGE_DIR,
  INTERNAL_STORAGE_DIR,
  LEGACY_DB_PATH: path.join(LEGACY_DATA_DIR, 'translation_center.db'),
  LEGACY_STORAGE_DIR: path.join(LEGACY_DATA_DIR, 'storage'),
};
