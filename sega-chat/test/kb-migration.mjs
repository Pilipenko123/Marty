import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const workbook = require('../docs/kb-source/Generator_app.json');
const { emptyDb } = require('../lib/model.js');
const { previewWorkbookImport, buildImportBundle } = require('../lib/kb-import.js');
const { previewKbMigration, applyKbMigration } = require('../lib/kb-migration.js');

const importPreview = previewWorkbookImport(workbook);
const bundle = buildImportBundle(importPreview, 'admin', 10);
const db = emptyDb();
db.kbItems = bundle.items; db.kbUsages = bundle.usages; db.kbLegacyMap = bundle.mappings; db.kbImportState = bundle.importState;
const beforeUsageIds = db.kbUsages.map(edge => edge.id).sort();
const preview = previewKbMigration(db);
assert.equal(preview.candidates.length, 3);
assert.equal(preview.collisions.length, 0);
assert.ok(preview.textReferences.length > 0, 'all text mentions are included in the preview');
assert.ok(preview.residualTextReferences.some(row => row.field.includes('.notes')));
assert.ok(preview.residualTextReferences.some(row => row.field.includes('.sourceRecord.')));
assert.ok(preview.textOccurrenceCount >= preview.textReferenceCount, 'preview counts every old-prefix text occurrence');
assert.equal(db.kbItems.find(item => item.designation === 'ЛЭУТ.002.081').designation, 'ЛЭУТ.002.081', 'preview is non-mutating');
const changes = applyKbMigration(db, preview, 'admin', 20);
assert.equal(changes.length, 3);
assert.equal(db.kbItems.filter(item => item.status !== 'archived' && /^ЛЭУТ/i.test(item.designation)).length, 0);
assert.equal(db.kbItems.find(item => item.designation === 'ЦТНД.002.081').originalDesignation, 'ЦТНД.002.081');
assert.equal(db.kbItems.find(item => item.designation === 'ЦТНД.002.081').sourceParent, 'нет');
assert.equal(db.kbItems.find(item => item.designation === 'ЦТНД.002.082 ГЧ').sourceRecord['Номер'], 'ЦТНД.002.082 ГЧ', 'confirmed full replacement rewrites the saved original row too');
assert.ok(!JSON.stringify({ kbItems: db.kbItems, kbUsages: db.kbUsages, kbIssues: db.kbIssues, kbAudit: db.kbAudit, kbCounters: db.kbCounters, kbLegacyMap: db.kbLegacyMap, kbImportState: db.kbImportState }).match(/ЛЭУТ/i), 'no legacy string remains in KB text after full replacement');
assert.deepEqual(db.kbUsages.map(edge => edge.id).sort(), beforeUsageIds, 'stable reference IDs preserve normalized relations');
assert.equal(db.kbImportState.migrationStatus, 'applied-needs-verification');

const conflictDb = emptyDb();
conflictDb.kbItems = [
  { id: 'old', designation: 'ЛЭУТ.001.001', status: 'active', sourceParent: '', sourceRecord: {} },
  { id: 'taken', designation: 'ЦТНД.001.001', status: 'archived', sourceParent: '', sourceRecord: {} }
];
const conflict = previewKbMigration(conflictDb);
assert.equal(conflict.collisions.length, 1);
assert.equal(conflict.canApply, false, 'destination conflicts block migration');
assert.throws(() => applyKbMigration(conflictDb, conflict, 'admin', 30), /конфликт/);
console.log('kb-migration: dry-run, all-text replacement including source rows, collision block, and stable relations passed');
