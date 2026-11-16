const { app, BrowserWindow } = require('electron');
const { execFile } = require('child_process');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const IMAGE_TYPES = new Set(['.jpg', '.jpeg', '.png', '.bmp', '.webp']);
const WORD_TYPES = new Set(['.doc', '.docx', '.rtf']);
const VIEWER_TYPES = new Set(['.pdf', '.odt', '.tif', '.tiff']);
const RETENTION_MS = 24 * 60 * 60 * 1000;
const MAX_DOCUMENT_BYTES = 25 * 1024 * 1024;

// The document path is passed separately as data, never as PowerShell code.
const WORD_PRINT_SCRIPT = `
$ErrorActionPreference = 'Stop'
$word = $null
$document = $null
$dialog = $null
$options = $null
$security = $null
$updateLinksAtOpen = $null
$updateLinksAtPrint = $null
$printBackground = $null
$result = 'unavailable'
try {
    $word = New-Object -ComObject Word.Application
    $security = $word.AutomationSecurity
    $word.AutomationSecurity = 3
    $options = $word.Options
    $updateLinksAtOpen = $options.UpdateLinksAtOpen
    $updateLinksAtPrint = $options.UpdateLinksAtPrint
    $printBackground = $options.PrintBackground
    $options.UpdateLinksAtOpen = $false
    $options.UpdateLinksAtPrint = $false
    $options.PrintBackground = $false
    $word.Visible = $true
    $document = $word.Documents.Open($env:TRADEXA_PRINT_COPY, $false, $true, $false)
    $document.Activate()
    # wdDialogFilePrint; Show runs the print only if confirmed in Word.
    $dialog = $word.Dialogs.Item(88)
    $result = 'failed'
    if ($dialog.Show() -eq -1) { $result = 'accepted' } else { $result = 'cancelled' }
} catch {
    [Console]::Error.WriteLine($_.Exception.Message)
} finally {
    if ($null -ne $document) { try { $document.Close(0) } catch {} }
    if ($null -ne $word) {
        try { if ($null -ne $security) { $word.AutomationSecurity = $security } } catch {}
        try { if ($null -ne $updateLinksAtOpen) { $options.UpdateLinksAtOpen = $updateLinksAtOpen } } catch {}
        try { if ($null -ne $updateLinksAtPrint) { $options.UpdateLinksAtPrint = $updateLinksAtPrint } } catch {}
        try { if ($null -ne $printBackground) { $options.PrintBackground = $printBackground } } catch {}
        try { if ($word.Documents.Count -eq 0) { $word.Quit(0) } } catch {}
    }
    foreach ($item in @($dialog, $document, $options, $word)) {
        if ($null -ne $item) { try { [void][Runtime.InteropServices.Marshal]::ReleaseComObject($item) } catch {} }
    }
}
[Console]::Out.WriteLine($result)
`;

function showWordPrintDialog(filePath) {
  const powershell = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  return new Promise((resolve) => {
    execFile(powershell, ['-NoProfile', '-NonInteractive', '-STA', '-EncodedCommand',
      Buffer.from(WORD_PRINT_SCRIPT, 'utf16le').toString('base64')], {
      env: { ...process.env, TRADEXA_PRINT_COPY: filePath },
      windowsHide: true,
    }, (error, stdout) => {
      if (error) resolve('unavailable');
      else resolve(stdout.trim().split(/\r?\n/).pop());
    });
  });
}

function escapeHtml(value) {
  return String(value).replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;').replaceAll("'", '&#39;');
}

async function showNativePrintDialog(folder, fileName, isImage, bytes, owner) {
  const markup = isImage
    ? `<img alt="" src="${escapeHtml(encodeURIComponent(fileName))}">`
    : `<pre dir="auto">${escapeHtml(bytes.toString('utf8'))}</pre>`;
  const html = path.join(folder, 'print-preview.html');
  await fs.promises.writeFile(html, `<!doctype html><html><head><meta charset="utf-8">
    <meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src 'self' file:; style-src 'unsafe-inline'">
    <title>${escapeHtml(fileName)}</title><style>
    body{margin:0}img{display:block;margin:auto;max-width:100%;max-height:250mm;object-fit:contain}
    pre{font:11pt monospace;white-space:pre-wrap;overflow-wrap:anywhere}
    </style></head><body>${markup}</body></html>`, { mode: 0o600 });

  const window = new BrowserWindow({
    parent: owner && !owner.isDestroyed() ? owner : undefined,
    show: false,
    skipTaskbar: true,
    autoHideMenuBar: true,
    backgroundColor: '#ffffff',
    webPreferences: { contextIsolation: true, sandbox: true, nodeIntegration: false },
  });
  try {
    window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    window.webContents.on('will-navigate', (event) => event.preventDefault());
    await window.loadFile(html);
    if (isImage && !await window.webContents.executeJavaScript('document.images[0]?.naturalWidth > 0')) {
      return { ok: false, error: 'The image could not be loaded for printing.' };
    }
    window.show();
    return await new Promise((resolve) => {
      window.once('closed', () => resolve({ ok: true, mode: 'dialog', cancelled: true }));
      window.webContents.print({ silent: false }, (success, reason) => {
        if (success) resolve({ ok: true, mode: 'dialog' });
        else if (/cancel/i.test(reason || '')) resolve({ ok: true, mode: 'dialog', cancelled: true });
        else resolve({ ok: false, error: reason || 'The printer could not be opened.' });
      });
    });
  } finally {
    if (!window.isDestroyed()) window.destroy();
  }
}

