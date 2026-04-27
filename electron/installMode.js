const fs = require('fs');
const path = require('path');

const VALID_INSTALL_MODES = new Set(['client', 'server', 'both']);

function getInstallModeFilePath() {
  if (process.platform !== 'win32') return null;
  const programData = process.env.PROGRAMDATA || process.env.ALLUSERSPROFILE || 'C:\\ProgramData';
  return path.join(programData, 'TranslationCenter', 'install-mode');
}

function getInstallMode() {
  const filePath = getInstallModeFilePath();
  if (!filePath) return 'client';
  try {
    const mode = fs.readFileSync(filePath, 'utf8').trim().toLowerCase();
    if (VALID_INSTALL_MODES.has(mode)) return mode;
  } catch (_) {
    // Fall through to the default standalone/client behavior.
  }
  return 'client';
}

function isServiceInstallMode(mode = getInstallMode()) {
  return mode === 'server' || mode === 'both';
}

module.exports = {
  getInstallMode,
  getInstallModeFilePath,
  isServiceInstallMode,
};
