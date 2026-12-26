'use strict';

const crypto = require('crypto');

const REFERENCE_KEYS = new Set([
  'id', 'itemId', 'childItemId', 'parentItemId', 'createdBy', 'updatedBy', 'migratedBy',
  'archivedBy', 'by', 'ownerId', 'userId', 'migrationAppliedBy', 'migrationVerifiedBy'
]);
const KB_COLLECTIONS = ['kbItems', 'kbUsages', 'kbIssues', 'kbAudit', 'kbCounters', 'kbLegacyMap', 'kbImportState', 'kbAccess'];
const MAX_PREVIEW_TEXT_ROWS = 200;

function replaceLegacyText(value) { return String(value).replace(/ЛЭУТ/gi, 'ЦТНД'); }
function legacyTarget(designation) {
  const value = String(designation || '');
  return /^ЛЭУТ\./i.test(value) ? 'ЦТНД.' + value.slice(value.indexOf('.') + 1) : null;
}
function canonical(value) {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === 'object') return Object.fromEntries(Object.keys(value).sort().map(key => [key, canonical(value[key])]));
  return value;
}
function kbSnapshot(db) {
  const result = {};
  for (const key of KB_COLLECTIONS) {
    const value = db[key];
    result[key] = Array.isArray(value)
      ? value.slice().sort((a, b) => String(a && a.id || '').localeCompare(String(b && b.id || '')))
      : (value || {});
  }
  return result;
}
function previewKbMigration(db) {
  const allItems = db.kbItems || [];
  const active = allItems.filter(item => item.status !== 'archived');
  const allByDesignation = new Map(allItems.map(item => [item.designation, item]));
  const candidates = allItems.map(item => {
    const target = legacyTarget(item.designation);
    if (!target) return null;
    const collision = allByDesignation.get(target);
    return {
      itemId: item.id, oldIdentifier: item.designation, newIdentifier: target,
      status: collision && collision.id !== item.id ? 'conflict' : 'ready',
      conflictingItemId: collision && collision.id !== item.id ? collision.id : null,
      sourceRow: item.sourceRow || null, archived: item.status === 'archived'
    };
  }).filter(Boolean);
  const targetOwners = new Map();
  for (const row of candidates) {
    const owners = targetOwners.get(row.newIdentifier) || [];
    owners.push(row); targetOwners.set(row.newIdentifier, owners);
  }
  for (const rows of targetOwners.values()) if (rows.length > 1) for (const row of rows) row.status = 'conflict';

  const textReferencesAll = [];
  const collect = (value, collection, record, path, inSourceRecord = false) => {
    if (typeof value === 'string') {
      const matches = value.match(/ЛЭУТ/gi);
      if (matches && matches.length) textReferencesAll.push({
        collection, recordId: record && record.id || '', designation: record && record.designation || '',
        field: path, value, occurrences: matches.length
      });
      return;
    }
    if (Array.isArray(value)) {
      value.forEach((entry, index) => collect(entry, collection, record, path + '[' + index + ']', inSourceRecord));
      return;
    }
    if (!value || typeof value !== 'object') return;
    for (const [key, entry] of Object.entries(value)) {
      if (!inSourceRecord && REFERENCE_KEYS.has(key)) continue;
      collect(entry, collection, record, path ? path + '.' + key : key, inSourceRecord || key === 'sourceRecord');
    }
  };
  for (const key of KB_COLLECTIONS) {
    const data = db[key];
    if (Array.isArray(data)) data.forEach((record, index) => collect(record, key, record, '[' + index + ']'));
    else if (data && typeof data === 'object') collect(data, key, null, '');
  }

  const parentReferences = [];
  const byOld = new Map(candidates.map(row => [row.oldIdentifier, row.newIdentifier]));
  for (const item of allItems) {
    const sourceParent = String(item.sourceParent || '');
    for (const value of sourceParent.split(',').map(part => part.trim()).filter(part => /ЛЭУТ/i.test(part))) {
      parentReferences.push({ itemId: item.id, designation: item.designation || '', field: 'sourceParent', value, newValue: replaceLegacyText(value), mapped: byOld.has(value) });
    }
  }
  const activeLegacyCount = active.filter(item => /^ЛЭУТ\./i.test(String(item.designation || ''))).length;
  const archivedLegacyCount = allItems.filter(item => item.status === 'archived' && /^ЛЭУТ\./i.test(String(item.designation || ''))).length;
  const textOccurrenceCount = textReferencesAll.reduce((sum, row) => sum + row.occurrences, 0);
  const sourceHash = crypto.createHash('sha256').update(JSON.stringify(canonical(kbSnapshot(db)))).digest('hex');
  const collisions = candidates.filter(row => row.status === 'conflict');
  const hasWork = candidates.length > 0 || textReferencesAll.length > 0;
  const previewTextReferences = textReferencesAll.slice(0, MAX_PREVIEW_TEXT_ROWS);
  return {
    sourceHash, candidates, collisions, parentReferences,
    textReferences: previewTextReferences, residualTextReferences: previewTextReferences,
    textReferencesTruncated: Math.max(0, textReferencesAll.length - previewTextReferences.length),
    activeLegacyCount, archivedLegacyCount, relationCount: (db.kbUsages || []).length,
    textReferenceCount: textReferencesAll.length, textOccurrenceCount,
    canApply: hasWork && collisions.length === 0
  };
}
function rewriteText(value, inSourceRecord = false) {
  if (typeof value === 'string') return replaceLegacyText(value);
  if (Array.isArray(value)) return value.map(entry => rewriteText(entry, inSourceRecord));
  if (!value || typeof value !== 'object') return value;
  const result = {};
  for (const [key, entry] of Object.entries(value)) {
    if (!inSourceRecord && REFERENCE_KEYS.has(key)) result[key] = entry;
    else result[key] = rewriteText(entry, inSourceRecord || key === 'sourceRecord');
  }
  return result;
}
function applyKbMigration(db, preview, userId, now = Date.now()) {
  if (!preview || !preview.canApply || !Array.isArray(preview.candidates)) throw new Error('Миграция заблокирована: проверьте конфликты обозначений и текстовых ссылок');
  const changes = [];
  for (const row of preview.candidates) {
    const item = (db.kbItems || []).find(value => value.id === row.itemId);
    if (!item || item.designation !== row.oldIdentifier) throw new Error('Состав реестра изменился. Запустите предварительную проверку ещё раз.');
    if (item.status !== 'archived') changes.push({ itemId: item.id, oldIdentifier: row.oldIdentifier, newIdentifier: row.newIdentifier });
  }

  for (const row of preview.candidates) {
    const item = (db.kbItems || []).find(value => value.id === row.itemId);
    if (item && !item.originalDesignation) item.originalDesignation = item.designation;
  }
  // Explicitly approved by the owner: normalize every KB text value, including
  // sourceRecord, originalDesignation, notes, issue descriptions and old audit text.
  // Identity and account/reference IDs are retained so graph edges and RBAC survive.
  for (const key of KB_COLLECTIONS) if (db[key] != null) db[key] = rewriteText(db[key]);
  for (const item of db.kbItems || []) { item.updatedAt = now; item.updatedBy = userId; }
  for (const mapping of db.kbLegacyMap || []) {
    mapping.migrationStatus = 'migrated';
    mapping.migratedAt = now;
    mapping.migratedBy = userId;
  }
  db.kbImportState = Object.assign({}, db.kbImportState || {}, {
    migrationStatus: 'applied-needs-verification', migrationAppliedAt: now,
    migrationAppliedBy: userId, migrationTextReferenceCount: Number(preview.textOccurrenceCount || 0),
    legacyCount: (db.kbItems || []).filter(item => item.status !== 'archived' && /^ЛЭУТ\./i.test(String(item.designation || ''))).length
  });
  return changes;
}

module.exports = { legacyTarget, previewKbMigration, applyKbMigration, replaceLegacyText, rewriteText };
