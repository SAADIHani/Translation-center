/*
 * Translation Center — standalone backend service.
 *
 * This is the LAN-facing server. It runs without Electron (no UI) so that
 * Windows can launch it as a Service at boot, before any user logs in.
 *
 * Started by:
 *   - Windows Service wrapper (node-windows / winsw) in production
 *   - `npm run service` for local testing on macOS/Linux
 *
 * Reads:
 *   TRANSLATION_CENTER_DATA_DIR        Override data directory
 *   TRANSLATION_CENTER_BIND            Override bind address (default 0.0.0.0)
 *   TRANSLATION_CENTER_PORT            Override port (default 3001)
 *
 * The Electron desktop app (electron/main.js) ALSO starts the same backend
 * via electron/server.js for standalone use. Running both at once on the
 * same port will conflict — the service is intended for the central PC.
 */

// Tag the process so paths.js picks the service-mode data dir.
process.env.TRANSLATION_CENTER_SERVICE_MODE = '1';

const path = require('path');
const fs = require('fs');

// Resolve the server module. In a packaged install this file lives at
//   <InstallDir>/resources/service/index.js
// while electron/server.js is inside <InstallDir>/resources/app.asar.
// In dev / npm run service, both live in the source tree side-by-side.
function resolveServerModule() {
  const candidates = [
    path.resolve(__dirname, '..', 'electron', 'server.js'),                 // dev (sibling)
    path.resolve(__dirname, '..', 'app.asar', 'electron', 'server.js'),     // packaged
    path.resolve(__dirname, '..', 'app', 'electron', 'server.js'),          // unpacked
  ];
  for (const p of candidates) {
    try { if (fs.existsSync(p)) return p; } catch {}
  }
  // Last resort: let Node try its own resolution (will throw if not found).
  return path.resolve(__dirname, '..', 'electron', 'server.js');
}

const serverModulePath = resolveServerModule();
console.log('[service] loading server from:', serverModulePath);
const { startServer } = require(serverModulePath);

(async () => {
  try {
    const server = await startServer();
    const addr = server.address();
    console.log(`[service] listening on ${addr.address}:${addr.port}`);

    const shutdown = (signal) => {
      console.log(`[service] received ${signal}, shutting down`);
      server.close(() => process.exit(0));
      setTimeout(() => process.exit(0), 5000).unref();
    };

    process.on('SIGINT', () => shutdown('SIGINT'));
    process.on('SIGTERM', () => shutdown('SIGTERM'));
    // Windows-specific: Service Manager sends a stop control which winsw
    // translates to a signal; SIGBREAK is also worth handling.
    process.on('SIGBREAK', () => shutdown('SIGBREAK'));

    process.on('uncaughtException', (err) => {
      console.error('[service] uncaughtException:', err);
    });
    process.on('unhandledRejection', (reason) => {
      console.error('[service] unhandledRejection:', reason);
    });
  } catch (err) {
    console.error('[service] failed to start:', err);
    process.exit(1);
  }
})();
