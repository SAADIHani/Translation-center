const { getDb } = require('./db');
const crypto = require('crypto');

const SESSION_TTL_DAYS = 14;
const SESSION_TOUCH_INTERVAL_MS = 5 * 60 * 1000;

function hashToken(token) {
  return crypto.createHash('sha256').update(token).digest('hex');
}

function getBearerToken(req) {
  return req.headers.authorization?.startsWith('Bearer ')
    ? req.headers.authorization.split(' ')[1]
    : null;
}

function canAccessTask(user, task) {
  if (!user || !task) return false;
  if (user.role === 'admin' || user.role === 'reception') return true;
  if (user.role === 'translator') return Number(task.assigned_to) === Number(user.id);
  if (user.role === 'senior') {
    return Number(task.assigned_to) === Number(user.id)
      || Number(task.validated_by) === Number(user.id)
      || task.status === 'in_review';
  }
  return false;
}

function requireAuth(req, res, next) {
  const token = getBearerToken(req);
  if (!token) return res.status(401).json({ error: 'Unauthorized' });
  const db = getDb();
  const tokenHash = hashToken(token);
  const session = db.prepare('SELECT user_id, expires_at, last_seen_at FROM sessions WHERE token_hash=?').get(tokenHash);
  if (!session) return res.status(401).json({ error: 'Invalid session' });
  if (session.expires_at && new Date(session.expires_at) < new Date()) {
    db.prepare('DELETE FROM sessions WHERE token_hash=?').run(tokenHash);
    return res.status(401).json({ error: 'Session expired' });
  }
  const user = db.prepare('SELECT * FROM users WHERE id=? AND is_active=1').get(session.user_id);
  if (!user) return res.status(401).json({ error: 'User not found or inactive' });

  const lastSeenAt = session.last_seen_at ? new Date(session.last_seen_at).getTime() : 0;
  const nowMs = Date.now();
  if (!lastSeenAt || nowMs - lastSeenAt >= SESSION_TOUCH_INTERVAL_MS) {
    const now = new Date(nowMs).toISOString();
    const expiresAt = new Date(nowMs + SESSION_TTL_DAYS * 24 * 60 * 60 * 1000).toISOString();
    db.prepare('UPDATE sessions SET last_seen_at=?, expires_at=? WHERE token_hash=?').run(now, expiresAt, tokenHash);
  }

  req.user = user;
  next();
}

function requireAdmin(req, res, next) {
  if (req.user?.role !== 'admin' && req.user?.role !== 'reception') {
    return res.status(403).json({ error: 'Admin only' });
  }
  next();
}

function requireStrictAdmin(req, res, next) {
  if (req.user?.role !== 'admin') {
    return res.status(403).json({ error: 'Admin only' });
  }
  next();
}

module.exports = { requireAuth, requireAdmin, requireStrictAdmin, hashToken, getBearerToken, canAccessTask };
