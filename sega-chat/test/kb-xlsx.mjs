import assert from 'node:assert/strict';
import zlib from 'node:zlib';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { buildRegisterWorkbook } = require('../lib/kb-xlsx.js');

function entriesFromZip(buf) {
  const out = new Map();
  const eocd = buf.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  assert.ok(eocd >= 0, 'workbook archive has ZIP end record');
  const count = buf.readUInt16LE(eocd + 10), dir = buf.readUInt32LE(eocd + 16);
  let p = dir;
  for (let n = 0; n < count; n++) {
    assert.equal(buf.readUInt32LE(p), 0x02014b50, 'central directory entry is valid');
    const method = buf.readUInt16LE(p + 10), csize = buf.readUInt32LE(p + 20);
    const nameLen = buf.readUInt16LE(p + 28), extraLen = buf.readUInt16LE(p + 30), commentLen = buf.readUInt16LE(p + 32);
    const local = buf.readUInt32LE(p + 42), name = buf.subarray(p + 46, p + 46 + nameLen).toString('utf8');
    const localNameLen = buf.readUInt16LE(local + 26), localExtraLen = buf.readUInt16LE(local + 28);
    const start = local + 30 + localNameLen + localExtraLen;
    const compressed = buf.subarray(start, start + csize);
    out.set(name, (method === 8 ? zlib.inflateRawSync(compressed) : compressed).toString('utf8'));
    p += 46 + nameLen + extraLen + commentLen;
  }
  return out;
}

const item = {
  id: 'CTND.001.001', designation: 'ЦТНД.001.001', originalDesignation: 'ЛЭУТ.001.001',
  type: 'detail', name: '=HYPERLINK("https://example.invalid","x") & <узел>', status: 'active',
  createdAt: 1700000000000, updatedAt: 1700000001000, createdByName: 'Конструктор', sourceParent: 'ЦТНД.002.001',
  filename: 'чертёж.pdf', filenameFormula: '=VLOOKUP(A1)', driveUrl: 'https://drive.google.com/file/d/abc123',
  notes: 'строка с пробелом ', sourceRow: 17, sourceRecord: { 'Номер': 'ЦТНД.001.001' }
};
const bytes = await buildRegisterWorkbook([item], [{ id: 'edge-1', childItemId: item.id, parentItemId: 'root', parentDesignation: 'Родитель' }]);
assert.equal(bytes.subarray(0, 2).toString('ascii'), 'PK', 'output is an XLSX ZIP container');
const entries = entriesFromZip(bytes);
assert.ok(entries.has('[Content_Types].xml'));
assert.ok(entries.has('xl/workbook.xml'));
const sheet = entries.get('xl/worksheets/sheet1.xml');
assert.match(entries.get('xl/workbook.xml'), /sheet name="Реестр КБ"/);
assert.match(sheet, /pane ySplit="1" topLeftCell="A2"/);
assert.match(sheet, /autoFilter ref="A1:P2"/);
assert.match(sheet, /<c r="A2" t="inlineStr"><is><t xml:space="preserve">ЦТНД\.001\.001/);
assert.match(sheet, /&lt;узел&gt;/, 'XML-special characters are escaped');
assert.match(sheet, /=HYPERLINK/, 'formula-like user input is preserved as text');
assert.doesNotMatch(sheet, /<f>/, 'user data is never emitted as an executable Excel formula');
assert.match(sheet, /Исходная запись JSON/);
await assert.rejects(() => buildRegisterWorkbook([]), /сохранённый реестр/);
await assert.rejects(() => buildRegisterWorkbook(Array(1048576).fill(item)), /1 048 575/);
console.log('kb-xlsx: valid OpenXML ZIP, Cyrillic content, registry/source columns, and formula-safe inline strings passed');
