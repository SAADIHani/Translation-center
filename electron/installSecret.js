/*
 * Install Secret — a per-deployment shared secret that LAN clients must
 * present alongside their Bearer token. It is the second factor that
 * prevents a random LAN scanner from even attempting to log in.
 *
 * The secret is generated on first server boot and persisted to:
 *   <DATA_DIR>/install-secret
 *
 * Print it with: npm run service:show-secret
 *
 * Loopback requests (same machine as the server) bypass the check, so the
 * server's own bundled UI does not need to know it.
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { DATA_DIR } = require('./paths');

const SECRET_FILE = path.join(DATA_DIR, 'install-secret');
const HEADER_NAME = 'x-install-secret';

let cachedSecret = null;

function generateSecret() {
  const buf = crypto.randomBytes(20);
  const ALPH = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let bits = 0, value = 0, out = '';
  for (const b of buf) {
    value = (value << 8) | b;
    bits += 8;
    while (bits >= 5) {
      out += ALPH[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  return out.match(/.{1,4}/g).join('-');
}

function getOrCreateSecret() {
  if (cachedSecret) return cachedSecret;
  try {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    if (fs.existsSync(SECRET_FILE)) {
      cachedSecret = fs.readFileSync(SECRET_FILE, 'utf8').trim();
      if (cachedSecret) return cachedSecret;
    }
    const formatted = generateSecret();
    fs.writeFileSync(SECRET_FILE, formatted, { mode: 0o600 });
    cachedSecret = formatted;
    return cachedSecret;
  } catch (err) {
    throw new Error(`Failed to initialize install secret: ${err.message}`);
  }
}

function rotateSecret() {
  const next = generateSecret();
  fs.mkdirSync(DATA_DIR, { recursive: true });
  fs.writeFileSync(SECRET_FILE, next, { mode: 0o600 });
  cachedSecret = next;
  return next;
}

function isLoopback(req) {
  const ip = (req.ip || req.socket?.remoteAddress || '').replace('::ffff:', '');
  return ip === '127.0.0.1' || ip === '::1' || ip === 'localhost';
}

function timingSafeEqual(a, b) {
  const ba = Buffer.from(String(a || ''));
  const bb = Buffer.from(String(b || ''));
  if (ba.length !== bb.length) return false;
  return crypto.timingSafeEqual(ba, bb);
}

function requireInstallSecret(req, res, next) {
  if (isLoopback(req)) return next();
  // Allow OPTIONS (CORS preflight) without secret
  if (req.method === 'OPTIONS') return next();
  // Diagnostic endpoint that does not require the secret (so a tech can
  // confirm the server is reachable from a client PC).
  if (req.path === '/health' || req.path === '/api/health') return next();

  const provided = req.headers[HEADER_NAME];
  if (!provided) {
    return res.status(401).json({ error: 'install_secret_required', message: 'Missing install secret' });
  }
  if (!timingSafeEqual(provided, getOrCreateSecret())) {
    return res.status(401).json({ error: 'install_secret_invalid', message: 'Invalid install secret' });
  }
  next();
}

module.exports = {
  getOrCreateSecret,
  rotateSecret,
  requireInstallSecret,
  HEADER_NAME,
  SECRET_FILE,
};
