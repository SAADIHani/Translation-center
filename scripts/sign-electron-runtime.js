#!/usr/bin/env node

const { spawnSync } = require('child_process');
const fs = require('fs');
const path = require('path');

const electronAppPath = path.join(
  __dirname,
  '..',
  'node_modules',
  'electron',
  'dist',
  'Electron.app'
);

function run(command, args, options = {}) {
  const result = spawnSync(command, args, {
    stdio: options.stdio || 'pipe',
    encoding: 'utf8',
  });

  if (result.error) {
    throw result.error;
  }

  return result;
}

function main() {
  if (process.platform !== 'darwin') {
    return;
  }

  if (!fs.existsSync(electronAppPath)) {
    console.error(`[sign:electron] Missing Electron app at ${electronAppPath}`);
    process.exit(1);
  }

  const verify = run('codesign', ['--verify', '--deep', '--strict', electronAppPath]);
  if (verify.status === 0) {
    return;
  }

  console.log('[sign:electron] Repairing Electron.app signature for local macOS dev...');
  const sign = run('codesign', ['--force', '--deep', '--sign', '-', electronAppPath], {
    stdio: 'inherit',
  });

  if (sign.status !== 0) {
    process.exit(sign.status || 1);
  }

  const verifyAfterSign = run('codesign', ['--verify', '--deep', '--strict', electronAppPath], {
    stdio: 'inherit',
  });

  if (verifyAfterSign.status !== 0) {
    process.exit(verifyAfterSign.status || 1);
  }
}

main();
