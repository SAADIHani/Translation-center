/**
 * extractPdfPages(url)
 * Fetches a PDF from `url` (with auth token) and extracts text per page.
 * Returns: Promise<Array<{ pageNum: number, lines: string[] }>>
 *
 * Uses pdfjs-dist which runs fine in the browser/Electron renderer.
 */
export async function extractPdfPages(url) {
  // Dynamic import so Vite bundles it separately (it's large)
  const pdfjsLib = await import('pdfjs-dist');

  // Point the worker at the bundled worker file
  pdfjsLib.GlobalWorkerOptions.workerSrc = new URL(
    'pdfjs-dist/build/pdf.worker.mjs',
    import.meta.url
  ).href;

  const loadingTask = pdfjsLib.getDocument(url);
  const pdf = await loadingTask.promise;

  const pages = [];
  for (let pageNum = 1; pageNum <= pdf.numPages; pageNum++) {
    const page    = await pdf.getPage(pageNum);
    const content = await page.getTextContent();

    // Group items into lines by their Y position (items on the same Y = same line)
    const lineMap = new Map();
    for (const item of content.items) {
      if (!item.str) continue;
      // Round Y to nearest 2px to group items on the same line
      const y = Math.round(item.transform[5] / 2) * 2;
      if (!lineMap.has(y)) lineMap.set(y, []);
      lineMap.get(y).push(item.str);
    }

    // Sort lines top-to-bottom (highest Y = top in PDF coords)
    const sortedYs = [...lineMap.keys()].sort((a, b) => b - a);
    const lines = sortedYs
      .map(y => lineMap.get(y).join(' ').trim())
      .filter(l => l.length > 0);

    pages.push({ pageNum, lines });
  }

  return pages;
}
