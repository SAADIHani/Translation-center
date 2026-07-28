const router = require('express').Router();
const { getDb } = require('../db');
const { requireAuth } = require('../middleware');
const {
  DOCUMENT_CATEGORIES,
  DOCUMENT_CATEGORY_ORDER_SQL,
  getDocumentCategoryLabel,
  isValidDocumentCategoryKey,
} = require('../documentCatalog');
const { capitalizeFirstText } = require('../taskHelpers');

router.use(requireAuth);

function listDocumentTypes(db) {
  return db.prepare(`
    SELECT *
    FROM document_types
    ORDER BY ${DOCUMENT_CATEGORY_ORDER_SQL}, sort_order ASC, name COLLATE NOCASE ASC, id ASC
  `).all();
}

router.get('/', (_req, res) => {
  const db = getDb();
  res.json({
    categories: DOCUMENT_CATEGORIES,
    items: listDocumentTypes(db),
  });
});

router.post('/', (req, res) => {
  const categoryKey = String(req.body?.category_key || '').trim();
  const name = capitalizeFirstText(String(req.body?.name || '').trim());
  if (!isValidDocumentCategoryKey(categoryKey)) {
    return res.status(400).json({ error: 'Document category is required' });
  }
  if (!name) {
    return res.status(400).json({ error: 'Document name is required' });
  }

  const db = getDb();
  const duplicate = db.prepare(`
    SELECT id
    FROM document_types
    WHERE category_key = ?
      AND lower(name) = lower(?)
    LIMIT 1
  `).get(categoryKey, name);
  if (duplicate) {
    return res.status(400).json({ error: 'This document already exists in the selected category' });
  }

  const nextSortOrder = db.prepare(`
    SELECT COALESCE(MAX(sort_order), -1) + 1 AS value
    FROM document_types
    WHERE category_key = ?
  `).get(categoryKey)?.value ?? 0;

  const now = new Date().toISOString();
  const result = db.prepare(`
    INSERT INTO document_types (category_key, category_label, name, sort_order, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?)
  `).run(categoryKey, getDocumentCategoryLabel(categoryKey), name, nextSortOrder, now, now);

  res.json({ id: result.lastInsertRowid });
});

router.put('/:id', (req, res) => {
  const categoryKey = String(req.body?.category_key || '').trim();
  const name = capitalizeFirstText(String(req.body?.name || '').trim());
  if (!isValidDocumentCategoryKey(categoryKey)) {
    return res.status(400).json({ error: 'Document category is required' });
  }
  if (!name) {
    return res.status(400).json({ error: 'Document name is required' });
  }

  const db = getDb();
  const existing = db.prepare('SELECT * FROM document_types WHERE id=?').get(req.params.id);
  if (!existing) {
    return res.status(404).json({ error: 'Document type not found' });
  }

  const duplicate = db.prepare(`
    SELECT id
    FROM document_types
    WHERE category_key = ?
      AND lower(name) = lower(?)
      AND id <> ?
    LIMIT 1
  `).get(categoryKey, name, req.params.id);
  if (duplicate) {
    return res.status(400).json({ error: 'This document already exists in the selected category' });
  }

  const categoryChanged = existing.category_key !== categoryKey;
  const nextSortOrder = categoryChanged
    ? (db.prepare(`
        SELECT COALESCE(MAX(sort_order), -1) + 1 AS value
        FROM document_types
        WHERE category_key = ?
      `).get(categoryKey)?.value ?? 0)
    : existing.sort_order ?? 0;

  db.prepare(`
    UPDATE document_types
    SET category_key = ?, category_label = ?, name = ?, sort_order = ?, updated_at = ?
    WHERE id = ?
  `).run(categoryKey, getDocumentCategoryLabel(categoryKey), name, nextSortOrder, new Date().toISOString(), req.params.id);

  res.json({ ok: true });
});

router.delete('/:id', (req, res) => {
  const db = getDb();
  db.prepare('DELETE FROM document_types WHERE id=?').run(req.params.id);
  res.json({ ok: true });
});

module.exports = router;
