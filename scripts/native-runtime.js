const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

const defaultModuleDir = path.resolve(__dirname, '..', 'node_modules', 'better-sqlite3');

function probe(executablePath, moduleDir, bindingPath) {
  // Probe inside Electron: the system Node ABI can differ from the app's ABI.
  // Only an in-memory database is opened; user databases are never touched.
  const script = `
    const info = { platform: process.platform, arch: process.arch, abi: process.versions.modules };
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
  const result = spawnSync(executablePath, ['-e', script], {
    env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
    encoding: 'utf8', windowsHide: true, timeout: 30000,
  });
  if (result.error) throw new Error(`Could not check the Electron SQLite runtime: ${result.error.message}`);
  let info;
  try { info = JSON.parse(result.stdout); } catch {
    throw new Error(`Could not check the Electron SQLite runtime: ${result.stderr || 'no runtime information returned'}`);
  }
  return { ...info, ok: result.status === 0 && info.ok === true };
}

function ensureNativeRuntime(executablePath, { moduleDir = defaultModuleDir } = {}) {
  const target = path.join(moduleDir, 'build', 'Release', 'better_sqlite3.node');
  const current = probe(executablePath, moduleDir, target);
  const cached = path.join(moduleDir, 'bin', `${current.platform}-${current.arch}-${current.abi}`, 'better-sqlite3.node');

  if (current.ok) {
    // Preserve a working host binary before a Windows build replaces it.
    fs.mkdirSync(path.dirname(cached), { recursive: true });
    if (!fs.existsSync(cached) || !fs.readFileSync(cached).equals(fs.readFileSync(target))) {
      fs.copyFileSync(target, cached);
    }
    return { ...current, restored: false };
  }

  if (fs.existsSync(cached) && probe(executablePath, moduleDir, cached).ok) {
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.copyFileSync(cached, target);
    const restored = probe(executablePath, moduleDir, target);
    if (restored.ok) {
      console.log(`[native:runtime] Restored SQLite for ${current.platform}/${current.arch} (Electron ABI ${current.abi}).`);
      return { ...restored, restored: true };
    }
  }

  throw new Error(`SQLite is incompatible with Electron on ${current.platform}/${current.arch} (ABI ${current.abi}). Run npm run rebuild:native, then try again. ${current.error || ''}`);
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
