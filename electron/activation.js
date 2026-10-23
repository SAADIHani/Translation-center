const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execSync } = require('child_process');
const { DATA_DIR } = require('./paths');

const CONFIG_FILE = 'config.json';
const SHADOW_FILE = '.tcact';
const SALT = 'you will never walk alone city';
const TRIAL_DURATION_DAYS = 30;
const CLOCK_TOLERANCE_MS = 60 * 60 * 1000; // 1 hour clock skew tolerance
const DAY_MS = 24 * 60 * 60 * 1000;
// Test overrides may only restrict access; none may grant a trial or licence.
const ACTIVATION_TEST_MODES = new Set(['expired', 'clock-rolled-back']);

// Ed25519 public key. The matching PRIVATE key never ships with the app.
// Windows Server-app installs store activation state in ProgramData so the
// background service and the desktop UI share the same license status.
const ACTIVATION_PUBLIC_KEY_PEM = `-----BEGIN PUBLIC KEY-----
MCowBQYDK2VwAyEAefRyqJ86E/91MmAfq0e9kCNsiDLmJJfHGtuYsEeA2rE=
-----END PUBLIC KEY-----`;

function execSafe(cmd) {
  try { return String(execSync(cmd, { stdio: ['pipe', 'pipe', 'ignore'] })); }
  catch { return ''; }
}

function getTrialExpirationDate(firstUseAt) {
  const startedAt = Number(firstUseAt) || Date.now();
  return startedAt + TRIAL_DURATION_DAYS * DAY_MS;
}

function getActivationTestMode() {
  const mode = String(process.env.TRANSLATION_CENTER_ACTIVATION_TEST_MODE || '').trim().toLowerCase();
  return ACTIVATION_TEST_MODES.has(mode) ? mode : '';
}

function applyActivationTestMode(info) {
  const mode = getActivationTestMode();
  if (!mode) return info;

  const now = Date.now();

  if (mode === 'expired') {
    return {
      ...info,
      activationKey: '',
      isActivated: false,
      firstUseAt: now - (TRIAL_DURATION_DAYS + 1) * DAY_MS,
      trialExpirationDate: now - DAY_MS,
      isTrialActive: false,
      remainingTrialDays: 0,
      clockRolledBack: false,
    };
  }

  return {
    ...info,
    activationKey: '',
    isActivated: false,
    firstUseAt: now - 3 * DAY_MS,
    trialExpirationDate: getTrialExpirationDate(now - 3 * DAY_MS),
    isTrialActive: false,
    remainingTrialDays: 0,
    clockRolledBack: true,
  };
}

class ConfigEncryptionService {
  static cachedKeyMaterial;
  static ENCRYPTION_ALGORITHM = 'aes-256-gcm';
  static KEY_ITERATIONS = 100000;
  static KEY_LENGTH = 32;
  static IV_LENGTH = 16;

  static deriveKeyAndIV(machineId) {
    if (this.cachedKeyMaterial?.machineId === machineId) return this.cachedKeyMaterial;
    const saltBuffer = crypto.createHash('sha256').update(`activation-salt-${machineId}`).digest();
    const machineIdArray = Buffer.from(machineId, 'utf8');
    const key = crypto.pbkdf2Sync(machineIdArray, saltBuffer, this.KEY_ITERATIONS, this.KEY_LENGTH, 'sha512');
    const iv = crypto.pbkdf2Sync(machineIdArray, saltBuffer, this.KEY_ITERATIONS, this.IV_LENGTH, 'sha512').subarray(0, this.IV_LENGTH);
    this.cachedKeyMaterial = { machineId, key, iv };
    return this.cachedKeyMaterial;
  }

  static xorObfuscate(input, key) {
    return input
      .split('')
      .map((char, index) => String.fromCharCode(char.charCodeAt(0) ^ key[index % key.length].charCodeAt(0)))
      .join('');
  }

  static encrypt(data, machineId) {
    const { key, iv } = this.deriveKeyAndIV(machineId);
    const obfuscationKey = `${machineId}${SALT}`.split('').reverse().join('');
    const obfuscated = this.xorObfuscate(JSON.stringify(data), obfuscationKey);
    const cipher = crypto.createCipheriv(this.ENCRYPTION_ALGORITHM, key, iv);
    let encrypted = cipher.update(obfuscated, 'utf8', 'hex');
    encrypted += cipher.final('hex');
    return `${encrypted}.${cipher.getAuthTag().toString('hex')}`;
  }

