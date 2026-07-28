export function capitalizeFirst(value) {
  if (typeof value !== 'string') return value;
  return value.replace(/^(\s*)(\p{L})/u, (_match, leading, firstChar) => (
    `${leading}${firstChar.toLocaleUpperCase()}`
  ));
}
