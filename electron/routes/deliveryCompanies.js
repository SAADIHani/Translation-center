const router = require('express').Router();
const { getDb } = require('../db');
const { requireAuth, requireStrictAdmin } = require('../middleware');
const { capitalizeFirstText } = require('../taskHelpers');

router.use(requireAuth);

router.get('/', (_req, res) => {
  const companies = getDb().prepare(`
    SELECT *
    FROM delivery_companies
    ORDER BY name COLLATE NOCASE ASC
  `).all();
  res.json(companies);
});

router.post('/', requireStrictAdmin, (req, res) => {
  const name = capitalizeFirstText(String(req.body?.name || '').trim());
  if (!name) return res.status(400).json({ error: 'Company name is required' });

  const now = new Date().toISOString();
  try {
    const result = getDb().prepare(`
      INSERT INTO delivery_companies (name, created_at, updated_at)
      VALUES (?, ?, ?)
    `).run(name, now, now);
    res.json({ id: result.lastInsertRowid });
  } catch (error) {
    res.status(400).json({ error: error.message });
  }
});

router.put('/:id', requireStrictAdmin, (req, res) => {
  const name = capitalizeFirstText(String(req.body?.name || '').trim());
  if (!name) return res.status(400).json({ error: 'Company name is required' });

  const db = getDb();
  const existing = db.prepare('SELECT * FROM delivery_companies WHERE id=?').get(req.params.id);
  if (!existing) return res.status(404).json({ error: 'Delivery company not found' });

  db.prepare(`
    UPDATE delivery_companies
    SET name=?, updated_at=?
    WHERE id=?
  `).run(name, new Date().toISOString(), req.params.id);
  res.json({ ok: true });
});

router.delete('/:id', requireStrictAdmin, (req, res) => {
  const db = getDb();
  db.prepare('DELETE FROM delivery_companies WHERE id=?').run(req.params.id);
  res.json({ ok: true });
});

module.exports = router;
