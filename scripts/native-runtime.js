const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

const defaultModuleDir = path.resolve(__dirname, '..', 'node_modules', 'better-sqlite3');

function runProbe(executablePath, script) {
  return spawnSync(executablePath, ['-e', script], {
    env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
    encoding: 'utf8', windowsHide: true, timeout: 30000,
  });
}

function probeFailure(result) {
  const details = [];
  if (result.error) details.push(result.error.message);
  if (result.signal) details.push(`Electron terminated by ${result.signal}`);
  if (result.status !== null && result.status !== 0) details.push(`Electron exited with status ${result.status}`);
  if (result.stderr?.trim()) details.push(result.stderr.trim());
  return details.join('; ') || 'Electron returned no valid runtime information';
}

function readRuntimeInfo(executablePath) {
  // Obtain the ABI before loading any addon: a native crash can kill Electron
  // before it writes output, but must not prevent finding a compatible cache.
  const result = runProbe(executablePath,
    'process.stdout.write(JSON.stringify({ platform: process.platform, arch: process.arch, abi: process.versions.modules }))');
  if (!result.error && !result.signal && result.status === 0) {
    try {
      const info = JSON.parse(result.stdout);
      if (info.platform && info.arch && /^\d+$/.test(info.abi)) return info;
    } catch { /* report the process result below */ }
  }
  const error = new Error(`Could not check the Electron runtime: ${probeFailure(result)}`);
  error.code = 'ELECTRON_RUNTIME_UNAVAILABLE';
  throw error;
}

function probe(executablePath, moduleDir, bindingPath) {
  // Probe inside Electron: the system Node ABI can differ from the app's ABI.
  // Only an in-memory database is opened; user databases are never touched.
  const script = `
    const info = {};
    try {
      const Database = require(${JSON.stringify(moduleDir)});
      const db = new Database(':memory:', { nativeBinding: ${JSON.stringify(bindingPath)} });
      db.prepare('SELECT 1').get();
      db.close();
      info.ok = true;
    } catch (error) {
      info.ok = false;
      info.error = error.message;
      process.exitCode = 1;
    }
    process.stdout.write(JSON.stringify(info));
  `;
  const result = runProbe(executablePath, script);
  if (!result.error && !result.signal) {
    try {
      const info = JSON.parse(result.stdout);
      return { ...info, ok: result.status === 0 && info.ok === true };
    } catch { /* Native crashes may leave no JSON; still try the cache. */ }
  }
  return { ok: false, signal: result.signal, error: probeFailure(result) };
}

function replaceBinary(source, target) {
  fs.mkdirSync(path.dirname(target), { recursive: true });
  const stagingDir = fs.mkdtempSync(path.join(path.dirname(target), '.native-'));
  try {
    const staged = path.join(stagingDir, path.basename(target));
    fs.copyFileSync(source, staged);
    // A fresh inode avoids stale macOS code-signature state after a rebuild.
    // Replacing atomically also prevents readers from seeing a partial copy.
    fs.renameSync(staged, target);
  } finally {
    fs.rmSync(stagingDir, { recursive: true, force: true });
  }
}

function ensureNativeRuntime(executablePath, { moduleDir = defaultModuleDir } = {}) {
  const target = path.join(moduleDir, 'build', 'Release', 'better_sqlite3.node');
  const runtime = readRuntimeInfo(executablePath);
  const cached = path.join(moduleDir, 'bin', `${runtime.platform}-${runtime.arch}-${runtime.abi}`, 'better-sqlite3.node');
  let current = probe(executablePath, moduleDir, target);
  let refreshed = false;

  if (current.signal && fs.existsSync(target)) {
    // The bytes may be valid while macOS rejects the overwritten file's inode.
    replaceBinary(target, target);
    current = probe(executablePath, moduleDir, target);
    refreshed = current.ok;
    if (refreshed) console.log('[native:runtime] Refreshed the SQLite binary after a native process crash.');
  }

  if (current.ok) {
    // Preserve a working host binary before a Windows build replaces it.
    fs.mkdirSync(path.dirname(cached), { recursive: true });
    if (!fs.existsSync(cached) || !fs.readFileSync(cached).equals(fs.readFileSync(target))) {
      replaceBinary(target, cached);
    }
    return { ...runtime, ...current, restored: refreshed };
  }

  if (fs.existsSync(cached) && probe(executablePath, moduleDir, cached).ok) {
    replaceBinary(cached, target);
    const restored = probe(executablePath, moduleDir, target);
    if (restored.ok) {
      console.log(`[native:runtime] Restored SQLite for ${runtime.platform}/${runtime.arch} (Electron ABI ${runtime.abi}).`);
      return { ...runtime, ...restored, restored: true };
    }
  }

  throw new Error(`SQLite is incompatible with Electron on ${runtime.platform}/${runtime.arch} (ABI ${runtime.abi}). Run npm run rebuild:native, then try again. ${current.error || ''}`);
}

if (require.main === module) {
  const { getNodeModulesDistDir, getPlatformPath } = require('./electron-runtime');
  try {
    const result = ensureNativeRuntime(path.join(getNodeModulesDistDir(), getPlatformPath(process.platform)));
    console.log(`[native:runtime] SQLite ready for ${result.platform}/${result.arch} (Electron ABI ${result.abi}).`);
  } catch (error) {
    console.error(`[native:runtime] ${error.message}`);
    process.exitCode = 1;
  }
}

module.exports = { ensureNativeRuntime };
