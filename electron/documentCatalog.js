const catalogSeed = require('../shared/documentCatalogSeed.json');

const DOCUMENT_CATEGORIES = catalogSeed.map((category, index) => ({
  key: category.key,
  label: category.label,
  sort_order: index,
}));

const DOCUMENT_CATEGORY_KEYS = new Set(DOCUMENT_CATEGORIES.map((category) => category.key));
const DOCUMENT_CATEGORY_LABELS = Object.fromEntries(
  DOCUMENT_CATEGORIES.map((category) => [category.key, category.label]),
);

const DOCUMENT_TYPE_SEED_ROWS = catalogSeed.flatMap((category) => (
  category.documents.map((name, index) => ({
    category_key: category.key,
    category_label: category.label,
    name,
    sort_order: index,
  }))
));

const DOCUMENT_CATEGORY_ORDER_SQL = `
  CASE category_key
    WHEN 'etat-civil' THEN 0
    WHEN 'etudes' THEN 1
    WHEN 'notaries-tribunal' THEN 2
    WHEN 'autres' THEN 3
    ELSE 99
  END
`;

function isValidDocumentCategoryKey(categoryKey) {
  return DOCUMENT_CATEGORY_KEYS.has(categoryKey);
}

function getDocumentCategoryLabel(categoryKey) {
  return DOCUMENT_CATEGORY_LABELS[categoryKey] || null;
}

module.exports = {
  DOCUMENT_CATEGORIES,
  DOCUMENT_CATEGORY_ORDER_SQL,
  DOCUMENT_TYPE_SEED_ROWS,
  getDocumentCategoryLabel,
  isValidDocumentCategoryKey,
};