  static decrypt(payload, machineId) {
    const { key, iv } = this.deriveKeyAndIV(machineId);
    const [encryptedData, authTagHex] = payload.split('.');
    const decipher = crypto.createDecipheriv(this.ENCRYPTION_ALGORITHM, key, iv);
    decipher.setAuthTag(Buffer.from(authTagHex, 'hex'));
    let decrypted = decipher.update(encryptedData, 'hex', 'utf8');
    decrypted += decipher.final('utf8');
    const obfuscationKey = `${machineId}${SALT}`.split('').reverse().join('');
    return JSON.parse(this.xorObfuscate(decrypted, obfuscationKey));
  }
}

class ActivationManager {
  static cachedMachineId;

  static getMachineId() {
    // The hardware fingerprint stays stable for this process. Avoid spawning
    // PowerShell/system_profiler for every request-time licence refresh.
    if (!this.cachedMachineId) this.cachedMachineId = this.generateMachineId();
    return this.cachedMachineId;
  }

  static getConfigPath() {
    return path.join(DATA_DIR, CONFIG_FILE);
  }

  // A second, independent location for the firstUseAt timestamp. Deleting one
  // is not enough to reset the trial — we always pick the minimum.
  static getShadowPath() {
    if (process.platform === 'win32') {
      const base = process.env.PROGRAMDATA || process.env.ALLUSERSPROFILE || os.tmpdir();
      return path.join(base, 'TranslationCenter', SHADOW_FILE);
    }
    if (process.platform === 'darwin') {
      return path.join(os.homedir(), 'Library', 'Application Support', '.tc', SHADOW_FILE);
    }
    return path.join(os.homedir(), '.config', '.tc', SHADOW_FILE);
  }

  static readShadow(machineId) {
    try {
      const raw = fs.readFileSync(this.getShadowPath(), 'utf8');
      const parsed = ConfigEncryptionService.decrypt(raw, machineId);
      return parsed;
    } catch {
      return null;
    }
  }

  static writeShadow(data, machineId) {
    try {
      const p = this.getShadowPath();
      fs.mkdirSync(path.dirname(p), { recursive: true });
      fs.writeFileSync(p, ConfigEncryptionService.encrypt(data, machineId), { mode: 0o600 });
    } catch { /* ignore — best-effort */ }
  }

  static getHardwareUUIDsWindows() {
    // Prefer PowerShell (works on Win11 24H2 where wmic is gone); fall back to wmic.
    const ps = (cmd) => execSafe(`powershell -NoProfile -Command "${cmd}"`).trim();
    let board = ps('(Get-CimInstance Win32_BaseBoard).SerialNumber');
    let cpu = ps('(Get-CimInstance Win32_Processor).ProcessorId');
    if (!board) board = (execSafe('wmic baseboard get serialnumber').split('\n')[1] || '').trim();
    if (!cpu) cpu = (execSafe('wmic cpu get processorid').split('\n')[1] || '').trim();
    return { motherboardSerial: board, cpuId: cpu };
  }

  static generateMachineId() {
    const platform = os.platform();

    if (platform === 'win32') {
      const info = this.getHardwareUUIDsWindows();
      const compositeString = Object.values(info).filter(Boolean).join('_') || os.hostname();
      return `v1:${crypto.createHash('sha256').update(compositeString + SALT).digest('hex')}`;
    }

    if (platform === 'darwin') {
      const cpuSerial = execSafe('system_profiler SPHardwareDataType | grep "Serial Number" | cut -d: -f2 | xargs').trim();
      const diskId = execSafe("diskutil info / | grep 'Volume UUID' | awk '{print $3}'").trim();
      return crypto.createHash('sha256').update(cpuSerial + diskId + SALT + cpuSerial).digest('hex').slice(0, 24);
    }

    if (platform === 'linux') {
      const machineId = execSafe('cat /etc/machine-id || cat /var/lib/dbus/machine-id').trim();
      const cpuId = execSafe("cat /proc/cpuinfo | grep 'Serial' | cut -d: -f2").trim();
      return crypto.createHash('sha256').update(machineId + SALT + cpuId).digest('hex').slice(0, 24);
    }

    throw new Error('Unsupported platform');
  }

  // Format keys for humans: base32 (Crockford), groups of 5, '-' separator.
  // Base32 keeps the alphabet to A-Z + 2-7, so '-' is unambiguously a separator
  // and there is no ambiguous case-folding to worry about.
  static base32Encode(buf) {
    const ALPH = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
    let bits = 0, value = 0, out = '';
    for (let i = 0; i < buf.length; i++) {
      value = (value << 8) | buf[i];
      bits += 8;
      while (bits >= 5) {
        out += ALPH[(value >>> (bits - 5)) & 31];
        bits -= 5;
      }
    }
    if (bits > 0) out += ALPH[(value << (5 - bits)) & 31];
    return out;
  }

