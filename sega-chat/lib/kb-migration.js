'use strict';

const crypto = require('crypto');

function legacyTarget(designation) {
  const value = String(designation || '');
  return /^ЛЭУТ\./i.test(value) ? 'ЦТНД.' + value.slice(value.indexOf('.') + 1) : null;
}

function previewKbMigration(db) {
  const allItems = db.kbItems || [];
  const active = allItems.filter(item => item.status !== 'archived');
  const activeIds = new Set(active.map(item => item.id));
  const allByDesignation = new Map(allItems.map(item => [item.designation, item]));
  const candidates = active.map(item => {
    const target = legacyTarget(item.designation);
    if (!target) return null;
    const collision = allByDesignation.get(target);
    return {
      itemId: item.id, oldIdentifier: item.designation, newIdentifier: target,
      status: collision && collision.id !== item.id ? 'conflict' : 'ready',
      conflictingItemId: collision && collision.id !== item.id ? collision.id : null,
      sourceRow: item.sourceRow || null
    };
  }).filter(Boolean);
  const targetOwners = new Map();
  for (const row of candidates) {
    const owners = targetOwners.get(row.newIdentifier) || [];
    owners.push(row); targetOwners.set(row.newIdentifier, owners);
  }
  for (const rows of targetOwners.values()) if (rows.length > 1) for (const row of rows) row.status = 'conflict';

  const byOld = new Map(candidates.map(row => [row.oldIdentifier, row.newIdentifier]));
  const textReferences = [], parentReferences = [], residualTextReferences = [];
  for (const item of active) {
    for (const field of ['name', 'sourceParent', 'notes', 'filename', 'filenameFormula', 'driveUrl']) {
      const value = String(item[field] || '');
      if (!/ЛЭУТ/i.test(value)) continue;
      const reference = { itemId: item.id, designation: item.designation, field, value };
      if (field !== 'sourceParent') {
        textReferences.push(reference);
        residualTextReferences.push(reference);
      } else for (const parentValue of value.split(',').map(part => part.trim()).filter(part => /^ЛЭУТ/i.test(part))) {
        if (byOld.has(parentValue)) parentReferences.push(Object.assign({}, reference, { value: parentValue, newValue: byOld.get(parentValue) }));
        else residualTextReferences.push(Object.assign({}, reference, { value: parentValue }));
      }
    }
  }
  const relations = (db.kbUsages || []).filter(edge => activeIds.has(edge.childItemId) || activeIds.has(edge.parentItemId)).map(edge => ({
    childItemId: edge.childItemId,
    child: (db.kbItems || []).find(item => item.id === edge.childItemId)?.designation || '',
    parentItemId: edge.parentItemId,
    parent: (db.kbItems || []).find(item => item.id === edge.parentItemId)?.designation || ''
  }));
  const currentState = active.map(item => ({
    id: item.id, designation: item.designation, status: item.status,
    sourceParent: item.sourceParent || '', name: item.name || '', notes: item.notes || '',
    filename: item.filename || '', filenameFormula: item.filenameFormula || '', driveUrl: item.driveUrl || ''
  })).sort((a, b) => a.id.localeCompare(b.id));
  const archivedDesignations = allItems.filter(item => item.status === 'archived').map(item => ({ id: item.id, designation: item.designation })).sort((a, b) => a.id.localeCompare(b.id));
  const sourceHash = crypto.createHash('sha256').update(JSON.stringify({ items: currentState, archivedDesignations, relations })).digest('hex');
  const activeLegacyCount = active.filter(item => /^ЛЭУТ\./i.test(String(item.designation || ''))).length;
  return {
    sourceHash, candidates, collisions: candidates.filter(row => row.status === 'conflict'),
    textReferences, parentReferences, residualTextReferences, activeLegacyCount, relationCount: relations.length,
    canApply: candidates.length > 0 && candidates.every(row => row.status === 'ready')
  };
}

function applyKbMigration(db, preview, userId, now = Date.now()) {
  if (!preview || !preview.canApply || !Array.isArray(preview.candidates)) throw new Error('Миграция заблокирована: проверьте конфликты обозначений');
  const changes = [];
  const byOld = new Map(preview.candidates.map(row => [row.oldIdentifier, row.newIdentifier]));
  const idToNew = new Map(preview.candidates.map(row => [row.itemId, row.newIdentifier]));
  for (const row of preview.candidates) {
    const item = (db.kbItems || []).find(value => value.id === row.itemId);
    if (!item || item.designation !== row.oldIdentifier || item.status === 'archived') throw new Error('Состав реестра изменился. Запустите предварительную проверку ещё раз.');
    item.originalDesignation = item.originalDesignation || item.designation;
    item.designation = row.newIdentifier;
    item.sourceParent = String(item.sourceParent || '').split(',').map(value => {
      const trimmed = value.trim();
      return byOld.get(trimmed) || trimmed;
    }).join(', ');
    item.updatedAt = now; item.updatedBy = userId;
    changes.push({ itemId: item.id, oldIdentifier: row.oldIdentifier, newIdentifier: row.newIdentifier });
  }
  for (const map of db.kbLegacyMap || []) {
    const candidate = preview.candidates.find(row => row.oldIdentifier === map.oldIdentifier);
    if (!candidate) continue;
    map.newIdentifier = candidate.newIdentifier; map.migrationStatus = 'migrated';
    map.migratedAt = now; map.migratedBy = userId;
  }
  for (const row of preview.candidates) {
    if ((db.kbLegacyMap || []).some(map => map.oldIdentifier === row.oldIdentifier)) continue;
    db.kbLegacyMap.push({
      id: 'kbmap-' + crypto.createHash('sha256').update(row.oldIdentifier).digest('hex').slice(0, 32),
      oldIdentifier: row.oldIdentifier, newIdentifier: row.newIdentifier,
      migrationStatus: 'migrated', notes: 'Prefix-only migration; immutable sourceRecord is retained.',
      createdAt: now, createdBy: userId, migratedAt: now, migratedBy: userId
    });
  }
  db.kbImportState = Object.assign({}, db.kbImportState || {}, {
    migrationStatus: 'applied-needs-verification', migrationAppliedAt: now,
    migrationAppliedBy: userId, legacyCount: (db.kbItems || []).filter(item => item.status !== 'archived' && /^ЛЭУТ\./i.test(String(item.designation || ''))).length,
    migrationTextReferenceCount: (preview.residualTextReferences || []).length
  });
  return changes;
}

module.exports = { legacyTarget, previewKbMigration, applyKbMigration };
