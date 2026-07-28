#!/usr/bin/env node

const { spawn } = require('child_process');

const {
  ensureElectronRuntime,
  getElectronPackageInfo,
  getTempRuntimeDir,
  projectDir,
} = require('./electron-runtime');

async function main() {
  const { version, platform, arch } = getElectronPackageInfo();
  const runtimeDir = getTempRuntimeDir(version, platform, arch);
  const { executablePath } = await ensureElectronRuntime(runtimeDir);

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
