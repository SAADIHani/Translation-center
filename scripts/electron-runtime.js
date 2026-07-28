const { execSync, spawnSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const { downloadArtifact } = require('@electron/get');
const extract = require('extract-zip');

const projectDir = path.resolve(__dirname, '..');
const electronDir = path.join(projectDir, 'node_modules', 'electron');
const electronPackageJsonPath = path.join(electronDir, 'package.json');
const electronChecksumsPath = path.join(electronDir, 'checksums.json');

function getPlatformPath(platform) {
  switch (platform) {
    case 'mas':
    case 'darwin':
      return 'Electron.app/Contents/MacOS/Electron';
    case 'freebsd':
    case 'openbsd':
    case 'linux':
      return 'electron';
    case 'win32':
      return 'electron.exe';
    default:
      throw new Error(`Electron builds are not available on platform: ${platform}`);
  }
}

function resolveTargetArch(platform) {
  let arch = process.env.npm_config_arch || process.arch;

  if (platform === 'darwin' && process.platform === 'darwin' && arch === 'x64' && process.env.npm_config_arch === undefined) {
    try {
      const output = execSync('sysctl -in sysctl.proc_translated', { stdio: ['ignore', 'pipe', 'ignore'] });
      if (output.toString().trim() === '1') {
        arch = 'arm64';
      }
    } catch {
      // Ignore Rosetta detection failures and use the current process arch.
    }
  }

  return arch;
}

function getElectronPackageInfo() {
  if (!fs.existsSync(electronPackageJsonPath)) {
    throw new Error('The `electron` package is not installed. Run `npm install` first.');
  }

  const platform = process.env.npm_config_platform || process.platform;
  const arch = resolveTargetArch(platform);
  const { version } = require(electronPackageJsonPath);

  return { version, platform, arch };
}

function extractWithDitto(zipPath, targetDir) {
  const result = spawnSync('ditto', ['-x', '-k', zipPath, targetDir], {
    cwd: projectDir,
    stdio: 'inherit',
  });

  if (result.error) {
    throw result.error;
  }

  if (typeof result.status === 'number' && result.status !== 0) {
    throw new Error(`ditto exited with status ${result.status}`);
  }
}

async function extractArchive(zipPath, platform, targetDir) {
  fs.rmSync(targetDir, { recursive: true, force: true });
  fs.mkdirSync(targetDir, { recursive: true });

  if (platform === 'darwin') {
    extractWithDitto(zipPath, targetDir);
  } else {
    await extract(zipPath, { dir: targetDir });
  }
}

async function ensureElectronRuntime(targetDir) {
  const { version, platform, arch } = getElectronPackageInfo();
  const executablePath = path.join(targetDir, getPlatformPath(platform));

  if (fs.existsSync(executablePath)) {
    return { executablePath, version, platform, arch };
  }

  const useRemoteChecksums = Boolean(
    process.env.electron_use_remote_checksums || process.env.npm_config_electron_use_remote_checksums
  );
  const checksums = useRemoteChecksums ? undefined : require(electronChecksumsPath);

  const zipPath = await downloadArtifact({
    version,
    artifactName: 'electron',
    platform,
    arch,
    force: process.env.force_no_cache === 'true',
    cacheRoot: process.env.electron_config_cache,
    checksums,
  });

  await extractArchive(zipPath, platform, targetDir);

  if (!fs.existsSync(executablePath)) {
    throw new Error(`Electron runtime restore completed, but ${executablePath} is still missing.`);
  }

  return { executablePath, version, platform, arch };
}

function getNodeModulesDistDir() {
  return path.join(electronDir, 'dist');
}

function getTempRuntimeDir(version, platform, arch) {
  return path.join(os.tmpdir(), 'translation-center-electron', `electron-v${version}-${platform}-${arch}`);
}

module.exports = {
  ensureElectronRuntime,
  getElectronPackageInfo,
  getNodeModulesDistDir,
  getPlatformPath,
  getTempRuntimeDir,
  projectDir,
};
