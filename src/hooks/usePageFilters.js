import { useEffect, useMemo, useState } from 'react';
import { readPageFilters, writePageFilters } from '../utils/pageFilters';

// Expose the same value/setValue pairs as useState, with one saved record per page.
export default function usePageFilters(page, defaults) {
  const [filters, setFilters] = useState(() => readPageFilters(page, defaults));
  const setters = useMemo(() => Object.fromEntries(Object.keys(defaults).map((key) => [
    `set${key[0].toUpperCase()}${key.slice(1)}`,
    (value) => setFilters((current) => ({
      ...current,
      [key]: typeof value === 'function' ? value(current[key]) : value,
    })),
  ])), [page]);

  useEffect(() => {
    writePageFilters(page, filters);
  }, [page, filters]);

  return { ...filters, ...setters };
}
