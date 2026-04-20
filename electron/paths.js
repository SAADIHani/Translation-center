/**
 * Shared path resolver for both dev and packaged (installed) environments.
 *
 * In dev:       DATA_DIR = project root  (process.cwd())
 * In packaged:  DATA_DIR = %APPDATA%/Translation Center  (writable on all platforms)
 *
 * We use electron's app.getPath('userData') when available (i.e. when running
 * inside Electron), and fall back to process.cwd() for the bare Node server.
 */

const path = require('path');

function getDataDir() {
  try {
    // Will succeed when running inside Electron main process
    const { app } = require('electron');
    if (app && app.getPath) {
      return app.getPath('userData');
    }
  } catch (_) {
    // Not running inside Electron (e.g. bare `node server.js`) — use cwd
  }
  return process.cwd();
}

const DATA_DIR = getDataDir();

module.exports = {
  DATA_DIR,
  DB_PATH:      path.join(DATA_DIR, 'translation_center.db'),
  STORAGE_DIR:  path.join(DATA_DIR, 'storage'),
};
