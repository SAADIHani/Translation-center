/*
 * Uninstall the Translation Center Windows Service.
 *
 * Run as Administrator:
 *   node service/uninstall-service.js
 *
 * Stops and removes the service, and removes the Windows Firewall rule.
 * Data (SQLite DB and storage/) under %PROGRAMDATA%\TranslationCenter is NOT
 * deleted; the user can remove it manually if desired.
 */

if (process.platform !== 'win32') {
  console.error('This script only runs on Windows.');
  process.exit(1);
}

const path = require('path');
const { execSync } = require('child_process');
const { Service } = require('node-windows');

const SERVICE_NAME = 'TranslationCenterService';
const ENTRY_SCRIPT = path.resolve(__dirname, 'index.js');
const FW_RULE_NAME = 'Translation Center Service (TCP 3001)';

function removeFirewallRule() {
  try {
    execSync(`netsh advfirewall firewall delete rule name="${FW_RULE_NAME}"`, { stdio: 'inherit' });
    console.log('[uninstall] firewall rule removed');
  } catch (err) {
    console.warn('[uninstall] firewall rule not present or could not be removed');
  }
}

const svc = new Service({
  name: SERVICE_NAME,
  script: ENTRY_SCRIPT,
});

svc.on('uninstall', () => {
  console.log(`[uninstall] service "${SERVICE_NAME}" removed`);
  removeFirewallRule();
});

svc.on('alreadyuninstalled', () => {
  console.log(`[uninstall] service "${SERVICE_NAME}" was not installed`);
  removeFirewallRule();
});

svc.on('error', (err) => {
  console.error('[uninstall] error:', err);
  process.exitCode = 1;
});

svc.uninstall();
