const { app } = require('electron');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execSync } = require('child_process');

const CONFIG_FILE = 'config.json';
const SALT = 'you will never walk alone city';
const TRIAL_DURATION_DAYS = 30;

function getTrialExpirationDate(firstUseAt) {
  const startedAt = Number(firstUseAt) || Date.now();
  return startedAt + TRIAL_DURATION_DAYS * 24 * 60 * 60 * 1000;
}

class ConfigEncryptionService {
  static ENCRYPTION_ALGORITHM = 'aes-256-gcm';
  static KEY_ITERATIONS = 100000;
  static KEY_LENGTH = 32;
  static IV_LENGTH = 16;

  static deriveKeyAndIV(machineId) {
    const saltBuffer = crypto.createHash('sha256').update(`activation-salt-${machineId}`).digest();
    const machineIdArray = Buffer.from(machineId, 'utf8');
    const key = crypto.pbkdf2Sync(machineIdArray, saltBuffer, this.KEY_ITERATIONS, this.KEY_LENGTH, 'sha512');
    const iv = crypto.pbkdf2Sync(machineIdArray, saltBuffer, this.KEY_ITERATIONS, this.IV_LENGTH, 'sha512').subarray(0, this.IV_LENGTH);
    return { key, iv };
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
  static getConfigPath() {
    return path.join(app.getPath('userData'), CONFIG_FILE);
  }

  static getHardwareUUIDs() {
    return {
      motherboardSerial: String(execSync('wmic baseboard get serialnumber')).split('\n')[1].trim(),
      cpuId: String(execSync('wmic cpu get processorid')).split('\n')[1].trim(),
    };
  }

  static generateMachineId() {
    const platform = os.platform();

    if (platform === 'win32') {
      const info = this.getHardwareUUIDs();
      const compositeString = Object.values(info).filter(Boolean).join('_');
      return `v1:${crypto.createHash('sha256').update(compositeString + SALT).digest('hex')}`;
    }

    if (platform === 'darwin') {
      const cpuSerial = String(
        execSync('system_profiler SPHardwareDataType | grep "Serial Number" | cut -d: -f2 | xargs')
      ).trim();
      const diskId = String(execSync("diskutil info / | grep 'Volume UUID' | awk '{print $3}'")).trim();
      return crypto.createHash('sha256').update(cpuSerial + diskId + SALT + cpuSerial).digest('hex').slice(0, 24);
    }

    if (platform === 'linux') {
      const machineId = String(execSync('cat /etc/machine-id || cat /var/lib/dbus/machine-id')).trim();
      const cpuId = String(execSync("cat /proc/cpuinfo | grep 'Serial' | cut -d: -f2")).trim();
      return crypto.createHash('sha256').update(machineId + SALT + cpuId).digest('hex').slice(0, 24);
    }

    throw new Error('Unsupported platform');
  }

  static generateActivationKey(machineId) {
    const obfuscationKey = `${machineId}${SALT}`.split('').reverse().join('');
    const obfuscatedData = ConfigEncryptionService.xorObfuscate(machineId, obfuscationKey);
    const keyComponents = [
      crypto.createHash('sha256').update(machineId).digest('hex').slice(0, 8),
      crypto.createHash('sha256').update(SALT).digest('hex').slice(0, 8),
      crypto.createHash('sha256').update(obfuscationKey).digest('hex').slice(0, 8),
      crypto.createHash('sha256').update(obfuscatedData).digest('hex').slice(0, 8),
      crypto.createHash('sha256').update(machineId + obfuscatedData).digest('hex').slice(0, 8),
    ];

    return crypto
      .createHash('sha512')
      .update(keyComponents.join('|'))
      .digest('hex')
      .substring(0, 32)
      .toUpperCase()
      .replace(/(.{4})/g, '$1-')
      .slice(0, -1);
  }

  static validateActivationKey(machineId, activationKey) {
    return this.generateActivationKey(machineId) === activationKey;
  }

  static readActivationConfig() {
    const machineId = this.generateMachineId();

    try {
      const encrypted = fs.readFileSync(this.getConfigPath(), 'utf8');
      const config = ConfigEncryptionService.decrypt(encrypted, machineId);
      const firstUseAt = Number(config.firstUseAt) || Date.now();
      const normalized = {
        machineId,
        activationKey: config.activationKey || '',
        firstUseAt,
        trialExpirationDate: getTrialExpirationDate(firstUseAt),
      };
      this.writeActivationConfig(normalized);
      return normalized;
    } catch {
      const firstUseAt = Date.now();
      const initialConfig = {
        machineId,
        activationKey: '',
        firstUseAt,
        trialExpirationDate: getTrialExpirationDate(firstUseAt),
      };
      this.writeActivationConfig(initialConfig);
      return initialConfig;
    }
  }

  static writeActivationConfig(config) {
    const encrypted = ConfigEncryptionService.encrypt(config, config.machineId);
    fs.writeFileSync(this.getConfigPath(), encrypted, { mode: 0o600 });
  }

  static getActivationInfo() {
    const config = this.readActivationConfig();
    const isActivated = !!config.activationKey && this.validateActivationKey(config.machineId, config.activationKey);
    const remainingTrialDays = Math.max(0, Math.ceil((config.trialExpirationDate - Date.now()) / (24 * 60 * 60 * 1000)));
    return {
      machineId: config.machineId,
      isActivated,
      activationKey: isActivated ? config.activationKey : '',
      firstUseAt: config.firstUseAt,
      trialExpirationDate: config.trialExpirationDate,
      trialDurationDays: TRIAL_DURATION_DAYS,
      isTrialActive: !isActivated && remainingTrialDays > 0,
      remainingTrialDays,
    };
  }

  static setActivationKey(activationKey) {
    const config = this.readActivationConfig();
    if (!this.validateActivationKey(config.machineId, activationKey)) return false;
    this.writeActivationConfig({ ...config, activationKey });
    return true;
  }
}

module.exports = { ActivationManager };
