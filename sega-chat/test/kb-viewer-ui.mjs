import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { JSDOM } from 'jsdom';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const html = fs.readFileSync(path.join(ROOT, 'public/index.html'), 'utf8');
const styles = fs.readFileSync(path.join(ROOT, 'public/styles.css'), 'utf8');
assert.match(styles, /\.rail-bottom\{[^}]*display:grid;grid-template-columns:minmax\(0,1fr\) 42px/,
  'chat rail footer uses a grid so the KB action cannot crush the server-memory meter');
assert.match(styles, /\.rail-bottom \.memory\{[^}]*grid-column:1;grid-row:1/,
  'server-memory meter keeps its own full-width footer row');
assert.match(styles, /\.rail-bottom \.kb-rail-button\{[^}]*grid-column:1;grid-row:2/,
  'KB button occupies a separate row under the server-memory meter');
assert.match(styles, /\.rail-bottom \.gear\{[^}]*grid-column:2;grid-row:1 \/ span 2/,
  'settings gear sits beside the two footer actions');
const dom = new JSDOM(html, { url: 'http://localhost/', runScripts: 'outside-only', pretendToBeVisual: true });
const { window } = dom;
const requests = [];
const exportDownloads = [];
let role = 'admin';
let migrationStatus = 'not-started';
let uiMainItem = null;
let migrationApplied = false;
let migrationVerified = false;
const currentCounters = [
  { type: 'detail', configured: true, group: 1, sequence: 41, groupIncrement: 2, nextIdentifier: 'ЦТНД.001.042', controlPresent: false,
    metadata: { group: 1, sequence: 41, groupIncrement: 2 } },
  { type: 'assembly', configured: false }
];
window.SEGA_KB_GET_ROLE = () => role;
window.SEGA_KB_GET_UID = () => 'ui-test-admin';
window.SEGA_KB_GET_USAGE = () => ({ percent: 5, bytes: 5120, limit: 100000 });
window.confirm = () => true;
window.URL.createObjectURL = () => 'blob:kb-export-test';
window.URL.revokeObjectURL = () => {};
window.HTMLAnchorElement.prototype.click = function () { exportDownloads.push(this.download); };
window.SEGA_KB_API = async (route, options = {}) => {
  requests.push({ route, options });
  if (route.startsWith('/api/kb/export?format=')) {
    const format = route.endsWith('csv') ? 'csv' : 'json';
    return { blob: async () => new window.Blob(['test export']), headers: { get: name => name.toLowerCase() === 'content-disposition' ? `attachment; filename="kb-uzntech-ui.${format}"` : null } };
  }
  if (route === '/api/kb/seed') return { role, dataVersion: 'ui-test-v1', rows: [{ designation: 'ЦТНД.672661.001', name: 'Тестовое изделие', parent: '' }], issues: [] };
  if (route === '/api/kb/counters' && !options.method) return { counters: currentCounters };
  if (route === '/api/kb/counters' && options.method === 'POST') return { nextIdentifier: 'ЦТНД.001.052' };
  if (route === '/api/kb/migration/preview') return { migrationStatus, preview: {
    sourceHash: 'migration-hash', canApply: !migrationApplied, activeLegacyCount: migrationApplied ? 0 : 1,
    relationCount: 1, candidates: migrationApplied ? [] : [{ oldIdentifier: 'ЛЭУТ.001.001', newIdentifier: 'ЦТНД.001.001', status: 'ready', sourceRow: 2 }],
    collisions: [], parentReferences: [], textReferences: migrationApplied ? [] : [{ designation: 'ЛЭУТ.001.001', field: 'notes', value: 'legacy note' }],
    residualTextReferences: migrationApplied ? [{ designation: 'ЦТНД.001.001', field: 'notes', value: 'legacy note' }] : [{ designation: 'ЛЭУТ.001.001', field: 'notes', value: 'legacy note' }]
  } };
  if (route === '/api/kb/migration/apply' && options.method === 'POST') { migrationApplied = true; migrationStatus = 'applied-needs-verification'; return { changes: [{}], migrationStatus }; }
  if (route === '/api/kb/migration/verify' && options.method === 'POST') { migrationVerified = true; migrationStatus = 'verified-with-text-references'; return { migrationStatus }; }
  if (route === '/api/kb/issues/recheck/preview') return { applied: false, preview: {
    sourceHash: 'issues-hash', summary: { findings: 1, changes: 1, create: 0, resolve: 1, reopen: 0, refresh: 0 },
    findings: [], changes: [{ action: 'resolve', finding: { designation: 'ЦТНД.001.005', type: 'missing-parent', description: 'Не найдена родительская сборка' } }], truncated: false
  } };
  if (route === '/api/kb/issues/recheck/apply' && options.method === 'POST') return { applied: true, summary: { changes: 1 } };
  if (route === '/api/kb/issues' || route.startsWith('/api/kb/issues?')) return { issues: [{ id: 'issue-a', itemId: 'item-a', type: 'missing-parent', status: 'new', designation: 'ЦТНД.001.005', description: 'Не найдена родительская сборка' }] };
  if (route === '/api/kb/items' && options.method === 'POST') {
    const body = options.body;
    uiMainItem = { id: 'ui-main-item', designation: body.designation, name: body.name, type: body.type, status: 'active', driveUrl: body.driveUrl, notes: body.notes, parentItemIds: [], parents: [] };
    return { item: { id: uiMainItem.id, designation: uiMainItem.designation, name: uiMainItem.name, type: uiMainItem.type, status: uiMainItem.status, parentItemIds: [] } };
  }
  if (route === '/api/kb/items/ui-main-item') return { item: uiMainItem, parentItemIds: [] };
  if (route === '/api/kb/items?status=all') return { persisted: true, items: uiMainItem ? [uiMainItem] : [], role, issues: [] };
  if (route.startsWith('/api/kb/items')) return { persisted: true, items: [], role, issues: [] };
  throw new Error('Unexpected UI API request: ' + route + ' ' + (options.method || 'GET'));
};
window.eval(fs.readFileSync(path.join(ROOT, 'public/kb-structure.js'), 'utf8'));
window.eval(fs.readFileSync(path.join(ROOT, 'public/kb-viewer.js'), 'utf8'));
await new Promise(resolve => window.document.addEventListener('DOMContentLoaded', resolve, { once: true }));
const pause = () => new Promise(resolve => setTimeout(resolve, 0));
try {
  window.document.getElementById('btn-kb-open').click();
  await pause(); await pause();
  assert.equal(window.document.getElementById('kb-workspace').classList.contains('hidden'), false, 'authorized user can open the KB workspace');
  const jsonExportButton = window.document.getElementById('kb-export-json');
  const csvExportButton = window.document.getElementById('kb-export-csv');
  assert.equal(jsonExportButton.classList.contains('hidden'), false, 'admin sees the versioned JSON backup action');
  assert.equal(csvExportButton.classList.contains('hidden'), false, 'admin sees the CSV registry export action');
  jsonExportButton.click(); await pause(); await pause();
  csvExportButton.click(); await pause(); await pause();
  assert.deepEqual(exportDownloads, ['kb-uzntech-ui.json', 'kb-uzntech-ui.csv'], 'UI downloads both export formats from the authenticated API');
  window.document.querySelector('[data-kb-view="registry"]').click();
  await pause(); await pause();
  assert.ok(window.document.querySelector('[data-kb-create-main]'), 'authorized editors have a distinct create-main-product action');
  window.document.querySelector('[data-kb-create-main]').click();
  assert.ok(window.document.getElementById('kb-new-designation'), 'main-product form asks for a manually entered designation');
  assert.equal(window.document.getElementById('kb-new-parents'), null, 'main-product form has no parent selector');
  assert.match(window.document.querySelector('.kb-card-editor').textContent, /корневой записью без родительских сборок/);
  window.document.getElementById('kb-new-designation').value = 'ЦТНД.672661.777';
  window.document.getElementById('kb-new-name').value = 'UI тест основного изделия';
  window.document.getElementById('kb-new-drive').value = 'https://drive.google.com/file/d/ui-main';
  window.document.getElementById('kb-new-notes').value = 'создано вручную';
  window.document.querySelector('[data-kb-create-save]').click();
  await pause(); await pause(); await pause();
  const mainCreateRequest = requests.find(row => row.route === '/api/kb/items' && row.options.method === 'POST' && row.options.body.kind === 'main');
  assert.ok(mainCreateRequest, 'main-product form uses the dedicated manual-identifier API mode');
  assert.deepEqual(JSON.parse(JSON.stringify(mainCreateRequest.options.body)), {
    kind: 'main', designation: 'ЦТНД.672661.777', type: 'assembly', name: 'UI тест основного изделия',
    driveUrl: 'https://drive.google.com/file/d/ui-main', notes: 'создано вручную', parentItemIds: []
  }, 'UI submits current card fields and an explicit empty parent list');
  assert.match(window.document.getElementById('kb-status').textContent, /Создана карточка ЦТНД\.672661\.777/);
  const countersTab = window.document.querySelector('[data-kb-view="counters"]');
  assert.equal(countersTab.classList.contains('hidden'), false, 'admin sees the counter settings tab');
  countersTab.click();
  await pause(); await pause();
  assert.match(window.document.getElementById('kb-tree').textContent, /Счётчики генератора/);
  assert.match(window.document.getElementById('kb-tree').textContent, /ЦТНД\.001\.042/);
  assert.equal(window.document.getElementById('kb-counter-group-detail').value, '1');
  assert.equal(window.document.getElementById('kb-counter-sequence-detail').value, '41');
  assert.equal(window.document.getElementById('kb-counter-rollover-detail').value, '2');
  window.document.querySelector('[data-kb-counter-save="detail"]').click();
  await pause(); await pause();
  const update = requests.find(row => row.route === '/api/kb/counters' && row.options.method === 'POST');
  assert.ok(update, 'counter form submits the admin update through the authenticated API client');
  assert.deepEqual(JSON.parse(JSON.stringify(update.options.body.expected)), { group: 1, sequence: 41, groupIncrement: 2, controlPresent: false }, 'UI submits the version it displayed for server-side CAS protection');
  assert.equal(window.document.getElementById('kb-status').textContent, 'Настройки сохранены. Следующий номер: ЦТНД.001.052.');

  window.document.getElementById('kb-migration-trigger').click();
  await pause(); await pause();
  assert.match(window.document.getElementById('kb-tree').textContent, /ЛЭУТ\.001\.001/);
  assert.ok(window.document.querySelector('#kb-migration-ack'), 'migration preview asks for explicit acknowledgment of residual text');
  window.document.querySelector('[data-kb-migration-apply]').click();
  await pause();
  assert.match(window.document.getElementById('kb-status').textContent, /подтвердите сохранение/);
  assert.equal(requests.some(row => row.route === '/api/kb/migration/apply'), false, 'UI does not apply migration before the residual-text acknowledgment');
  window.document.getElementById('kb-migration-ack').checked = true;
  window.document.querySelector('[data-kb-migration-apply]').click();
  await pause(); await pause(); await pause();
  const migrationRequest = requests.find(row => row.route === '/api/kb/migration/apply');
  assert.ok(migrationRequest, 'explicit confirmation submits the migration preview hash');
  assert.equal(migrationRequest.options.body.sourceHash, 'migration-hash');
  assert.equal(migrationRequest.options.body.acknowledgeTextReferences, true);
  assert.equal(window.document.querySelector('[data-kb-migration-verify]') !== null, true, 'apply state exposes a separate verification action');
  window.document.getElementById('kb-migration-ack').checked = true;
  window.document.querySelector('[data-kb-migration-verify]').click();
  await pause(); await pause(); await pause();
  assert.equal(migrationVerified, true, 'separate verification action calls the verify API');
  assert.match(window.document.getElementById('kb-tree').textContent, /Повторная проверка подтверждена/);

  window.document.querySelector('[data-kb-view="issues"]').click();
  await pause(); await pause();
  assert.ok(window.document.querySelector('[data-kb-issue][data-next-issue="rejected"]'), 'issue workflow exposes rejected-with-reason as an explicit alternative');
  window.document.querySelector('[data-kb-issue-recheck]').click();
  await pause(); await pause();
  assert.match(window.document.querySelector('.kb-recheck-report').textContent, /изменений статусов: 1/);
  assert.match(window.document.querySelector('.kb-recheck-report').textContent, /Изменения карточек и связей не выполняются/);
  window.document.querySelector('[data-kb-issue-recheck-apply]').click();
  await pause(); await pause();
  const recheckRequest = requests.find(row => row.route === '/api/kb/issues/recheck/apply');
  assert.ok(recheckRequest, 'diagnostic statuses are applied only after explicit UI confirmation');
  assert.equal(recheckRequest.options.body.sourceHash, 'issues-hash');
  assert.equal(window.document.getElementById('kb-status').textContent, 'Статусы обновлены: 1. Все изменения записаны в журнал.');

  role = 'reader';
  window.dispatchEvent(new window.CustomEvent('sega:kb-role', { detail: role }));
  assert.equal(countersTab.classList.contains('hidden'), true, 'counter settings tab is hidden after role downgrade');
  assert.equal(jsonExportButton.classList.contains('hidden'), true, 'reader does not see the full backup action');
  assert.equal(csvExportButton.classList.contains('hidden'), true, 'reader does not see the CSV export action');
  console.log('kb-viewer-ui: export, counter settings, migration and diagnostic rechecks, confirmations, and role gating passed');
} finally {
  dom.window.close();
}
