import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { parseStructureData, buildStructureTree } = require('../public/kb-structure.js');
const seed = require('../lib/kb-uzntech-seed.json');

const rows = parseStructureData('\uFEFFvar structureData = [{"id":"ЦТНД.672661.001","parent":"","name":"Изделие"},{"id":"A","parent":"ЦТНД.672661.001","name":"Узел"},{"id":"B","parent":"ЦТНД.672661.001, A","name":"Деталь"},{"id":"C","parent":"","name":"Другой корень"}];');
assert.equal(rows.length, 4);
assert.deepEqual(rows[2].parents, ['ЦТНД.672661.001', 'A']);
const tree = buildStructureTree(rows);
assert.equal(tree.stats.records, 4);
assert.equal(tree.stats.roots, 2);
assert.equal(tree.stats.multiParent, 1);
assert.equal(tree.mainRoots.length, 1);
assert.equal(tree.otherRoots.length, 1);
assert.equal(tree.map.get('ЦТНД.672661.001').children.some(x => x.id === 'B'), true);
assert.throws(() => parseStructureData('var structureData = [{bad javascript}];'), /разобрать/);
assert.throws(() => parseStructureData('var structureData = []; globalThis.pwned=true;'), /формат/);

const graphRows = [
  { id: 'ЦТНД.672661.007', parent: '', name: 'Корень' },
  { id: 'ЦТНД.001.010', parent: 'ЦТНД.672661.007, ЦТНД.672661.007', name: 'Полоса' },
  { id: 'SELF', parent: 'SELF', name: 'Самоссылка' },
  { id: 'TEMP', parent: 'нет', name: 'Временная запись' },
  { id: 'UNKNOWN', parent: 'MISSING-PARENT', name: 'Неизвестная связь' },
  { id: 'EMPTY', parent: '', name: '' },
  { id: 'CYCLE-A', parent: 'CYCLE-B', name: 'Цикл А' },
  { id: 'CYCLE-B', parent: 'CYCLE-A', name: 'Цикл Б' },
  { id: 'ЛЭУТ.001', parent: '', name: 'Legacy' },
  { id: '', parent: '', name: 'Без обозначения' }
];
const checked = buildStructureTree(graphRows);
assert.equal(checked.mainRoots.length, 1);
assert.equal(checked.roots.some(x => x.id === 'TEMP'), false, 'parent="нет" is not a normal root');
assert.equal(checked.roots.some(x => x.id === 'SELF'), false, 'self-reference is not a normal root');
assert.ok(checked.errors.some(x => x.type === 'temporary-parent' && x.itemId === 'TEMP'));
assert.ok(checked.errors.some(x => x.type === 'missing-parent' && x.itemId === 'UNKNOWN'));
assert.ok(checked.errors.some(x => x.type === 'self-reference' && x.itemId === 'SELF'));
assert.equal(checked.errors.filter(x => x.type === 'cycle').length, 2);
assert.ok(checked.errors.some(x => x.type === 'duplicate-usage' && x.itemId === 'ЦТНД.001.010'));
assert.ok(checked.errors.some(x => x.type === 'legacy'));
assert.ok(checked.errors.some(x => x.type === 'empty-designation'));
const duplicates = buildStructureTree([{ id: 'DUP', parent: '', name: 'Первая' }, { id: 'DUP', parent: '', name: 'Вторая' }]);
assert.equal(duplicates.stats.records, 2);
assert.equal(duplicates.errors.filter(x => x.type === 'duplicate-designation').length, 2);

assert.equal(seed.length, 141, 'embedded seed dataset remains complete');
assert.equal(new Set(seed.map(row => row.id)).size, seed.length, 'embedded seed IDs are unique');
const seedTree = buildStructureTree(parseStructureData(JSON.stringify(seed)));
assert.ok(seedTree.mainRoots.some(x => x.designation === 'ЦТНД.672661.013'));
assert.equal(seedTree.stats.legacy, 3, 'unmapped legacy designations remain identified, not silently rewritten');
assert.ok(seedTree.errors.some(x => x.type === 'temporary-parent' && x.designation === 'ЛЭУТ.002.081'));
assert.ok(seedTree.errors.some(x => x.type === 'self-reference' && x.designation === 'ЦТНД.002.023'));
assert.ok(seedTree.errors.some(x => x.type === 'duplicate-usage' && x.designation === 'ЦТНД.001.010'));
assert.equal(seedTree.errors.filter(x => x.type === 'main-format-review').length, 2, 'unconfirmed main-product suffixes are flagged for review');
assert.equal(seedTree.errors.filter(x => x.type === 'empty-name').length, 3);
console.log('kb-structure: safe parser, Generator graph rules, anomalies, and seed preservation passed');
