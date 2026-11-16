const fs = require('fs');
const path = require('path');

const roles = { admin: 'Administrateur', senior: 'Traducteur senior', translator: 'Traducteur', reception: 'Réception' };
const statuses = {
  received: 'Reçue', advance_paid: 'Avance payée', assigned: 'Attribuée', in_progress: 'En cours',
  paused: 'En pause', in_review: 'En relecture', validating: 'En validation', validated: 'Validée',
  completed: 'Terminée', returned: 'Retournée', cancelled: 'Annulée',
};
const languages = { French: 'Français', Arabic: 'Arabe', English: 'Anglais', Italian: 'Italien' };
const numberFormat = new Intl.NumberFormat('fr-FR', { useGrouping: true, maximumFractionDigits: 2 });
const dateFormat = new Intl.DateTimeFormat('fr-FR', { dateStyle: 'short', timeZone: 'UTC' });
const formatMoney = (value) => `${numberFormat.format(Number(value) || 0).replace(/[\u202f\u00a0]/g, ' ')} DA`;
const simpleDate = (value) => {
  if (!value) return '—';
  const date = new Date(String(value).slice(0, 10) + 'T00:00:00Z');
  return Number.isNaN(date.getTime()) ? String(value) : dateFormat.format(date);
};
const periodTitle = ({ from, to }) => {
  if (from && to) return `Du ${simpleDate(from)} au ${simpleDate(to)}`;
  if (from) return `À partir du ${simpleDate(from)}`;
  if (to) return `Jusqu’au ${simpleDate(to)}`;
  return 'Toutes les dates';
};
const languagePairs = (task) => {
  if (task.translation_pairs?.length) {
    return task.translation_pairs.map(({ source_language, target_language }) => (
      `${languages[source_language] || source_language} > ${languages[target_language] || target_language}`
    )).join(' / ');
  }
  return String(task.language_pairs_summary || '—').replace(/→/g, '>');
};

function findFontPair() {
  const windowsFonts = path.join(process.env.WINDIR || 'C:\\Windows', 'Fonts');
  return [
    [path.join(windowsFonts, 'arial.ttf'), path.join(windowsFonts, 'arialbd.ttf')],
    ['/System/Library/Fonts/Supplemental/Arial.ttf', '/System/Library/Fonts/Supplemental/Arial Bold.ttf'],
    ['/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf', '/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf'],
  ].find(pair => pair.every(fileName => fs.existsSync(fileName)));
}

function startPdf(res, fileName, title, subTitle) {
  const PDFDocument = require('pdfkit');
  const doc = new PDFDocument({ margin: 40, size: 'A4', layout: 'landscape', info: { Title: title, Author: 'Tradexa' } });
  const pair = findFontPair();
  const fonts = { normal: pair?.[0] || 'Helvetica', bold: pair?.[1] || 'Helvetica-Bold' };
  res.set({ 'Content-Type': 'application/pdf', 'Content-Disposition': `attachment; filename="${fileName}"`, 'Cache-Control': 'private, no-store' });
  doc.on('error', (error) => { if (!res.destroyed) res.destroy(error); });
  doc.pipe(res);
  doc.font(fonts.bold).fontSize(18).text(title);
  doc.font(fonts.normal).fontSize(11).text(subTitle);
  doc.moveDown();
  return { doc, fonts };
}

function printSummary({ doc, fonts }, lines) {
  doc.font(fonts.normal).fontSize(10);
  lines.forEach(line => doc.text(line));
  doc.moveDown();
}

function printTable({ doc, fonts }, columns, rows) {
  if (!rows.length) {
    doc.font(fonts.normal).fontSize(10).text('Aucun résultat pour ce rapport.');
    return;
  }
  const x = doc.page.margins.left;
  const pageWidth = doc.page.width - x - doc.page.margins.right;
  const pageHeight = doc.page.height - doc.page.margins.top - doc.page.margins.bottom;
  const widthSum = columns.reduce((sum, [, weight]) => sum + weight, 0);
  const widths = columns.map(([, weight]) => weight * pageWidth / widthSum);
  const height = (cells) => Math.max(...cells.map((cell, i) => (
    doc.heightOfString(cell, { width: widths[i] - 12 }) + 12
  )));
  const render = (cells, rowHeight, isHeader) => {
    const y = doc.y;
    if (isHeader) {
      doc.save().rect(x, y, pageWidth, rowHeight).fill('#ecf2f9').restore();
    }
    let left = x;
    cells.forEach((cell, i) => {
      doc.fillColor('#172940').text(cell, left + 6, y + 6, { width: widths[i] - 12, height: rowHeight - 11, ellipsis: true });
      left += widths[i];
    });
    doc.save().strokeColor('#dce3ed').moveTo(x, y + rowHeight).lineTo(x + pageWidth, y + rowHeight).stroke().restore();
    doc.x = x;
    doc.y = y + rowHeight;
  };
  const heading = () => {
    const cells = columns.map(([title]) => title);
    doc.font(fonts.bold).fontSize(9);
    const size = height(cells);
    if (doc.y + size > doc.page.height - doc.page.margins.bottom) doc.addPage();
    render(cells, size, true);
    return size;
  };
  const headerHeight = heading();
  const maxRowHeight = pageHeight - headerHeight - 16;
  rows.forEach((row) => {
    let pending = row.map(value => value === null || value === undefined || value === '' ? '—' : String(value));
    doc.font(fonts.normal).fontSize(8.5);
    do {
      const remainder = [];
      const cells = height(pending) <= maxRowHeight ? pending : pending.map((cell, index) => {
        const fits = (value) => doc.heightOfString(value, { width: widths[index] - 12 }) + 12 <= maxRowHeight;
        if (fits(cell)) return cell;
        // Long document lists continue on another page rather than being cut off.
        const characters = Array.from(cell);
        let low = 1;
        let high = characters.length;
        while (low + 1 < high) {
          const middle = Math.floor((low + high) / 2);
          if (fits(characters.slice(0, middle).join(''))) low = middle;
          else high = middle;
        }
        const head = characters.slice(0, low).join('');
        const space = head.lastIndexOf(' ');
        let next = space > head.length * 0.8 ? space : head.length;
        if (!next) next = head.length;
        remainder[index] = cell.slice(next).trimStart();
        return cell.slice(0, next);
      });
      const rowHeight = height(cells);
      if (doc.y + rowHeight > doc.page.height - doc.page.margins.bottom) {
        doc.addPage();
        heading();
        doc.font(fonts.normal).fontSize(8.5);
      }
      render(cells, rowHeight, false);
      pending = pending.map((_cell, index) => remainder[index] || '');
    } while (pending.some(Boolean));
  });
}

module.exports = { roles, statuses, formatMoney, simpleDate, periodTitle, languagePairs, startPdf, printSummary, printTable };
