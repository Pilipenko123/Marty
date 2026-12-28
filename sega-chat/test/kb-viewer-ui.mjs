import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { JSDOM } from 'jsdom';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const html = fs.readFileSync(path.join(ROOT, 'public/index.html'), 'utf8');
const styles = fs.readFileSync(path.join(ROOT, 'public/styles.css'), 'utf8');
const kbMobileStyles = fs.readFileSync(path.join(ROOT, 'public/kb-mobile.css'), 'utf8');
assert.match(html, /<link rel="stylesheet" href="kb-mobile\.css">/, 'KB mobile overrides are loaded in the page');
assert.match(html, /<details id="kb-tools" class="kb-tools hidden"><summary[^>]*aria-label="Инструменты КБ"/, 'header actions are grouped behind an accessible gear control');
assert.match(kbMobileStyles, /\.kb-tools-menu\s*\{[^}]*position:\s*absolute/, 'gear menu overlays the workspace instead of taking header width');
assert.match(kbMobileStyles, /\.kb-header\s*\{[^}]*grid-template-columns:\s*minmax\(0, 1fr\) 42px 36px/, 'phone header has dedicated grid slots for gear and close controls');
assert.match(kbMobileStyles, /\.kb-views\s*\{[^}]*display:\s*flex[^}]*overflow-x:\s*auto/, 'KB sections become a horizontally scrollable mobile tab row');
assert.match(kbMobileStyles, /\.kb-search\s*\{[^}]*height:\s*44px[^}]*font-size:\s*16px/, 'mobile search is easy to tap and avoids iOS input zoom');
assert.match(kbMobileStyles, /\.kb-node-row\s*\{[^}]*min-height:\s*44px/, 'structure rows meet a comfortable mobile touch target');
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
const copiedDriveLinks = [];
let role = 'admin';
let migrationStatus = 'not-started';
let uiMainItem = null;
let migrationApplied = false;
let migrationVerified = false;
let sourceApplied = false;
let restoreApplied = false;
let rejectNextUsageSave = false;
const confirmMessages = [];
let confirmAnswer = true;
const currentCounters = [
  { type: 'detail', configured: true, group: 1, sequence: 41, groupIncrement: 2, nextIdentifier: 'ЦТНД.001.042', controlPresent: false,
    metadata: { group: 1, sequence: 41, groupIncrement: 2 } },
  { type: 'assembly', configured: false }
];
window.SEGA_KB_GET_ROLE = () => role;
window.SEGA_KB_GET_UID = () => 'ui-test-admin';
window.SEGA_KB_GET_USAGE = () => ({ percent: 5, bytes: 5120, limit: 100000 });
window.confirm = message => { confirmMessages.push(message); return confirmAnswer; };
Object.defineProperty(window.navigator, 'clipboard', { configurable: true, value: { writeText: async text => { copiedDriveLinks.push(text); } } });
window.URL.createObjectURL = () => 'blob:kb-export-test';
window.URL.revokeObjectURL = () => {};
window.HTMLAnchorElement.prototype.click = function () { exportDownloads.push(this.download); };
window.SEGA_KB_API = async (route, options = {}) => {
  requests.push({ route, options });
  if (route.startsWith('/api/kb/export?format=')) {
    const format = route.endsWith('csv') ? 'csv' : route.endsWith('xlsx') ? 'xlsx' : 'json';
    return { blob: async () => new window.Blob(['test export']), headers: { get: name => name.toLowerCase() === 'content-disposition' ? `attachment; filename="kb-uzntech-ui.${format}"` : null } };
  }
  if (route === '/api/kb/seed') return { role, dataVersion: 'ui-test-v1', importStatus: sourceApplied || restoreApplied ? 'applied' : 'not-applied', rows: [{ designation: 'ЦТНД.672661.001', name: 'Тестовое изделие', parent: '' }], issues: [] };
  if (route === '/api/kb/import/source-preview') return { applied: false, databaseState: { persistedItems: sourceApplied ? 141 : 0, sourceAlreadyApplied: sourceApplied }, preview: { sourceHash: 'project-source-hash', summary: { rows: 141, uniqueDesignations: 141, types: { detail: 39, assembly: 82, 'unknown/legacy': 20 }, structureErrors: 0 }, legacyMappings: [], counters: [{ sourceType: 'Деталь', nextIdentifier: 'ЦТНД.001.041' }, { sourceType: 'Сб. единица', nextIdentifier: 'ЦТНД.002.084' }], rollover: { groupIncrement: 2 }, duplicates: [], legacyTextMentions: [] } };
  if (route === '/api/kb/import/source-apply' && options.method === 'POST') { sourceApplied = true; return { ok: true, alreadyApplied: false }; }
  if (route === '/api/kb/restore/upload' && options.method === 'POST') {
    const body = options.body || {};
    if (body.step === 'init') return { id: 'kbrestore-ui-test-0001', chunkBytes: 256 * 1024, parts: body.parts };
    if (body.step === 'chunk') return { ok: true, i: body.i };
    if (body.step === 'preview') return { applied: false, sourceHash: 'restore-source-hash', targetHash: 'restore-target-hash', restoreHash: 'restore-plan-hash', summary: { backupItems: 141, currentItems: 1, usages: 20, issues: 4, auditRows: 3, counters: 2, legacyMappings: 3, roleAssignments: 1, exportedAt: '2026-11-12T00:00:00.000Z' } };
    if (body.step === 'apply') { restoreApplied = true; return { summary: { restoredItems: 141 } }; }
    if (body.step === 'cancel') return { ok: true };
  }
  if (route === '/api/kb/counters' && !options.method) return { counters: currentCounters };
  if (route === '/api/kb/counters' && options.method === 'POST') return { nextIdentifier: 'ЦТНД.001.052' };
  if (route === '/api/kb/migration/preview') return { migrationStatus, preview: {
    sourceHash: 'migration-hash', canApply: !migrationApplied, activeLegacyCount: migrationApplied ? 0 : 1,
    relationCount: 1, candidates: migrationApplied ? [] : [{ oldIdentifier: 'ЛЭУТ.001.001', newIdentifier: 'ЦТНД.001.001', status: 'ready', sourceRow: 2 }],
    collisions: [], parentReferences: [], textReferences: migrationApplied ? [] : [
      { collection: 'kbItems', designation: 'ЛЭУТ.001.001', field: '[0].notes', value: 'legacy note', occurrences: 1 },
      { collection: 'kbItems', designation: 'ЛЭУТ.001.001', field: '[0].sourceRecord.Номер', value: 'ЛЭУТ.001.001', occurrences: 1 }
    ], residualTextReferences: migrationApplied ? [] : [
      { collection: 'kbItems', designation: 'ЛЭУТ.001.001', field: '[0].notes', value: 'legacy note', occurrences: 1 },
      { collection: 'kbItems', designation: 'ЛЭУТ.001.001', field: '[0].sourceRecord.Номер', value: 'ЛЭУТ.001.001', occurrences: 1 }
    ], textReferenceCount: migrationApplied ? 0 : 2, textOccurrenceCount: migrationApplied ? 0 : 2, archivedLegacyCount: 0, textReferencesTruncated: 0
  } };
  if (route === '/api/kb/migration/apply' && options.method === 'POST') { migrationApplied = true; migrationStatus = 'applied-needs-verification'; return { changes: [{}], migrationStatus }; }
  if (route === '/api/kb/migration/verify' && options.method === 'POST') { migrationVerified = true; migrationStatus = 'verified'; return { migrationStatus }; }
  if (route === '/api/kb/issues/recheck/preview') return { applied: false, preview: {
    sourceHash: 'issues-hash', summary: { findings: 1, changes: 1, create: 0, resolve: 1, reopen: 0, refresh: 0 },
    findings: [], changes: [{ action: 'resolve', finding: { designation: 'ЦТНД.001.005', type: 'missing-parent', description: 'Не найдена родительская сборка' } }], truncated: false
  } };
  if (route === '/api/kb/issues/recheck/apply' && options.method === 'POST') return { applied: true, summary: { changes: 1 } };
  if (route === '/api/kb/issues' || route.startsWith('/api/kb/issues?')) return { issues: [{ id: 'issue-a', itemId: 'item-a', type: 'missing-parent', status: 'new', designation: 'ЦТНД.001.005', description: 'Не найдена родительская сборка' }] };
  if (route === '/api/kb/items' && options.method === 'POST') {
    const body = options.body;
    uiMainItem = { id: 'ui-main-item', designation: body.designation, name: body.name, type: body.type, status: 'active', driveUrl: body.driveUrl, notes: body.notes, createdByName: 'KB Test Admin', createdAt: Date.now(), parentItemIds: [], parents: [] };
    return { item: { id: uiMainItem.id, designation: uiMainItem.designation, name: uiMainItem.name, type: uiMainItem.type, status: uiMainItem.status, createdByName: uiMainItem.createdByName, createdAt: uiMainItem.createdAt, parentItemIds: [] } };
  }
  if (route === '/api/kb/items/ui-main-item' && options.method === 'PATCH') {
    uiMainItem = Object.assign({}, uiMainItem, options.body);
    return { ok: true, item: uiMainItem };
  }
  if (route === '/api/kb/items/ui-main-item/usages' && options.method === 'PUT') {
    if (rejectNextUsageSave) { rejectNextUsageSave = false; throw new Error('test: связь не сохранена'); }
    uiMainItem.parentItemIds = [...options.body.parentItemIds];
    return { ok: true };
  }
  if (route === '/api/kb/items/ui-main-item') return { item: uiMainItem, parentItemIds: uiMainItem.parentItemIds || [] };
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
  const kbTools = window.document.getElementById('kb-tools');
  assert.equal(kbTools.classList.contains('hidden'), false, 'admin sees the compact KB tools gear');
  for (const id of ['kb-access-open', 'kb-import-trigger', 'kb-migration-trigger', 'kb-export-json', 'kb-export-csv', 'kb-export-xlsx', 'kb-restore-trigger']) {
    assert.equal(window.document.getElementById('kb-tools-menu').contains(window.document.getElementById(id)), true, id + ' is inside the gear menu');
  }
  kbTools.querySelector('summary').click();
  assert.equal(kbTools.open, true, 'gear opens the collapsible actions menu');
  kbTools.querySelector('summary').click();
  assert.equal(kbTools.open, false, 'gear closes the collapsible actions menu');
  assert.match(window.document.getElementById('kb-status').textContent, /Ознакомительный просмотр/);
  assert.match(window.document.getElementById('kb-status').textContent, /выбирать файл не нужно/);
  assert.match(window.document.getElementById('kb-import-trigger').textContent, /свой JSON-файл/);
  assert.match(window.document.getElementById('kb-import-trigger').title, /Не нужно выбирать файл/);
  const kbSearch = window.document.getElementById('kb-search');
  kbSearch.value = '672661';
  kbSearch.dispatchEvent(new window.Event('input', { bubbles: true }));
  await pause();
  assert.match(window.document.getElementById('kb-tree').textContent, /Найдено карточек: 1/);
  assert.match(window.document.getElementById('kb-tree').textContent, /Тестовое изделие/);
  kbSearch.value = '';
  kbSearch.dispatchEvent(new window.Event('input', { bubbles: true }));
  await pause();
  assert.match(window.document.getElementById('kb-tree').textContent, /Структура изделий UZNTECH|Основные изделия/);
  const sourceBootstrapButton = window.document.getElementById('kb-source-import-trigger');
  assert.equal(sourceBootstrapButton.classList.contains('hidden'), false, 'admin sees a one-time bootstrap action using the built-in project source');
  sourceBootstrapButton.click();
  await pause(); await pause();
  assert.match(window.document.querySelector('.kb-import-report').textContent, /141/);
  assert.match(window.document.querySelector('.kb-import-report').textContent, /файл выбирать не нужно/);
  assert.equal(requests.some(row => row.route === '/api/kb/import/source-preview'), true, 'admin can preview bundled source without a local file picker');
  window.document.querySelector('[data-kb-import-apply]').click();
  await pause(); await pause(); await pause();
  assert.equal(sourceApplied, true, 'admin explicitly confirms writing the reviewed source to the server');
  assert.match(confirmMessages.at(-1), /встроенный исходный реестр проекта/);
  assert.match(confirmMessages.at(-1), /Заменить ЛЭУТ → ЦТНД/);
  assert.equal(requests.find(row => row.route === '/api/kb/import/source-apply').options.body.sourceHash, 'project-source-hash');
  assert.equal(sourceBootstrapButton.classList.contains('hidden'), true, 'completed bootstrap is removed from the normal admin workflow');
  sourceBootstrapButton.click();
  await pause(); await pause();
  assert.match(window.document.querySelector('.kb-import-report').textContent, /сохранённых карточек — 141/);
  assert.equal(window.document.querySelector('[data-kb-import-apply]').disabled, true, 'source bootstrap cannot be repeated over existing server cards');
  assert.equal(requests.filter(row => row.route === '/api/kb/import/source-apply').length, 1, 'existing server records are never overwritten by another bootstrap apply');
  const jsonExportButton = window.document.getElementById('kb-export-json');
  const csvExportButton = window.document.getElementById('kb-export-csv');
  const xlsxExportButton = window.document.getElementById('kb-export-xlsx');
  assert.equal(jsonExportButton.classList.contains('hidden'), false, 'admin sees the versioned JSON backup action');
  assert.equal(csvExportButton.classList.contains('hidden'), false, 'admin sees the CSV registry export action');
  assert.equal(xlsxExportButton.classList.contains('hidden'), false, 'admin sees the native Excel register export action');
  jsonExportButton.click(); await pause(); await pause();
  csvExportButton.click(); await pause(); await pause();
  xlsxExportButton.click(); await pause(); await pause();
  assert.deepEqual(exportDownloads, ['kb-uzntech-ui.json', 'kb-uzntech-ui.csv', 'kb-uzntech-ui.xlsx'], 'UI downloads backup, CSV and native Excel register formats from the authenticated API');
  const restoreTrigger = window.document.getElementById('kb-restore-trigger');
  assert.equal(restoreTrigger.classList.contains('hidden'), false, 'only admins see the full backup restore action');
  const restoreInput = window.document.getElementById('kb-restore-file');
  const fakeBackupFile = { name: 'kb-uzntech-backup.json', size: 1, arrayBuffer: async () => Uint8Array.from([0x7b]).buffer };
  Object.defineProperty(restoreInput, 'files', { configurable: true, value: [fakeBackupFile] });
  restoreInput.dispatchEvent(new window.Event('change', { bubbles: true }));
  await pause(); await pause(); await pause();
  assert.match(window.document.querySelector('.kb-restore-report').textContent, /Карточек: 141/);
  assert.match(window.document.querySelector('.kb-restore-report').textContent, /чаты SEGA-CHAT не затрагиваются/);
  window.document.querySelector('[data-kb-restore-apply]').click();
  await pause(); await pause(); await pause(); await pause();
  assert.equal(restoreApplied, true, 'UI sends a separately confirmed full backup restore request');
  assert.match(confirmMessages.at(-1), /полное восстановление КБ из backup/);
  const restoreRequest = requests.find(row => row.route === '/api/kb/restore/upload' && row.options.body.step === 'apply');
  assert.equal(restoreRequest.options.body.confirm, true);
  assert.equal(restoreRequest.options.body.restoreHash, 'restore-plan-hash');
  assert.match(window.document.getElementById('kb-status').textContent, /Backup восстановлен: 141 карточек/);
  window.document.querySelector('[data-kb-view="registry"]').click();
  await pause(); await pause();
  assert.ok(window.document.querySelector('[data-kb-create-main]'), 'authorized editors have a distinct create-main-product action');
  window.document.querySelector('[data-kb-create-main]').click();
  await pause();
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
  assert.match(window.document.querySelector('.kb-card-creator').textContent, /KB Test Admin/, 'card detail shows the authenticated creator nickname');
  assert.equal(window.document.querySelector('.kb-drive-preview iframe').getAttribute('src'), 'https://drive.google.com/file/d/ui-main/preview', 'card offers a Drive PDF preview derived from the actual file id');
  assert.equal(window.document.querySelector('.kb-drive-actions a').getAttribute('href'), 'https://drive.google.com/file/d/ui-main', 'open action preserves the real Drive URL');
  window.document.querySelector('[data-kb-drive-copy]').click(); await pause();
  assert.deepEqual(copiedDriveLinks, ['https://drive.google.com/file/d/ui-main'], 'copy action copies the actual Drive share URL');
  window.document.querySelector('[data-kb-drive-share]').click(); await pause();
  assert.deepEqual(copiedDriveLinks, ['https://drive.google.com/file/d/ui-main', 'https://drive.google.com/file/d/ui-main'], 'share action falls back to copying the real link where native sharing is unavailable');
  const editName = window.document.getElementById('kb-card-name');
  editName.value = 'UI тест основного изделия — изменено';
  editName.dispatchEvent(new window.Event('input', { bubbles: true }));
  assert.equal(window.document.getElementById('kb-dirty-banner').classList.contains('hidden'), false, 'any unsaved card edit shows a visible warning in the card header');
  window.document.querySelector('[data-kb-view="registry"]').click();
  await pause(); await pause(); await pause();
  assert.equal(confirmMessages.at(-1), 'В карточку внесены изменения, сохранить их?', 'leaving a dirty card asks the requested save-or-discard question');
  assert.ok(requests.some(row => row.route === '/api/kb/items/ui-main-item' && row.options.method === 'PATCH' && row.options.body.name === 'UI тест основного изделия — изменено'), 'choosing Yes saves modified fields before navigation');
  assert.equal(uiMainItem.name, 'UI тест основного изделия — изменено', 'confirmed save persists the edited field in the API fixture before navigation');
  assert.ok(window.document.querySelector('.kb-item-complete'), 'a fully populated card is highlighted green in the register');
  assert.match(window.document.querySelector('.kb-item-complete').textContent, /Основное изделие/);

  window.document.querySelector('[data-kb-card="ui-main-item"]').click();
  await pause(); await pause();
  const directEditName = window.document.getElementById('kb-card-name');
  directEditName.value = 'Изменение через кнопку сохранить';
  directEditName.dispatchEvent(new window.Event('input', { bubbles: true }));
  assert.equal(window.document.getElementById('kb-dirty-banner').classList.contains('hidden'), false, 'editing again shows the dirty warning');
  window.document.querySelector('[data-kb-save-card]').click();
  await pause(); await pause(); await pause();
  assert.equal(uiMainItem.name, 'Изменение через кнопку сохранить', 'explicit Save persists the updated field');
  assert.equal(window.document.getElementById('kb-dirty-banner').classList.contains('hidden'), true, 'successful explicit Save immediately clears the dirty warning');
  assert.equal(window.document.getElementById('kb-status').textContent, 'Карточка и связи сохранены на сервере.');

  const notes = window.document.getElementById('kb-card-notes');
  notes.value = 'Связь должна пройти с повторной попытки';
  notes.dispatchEvent(new window.Event('input', { bubbles: true }));
  rejectNextUsageSave = true;
  window.document.querySelector('[data-kb-view="issues"]').click();
  await pause(); await pause(); await pause();
  assert.ok(window.document.querySelector('.kb-card-editor'), 'failed save keeps the user in the card instead of navigating away');
  assert.equal(window.document.getElementById('kb-dirty-banner').classList.contains('hidden'), false, 'failed save keeps the unsaved warning visible');
  assert.match(window.document.getElementById('kb-status').textContent, /test: связь не сохранена/);
  window.document.querySelector('[data-kb-view="issues"]').click();
  await pause(); await pause(); await pause();
  assert.equal(uiMainItem.notes, 'Связь должна пройти с повторной попытки', 'retry after an API error saves the edited fields');
  assert.ok(window.document.querySelector('.kb-issue-cards'), 'navigation proceeds after retry succeeds');

  const countersTab = window.document.querySelector('[data-kb-view="counters"]');
  assert.equal(countersTab.classList.contains('hidden'), false, 'admin sees the counter settings tab');
  countersTab.click();
  await pause(); await pause();
  assert.match(window.document.getElementById('kb-tree').textContent, /Счётчики генератора/);
  assert.match(window.document.getElementById('kb-tree').textContent, /ЦТНД\.001\.042/);
  assert.match(window.document.getElementById('kb-tree').textContent, /Для этого типа в сохранённом реестре нет настроенного счётчика/);
  assert.equal(window.document.getElementById('kb-counter-group-detail').value, '1');
  assert.equal(window.document.getElementById('kb-counter-sequence-detail').value, '41');
  assert.equal(window.document.getElementById('kb-counter-rollover-detail').value, '+2 (зафиксировано)');
  assert.equal(window.document.getElementById('kb-counter-rollover-detail').disabled, true, 'rollover is fixed and cannot be customized from the counter form');
  window.document.querySelector('[data-kb-counter-save="detail"]').click();
  await pause(); await pause();
  const update = requests.find(row => row.route === '/api/kb/counters' && row.options.method === 'POST');
  assert.ok(update, 'counter form submits the admin update through the authenticated API client');
  assert.deepEqual(JSON.parse(JSON.stringify(update.options.body.expected)), { group: 1, sequence: 41, groupIncrement: 2, controlPresent: false }, 'UI submits the version it displayed for server-side CAS protection');
  assert.equal(window.document.getElementById('kb-status').textContent, 'Настройки сохранены. Следующий номер: ЦТНД.001.052.');

  window.document.getElementById('kb-migration-trigger').click();
  await pause(); await pause();
  assert.match(window.document.getElementById('kb-tree').textContent, /Полная замена ЛЭУТ → ЦТНД во всех текстовых полях/);
  assert.match(window.document.getElementById('kb-tree').textContent, /Исходные текстовые значения после этого не сохраняются/);
  assert.match(window.document.getElementById('kb-tree').textContent, /исходные записи книги/);
  assert.match(window.document.getElementById('kb-tree').textContent, /ЛЭУТ\.001\.001/);
  assert.ok(window.document.querySelector('#kb-migration-ack'), 'migration preview requires acknowledgment before rewriting original text');
  window.document.querySelector('[data-kb-migration-apply]').click();
  await pause();
  assert.match(window.document.getElementById('kb-status').textContent, /Подтвердите, что понимаете/);
  assert.equal(requests.some(row => row.route === '/api/kb/migration/apply'), false, 'UI does not apply migration before the residual-text acknowledgment');
  window.document.getElementById('kb-migration-ack').checked = true;
  window.document.querySelector('[data-kb-migration-apply]').click();
  await pause(); await pause(); await pause();
  const migrationRequest = requests.find(row => row.route === '/api/kb/migration/apply');
  assert.ok(migrationRequest, 'explicit confirmation submits the migration preview hash');
  assert.equal(migrationRequest.options.body.sourceHash, 'migration-hash');
  assert.equal(migrationRequest.options.body.acknowledgeTextReferences, true);
  assert.equal(window.document.querySelector('[data-kb-migration-verify]') !== null, true, 'apply state exposes a separate verification action after the text was rewritten');
  assert.equal(window.document.getElementById('kb-migration-ack'), null, 'no residual-text acknowledgment is shown after full replacement');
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

  window.document.querySelector('[data-kb-view="registry"]').click();
  await pause(); await pause();
  assert.match(window.document.querySelector('.kb-table thead').textContent, /Создал/, 'server register exposes a creator column');
  assert.match(window.document.querySelector('.kb-table tbody').textContent, /KB Test Admin/, 'server register shows the creator nickname next to the decimal number');

  role = 'reader';
  window.dispatchEvent(new window.CustomEvent('sega:kb-role', { detail: role }));
  assert.equal(countersTab.classList.contains('hidden'), true, 'counter settings tab is hidden after role downgrade');
  assert.equal(kbTools.classList.contains('hidden'), true, 'reader no longer sees the administrator/editor gear');
  assert.equal(jsonExportButton.classList.contains('hidden'), true, 'reader does not see the full backup action');
  assert.equal(restoreTrigger.classList.contains('hidden'), true, 'reader does not see the full backup restore action');
  assert.equal(csvExportButton.classList.contains('hidden'), true, 'reader does not see the CSV export action');
  assert.equal(xlsxExportButton.classList.contains('hidden'), true, 'reader does not see the Excel export action');
  console.log('kb-viewer-ui: bundled-source bootstrap, export, counter settings, migration and diagnostic rechecks, confirmations, and role gating passed');
} finally {
  dom.window.close();
}
