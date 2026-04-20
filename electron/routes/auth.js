const router = require('express').Router();
const bcrypt = require('bcryptjs');
const crypto = require('crypto');
const { getDb } = require('../db');
const { hashToken, getBearerToken } = require('../middleware');

const loginAttempts = new Map();
const MAX_ATTEMPTS = 5;
const WINDOW_MS = 10 * 60 * 1000;
const BLOCK_MS = 15 * 60 * 1000;

function getClientKey(req, email = '') {
  return `${req.ip || 'unknown'}:${String(email).toLowerCase()}`;
}

function checkRateLimit(req, email) {
  const key = getClientKey(req, email);
  const now = Date.now();
  const state = loginAttempts.get(key);
  if (!state) return null;
  if (state.blockedUntil && state.blockedUntil > now) return Math.ceil((state.blockedUntil - now) / 1000);
  if (state.firstAttemptAt && now - state.firstAttemptAt > WINDOW_MS) {
    loginAttempts.delete(key);
    return null;
  }
  return null;
}

function recordFailedAttempt(req, email) {
  const key = getClientKey(req, email);
  const now = Date.now();
  const state = loginAttempts.get(key) || { count: 0, firstAttemptAt: now, blockedUntil: null };
  if (now - state.firstAttemptAt > WINDOW_MS) {
    state.count = 0;
    state.firstAttemptAt = now;
    state.blockedUntil = null;
  }
  state.count += 1;
  if (state.count >= MAX_ATTEMPTS) state.blockedUntil = now + BLOCK_MS;
  loginAttempts.set(key, state);
}

function clearAttempts(req, email) {
  loginAttempts.delete(getClientKey(req, email));
}

// POST /api/auth/login
router.post('/login', (req, res) => {
  const { email, password } = req.body;
  if (!email || !password) return res.status(400).json({ error: 'Email and password required' });
  const retryAfter = checkRateLimit(req, email);
  if (retryAfter) return res.status(429).json({ error: `Too many login attempts. Try again in ${retryAfter}s` });

  const db = getDb();
  const user = db.prepare('SELECT * FROM users WHERE email=? AND is_active=1').get(email.toLowerCase());
  if (!user) {
    recordFailedAttempt(req, email);
    return res.status(401).json({ error: 'Invalid credentials' });
  }

  const valid = bcrypt.compareSync(password, user.password_hash);
  if (!valid) {
    recordFailedAttempt(req, email);
    return res.status(401).json({ error: 'Invalid credentials' });
  }

  const token = crypto.randomBytes(32).toString('hex');
  const now = new Date().toISOString();
  const expiresAt = new Date(Date.now() + 14 * 24 * 60 * 60 * 1000).toISOString();
  db.prepare('INSERT INTO sessions (user_id, token_hash, expires_at, last_seen_at, created_at) VALUES (?,?,?,?,?)')
    .run(user.id, hashToken(token), expiresAt, now, now);
  clearAttempts(req, email);

  const { password_hash, ...safeUser } = user;
  res.json({ token, user: safeUser });
});

// POST /api/auth/logout
router.post('/logout', (req, res) => {
  const token = getBearerToken(req);
  if (token) getDb().prepare('DELETE FROM sessions WHERE token_hash=?').run(hashToken(token));
  res.json({ ok: true });
});

// GET /api/auth/me
router.get('/me', (req, res) => {
  const token = getBearerToken(req);
  if (!token) return res.status(401).json({ error: 'No token' });
  const db = getDb();
  const session = db.prepare('SELECT user_id, expires_at FROM sessions WHERE token_hash=?').get(hashToken(token));
  if (!session) return res.status(401).json({ error: 'Invalid session' });
  if (session.expires_at && new Date(session.expires_at) < new Date()) {
    db.prepare('DELETE FROM sessions WHERE token_hash=?').run(hashToken(token));
    return res.status(401).json({ error: 'Session expired' });
  }
  const user = db.prepare('SELECT id,name,email,role,post_id,preferred_language,is_active,created_at FROM users WHERE id=?').get(session.user_id);
  res.json(user);
});

module.exports = router;