async function removeOldCopies(root) {
  let entries;
  try {
    entries = await fs.promises.readdir(root, { withFileTypes: true });
  } catch (error) {
    if (error.code === 'ENOENT') return;
    throw error;
  }
  const cutoff = Date.now() - RETENTION_MS;
  await Promise.all(entries.filter((item) => item.isDirectory() && /^print-[A-Za-z0-9]+$/.test(item.name))
    .map(async (item) => {
      const folder = path.join(root, item.name);
      try {
        if ((await fs.promises.stat(folder)).mtimeMs < cutoff) {
          await fs.promises.rm(folder, { recursive: true, force: true });
        }
      } catch (_) {
        // A previously opened copy may still be in use by its viewer.
      }
    }));
}

function getPrintCopiesRoot() {
  return path.join(app.getPath('userData'), 'print-copies');
}

function cleanupPrintCopies() {
  return removeOldCopies(getPrintCopiesRoot());
}

async function printDocument({ fileName, bytes, expectedHash, owner, openDocument }) {
  const ext = path.extname(String(fileName || '')).toLowerCase();
  if (!IMAGE_TYPES.has(ext) && !WORD_TYPES.has(ext) && !VIEWER_TYPES.has(ext) && ext !== '.txt') {
    return { ok: false, error: 'This file type cannot be printed from Tradexa. Download it and print it in an appropriate viewer.' };
  }
  if (!bytes.length || bytes.length > MAX_DOCUMENT_BYTES) {
    return { ok: false, error: 'The print copy must contain a file of up to 25 MB.' };
  }
  if (expectedHash && crypto.createHash('sha256').update(bytes).digest('hex') !== expectedHash) {
    return { ok: false, error: 'The server file changed while preparing to print. Refresh and try again.' };
  }

  let folder;
  let keepForViewer = false;
  try {
    const root = getPrintCopiesRoot();
    await fs.promises.mkdir(root, { recursive: true, mode: 0o700 });
    await removeOldCopies(root);
    folder = await fs.promises.mkdtemp(path.join(root, 'print-'));
    const base = path.basename(String(fileName || ''), path.extname(String(fileName || '')))
      .replace(/[<>:"/\\|?*\x00-\x1f]/g, '_').trim().slice(0, 80) || 'Document';
    // A unique basename prevents Word from reusing an open working document.
    const copyName = `${base} - Print ${path.basename(folder).slice(6)}${ext}`;
    const filePath = path.join(folder, copyName);

    if (IMAGE_TYPES.has(ext) || ext === '.txt') {
      if (IMAGE_TYPES.has(ext)) await fs.promises.writeFile(filePath, bytes, { mode: 0o600 });
      return await showNativePrintDialog(folder, copyName, IMAGE_TYPES.has(ext), bytes, owner);
    }
    await fs.promises.writeFile(filePath, bytes, { mode: 0o600 });

    if (process.platform === 'win32' && WORD_TYPES.has(ext)) {
      const result = await showWordPrintDialog(filePath);
      if (result === 'accepted' || result === 'cancelled') {
        return { ok: true, mode: 'dialog', cancelled: result === 'cancelled' };
      }
      if (result === 'failed') return { ok: false, error: 'Word could not complete the print request.' };
    }

    // An external viewer may load the file after its launch command returns.
    const result = await openDocument(filePath);
    if (result?.error) return { ok: false, error: result.error };
    keepForViewer = true;
    return { ok: true, mode: 'viewer' };
  } finally {
    if (folder && !keepForViewer) await fs.promises.rm(folder, { recursive: true, force: true }).catch(() => {});
  }
}

module.exports = { cleanupPrintCopies, printDocument };
