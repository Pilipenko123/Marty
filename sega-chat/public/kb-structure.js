/* KB-UZNTECH: safe parser and graph builder for Generator/data.js exports. */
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
      const id = String(row.id == null ? '' : row.id).trim();
      if (!id || id.length > 160) throw new Error('У записи ' + (index + 1) + ' отсутствует корректный id');
      if (seen.has(id)) throw new Error('Повторяется id «' + id + '»');
      seen.add(id);
      const name = String(row.name == null ? '' : row.name).trim();
      if (name.length > 1000) throw new Error('Название «' + id + '» длиннее 1000 символов');
      const rawParent = row.parent == null ? '' : String(row.parent);
      if (rawParent.length > 4000) throw new Error('Слишком длинный список родителей у «' + id + '»');
      const parents = [...new Set(rawParent.split(',').map(x => x.trim()).filter(Boolean))];
      return { id, name, parent: parents.join(', '), parents };
    });
  }
  function buildStructureTree(records) {
    const map = new Map(records.map(item => [item.id, { ...item, children: [] }]));
    const roots = [], missingParents = [];
    let parentEdges = 0;
    for (const item of map.values()) {
      let hasKnownParent = false;
      for (const parentId of item.parents) {
        const parent = map.get(parentId);
        if (!parent) { missingParents.push({ itemId: item.id, parentId }); continue; }
        parent.children.push(item); hasKnownParent = true;
      }
      if (!hasKnownParent) roots.push(item);
      parentEdges += item.parents.filter(id => map.has(id)).length;
    }
    const reachable = new Set();
    function markReachable(node, path) {
      if (path.has(node.id)) return;
      reachable.add(node.id);
      const next = new Set(path); next.add(node.id);
      for (const child of node.children) markReachable(child, next);
    }
    for (const node of roots) markReachable(node, new Set());
    const detached = [...map.values()].filter(node => !reachable.has(node.id));
    const isMain = id => /^ЛЭУТ\.\d{6}\.\d{3}(?:\.\d+)?$/.test(id);
    return {
      map, roots, mainRoots: roots.filter(x => isMain(x.id)), otherRoots: roots.filter(x => !isMain(x.id)), detached, missingParents,
      stats: { records: records.length, roots: roots.length, parentEdges, multiParent: records.filter(x => x.parents.length > 1).length }
    };
  }
  const api = { parseStructureData, normalizeStructureRows, buildStructureTree };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (root) root.KBStructure = api;
})(typeof window !== 'undefined' ? window : globalThis);
