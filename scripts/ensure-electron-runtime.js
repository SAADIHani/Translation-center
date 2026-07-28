#!/usr/bin/env node

const fs = require('fs');
const path = require('path');

const {
  ensureElectronRuntime,
  getElectronPackageInfo,
  getNodeModulesDistDir,
  getPlatformPath,
} = require('./electron-runtime');

const electronDir = path.join(__dirname, '..', 'node_modules', 'electron');
const electronPathFile = path.join(electronDir, 'path.txt');
const electronDistDir = getNodeModulesDistDir();

function log(message) {
  console.log(`[ensure:electron] ${message}`);
}

function fail(message) {
  console.error(`[ensure:electron] ${message}`);
  process.exit(1);
}

function getElectronExecutablePath(platform) {
  let relativePath = getPlatformPath(platform);

  if (fs.existsSync(electronPathFile)) {
    const storedPath = fs.readFileSync(electronPathFile, 'utf8').trim();
    if (storedPath) {
      relativePath = storedPath;
    }
  }

  return path.join(electronDistDir, relativePath);
}
async function main() {
  const { platform, arch } = getElectronPackageInfo();
  const expectedPlatformPath = getPlatformPath(platform);
  const electronExecutablePath = getElectronExecutablePath(platform);

  if (fs.existsSync(electronExecutablePath)) {
    process.exit(0);
  }

  log(`Electron runtime missing at ${electronExecutablePath}`);
  log(`Restoring Electron for ${platform}/${arch}...`);

  try {
    await ensureElectronRuntime(electronDistDir);
    fs.writeFileSync(electronPathFile, expectedPlatformPath);
  } catch (error) {
    fail(`Could not restore the Electron runtime: ${error.message}`);
  }

  if (!fs.existsSync(electronExecutablePath)) {
    fail(`Electron restore completed, but ${electronExecutablePath} is still missing.`);
  }

  log('Electron runtime restored.');
}

main();
