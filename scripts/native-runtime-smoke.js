const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const { ensureNativeRuntime } = require('./native-runtime');
const { getNodeModulesDistDir, getPlatformPath } = require('./electron-runtime');

const executablePath = path.join(getNodeModulesDistDir(), getPlatformPath(process.platform));
const moduleDir = path.resolve(__dirname, '..', 'node_modules', 'better-sqlite3');
const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'tradexa-native-test-'));
const target = path.join(temp, 'build', 'Release', 'better_sqlite3.node');
const killOnce = path.join(temp, 'kill-once');

try {
  // Use the installed SQLite JS wrapper with an isolated set of binary files.
  // Native probes run in Electron, not the system Node runtime.
  fs.writeFileSync(path.join(temp, 'index.js'), `
    const fs = require('fs');
    const Database = require(${JSON.stringify(moduleDir)});
    module.exports = function(filename, options) {
      if (fs.existsSync(${JSON.stringify(killOnce)})) {
        fs.unlinkSync(${JSON.stringify(killOnce)});
        process.kill(process.pid, 'SIGKILL');
      }
      if (fs.existsSync(options.nativeBinding) && fs.readFileSync(options.nativeBinding).toString('utf8', 0, 4) === 'KILL') {
        process.kill(process.pid, 'SIGKILL');
      }
      return new Database(filename, options);
    };
  `);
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

  const previousInode = fs.statSync(target).ino;
  fs.writeFileSync(killOnce, 'Simulate a native load killed by macOS');
  assert.equal(ensureNativeRuntime(executablePath, { moduleDir: temp }).restored, true);
  assert.notEqual(fs.statSync(target).ino, previousInode, 'Repair must replace the file rather than overwrite its inode');
  assert.deepEqual(fs.readFileSync(target), good);
  console.log('PASS native SIGKILL recovers by replacing the file with a fresh inode');

  const killed = Buffer.from('KILL native load fixture');
  fs.writeFileSync(target, killed);
  assert.equal(ensureNativeRuntime(executablePath, { moduleDir: temp }).restored, true);
  assert.deepEqual(fs.readFileSync(target), good);
  console.log('PASS a native crash with no output still finds and restores a compatible cached binary');

  // Never overwrite the installed binary with an invalid cached candidate.
  fs.writeFileSync(target, incompatible);
  fs.writeFileSync(cached, Buffer.from('invalid cached fixture'));
  assert.throws(() => ensureNativeRuntime(executablePath, { moduleDir: temp }), /npm run rebuild:native/);
  assert.deepEqual(fs.readFileSync(target), incompatible);
  fs.rmSync(cached);
  assert.throws(() => ensureNativeRuntime(executablePath, { moduleDir: temp }), /npm run rebuild:native/);
  fs.writeFileSync(target, killed);
  assert.throws(() => ensureNativeRuntime(executablePath, { moduleDir: temp }), /SIGKILL/);
  console.log('PASS invalid/missing cache blocks launch with a repair command and preserves existing files');

  // Exercise the release orchestration without packaging or changing versions.
  const buildSource = fs.readFileSync(path.join(__dirname, 'build-win.js'), 'utf8');
  function simulateBuild(failure) {
    const commands = [];
    const errors = [];
    let checks = 0;
    let exitCode = 0;
    class Exit extends Error {}
    try {
      vm.runInNewContext(buildSource, {
        __dirname,
        process: {
          platform: 'darwin', arch: 'arm64', env: {}, execPath: 'node',
          exit(code) { exitCode = code; throw new Exit(); },
        },
        console: { log() {}, error(message) { errors.push(message); } },
        require(name) {
          if (name === 'path') return path;
          if (name === 'fs') return { existsSync: () => true, readFileSync: () => Buffer.from('cffaedfe', 'hex') };
          if (name === './electron-runtime') return { getNodeModulesDistDir: () => '/fixture/electron', getPlatformPath: () => 'Electron' };
          if (name === './native-runtime') return { ensureNativeRuntime() {
            checks++;
            if ((failure === 'preflight' && checks === 1) || (failure === 'restore' && checks === 2)) {
              const error = new Error('Electron terminated by SIGKILL');
              error.code = 'ELECTRON_RUNTIME_UNAVAILABLE';
              throw error;
            }
          } };
          if (name === 'child_process') return { spawnSync(command, args) {
            commands.push({ command, args });
            if (failure === 'signal' && args.includes('install-app-deps')) return { status: null, signal: 'SIGTERM' };
            return { status: failure === 'packaging' && args.includes('--win') ? 7 : 0 };
          } };
          throw Error(`Unexpected import ${name}`);
        },
      });
    } catch (error) { if (!(error instanceof Exit)) throw error; }
    return { commands, checks, exitCode, errors: errors.join('\n') };
  }
  const success = simulateBuild();
  assert.equal(success.exitCode, 0);
  assert.equal(success.checks, 2);
  assert.equal(success.commands.length, 3);
  const preflight = simulateBuild('preflight');
  assert.equal(preflight.exitCode, 1);
  assert.equal(preflight.checks, 1);
  assert.equal(preflight.commands.length, 0, 'Do not install or restore dependencies if preflight failed before changing them');
  const packaging = simulateBuild('packaging');
  assert.equal(packaging.exitCode, 1);
  assert.equal(packaging.checks, 2, 'Failed packaging must still restore host dependencies');
  assert.equal(packaging.commands.length, 2);
  const signal = simulateBuild('signal');
  assert.equal(signal.exitCode, 1);
  assert.match(signal.errors, /SIGTERM/);
  const restore = simulateBuild('restore');
  assert.equal(restore.exitCode, 1);
  assert.equal(restore.commands.length, 3, 'An unavailable Electron runtime must not trigger unrelated native reinstalls');
  assert.match(restore.errors, /SIGKILL/);
  console.log('PASS release preflight, host restoration, failure reporting and killed-child handling');
} finally {
  fs.rmSync(temp, { recursive: true, force: true });
}
