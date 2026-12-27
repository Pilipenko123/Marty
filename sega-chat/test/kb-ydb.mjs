import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { startMock } from './mock-ydb.mjs';
const require = createRequire(import.meta.url);
const { createYdbStore } = require('../lib/store-ydb.js');

const mock = await startMock();
const options = { endpoint: mock.endpoint, accessKeyId: mock.accessKeyId, secretAccessKey: mock.secretAccessKey, table: 'kb_store_test', presenceEvery: 0 };
try {
  const first = createYdbStore(options);
  await first.open();
  assert.equal(await first.reserveKbImport('hash-a', 5000), true, 'first YDB import instance obtains the lock');
  const competing = createYdbStore(options);
  await competing.open();
  assert.equal(await competing.reserveKbImport('hash-b', 5000), false, 'different import cannot race against the active lock');
  assert.equal(await competing.reserveKbRestore('restore-hash', 5000), false, 'full restore uses the same distributed KB write lock as workbook import');
  assert.equal(await first.releaseKbWriteLock('hash-a'), true, 'completed KB operations release the distributed writer lock');
  assert.equal(await competing.reserveKbRestore('restore-hash', 5000), true, 'a later full restore can reserve the lock after release');
  assert.equal(await first.reserveKbImport('hash-c', 5000), false, 'workbook import cannot race against a reserved full restore');
  assert.equal(await competing.releaseKbWriteLock('restore:restore-hash'), true);
  const allocations = await Promise.all(Array.from({ length: 20 }, (_, i) => (i % 2 ? first : competing).reserveKbNumber('detail', { group: 1, sequence: 40 }, 2)));
  assert.equal(new Set(allocations.map(row => row.designation)).size, 20, 'concurrent YDB generator calls never reserve the same designation');
  assert.deepEqual(allocations.map(row => Number(row.designation.slice(-3))).sort((a, b) => a - b), Array.from({ length: 20 }, (_, i) => i + 41));
  const rollover = await first.reserveKbNumber('assembly', { group: 2, sequence: 999 }, 2);
  assert.equal(rollover.designation, 'ЦТНД.004.001', 'configured group rollover preserves the imported +2 rule');
  assert.equal(await first.setKbNumberState('detail', { present: true, group: 1, sequence: 60, groupIncrement: 2 }, { group: 1, sequence: 70, groupIncrement: 2 }), true, 'administrator counter update succeeds against the expected revision');
  assert.equal(await first.setKbNumberState('detail', { present: true, group: 1, sequence: 60, groupIncrement: 2 }, { group: 1, sequence: 90, groupIncrement: 2 }), false, 'stale admin counter update loses the compare-and-swap');
  assert.deepEqual(await competing.getKbNumberState('detail'), { group: 1, sequence: 70, groupIncrement: 2 }, 'counter position persists and rollover remains fixed at +2 across YDB store instances');
  const reconfigured = await competing.reserveKbNumber('detail', { group: 1, sequence: 40 }, 2);
  assert.equal(reconfigured.designation, 'ЦТНД.001.071', 'atomic generator follows admin-configured state and rollover');
  const designationClaims = await Promise.all([
    first.claimKbDesignation('ЦТНД.672661.901'), competing.claimKbDesignation('ЦТНД.672661.901')
  ]);
  assert.equal(designationClaims.filter(Boolean).length, 1, 'independent YDB instances cannot both claim the same manual designation');
  assert.equal(await first.claimKbDesignation('ЦТНД.672661.901'), false, 'manual designation claim remains reserved after creation');
  assert.equal(await first.claimKbDesignation('ЦТНД.672661.902'), true, 'another valid manual designation can be claimed independently');
  assert.equal(await first.setKbAvailableNumber('ЦТНД.003.004', null, true), true, 'a number can be added to the reusable pool');
  assert.equal(await competing.getKbAvailableNumber('ЦТНД.003.004'), true, 'availability is visible across independent YDB instances');
  const freeClaims = await Promise.all([first.setKbAvailableNumber('ЦТНД.003.004', true, false), competing.setKbAvailableNumber('ЦТНД.003.004', true, false)]);
  assert.equal(freeClaims.filter(Boolean).length, 1, 'only one YDB instance can claim a released number');
  assert.equal(await first.getKbAvailableNumber('ЦТНД.003.004'), false, 'claimed numbers leave the reusable pool atomically');
  await assert.rejects(first.claimKbDesignation('ЦТНД.672661.1'), /формат/, 'YDB reservation rejects malformed manual designation values');
  const db = await first.load();
  db.kbItems.push({ id: 'kbitem-a', designation: 'ЦТНД.001.001', name: 'Деталь', sourceRecord: { 'Номер': 'ЦТНД.001.001' } });
  db.kbUsages.push({ id: 'kbusage-a', childItemId: 'kbitem-a', parentItemId: 'kbitem-b' });
  db.kbIssues.push({ id: 'kbissue-a', type: 'empty-name', status: 'new' });
  db.kbAudit.push({ id: 'kbaudit-a', action: 'import' });
  db.kbLegacyMap.push({ id: 'kbmap-a', oldIdentifier: 'ЛЭУТ.001.001', newIdentifier: 'ЦТНД.001.001', migrationStatus: 'pending' });
  db.kbCounters.detail = { prefix: 'ЦТНД.', group: 1, sequence: 4, groupIncrement: 2 };
  db.kbImportState = { status: 'applied', sourceHash: 'test-hash', importedAt: 10, importedBy: 'admin' };
  db.kbRevision = 7;
  await first.flush(db);

  const second = createYdbStore(options);
  await second.open();
  const loaded = await second.load();
  assert.deepEqual(loaded.kbItems, db.kbItems);
  assert.deepEqual(loaded.kbUsages, db.kbUsages);
  assert.deepEqual(loaded.kbIssues, db.kbIssues);
  assert.deepEqual(loaded.kbAudit, db.kbAudit);
  assert.deepEqual(loaded.kbLegacyMap, db.kbLegacyMap);
  assert.deepEqual(loaded.kbCounters, db.kbCounters);
  assert.deepEqual(loaded.kbImportState, db.kbImportState);
  assert.equal(loaded.kbRevision, 7, 'registry revision invalidation survives YDB cold start');
  console.log('kb-ydb: KB cards, usages, audit, issues, legacy map, settings, revision, and atomic number allocation passed');
} finally {
  await mock.close();
}
