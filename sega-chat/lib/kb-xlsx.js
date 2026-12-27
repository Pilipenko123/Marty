'use strict';

const { PassThrough, Readable } = require('stream');
const zipLib = require('./zip');

const NS_MAIN = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
const NS_REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const NS_PKG = 'http://schemas.openxmlformats.org/package/2006/relationships';
const XML_CT = 'application/xml; charset=utf-8';

function xmlText(value) {
  return String(value == null ? '' : value)
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]/g, '')
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&apos;');
}

function columnName(index) {
  let n = index + 1, out = '';
  while (n) { const r = (n - 1) % 26; out = String.fromCharCode(65 + r) + out; n = Math.floor((n - 1) / 26); }
  return out;
}

function dateText(value) {
  if (value == null || value === '') return '';
  const numeric = Number(value);
  return Number.isFinite(numeric) && numeric > 0 ? new Date(numeric).toISOString() : String(value);
}

function makeWorksheet(items, usages) {
  const byId = new Map(items.map(item => [item.id, item]));
  const parents = new Map();
  for (const edge of usages) {
    const parent = byId.get(edge.parentItemId);
    if (!parent) continue;
    const list = parents.get(edge.childItemId) || [];
    list.push(parent.designation || parent.id);
    parents.set(edge.childItemId, list);
  }
  const columns = [
    'Обозначение', 'Исходное обозначение', 'Тип', 'Наименование', 'Статус', 'Создал',
    'Дата создания', 'Дата изменения', 'Родительские сборки (текущие)',
    'Применяемость исходная', 'Имя файла', 'Формула файла', 'Drive URL',
    'Примечание', 'Строка источника', 'Исходная запись JSON'
  ];
  const rows = [columns, ...items.slice().sort((a, b) => String(a.designation || '').localeCompare(String(b.designation || ''), 'ru')).map(item => [
    item.designation, item.originalDesignation, item.type, item.name, item.status, item.createdByName || '',
    dateText(item.createdAt), dateText(item.updatedAt), (parents.get(item.id) || []).sort().join(', '),
    item.sourceParent, item.filename, item.filenameFormula, item.driveUrl, item.notes,
    item.sourceRow, item.sourceRecord == null ? '' : JSON.stringify(item.sourceRecord)
  ])];
  const rowXml = rows.map((row, rowIndex) => {
    const rowNumber = rowIndex + 1;
    const cells = row.map((value, columnIndex) => {
      const address = columnName(columnIndex) + rowNumber;
      // Все пользовательские значения сериализуются как inline strings, никогда как формулы.
      return '<c r="' + address + '" t="inlineStr"><is><t xml:space="preserve">' + xmlText(value) + '</t></is></c>';
    }).join('');
    return '<row r="' + rowNumber + '">' + cells + '</row>';
  }).join('');
  const lastCell = columnName(columns.length - 1) + rows.length;
  return '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
    '<worksheet xmlns="' + NS_MAIN + '" xmlns:r="' + NS_REL + '"><sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews><sheetFormatPr defaultRowHeight="15"/><sheetData>' + rowXml + '</sheetData><autoFilter ref="A1:' + lastCell + '"/></worksheet>';
}

async function buildRegisterWorkbook(items, usages = []) {
  if (!Array.isArray(items) || !items.length) throw new Error('Для Excel-выгрузки нужен сохранённый реестр КБ');
  if (items.length > 1048575) throw new Error('В Excel помещается не более 1 048 575 карточек плюс строка заголовков');
  const sheet = makeWorksheet(items, Array.isArray(usages) ? usages : []);
  const files = [
    ['[Content_Types].xml', '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/></Types>'],
    ['_rels/.rels', '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="' + NS_PKG + '"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>'],
    ['xl/workbook.xml', '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><workbook xmlns="' + NS_MAIN + '" xmlns:r="' + NS_REL + '"><sheets><sheet name="Реестр КБ" sheetId="1" r:id="rId1"/></sheets></workbook>'],
    ['xl/_rels/workbook.xml.rels', '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="' + NS_PKG + '"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/></Relationships>'],
    ['xl/worksheets/sheet1.xml', sheet]
  ];
  const stream = new PassThrough(), chunks = [];
  const ended = new Promise((resolve, reject) => {
    stream.on('data', chunk => chunks.push(Buffer.from(chunk)));
    stream.on('end', resolve);
    stream.on('error', reject);
  });
  const writer = new zipLib.ZipWriter(stream);
  for (const [name, content] of files) {
    await writer.addFile(name, () => Readable.from([Buffer.from(content, 'utf8')]), { mime: XML_CT });
  }
  await writer.end();
  stream.end();
  await ended;
  return Buffer.concat(chunks);
}

module.exports = { buildRegisterWorkbook, makeWorksheet, xmlText };
