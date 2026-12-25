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
const beforeRows = new Map(db.kbItems.map(item => [item.id, JSON.stringify(item.sourceRecord)]));
const beforeUsageIds = db.kbUsages.map(edge => edge.id).sort();
const preview = previewKbMigration(db);
assert.equal(preview.candidates.length, 3);
assert.equal(preview.collisions.length, 0);
assert.ok(preview.textReferences.length > 0, 'text mentions are surfaced for explicit human review');
assert.ok(preview.residualTextReferences.some(row => row.field === 'notes'));
assert.equal(db.kbItems.find(item => item.designation === 'ЛЭУТ.002.081').designation, 'ЛЭУТ.002.081', 'preview is non-mutating');
const changes = applyKbMigration(db, preview, 'admin', 20);
assert.equal(changes.length, 3);
assert.equal(db.kbItems.filter(item => item.status !== 'archived' && /^ЛЭУТ/i.test(item.designation)).length, 0);
assert.equal(db.kbItems.find(item => item.originalDesignation === 'ЛЭУТ.002.081').designation, 'ЦТНД.002.081');
assert.equal(db.kbItems.find(item => item.designation === 'ЦТНД.002.081').sourceParent, 'нет');
for (const item of db.kbItems) assert.equal(JSON.stringify(item.sourceRecord), beforeRows.get(item.id), 'raw source record remains immutable');
assert.deepEqual(db.kbUsages.map(edge => edge.id).sort(), beforeUsageIds, 'stable item IDs mean normalized relations do not need destructive rewrites');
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
console.log('kb-migration: dry-run, prefix-only preservation, collision block, stable relations, and source retention passed');