  static base32Decode(str) {
    const ALPH = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
    const clean = String(str || '').toUpperCase().replace(/[^A-Z2-7]/g, '');
    let bits = 0, value = 0;
    const out = [];
    for (let i = 0; i < clean.length; i++) {
      const idx = ALPH.indexOf(clean[i]);
      if (idx < 0) return Buffer.alloc(0);
      value = (value << 5) | idx;
      bits += 5;
      if (bits >= 8) {
        out.push((value >>> (bits - 8)) & 0xff);
        bits -= 8;
      }
    }
    return Buffer.from(out);
  }

  static formatKey(signatureBuf) {
    const b32 = this.base32Encode(signatureBuf);
    return b32.match(/.{1,5}/g).join('-');
  }

  // Verify a signed activation key. The key is base32(Ed25519 signature)
  // over the message "v2:<machineId>".
  static validateActivationKey(machineId, activationKey) {
    try {
      const sig = this.base32Decode(activationKey);
      if (sig.length !== 64) return false;
      const msg = Buffer.from(`v2:${machineId}`, 'utf8');
      return crypto.verify(null, msg, ACTIVATION_PUBLIC_KEY_PEM, sig);
    } catch {
      return false;
    }
  }

  static readActivationConfig() {
    const machineId = this.getMachineId();
    let config;

    try {
      const encrypted = fs.readFileSync(this.getConfigPath(), 'utf8');
      config = ConfigEncryptionService.decrypt(encrypted, machineId);
    } catch {
      config = { machineId, activationKey: '', firstUseAt: Date.now(), lastSeenAt: Date.now() };
    }

    // Cross-check shadow store; take the EARLIEST firstUseAt and HIGHEST lastSeenAt.
    const shadow = this.readShadow(machineId);
    const now = Date.now();
    const firstUseAt = Math.min(
      Number(config.firstUseAt) || now,
      Number(shadow?.firstUseAt) || now
    );
    const lastSeenAt = Math.max(
      Number(config.lastSeenAt) || now,
      Number(shadow?.lastSeenAt) || now,
      now // also bump to current time
    );

    const normalized = {
      machineId,
      activationKey: config.activationKey || '',
      firstUseAt,
      lastSeenAt,
      trialExpirationDate: getTrialExpirationDate(firstUseAt),
    };

    this.writeActivationConfig(normalized);
    return { ...normalized, _previousLastSeen: Math.max(Number(config.lastSeenAt) || 0, Number(shadow?.lastSeenAt) || 0) };
  }

  static writeActivationConfig(config) {
    const encrypted = ConfigEncryptionService.encrypt(config, config.machineId);
    fs.writeFileSync(this.getConfigPath(), encrypted, { mode: 0o600 });
    this.writeShadow(
      { firstUseAt: config.firstUseAt, lastSeenAt: config.lastSeenAt, activationKey: config.activationKey || '' },
      config.machineId
    );
  }

  static getActivationInfo() {
    const config = this.readActivationConfig();
    const isActivated = !!config.activationKey && this.validateActivationKey(config.machineId, config.activationKey);

    // Clock rollback detection: if the highest previously-seen time is more
    // than CLOCK_TOLERANCE_MS in the future of "now", the user moved the clock
    // backward. Treat trial as expired.
    const previousLastSeen = config._previousLastSeen || 0;
    const clockRolledBack = previousLastSeen - Date.now() > CLOCK_TOLERANCE_MS;

    const remainingTrialDays = Math.max(
      0,
      Math.ceil((config.trialExpirationDate - Date.now()) / DAY_MS)
    );

    const isTrialActive = !isActivated && !clockRolledBack && remainingTrialDays > 0;

    return applyActivationTestMode({
      machineId: config.machineId,
      isActivated,
      activationKey: isActivated ? config.activationKey : '',
      firstUseAt: config.firstUseAt,
      trialExpirationDate: config.trialExpirationDate,
      trialDurationDays: TRIAL_DURATION_DAYS,
      isTrialActive,
      remainingTrialDays: clockRolledBack ? 0 : remainingTrialDays,
      clockRolledBack,
    });
  }

  static setActivationKey(activationKey) {
    const config = this.readActivationConfig();
    if (!this.validateActivationKey(config.machineId, activationKey)) return false;
    this.writeActivationConfig({ ...config, activationKey });
    return true;
  }
}

module.exports = { ActivationManager, ACTIVATION_PUBLIC_KEY_PEM };
