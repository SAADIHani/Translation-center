const router = require('express').Router();
const bcrypt = require('bcryptjs');
const { getDb } = require('../db');
const { requireAuth, requireStrictAdmin } = require('../middleware');

router.use(requireAuth);

// GET /api/users
router.get('/', (req, res) => {
  const db = getDb();
  const users = db.prepare(`
    SELECT u.id, u.name, u.email, u.role, u.post_id, u.preferred_language, u.theme_preference, u.is_active, u.created_at,
           p.name as post_name
    FROM users u
    LEFT JOIN posts p ON u.post_id = p.id
    ORDER BY u.id
  `).all();
  res.json(users);
});

// GET /api/users/:id
router.get('/:id', (req, res) => {
  const db = getDb();
  const user = db.prepare('SELECT id,name,email,role,post_id,preferred_language,theme_preference,is_active,created_at FROM users WHERE id=?').get(req.params.id);
  if (!user) return res.status(404).json({ error: 'Not found' });
  res.json(user);
});

// POST /api/users — admin only
router.post('/', requireStrictAdmin, async (req, res) => {
  const { name, email, password, role, post_id, preferred_language, theme_preference } = req.body;
  if (!name || !email || !password || !role) return res.status(400).json({ error: 'Missing fields' });
  const cleanPassword = String(password || '').trim();
  if (cleanPassword.length < 6) return res.status(400).json({ error: 'Password must be at least 6 characters' });
  const db = getDb();
  const hash = await bcrypt.hash(cleanPassword, 10);
  try {
    const result = db.prepare(`
      INSERT INTO users (name,email,password_hash,role,post_id,preferred_language,theme_preference)
      VALUES (?,?,?,?,?,?,?)
    `).run(name, email.toLowerCase(), hash, role, post_id || null, preferred_language || 'en', theme_preference || 'light');
    res.json({ id: result.lastInsertRowid });
  } catch (e) {
    res.status(400).json({ error: e.message });
  }
});

// PUT /api/users/:id — admin only
router.put('/:id', requireStrictAdmin, async (req, res) => {
  const { name, email, role, post_id, preferred_language, theme_preference, is_active, password } = req.body;
  const db = getDb();
  let hash = undefined;
  const cleanPassword = String(password || '').trim();
  if (cleanPassword) {
    if (cleanPassword.length < 6) return res.status(400).json({ error: 'Password must be at least 6 characters' });
    hash = await bcrypt.hash(cleanPassword, 10);
  }

  db.prepare(`
    UPDATE users SET
      name=COALESCE(?,name),
      email=COALESCE(?,email),
      role=COALESCE(?,role),
      post_id=COALESCE(?,post_id),
      preferred_language=COALESCE(?,preferred_language),
      theme_preference=COALESCE(?,theme_preference),
      is_active=COALESCE(?,is_active)
      ${hash ? ',password_hash=?' : ''}
    WHERE id=?
  `).run(name, email ? email.toLowerCase() : null, role, post_id, preferred_language, theme_preference, is_active,
    ...(hash ? [hash] : []), req.params.id);

  if (hash) {
    db.prepare('DELETE FROM sessions WHERE user_id=?').run(req.params.id);
  }

  res.json({ ok: true });
});

// PUT /api/users/:id/language — self
router.put('/:id/language', (req, res) => {
  if (Number(req.user?.id) !== Number(req.params.id) && req.user?.role !== 'admin') {
    return res.status(403).json({ error: 'Forbidden' });
  }
  const { preferred_language } = req.body;
  if (!['ar','en','fr'].includes(preferred_language)) return res.status(400).json({ error: 'Invalid language' });
  getDb().prepare('UPDATE users SET preferred_language=? WHERE id=?').run(preferred_language, req.params.id);
  res.json({ ok: true });
});

router.put('/:id/theme', (req, res) => {
  if (Number(req.user?.id) !== Number(req.params.id) && req.user?.role !== 'admin') {
    return res.status(403).json({ error: 'Forbidden' });
  }
  const { theme_preference } = req.body || {};
  if (!['light', 'dark'].includes(theme_preference)) {
    return res.status(400).json({ error: 'Invalid theme preference' });
  }
  getDb().prepare('UPDATE users SET theme_preference=? WHERE id=?').run(theme_preference, req.params.id);
  res.json({ ok: true });
});

module.exports = router;
