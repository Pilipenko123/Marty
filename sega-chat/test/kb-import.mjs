import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
const require = createRequire(import.meta.url);
const fixture = require('../docs/kb-source/Generator_app.json');
const { previewWorkbookImport, buildImportBundle } = require('../lib/kb-import.js');

const preview = previewWorkbookImport(fixture, require('../lib/kb-uzntech-seed.json'));
assert.equal(preview.summary.rows, 141);
assert.equal(preview.summary.uniqueDesignations, 141);
assert.equal(preview.summary.duplicateDesignations, 0);
assert.equal(preview.summary.filenameValues, 64);
assert.equal(preview.summary.filenameFormulas, 64);
assert.equal(preview.summary.temporaryRows, 1);
assert.equal(preview.summary.missingNames, 3);
assert.equal(preview.summary.legacyDesignations, 3);
assert.equal(preview.summary.legacyTextMentions, 2);
assert.equal(preview.rows.find(row => row.designation === 'ЛЭУТ.002.081').parent, 'нет', 'temporary parent marker is retained verbatim');
assert.equal(preview.rows.find(row => row.designation === 'ЛЭУТ.002.082 ГЧ').filenameFormula, null);
assert.equal(preview.rows.find(row => row.designation === 'ЦТНД.001.026').filenameFormula, '=CONCATENATE(A59,"_",D59)');
assert.equal(preview.rows.find(row => row.designation === 'ЦТНД.001.026').filename, 'ЦТНД.001.026_');
assert.equal(preview.rows.find(row => row.designation === 'ЛЭУТ.002.082 ГЧ').notes.includes('ЛЭУТ.000.000'), true);
assert.deepEqual(preview.legacyMappings.map(row => [row.oldIdentifier, row.newIdentifier, row.status]), [
  ['ЛЭУТ.002.081', 'ЦТНД.002.081', 'ready'],
  ['ЛЭУТ.002.082 ГЧ', 'ЦТНД.002.082 ГЧ', 'ready'],
  ['ЛЭУТ.002.083 ГЧ', 'ЦТНД.002.083 ГЧ', 'ready']
]);
assert.deepEqual(preview.counters.map(row => row.nextIdentifier), ['ЦТНД.001.041', 'ЦТНД.002.084']);
assert.ok(preview.counters.every(row => row.groupIncrement === 2 && row.configurable === false));

const collisionBook = JSON.parse(JSON.stringify(fixture));
collisionBook.sheets.find(sheet => sheet.name === 'STORY').rows.push({
  _excel_row: 144, 'Номер': 'ЦТНД.002.081', 'Тип': 'Сборочная единица', 'Наименование (заполняется вручную)': 'Конфликт'
});
const collisionPreview = previewWorkbookImport(collisionBook, []);
assert.equal(collisionPreview.legacyMappings[0].status, 'conflict', 'prefix substitution collision blocks a migration candidate');
assert.equal(collisionPreview.legacyMappings[0].conflictingSourceRows[0], 144);
assert.equal(collisionPreview.applied, undefined, 'preview helper never applies source changes');

const bundle = buildImportBundle(preview, 'kb-admin', 1234);
assert.equal(bundle.items.length, 141);
assert.equal(bundle.usages.length, 233, 'normalized usage graph omits the duplicated and self-referential edges');
assert.equal(bundle.issues.length, preview.structureErrors.length);
assert.equal(bundle.mappings.length, 3);
assert.equal(bundle.mappings[0].migrationStatus, 'pending', 'import does not silently apply designation migration');
assert.equal(bundle.importState.migrationStatus, 'pending');
assert.equal(bundle.counters.detail.prefix, 'ЦТНД.');
assert.equal(bundle.counters.detail.groupIncrement, 2);
assert.equal(bundle.items.find(row => row.designation === 'ЛЭУТ.002.081').sourceRecord['Применяемость'], 'нет');
assert.ok(bundle.audit.some(row => row.action === 'import-rejected-self-usage'));
assert.ok(bundle.audit.some(row => row.action === 'import-deduplicated-usage'));

const syntheticPreviewFixture = require('./fixtures/kb-preview-synthetic.json');
const syntheticPreview = previewWorkbookImport(syntheticPreviewFixture, []);
assert.equal(syntheticPreview.summary.rows, 4);
assert.equal(syntheticPreview.summary.duplicateDesignations, 0);
assert.deepEqual(syntheticPreview.legacyMappings.map(row => row.status), ['ready']);
assert.deepEqual(syntheticPreview.counters.map(row => row.nextIdentifier), ['ЦТНД.900.997', 'ЦТНД.901.997']);
assert.ok(syntheticPreview.structureErrors.some(row => row.type === 'missing-parent'), 'demo fixture includes a synthetic issue for the live preview');
assert.ok(syntheticPreview.rows.every(row => row.name.includes('DEMO ONLY')), 'live preview fixture contains no real KB item names');
const syntheticBundle = buildImportBundle(syntheticPreview, 'preview-only', 5678);
assert.equal(syntheticBundle.items.length, 4);
assert.equal(syntheticBundle.issues.length, 2);
assert.throws(() => previewWorkbookImport({ sheets: [] }), /STORY/);
console.log('kb-import: complete workbook dry-run, migration candidates, field retention, conflicts, and synthetic preview fixture passed');
