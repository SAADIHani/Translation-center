#!/usr/bin/env node

const { spawnSync } = require('child_process');
const fs = require('fs');
const path = require('path');

const projectDir = path.resolve(__dirname, '..');
const npmCommand = process.platform === 'win32' ? 'npm.cmd' : 'npm';
const nodeCommand = process.execPath;

const targetPlatform = 'win32';
const targetArch = process.env.BUILD_WIN_ARCH || 'x64';
const hostPlatform = process.platform;
const hostArch = process.arch;
const shouldRestoreHostDeps =
  process.env.BUILD_WIN_SKIP_RESTORE !== '1' &&
  (hostPlatform !== targetPlatform || hostArch !== targetArch);

function run(command, args) {
  const result = spawnSync(command, args, {
    cwd: projectDir,
    stdio: 'inherit',
  });

  if (result.error) {
    throw result.error;
  }

  if (typeof result.status === 'number' && result.status !== 0) {
    throw new Error(`${command} exited with status ${result.status}`);
  }
}

function runElectronBuilder(args) {
  run(npmCommand, ['exec', 'electron-builder', '--', ...args]);
}

function runElectronRebuild(args) {
  run(npmCommand, ['exec', 'electron-rebuild', '--', ...args]);
}

function getBinarySignature(filePath) {
  if (!fs.existsSync(filePath)) return '';
  const buffer = fs.readFileSync(filePath);
  return buffer.subarray(0, 4).toString('hex');
}

function assertHostNativeModule(binaryPath) {
  const signature = getBinarySignature(binaryPath);

  if (hostPlatform === 'win32') {
    if (signature.slice(0, 4) !== '4d5a') {
      throw new Error(`Expected a Windows native module at ${binaryPath}, got signature ${signature || 'missing'}`);
    }
    return;
  }

  if (hostPlatform === 'darwin') {
    const validMachOSignatures = new Set([
      'cffaedfe',
      'feedfacf',
      'cafebabe',
      'bebafeca',
      'cafebabf',
      'bfbafeca',
    ]);
    if (!validMachOSignatures.has(signature)) {
      throw new Error(`Expected a macOS native module at ${binaryPath}, got signature ${signature || 'missing'}`);
    }
    return;
  }

  if (hostPlatform === 'linux' && signature !== '7f454c46') {
    throw new Error(`Expected a Linux native module at ${binaryPath}, got signature ${signature || 'missing'}`);
  }
}

function installAppDeps(platform, arch) {
  console.log(`\n[build:win] Installing native app deps for ${platform}/${arch}...`);
  runElectronBuilder(['install-app-deps', '--platform', platform, '--arch', arch]);
}

function packageWindowsApp(arch) {
  console.log(`\n[build:win] Packaging Windows artifacts for ${arch}...`);
  runElectronBuilder(['--win', `--${arch}`, '--config.npmRebuild=false']);
}

function writeChecksums() {
  console.log('\n[build:win] Writing release checksums...');
  run(nodeCommand, [path.join(projectDir, 'scripts', 'write-release-checksums.js')]);
}

function restoreHostDeps() {
  console.log(
    `\n[build:win] Restoring native app deps for ${hostPlatform}/${hostArch}...`
  );
  installAppDeps(hostPlatform, hostArch);
  runElectronRebuild(['-f', '-w', 'better-sqlite3']);
  assertHostNativeModule(
    path.join(projectDir, 'node_modules', 'better-sqlite3', 'build', 'Release', 'better_sqlite3.node')
  );
}

let buildSucceeded = false;
let buildError = null;

try {
  installAppDeps(targetPlatform, targetArch);
  packageWindowsApp(targetArch);
  writeChecksums();
  buildSucceeded = true;
} catch (error) {
  buildError = error;
} finally {
  if (shouldRestoreHostDeps) {
    try {
      restoreHostDeps();
    } catch (restoreError) {
      console.error(
        [
          `\n[build:win] Warning: failed to restore native deps for ${hostPlatform}/${hostArch}.`,
          'Local Electron development may be broken until you run `npm run rebuild:native`.',
          `Restore error: ${restoreError.message}`,
        ].join(' ')
      );

      if (buildSucceeded) {
        process.exit(0);
      }
    }
  }
}

if (buildError) {
  console.error(`\n[build:win] Build failed: ${buildError.message}`);
  process.exit(1);
}
