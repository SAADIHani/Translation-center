const router = require('express').Router();
const bcrypt = require('bcryptjs');
const crypto = require('crypto');
const { getDb } = require('../db');
const { hashToken, getBearerToken, requireAuth } = require('../middleware');

const loginAttempts = new Map();
const MAX_ATTEMPTS = 5;
const WINDOW_MS = 10 * 60 * 1000;
const BLOCK_MS = 15 * 60 * 1000;

function getClientKey(req, identity = '') {
  return `${req.ip || 'unknown'}:${String(identity).toLowerCase()}`;
}

function getLoginIdentity({ email, userId }) {
  if (email) return `email:${String(email).toLowerCase()}`;
  if (userId !== undefined && userId !== null && String(userId).trim()) return `user:${String(userId).trim()}`;
  return '';
}

function checkRateLimit(req, identity) {
  const key = getClientKey(req, identity);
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

function recordFailedAttempt(req, identity) {
  const key = getClientKey(req, identity);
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

function clearAttempts(req, identity) {
  loginAttempts.delete(getClientKey(req, identity));
}

// GET /api/auth/login-users
router.get('/login-users', (req, res) => {
  try {
    const db = getDb();
    const users = db.prepare(`
      SELECT u.id, u.name, u.role
      FROM users u
      WHERE u.is_active = 1
      ORDER BY LOWER(u.name) ASC, u.id ASC
    `).all();
    res.json(users);
  } catch (err) {
    console.error('[auth] login-users crashed:', err);
    res.status(500).json({ error: 'Could not load login users' });
  }
});

// POST /api/auth/login
router.post('/login', (req, res) => {
  try {
    const { email, password, userId } = req.body || {};
    const identity = getLoginIdentity({ email, userId });
    if (!identity || !password) {
      return res.status(400).json({ error: 'User selection and password required' });
    }
    const retryAfter = checkRateLimit(req, identity);
    if (retryAfter) return res.status(429).json({ error: `Too many login attempts. Try again in ${retryAfter}s` });

    const db = getDb();
    const user = email
      ? db.prepare('SELECT * FROM users WHERE email=? AND is_active=1').get(String(email).toLowerCase())
      : db.prepare('SELECT * FROM users WHERE id=? AND is_active=1').get(Number(userId));
    if (!user) {
      recordFailedAttempt(req, identity);
      return res.status(401).json({ error: 'Invalid credentials' });
    }

    let valid = false;
    try {
      valid = bcrypt.compareSync(password, user.password_hash || '');
    } catch (e) {
      console.error('[auth] bcrypt compare failed:', e);
      return res.status(500).json({ error: 'Auth backend error' });
    }
    if (!valid) {
      recordFailedAttempt(req, identity);
      return res.status(401).json({ error: 'Invalid credentials' });
    }

    const token = crypto.randomBytes(32).toString('hex');
    const now = new Date().toISOString();
    const expiresAt = new Date(Date.now() + 14 * 24 * 60 * 60 * 1000).toISOString();
    db.prepare('INSERT INTO sessions (user_id, token_hash, expires_at, last_seen_at, created_at) VALUES (?,?,?,?,?)')
      .run(user.id, hashToken(token), expiresAt, now, now);
    clearAttempts(req, identity);

    const { password_hash, ...safeUser } = user;
    res.json({ token, user: safeUser });
  } catch (err) {
    console.error('[auth] login crashed:', err);
    res.status(500).json({ error: 'Login failed' });
  }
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
  const user = db.prepare('SELECT id,name,email,role,preferred_language,theme_preference,is_active,created_at FROM users WHERE id=?').get(session.user_id);
  res.json(user);
});

// POST /api/auth/change-password — self-service password change
// Requires the current password to prove identity.
router.post('/change-password', requireAuth, async (req, res) => {
  try {
    const { currentPassword, newPassword } = req.body || {};
    const cleanCurrentPassword = String(currentPassword || '');
    const cleanNewPassword = String(newPassword || '').trim();
    if (!cleanCurrentPassword || !cleanNewPassword) {
      return res.status(400).json({ error: 'Current and new password are required' });
    }
    if (cleanNewPassword.length < 6) {
      return res.status(400).json({ error: 'New password must be at least 6 characters' });
    }
    if (cleanCurrentPassword === cleanNewPassword) {
      return res.status(400).json({ error: 'New password must be different from the current one' });
    }

    const db = getDb();
    const user = db.prepare('SELECT id, password_hash FROM users WHERE id=? AND is_active=1').get(req.user.id);
    if (!user) return res.status(404).json({ error: 'User not found' });

    let valid = false;
    try {
      valid = bcrypt.compareSync(cleanCurrentPassword, user.password_hash || '');
    } catch (e) {
      console.error('[auth] change-password compare failed:', e);
      return res.status(500).json({ error: 'Auth backend error' });
    }
    if (!valid) return res.status(401).json({ error: 'Current password is incorrect' });

    const hash = await bcrypt.hash(cleanNewPassword, 10);
    db.prepare('UPDATE users SET password_hash=? WHERE id=?').run(hash, user.id);

    // Invalidate all other sessions; keep the current one so the user stays signed in.
    const currentToken = getBearerToken(req);
    if (currentToken) {
      db.prepare('DELETE FROM sessions WHERE user_id=? AND token_hash<>?')
        .run(user.id, hashToken(currentToken));
    } else {
      db.prepare('DELETE FROM sessions WHERE user_id=?').run(user.id);
    }

    res.json({ ok: true });
  } catch (err) {
    console.error('[auth] change-password crashed:', err);
    res.status(500).json({ error: 'Change password failed' });
  }
});

module.exports = router;
