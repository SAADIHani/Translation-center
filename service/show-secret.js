/*
 * Print the install secret for this server. Give this string to anyone who
 * needs to install a Translation Center client and connect to this server.
 *
 * Usage:
 *   npm run service:show-secret
 *
 * The secret lives at <DATA_DIR>/install-secret. On Windows in service mode
 * that's C:\ProgramData\TranslationCenter\install-secret.
 */
process.env.TRANSLATION_CENTER_SERVICE_MODE = '1';
const { getOrCreateSecret, SECRET_FILE } = require('../electron/installSecret');

try {
  const secret = getOrCreateSecret();
  console.log('Install secret:', secret);
  console.log('Stored at:    ', SECRET_FILE);
} catch (err) {
  console.error('Could not read or create the install secret:', err.message);
  process.exit(1);
}
