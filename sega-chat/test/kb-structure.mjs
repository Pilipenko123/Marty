import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { parseStructureData, buildStructureTree } = require('../public/kb-structure.js');
const seed = require('../lib/kb-uzntech-seed.json');

const rows = parseStructureData('\uFEFFvar structureData = [{"id":"ЛЭУТ.123456.001","parent":"","name":"Изделие"},{"id":"A","parent":"ЛЭУТ.123456.001","name":"Узел"},{"id":"B","parent":"ЛЭУТ.123456.001, A","name":"Деталь"},{"id":"C","parent":"нет-в-данных","name":"Внешняя ссылка"}];');
assert.equal(rows.length, 4);
assert.deepEqual(rows[2].parents, ['ЛЭУТ.123456.001', 'A']);
const tree = buildStructureTree(rows);
assert.equal(tree.stats.records, 4);
assert.equal(tree.stats.roots, 2);
assert.equal(tree.stats.multiParent, 1);
assert.equal(tree.mainRoots.length, 1);
assert.equal(tree.otherRoots.length, 1);
assert.equal(tree.missingParents.length, 1);
assert.equal(tree.map.get('ЛЭУТ.123456.001').children.some(x => x.id === 'B'), true);
assert.throws(() => parseStructureData('var structureData = [{bad javascript}];'), /разобрать/);
assert.throws(() => parseStructureData('var structureData = []; globalThis.pwned=true;'), /формат/);
assert.throws(() => parseStructureData('[{"id":"x"},{"id":"x"}]'), /Повторяется id/);

assert.equal(seed.length, 141, 'embedded seed dataset remains complete');
assert.equal(new Set(seed.map(row => row.id)).size, seed.length, 'embedded seed IDs are unique');
assert.equal(buildStructureTree(parseStructureData(JSON.stringify(seed))).stats.multiParent, 21);
console.log('kb-structure: safe parser, graph diagnostics, and 141-row seed passed');
