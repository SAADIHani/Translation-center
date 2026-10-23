const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { ensureNativeRuntime } = require('./native-runtime');
const { getNodeModulesDistDir, getPlatformPath } = require('./electron-runtime');

const executablePath = path.join(getNodeModulesDistDir(), getPlatformPath(process.platform));
const moduleDir = path.resolve(__dirname, '..', 'node_modules', 'better-sqlite3');
const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'tradexa-native-test-'));
const target = path.join(temp, 'build', 'Release', 'better_sqlite3.node');

try {
  // Use the installed SQLite JS wrapper with an isolated set of binary files.
  // Native probes run in Electron, not the system Node runtime.
  fs.writeFileSync(path.join(temp, 'index.js'), `module.exports = require(${JSON.stringify(moduleDir)});\n`);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  const good = fs.readFileSync(path.join(moduleDir, 'build', 'Release', 'better_sqlite3.node'));
  fs.writeFileSync(target, good);
  const initial = ensureNativeRuntime(executablePath, { moduleDir: temp });
  assert.equal(initial.restored, false);
  const cached = path.join(temp, 'bin', `${initial.platform}-${initial.arch}-${initial.abi}`, 'better-sqlite3.node');
  assert.deepEqual(fs.readFileSync(cached), good, 'A working binary must be cached before cross-platform builds');

  // Simulate a Windows build replacing the local binary with incompatible data.
  const incompatible = Buffer.from('MZ incompatible native binary fixture');
  fs.writeFileSync(target, incompatible);
  assert.equal(ensureNativeRuntime(executablePath, { moduleDir: temp }).restored, true);
  assert.deepEqual(fs.readFileSync(target), good);
  assert.equal(ensureNativeRuntime(executablePath, { moduleDir: temp }).restored, false);
  console.log('PASS healthy Electron SQLite validation, host cache preservation and automatic mismatch repair');

  // Never overwrite the installed binary with an invalid cached candidate.
  fs.writeFileSync(target, incompatible);
  fs.writeFileSync(cached, Buffer.from('invalid cached fixture'));
  assert.throws(() => ensureNativeRuntime(executablePath, { moduleDir: temp }), /npm run rebuild:native/);
  assert.deepEqual(fs.readFileSync(target), incompatible);
  fs.rmSync(cached);
  assert.throws(() => ensureNativeRuntime(executablePath, { moduleDir: temp }), /npm run rebuild:native/);
  console.log('PASS invalid/missing cache blocks launch with a repair command and preserves existing files');
} finally {
  fs.rmSync(temp, { recursive: true, force: true });
}
