/*
 * Tiny rotating file logger for the Translation Center backend.
 *
 * - Writes to <DATA_DIR>/logs/server.log
 * - Rotates when the file passes MAX_BYTES (default 5 MB)
 * - Keeps MAX_FILES rotated copies (server.log.1 ... server.log.N)
 * - Mirrors every line to the original console.* (so winsw still captures it)
 * - Best-effort: any I/O error falls back to console only and never throws.
 *
 * Activated automatically when the module is required.
 *
 * Format: ISO timestamp | LEVEL | message
 */

const fs = require('fs');
const path = require('path');
const { DATA_DIR } = require('./paths');

const MAX_BYTES = Number(process.env.TRANSLATION_CENTER_LOG_MAX_BYTES) || 5 * 1024 * 1024;
const MAX_FILES = Number(process.env.TRANSLATION_CENTER_LOG_MAX_FILES) || 5;
const LOG_DIR = path.join(DATA_DIR, 'logs');
const LOG_FILE = path.join(LOG_DIR, 'server.log');

let stream = null;
let writtenBytes = 0;
let rotating = false;

function ensureDir() {
  try {
    if (!fs.existsSync(LOG_DIR)) fs.mkdirSync(LOG_DIR, { recursive: true });
    return true;
  } catch {
    return false;
  }
}

function openStream() {
  try {
    if (!ensureDir()) return null;
    let size = 0;
    try { size = fs.statSync(LOG_FILE).size; } catch {}
    writtenBytes = size;
    return fs.createWriteStream(LOG_FILE, { flags: 'a' });
  } catch {
    return null;
  }
}

function rotate() {
  if (rotating) return;
  rotating = true;
  try {
    if (stream) { try { stream.end(); } catch {} stream = null; }
    // Shift server.log.(N-1) → server.log.N, ..., server.log → server.log.1
    for (let i = MAX_FILES; i >= 1; i--) {
      const src = i === 1 ? LOG_FILE : `${LOG_FILE}.${i - 1}`;
      const dst = `${LOG_FILE}.${i}`;
      try {
        if (fs.existsSync(src)) {
          if (i === MAX_FILES) {
            try { fs.unlinkSync(src); } catch {}
          } else {
            try { fs.renameSync(src, dst); } catch {}
          }
        }
      } catch {}
    }
    writtenBytes = 0;
    stream = openStream();
  } finally {
    rotating = false;
  }
}

function writeLine(line) {
  try {
    if (!stream) stream = openStream();
    if (!stream) return;
    const buf = Buffer.from(line + '\n', 'utf8');
    stream.write(buf);
    writtenBytes += buf.length;
    if (writtenBytes >= MAX_BYTES) rotate();
  } catch {
    // Swallow — never break the app over logging.
  }
}

function fmt(level, args) {
  const ts = new Date().toISOString();
  const msg = args
    .map((a) => {
      if (a instanceof Error) return a.stack || a.message;
      if (typeof a === 'object') {
        try { return JSON.stringify(a); } catch { return String(a); }
      }
      return String(a);
    })
    .join(' ');
  return `${ts} | ${level.padEnd(5)} | ${msg}`;
}

function install() {
  // Idempotent
  if (console.__tcLoggerInstalled) return;
  console.__tcLoggerInstalled = true;

  const orig = {
    log: console.log.bind(console),
    info: console.info ? console.info.bind(console) : console.log.bind(console),
    warn: console.warn ? console.warn.bind(console) : console.log.bind(console),
    error: console.error ? console.error.bind(console) : console.log.bind(console),
  };

  console.log = (...a) => { writeLine(fmt('INFO', a)); orig.log(...a); };
  console.info = (...a) => { writeLine(fmt('INFO', a)); orig.info(...a); };
  console.warn = (...a) => { writeLine(fmt('WARN', a)); orig.warn(...a); };
  console.error = (...a) => { writeLine(fmt('ERROR', a)); orig.error(...a); };

  // Also capture process-level fatals so they make it to disk.
  process.on('uncaughtException', (err) => {
    writeLine(fmt('FATAL', ['uncaughtException:', err]));
  });
  process.on('unhandledRejection', (reason) => {
    writeLine(fmt('FATAL', ['unhandledRejection:', reason]));
  });

  // Initial entry helps confirm rotation works after install.
  writeLine(fmt('INFO', [
    `[logger] started; file=${LOG_FILE} maxBytes=${MAX_BYTES} maxFiles=${MAX_FILES}`,
  ]));
}

install();

module.exports = {
  LOG_FILE,
  LOG_DIR,
  MAX_BYTES,
  MAX_FILES,
  rotateNow: rotate,
};
