export const SUPPORTED_LANGUAGES = ['French', 'Arabic', 'English', 'Italian'];

export function createEmptyTranslationPair() {
  return { source_language: '', target_language: '' };
}

export function formatTranslationPair(pair) {
  if (!pair?.source_language || !pair?.target_language) return '';
  return `${pair.source_language} → ${pair.target_language}`;
}

export function summarizeTranslationPairs(value) {
  const pairs = Array.isArray(value)
    ? value
    : Array.isArray(value?.translation_pairs)
      ? value.translation_pairs
      : [];

  const summary = pairs
    .map((pair) => formatTranslationPair(pair))
    .filter(Boolean)
    .join(' | ');

  if (summary) return summary;
  if (value?.language_pairs_summary) return value.language_pairs_summary;
  if (value?.source_language && value?.target_language) {
    return `${value.source_language} → ${value.target_language}`;
  }
  return '';
}
