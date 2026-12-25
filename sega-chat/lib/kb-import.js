'use strict';

const crypto = require('crypto');
const { buildStructureTree } = require('../public/kb-structure.js');

const MAX_ROWS = 100000;
const LEGACY_PREFIX = 'ЛЭУТ.';
const CURRENT_PREFIX = 'ЦТНД.';

function text(value) {
  if (value == null) return '';
  return String(value).trim();
}

function sheetByName(workbook, name) {
  return Array.isArray(workbook && workbook.sheets)
    ? workbook.sheets.find(sheet => sheet && sheet.name === name)
    : null;
}

function nextNumber(group, sequence, rollover) {
  let nextGroup = Number(group), nextSequence = Number(sequence);
  if (!Number.isInteger(nextGroup) || nextGroup < 0 || nextGroup > 999
      || !Number.isInteger(nextSequence) || nextSequence < 0 || nextSequence > 999) return null;
  if (nextSequence >= 999) {
    nextGroup += rollover.groupIncrement;
    nextSequence = 1;
  } else nextSequence += 1;
  if (nextGroup > 999) return null;
  return { group: nextGroup, sequence: nextSequence };
}

function previewWorkbookImport(workbook, currentRows = []) {
  if (!workbook || typeof workbook !== 'object' || Array.isArray(workbook)) {
    throw new Error('Ожидается JSON-книга с листами sheets');
  }
  const story = sheetByName(workbook, 'STORY');
  const generator = sheetByName(workbook, 'Генератор');
  if (!story || !Array.isArray(story.rows)) throw new Error('В JSON-книге не найден лист STORY с массивом rows');
  if (!generator || !Array.isArray(generator.rows)) throw new Error('В JSON-книге не найден лист Генератор с массивом rows');
  if (story.rows.length > MAX_ROWS) throw new Error('В листе STORY слишком много строк');

  const seen = new Map();
  const imported = story.rows.map((row, index) => {
    if (!row || typeof row !== 'object' || Array.isArray(row)) throw new Error('Строка STORY ' + (index + 1) + ' имеет неверный формат');
    const designation = text(row['Номер']);
    if (designation.length > 300) throw new Error('Обозначение в строке ' + (index + 1) + ' слишком длинное');
    const sourceRow = Number(row._excel_row) || index + 2;
    const originalName = row['Наименование (заполняется вручную)'];
    const originalType = row['Тип'] == null ? null : String(row['Тип']);
    const typeKey = text(originalType).toLocaleLowerCase('ru');
    const type = typeKey === 'деталь' ? 'detail' : (typeKey === 'сборочная единица' || typeKey === 'сб. единица') ? 'assembly' : 'unknown/legacy';
    const formula = row._formulas && row._formulas['Файл'] && row._formulas['Файл'].formula;
    const filenameValue = row['Файл'] == null ? '' : String(row['Файл']);
    const rawParent = row['Применяемость'] == null ? '' : String(row['Применяемость']);
    const parents = rawParent.split(',').map(value => value.trim()).filter(Boolean);
    const record = {
      id: designation || '__kb_import_row_' + sourceRow,
      designation,
      originalDesignation: designation,
      name: originalName == null ? '' : String(originalName),
      type,
      originalType,
      createdAt: row['Дата'] == null ? null : row['Дата'],
      filename: filenameValue,
      filenameFormula: formula ? String(formula) : null,
      driveUrl: '',
      parent: rawParent,
      parents,
      notes: row['Примечание'] == null ? '' : String(row['Примечание']),
      status: rawParent.trim().toLocaleLowerCase('ru') === 'нет' ? 'temporary' : 'active',
      sourceRow,
      sourceRecord: row
    };
    if (designation) {
      const prev = seen.get(designation) || [];
      prev.push(sourceRow);
      seen.set(designation, prev);
    }
    return record;
  });

  const current = Array.isArray(currentRows) ? currentRows : [];
  const occupied = new Set(current.map(row => text(row && (row.designation || row.id))).filter(Boolean));
  for (const row of imported) if (row.designation) occupied.add(row.designation);
  const duplicates = [...seen.entries()].filter(([, rows]) => rows.length > 1)
    .map(([designation, rows]) => ({ designation, sourceRows: rows }));

  const legacyRows = imported.filter(row => row.designation.startsWith(LEGACY_PREFIX));
  const mappings = legacyRows.map(row => {
    const target = CURRENT_PREFIX + row.designation.slice(LEGACY_PREFIX.length);
    const targetRows = imported.filter(other => other.designation === target && other.sourceRow !== row.sourceRow).map(other => other.sourceRow);
    const conflict = targetRows.length > 0 || (current.some(other => text(other && (other.designation || other.id)) === target));
    return { oldIdentifier: row.designation, newIdentifier: target, sourceRow: row.sourceRow, status: conflict ? 'conflict' : 'ready', conflictingSourceRows: targetRows };
  });
  const targets = new Map();
  for (const mapping of mappings) {
    const prev = targets.get(mapping.newIdentifier) || [];
    prev.push(mapping.oldIdentifier);
    targets.set(mapping.newIdentifier, prev);
  }
  for (const mapping of mappings) {
    if ((targets.get(mapping.newIdentifier) || []).length > 1) mapping.status = 'conflict';
  }

  const tree = buildStructureTree(imported.map(row => ({
    id: row.id, designation: row.designation, name: row.name, parent: row.parent
  })));
  const errorCounts = {};
  for (const error of tree.errors) errorCounts[error.type] = (errorCounts[error.type] || 0) + 1;

  const generatorRows = new Map(generator.rows.map(row => [text(row && row['Тип']), row]));
  const rollover = { groupIncrement: 2, configurable: true };
  const counters = ['Деталь', 'Сб. единица'].map((sourceType, index) => {
    const source = generatorRows.get(sourceType);
    if (!source) return { sourceType, error: 'Параметры счётчика не найдены' };
    const group = Number(source['Группа']), sequence = Number(source['Текущий номер']);
    const next = nextNumber(group, sequence, rollover);
    if (!next) return { sourceType, error: 'Некорректное значение группы или счётчика', group, sequence };
    const identifier = CURRENT_PREFIX + String(next.group).padStart(3, '0') + '.' + String(next.sequence).padStart(3, '0');
    return {
      objectType: index === 0 ? 'detail' : 'assembly', sourceType,
      prefix: CURRENT_PREFIX, sourcePrefix: text(source['Префикс']), group, sequence,
      groupIncrement: rollover.groupIncrement, configurable: true,
      nextIdentifier: identifier, nextIdentifierConflict: occupied.has(identifier)
    };
  });

  const legacyTextMentions = [];
  for (const row of imported) {
    for (const field of ['name', 'filename', 'notes', 'parent']) {
      if (row[field] && /ЛЭУТ/i.test(row[field])) legacyTextMentions.push({ designation: row.designation, sourceRow: row.sourceRow, field, value: row[field] });
    }
  }
  const formulas = imported.filter(row => row.filenameFormula).length;
  const sourceHash = crypto.createHash('sha256').update(JSON.stringify(workbook)).digest('hex');
  return {
    sourceHash,
    source: { file: text(workbook.source_file), format: text(workbook.format) },
    summary: {
      rows: imported.length,
      uniqueDesignations: seen.size,
      duplicateDesignations: duplicates.length,
      types: imported.reduce((result, row) => { result[row.type] = (result[row.type] || 0) + 1; return result; }, {}),
      missingNames: imported.filter(row => !row.name.trim()).length,
      missingDates: imported.filter(row => row.createdAt == null || row.createdAt === '').length,
      filenameValues: imported.filter(row => row.filename).length,
      filenameFormulas: formulas,
      notes: imported.filter(row => row.notes).length,
      temporaryRows: imported.filter(row => row.status === 'temporary').length,
      legacyDesignations: legacyRows.length,
      legacyTextMentions: legacyTextMentions.length,
      parentEdges: tree.stats.parentEdges,
      multiParentRows: imported.filter(row => row.parents.length > 1).length,
      structureErrors: tree.errors.length
    },
    duplicates,
    legacyMappings: mappings,
    legacyTextMentions,
    counters,
    rollover,
    structureErrors: tree.errors,
    // Kept in the preview response for the administrator to review; no database writes occur here.
    rows: imported
  };
}

