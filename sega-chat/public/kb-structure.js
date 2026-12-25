/* KB-UZNTECH: безопасный парсер и построитель графа структуры КД. */
(function (root) {
  'use strict';
  function parseStructureData(text) {
    const source = String(text == null ? '' : text).replace(/^\uFEFF/, '').trim();
    if (!source) throw new Error('Файл пустой');
    let jsonText = source;
    if (source[0] !== '[') {
      const match = /^(?:var|let|const)\s+structureData\s*=\s*([\s\S]*?)\s*;?\s*$/.exec(source);
      if (!match) throw new Error('Ожидается JSON-массив или строка вида var structureData = […]');
      jsonText = match[1].trim();
      if (jsonText.endsWith(';')) jsonText = jsonText.slice(0, -1).trim();
    }
    let rows;
    try { rows = JSON.parse(jsonText); }
    catch (_) { throw new Error('Не удалось разобрать список: проверьте формат data.js/JSON'); }
    return normalizeStructureRows(rows);
  }
  function normalizeStructureRows(rows) {
    if (!Array.isArray(rows)) throw new Error('В файле должен быть массив записей');
    if (rows.length > 100000) throw new Error('В файле слишком много записей (максимум 100 000)');
    const seen = new Set();
    return rows.map((row, index) => {
      if (!row || typeof row !== 'object' || Array.isArray(row)) throw new Error('Запись ' + (index + 1) + ' имеет неверный формат');
      const sourceId = String(row.designation == null ? (row.id == null ? '' : row.id) : row.designation).trim();
      const persistedId = row.designation != null && row.id != null ? String(row.id).trim() : '';
      let id = persistedId || sourceId;
      if (!id) id = '__kb_missing_id_' + (index + 1);
      else if (row.designation == null && seen.has(id)) id = id + '#duplicate-' + (index + 1);
      const name = String(row.name == null ? '' : row.name).trim();
      if (name.length > 1000) throw new Error('Название записи ' + (index + 1) + ' длиннее 1000 символов');
      const rawParent = row.parent == null ? '' : String(row.parent).trim();
      if (rawParent.length > 4000) throw new Error('Слишком длинный список родителей у записи ' + (index + 1));
      const rawParents = rawParent.split(',').map(x => x.trim()).filter(Boolean);
      const parentSet = new Set();
      const parents = [];
      const duplicateParents = [];
      for (const parent of rawParents) {
        if (parentSet.has(parent)) duplicateParents.push(parent);
        else { parentSet.add(parent); parents.push(parent); }
      }
      if (sourceId) seen.add(sourceId);
      const normalized = { id, designation: sourceId, name, parent: rawParent, parents, duplicateParents };
      for (const field of ['type', 'originalType', 'createdAt', 'filename', 'filenameFormula', 'driveUrl', 'notes', 'status', 'sourceRow', 'sourceParent']) {
        if (Object.prototype.hasOwnProperty.call(row, field)) {
          const value = row[field];
          normalized[field] = field === 'sourceRow' ? (Number(value) || null) : (value == null ? '' : String(value).slice(0, field === 'notes' ? 10000 : 4096));
        }
      }
      return normalized;
    });
  }
  function buildStructureTree(input) {
    const records = normalizeStructureRows(input);
    const nodes = new Map(records.map(item => [item.id, { ...item, children: [] }]));
    const byDesignation = new Map();
    const errors = [];
    const addError = (type, item, value, text) => errors.push({ type, itemId: item.id, designation: item.designation, value: value || '', text });
    for (const item of nodes.values()) {
      if (item.designation && !byDesignation.has(item.designation)) byDesignation.set(item.designation, item);
      if (!item.designation) addError('empty-designation', item, '', 'Пустое обозначение');
      if (!item.name) addError('empty-name', item, '', 'Пустое наименование');
      if (item.designation && /^ЛЭУТ(?:\.|$)/i.test(item.designation)) addError('legacy', item, item.designation, 'Старое обозначение ЛЭУТ: требуется явное соответствие ЦТНД; автозамена запрещена');
      if (item.designation && /^ЦТНД\.672661\./.test(item.designation) && !/^ЦТНД\.672661\.\d{3}$/.test(item.designation)) {
        addError('main-format-review', item, item.designation, 'Неподтверждённый суффикс основного изделия: проверить классификацию вручную');
      }
      if (item.duplicateParents.length) {
        for (const parent of item.duplicateParents) addError('duplicate-usage', item, parent, 'Повторяется связь с родительской сборкой');
      }
    }
    const designationCounts = new Map();
    for (const item of nodes.values()) if (item.designation) designationCounts.set(item.designation, (designationCounts.get(item.designation) || 0) + 1);
    for (const item of nodes.values()) if (item.designation && designationCounts.get(item.designation) > 1) {
      addError('duplicate-designation', item, item.designation, 'Обозначение используется несколькими карточками');
    }

    const roots = [], missingParents = [];
    let parentEdges = 0;
    const legacyIds = new Set([...nodes.values()].filter(x => /^ЛЭУТ(?:\.|$)/i.test(x.designation)).map(x => x.id));
    for (const item of nodes.values()) {
      const parentValue = item.parent.trim();
      if (item.status === 'temporary' || parentValue.toLocaleLowerCase('ru') === 'нет') {
        if (!errors.some(error => error.type === 'temporary-parent' && error.itemId === item.id)) {
          addError('temporary-parent', item, parentValue || 'нет', 'Не указана корректная родительская сборка / временная запись');
        }
        continue;
      }
      let hasValidParent = false;
      for (const parentId of item.parents) {
        if (parentId === item.designation || parentId === item.id) {
          addError('self-reference', item, parentId, 'Объект не может быть собственным родителем');
          continue;
        }
        const parent = byDesignation.get(parentId);
        if (!parent) {
          const missing = { itemId: item.id, parentId };
          missingParents.push(missing);
          addError('missing-parent', item, parentId, 'Не найдена родительская сборка');
          continue;
        }
        if (legacyIds.has(parent.id)) {
          addError('legacy-parent', item, parentId, 'Родительская запись ЛЭУТ ожидает миграции');
          continue;
        }
        if (parent.children.some(x => x.id === item.id)) continue;
        parent.children.push(item);
        hasValidParent = true;
        parentEdges++;
      }
      // Any malformed/unknown parent makes this a data error, not a valid root.
      if (!parentValue && item.designation && !legacyIds.has(item.id) && item.status !== 'needs-review') roots.push(item);
      else if (!hasValidParent && !item.parents.length && item.designation && !legacyIds.has(item.id) && item.status !== 'needs-review') roots.push(item);
    }

    const colors = new Map(), stack = [], cyclic = new Set();
    function visit(node) {
      const color = colors.get(node.id) || 0;
      if (color === 1) {
        const at = stack.findIndex(x => x.id === node.id);
        for (const x of stack.slice(Math.max(0, at))) cyclic.add(x.id);
        return;
      }
      if (color === 2) return;
      colors.set(node.id, 1); stack.push(node);
      for (const child of node.children) visit(child);
      stack.pop(); colors.set(node.id, 2);
    }
    for (const node of nodes.values()) visit(node);
    for (const id of cyclic) {
      const item = nodes.get(id);
      addError('cycle', item, '', 'Объект входит в циклическую зависимость');
    }

    const isMain = id => /^ЦТНД\.672661\.\d{3}$/.test(id);
    const mainRoots = roots.filter(x => isMain(x.designation));
    const otherRoots = roots.filter(x => !isMain(x.designation));
    const reachable = new Set();
    function mark(node, path) {
      if (path.has(node.id)) return;
      reachable.add(node.id);
      const next = new Set(path); next.add(node.id);
      for (const child of node.children) mark(child, next);
    }
    for (const node of roots) mark(node, new Set());
    const detached = [...nodes.values()].filter(node => !reachable.has(node.id));
    return {
      map: nodes, byDesignation, roots, mainRoots, otherRoots, detached, errors, missingParents,
      stats: {
        records: records.length, roots: roots.length, parentEdges,
        multiParent: records.filter(x => x.parents.length > 1).length,
        mainRoots: mainRoots.length, otherRoots: otherRoots.length,
        legacy: records.filter(x => /^ЛЭУТ(?:\.|$)/i.test(x.designation)).length,
        errors: errors.length
      }
    };
  }
  const api = { parseStructureData, normalizeStructureRows, buildStructureTree };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (root) root.KBStructure = api;
})(typeof window !== 'undefined' ? window : globalThis);
