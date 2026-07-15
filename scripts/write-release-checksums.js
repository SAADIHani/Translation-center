const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const releaseDir = path.resolve(__dirname, '..', 'release');
const checksumFile = path.join(releaseDir, 'SHA256SUMS.txt');
const includedExtensions = new Set(['.dmg', '.exe', '.zip', '.blockmap', '.yml']);

function sha256ForFile(filePath) {
  const hash = crypto.createHash('sha256');
  hash.update(fs.readFileSync(filePath));
  return hash.digest('hex');
}

if (!fs.existsSync(releaseDir)) {
  console.error(`Release directory not found: ${releaseDir}`);
  process.exit(1);
}

const artifacts = fs.readdirSync(releaseDir)
  .filter((name) => includedExtensions.has(path.extname(name).toLowerCase()))
  .sort((a, b) => a.localeCompare(b));

if (artifacts.length === 0) {
  console.error(`No release artifacts found in ${releaseDir}`);
  process.exit(1);
}

const lines = artifacts.map((name) => {
  const digest = sha256ForFile(path.join(releaseDir, name));
  return `${digest}  ${name}`;
});

fs.writeFileSync(checksumFile, `${lines.join('\n')}\n`);
console.log(`Wrote ${checksumFile}`);