function stableId(prefix, value) {
  return prefix + '-' + crypto.createHash('sha256').update(String(value)).digest('hex').slice(0, 32);
}

function buildImportBundle(preview, userId, now = Date.now()) {
  if (!preview || !Array.isArray(preview.rows)) throw new Error('Нет проверенных строк для импорта');
  if (preview.duplicates && preview.duplicates.length) throw new Error('Импорт остановлен: есть дублирующиеся обозначения');
  if ((preview.legacyMappings || []).some(row => row.status !== 'ready')) throw new Error('Импорт остановлен: найдены конфликты обозначений миграции');
  if ((preview.counters || []).some(row => row.error || row.nextIdentifierConflict)) throw new Error('Импорт остановлен: параметры генератора некорректны или следующий номер занят');

  const unresolvedParentIds = new Set((preview.structureErrors || [])
    .filter(error => error.type === 'missing-parent' || error.type === 'cycle')
    .map(error => error.designation));
  const items = preview.rows.map(row => ({
    id: stableId('kbitem', row.designation || row.sourceRow),
    designation: row.designation,
    type: row.type,
    originalType: row.originalType,
    name: row.name,
    createdAt: row.createdAt,
    filename: row.filename,
    filenameFormula: row.filenameFormula,
    driveUrl: '',
    sourceParent: row.parent,
    notes: row.notes,
    status: unresolvedParentIds.has(row.designation) && row.status !== 'temporary' ? 'needs-review' : row.status,
    sourceRow: row.sourceRow,
    sourceRecord: row.sourceRecord,
    importHash: preview.sourceHash,
    importedAt: now,
    createdBy: userId,
    updatedAt: now,
    updatedBy: userId
  }));
  const itemByDesignation = new Map(items.map(item => [item.designation, item]));
  const cycleDesignations = new Set((preview.structureErrors || []).filter(error => error.type === 'cycle').map(error => error.designation));
  const usages = [], issues = (preview.structureErrors || []).map(error => {
    const item = itemByDesignation.get(error.designation);
    return {
      id: stableId('kbissue', [error.type, item && item.id || error.itemId, error.value].join('\u0000')),
      itemId: item && item.id || null, designation: error.designation || '',
      type: error.type, value: error.value || '', description: error.text,
      status: 'new', detectedAt: now, sourceRow: item && item.sourceRow || null, importHash: preview.sourceHash
    };
  });
  const audit = [];
  const addAudit = (action, item, oldValue, details) => audit.push({
    id: stableId('kbaudit', [preview.sourceHash, action, item && item.id || '', oldValue || ''].join('\u0000')),
    at: now, by: userId, action, itemId: item && item.id || null,
    designation: item && item.designation || '', oldValue: oldValue || '', details: details || {}, importHash: preview.sourceHash
  });

  for (const row of preview.rows) {
    const child = itemByDesignation.get(row.designation);
    const seenParents = new Set();
    const rawParents = row.parent.split(',').map(value => value.trim()).filter(Boolean);
    for (const parentDesignation of rawParents) {
      if (parentDesignation.toLocaleLowerCase('ru') === 'нет') continue;
      if (seenParents.has(parentDesignation)) {
        addAudit('import-deduplicated-usage', child, parentDesignation, { sourceRow: row.sourceRow, reason: 'exact duplicate parent edge' });
        continue;
      }
      seenParents.add(parentDesignation);
      if (parentDesignation === row.designation) {
        addAudit('import-rejected-self-usage', child, parentDesignation, { sourceRow: row.sourceRow });
        continue;
      }
      const parent = itemByDesignation.get(parentDesignation);
      if (!parent) continue; // sourceParent remains intact; the issue is persisted for correction
      if (parent.type === 'detail') {
        child.status = 'needs-review';
        issues.push({
          id: stableId('kbissue', ['parent-not-assembly', child.id, parent.id].join('\u0000')),
          itemId: child.id, designation: child.designation, type: 'parent-not-assembly', value: parentDesignation,
          description: 'Родитель имеет тип «Деталь», а не сборочную единицу', status: 'new', detectedAt: now, sourceRow: row.sourceRow, importHash: preview.sourceHash
        });
        continue;
      }
      if (cycleDesignations.has(row.designation) || cycleDesignations.has(parentDesignation)) continue;
      const id = stableId('kbusage', child.id + '\u0000' + parent.id);
      usages.push({ id, childItemId: child.id, parentItemId: parent.id, createdAt: now, createdBy: userId, importHash: preview.sourceHash });
    }
  }

  const counters = {};
  for (const counter of preview.counters) {
    const key = counter.objectType;
    // These are the observed workbook counters with the approved CTND prefix;
    // rollover remains a configurable +2 setting, not a hard-coded VBA behavior.
    counters[key] = {
      prefix: 'ЦТНД.', group: counter.group, sequence: counter.sequence,
      groupIncrement: preview.rollover.groupIncrement, configurable: true,
      updatedAt: now, updatedBy: userId
    };
  }
  const mappings = (preview.legacyMappings || []).map(row => ({
    id: stableId('kbmap', row.oldIdentifier),
    oldIdentifier: row.oldIdentifier, newIdentifier: row.newIdentifier,
    migrationStatus: 'pending', notes: 'Правило владельца: заменить префикс ЛЭУТ. на ЦТНД., сохранив остаток обозначения.',
    createdAt: now, createdBy: userId, migratedAt: null, migratedBy: null, importHash: preview.sourceHash
  }));
  addAudit('workbook-import', null, '', {
    sourceHash: preview.sourceHash, sourceFile: preview.source && preview.source.file || '',
    rows: items.length, usages: usages.length, issues: issues.length,
    prefixMappingsPrepared: mappings.length
  });
  return {
    items, usages, issues, audit, mappings,
    counters,
    importState: {
      status: 'applied', sourceHash: preview.sourceHash,
      importedAt: now, importedBy: userId,
      sourceFile: preview.source && preview.source.file || '',
      rowCount: items.length, issueCount: issues.length,
      migrationStatus: mappings.length ? 'pending' : 'not-needed', legacyCount: mappings.length
    }
  };
}

module.exports = { previewWorkbookImport, buildImportBundle };
