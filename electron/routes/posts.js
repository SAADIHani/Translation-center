const router = require('express').Router();
const { getDb } = require('../db');
const { requireAuth, requireAdmin } = require('../middleware');

router.use(requireAuth);

router.get('/', (_req, res) => {
  res.json(getDb().prepare('SELECT * FROM posts WHERE is_active=1 ORDER BY id').all());
});

router.post('/', requireAdmin, (req, res) => {
  const { name, type } = req.body;
  const result = getDb().prepare('INSERT INTO posts (name,type) VALUES (?,?)').run(name, type);
  res.json({ id: result.lastInsertRowid });
});

router.put('/:id', requireAdmin, (req, res) => {
  const { name, type, is_active } = req.body;
  getDb().prepare('UPDATE posts SET name=COALESCE(?,name), type=COALESCE(?,type), is_active=COALESCE(?,is_active) WHERE id=?')
    .run(name, type, is_active, req.params.id);
  res.json({ ok: true });
});

module.exports = router;
