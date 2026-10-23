#!/usr/bin/env node

const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const { ensureNativeRuntime } = require('./native-runtime');

const {
  ensureElectronRuntime,
  getElectronPackageInfo,
  getNodeModulesDistDir,
  getPlatformPath,
  projectDir,
} = require('./electron-runtime');

async function main() {
  const { version, platform, arch } = getElectronPackageInfo();
  const runtimeDir = getNodeModulesDistDir();
  const electronDir = path.join(projectDir, 'node_modules', 'electron');
  const electronPathFile = path.join(electronDir, 'path.txt');
  const platformPath = getPlatformPath(platform);

  await ensureElectronRuntime(runtimeDir);
  fs.writeFileSync(electronPathFile, platformPath);

  const executablePath = path.join(runtimeDir, platformPath);
  ensureNativeRuntime(executablePath);

  const child = spawn(executablePath, process.argv.slice(2), {
    cwd: projectDir,
    stdio: 'inherit',
    windowsHide: false,
  });

  child.on('close', (code, signal) => {
    if (code === null) {
      console.error(executablePath, 'exited with signal', signal);
      process.exit(1);
    }
    process.exit(code);
  });

  const forwardSignal = (signal) => {
    process.on(signal, () => {
      if (!child.killed) {
        child.kill(signal);
      }
    });
  };

  forwardSignal('SIGINT');
  forwardSignal('SIGTERM');
}

main().catch((error) => {
  console.error(`[run:electron] ${error.message}`);
  process.exit(1);
});
