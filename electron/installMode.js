const fs = require('fs');
const os = require('os');
const path = require('path');

const VALID_INSTALL_MODES = new Set(['client', 'both']);

function normalizeInstallMode(mode) {
  const normalized = String(mode || '').trim().toLowerCase();
  if (normalized === 'server') return 'both';
  return VALID_INSTALL_MODES.has(normalized) ? normalized : '';
}

function getInstallModeBaseDir() {
  if (process.platform === 'win32') {
    const programData = process.env.PROGRAMDATA || process.env.ALLUSERSPROFILE || 'C:\\ProgramData';
    return path.join(programData, 'TranslationCenter');
  }

  if (process.platform === 'darwin') {
    return path.join(os.homedir(), 'Library', 'Application Support', 'TranslationCenter');
  }

  return path.join(process.env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config'), 'TranslationCenter');
}

function getInstallModeFilePath() {
  return path.join(getInstallModeBaseDir(), 'install-mode');
}

function hasStoredInstallMode() {
  const filePath = getInstallModeFilePath();
  try {
    return Boolean(normalizeInstallMode(fs.readFileSync(filePath, 'utf8')));
  } catch (_) {
    return false;
  }
}

function getInstallMode() {
  const filePath = getInstallModeFilePath();
  try {
    const mode = normalizeInstallMode(fs.readFileSync(filePath, 'utf8'));
    if (mode) return mode;
  } catch (_) {
    // Fall through to the default standalone/client behavior.
  }
  return 'client';
}

function setInstallMode(mode) {
  const normalized = normalizeInstallMode(mode);
  if (!normalized) {
    throw new Error(`Invalid install mode: ${mode}`);
  }

  const filePath = getInstallModeFilePath();
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, normalized, 'utf8');
  return normalized;
}

function isServiceInstallMode(mode = getInstallMode()) {
  return mode === 'both';
}

module.exports = {
  getInstallMode,
  getInstallModeFilePath,
  hasStoredInstallMode,
  isServiceInstallMode,
  setInstallMode,
};
