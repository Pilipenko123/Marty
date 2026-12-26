import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { startMock } from './mock-ydb.mjs';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const require = createRequire(import.meta.url);
const workbook = require('../docs/kb-source/Generator_app.json');
const hex = n => crypto.randomBytes(n).toString('hex');
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
const mock = await startMock();
const table = 'kb_migration_' + hex(6);
const env = {
  ...process.env, STORE: 'ydb', YDB_ENDPOINT: mock.endpoint, YDB_TABLE: table,
  YDB_ACCESS_KEY_ID: mock.accessKeyId, YDB_SECRET_ACCESS_KEY: mock.secretAccessKey,
  HOST: '127.0.0.1', HTTPS: '', PRESENCE_EVERY: '0'
};
const children = new Set();
async function freePort() {
  const net = await import('node:net');
  return new Promise(resolve => {
    const server = net.createServer();
    server.listen(0, '127.0.0.1', () => {
      const port = server.address().port;
      server.close(() => resolve(port));
    });
  });
}
function startServer(port) {
  const child = spawn(process.execPath, ['server.js'], { cwd: ROOT, env: { ...env, PORT: String(port) }, stdio: 'ignore' });
  children.add(child);
  return child;
}
async function stopServer(child) {
  if (!child || child.exitCode !== null) return;
  await new Promise(resolve => {
    const timer = setTimeout(() => { child.kill('SIGKILL'); }, 5000);
    child.once('exit', () => { clearTimeout(timer); resolve(); });
    child.kill('SIGTERM');
  });
  children.delete(child);
}
async function ready(base) {
  for (let i = 0; i < 120; i++) {
    try { if ((await fetch(base + '/api/state')).ok) return; } catch (_) {}
    await wait(100);
  }
  throw new Error('YDB-backed API server did not become ready');
}
async function call(base, route, options = {}, token) {
  const headers = { 'Content-Type': 'application/json' };
  if (token) headers.Authorization = 'Bearer ' + token;
  const response = await fetch(base + route, {
    ...options, headers,
    body: options.body ? JSON.stringify(options.body) : undefined
  });
  return { status: response.status, data: await response.json() };
}

let server;
try {
  const port = await freePort();
  const base = `http://127.0.0.1:${port}`;
  server = startServer(port);
  await ready(base);
  const creds = {
    name: 'YDB migration test admin', saltAuth: hex(16), authKey: hex(32),
    saltWrap: hex(16), wrappedKeyByPass: 'w:' + hex(32),
    codeProofSalt: hex(16), codeProof: hex(32), codeSalt: hex(16), wrappedKeyByCode: 'k:' + hex(32)
  };
  const setup = await call(base, '/api/setup', { method: 'POST', body: creds });
  assert.equal(setup.status, 200, 'first admin session initializes the isolated mock YDB');
  let token = setup.data.token;

  const importPreview = await call(base, '/api/kb/import/preview', { method: 'POST', body: { workbook } }, token);
  assert.equal(importPreview.status, 200);
  const importApply = await call(base, '/api/kb/import/apply', { method: 'POST', body: {
    workbook, sourceHash: importPreview.data.preview.sourceHash, confirm: true
  } }, token);
  assert.equal(importApply.status, 200, 'fixture import applies to the isolated YDB store');

  const preview = await call(base, '/api/kb/migration/preview', { method: 'POST', body: {} }, token);
  assert.equal(preview.status, 200);
  assert.equal(preview.data.preview.candidates.length, 3);
  assert.equal(preview.data.preview.collisions.length, 0);
  const applied = await call(base, '/api/kb/migration/apply', { method: 'POST', body: {
    sourceHash: preview.data.preview.sourceHash, confirm: true, acknowledgeTextReferences: true
  } }, token);
  assert.equal(applied.status, 200);
  assert.equal(applied.data.migrationStatus, 'applied-needs-verification', 'apply stays explicitly unverified');
  const migratedCandidate = preview.data.preview.candidates[0];
  const diagnostics = await call(base, '/api/kb/issues/recheck/preview', { method: 'POST', body: {} }, token);
  assert.equal(diagnostics.status, 200);
  assert.ok(diagnostics.data.preview.summary.resolve > 0, 'post-migration recheck notices legacy designation findings no longer present');
  const reconciled = await call(base, '/api/kb/issues/recheck/apply', { method: 'POST', body: {
    sourceHash: diagnostics.data.preview.sourceHash, confirm: true
  } }, token);
  assert.equal(reconciled.status, 200, 'admin explicitly applies rechecked issue statuses before restart');

  await stopServer(server);
  server = null;
  const coldPort = await freePort();
  const coldBase = `http://127.0.0.1:${coldPort}`;
  server = startServer(coldPort);
  await ready(coldBase);
  const login = await call(coldBase, '/api/login', { method: 'POST', body: { name: creds.name, authKey: creds.authKey } });
  assert.equal(login.status, 200, 'administrator can authenticate after YDB-backed server cold start');
  token = login.data.token;

  const postRestartPreview = await call(coldBase, '/api/kb/migration/preview', { method: 'POST', body: {} }, token);
  assert.equal(postRestartPreview.status, 200);
  assert.equal(postRestartPreview.data.migrationStatus, 'applied-needs-verification', 'migration status survives process restart in YDB');
  assert.equal(postRestartPreview.data.preview.activeLegacyCount, 0, 'cold-start scan reads migrated active designations');
  const migratedCard = await call(coldBase, '/api/kb/items/' + encodeURIComponent(migratedCandidate.itemId), {}, token);
  assert.equal(migratedCard.status, 200);
  assert.equal(migratedCard.data.item.designation, migratedCandidate.newIdentifier);
  assert.equal(migratedCard.data.item.sourceRecord['Номер'], migratedCandidate.oldIdentifier, 'raw source row remains unchanged after restart');

  const verify = await call(coldBase, '/api/kb/migration/verify', { method: 'POST', body: {
    sourceHash: postRestartPreview.data.preview.sourceHash, confirm: true, acknowledgeTextReferences: true
  } }, token);
  assert.equal(verify.status, 200);
  assert.equal(verify.data.migrationStatus, 'verified-with-text-references');

  await stopServer(server);
  server = null;
  const verifyPort = await freePort();
  const verifyBase = `http://127.0.0.1:${verifyPort}`;
  server = startServer(verifyPort);
  await ready(verifyBase);
  const relogin = await call(verifyBase, '/api/login', { method: 'POST', body: { name: creds.name, authKey: creds.authKey } });
  assert.equal(relogin.status, 200);
  const finalPreview = await call(verifyBase, '/api/kb/migration/preview', { method: 'POST', body: {} }, relogin.data.token);
  assert.equal(finalPreview.data.migrationStatus, 'verified-with-text-references', 'verification status survives a second cold start');
  const audit = await call(verifyBase, '/api/kb/audit', {}, relogin.data.token);
  assert.equal(audit.status, 200);
  assert.ok(audit.data.audit.some(row => row.action === 'migration-rename'));
  assert.ok(audit.data.audit.some(row => row.action === 'migration-verify'));
  assert.ok(audit.data.audit.some(row => row.action === 'issue-recheck'), 'diagnostic reconciliation audit survives YDB cold start');

  const registry = await call(verifyBase, '/api/kb/items', {}, relogin.data.token);
  const assembly = registry.data.items.find(item => item.designation === 'ЦТНД.002.009');
  assert.ok(assembly, 'fixture provides an active assembly for the archive test');
  const created = await call(verifyBase, '/api/kb/items', { method: 'POST', body: {
    type: 'detail', name: 'Изолированная YDB archive test', parentItemIds: [assembly.id]
  } }, relogin.data.token);
  assert.equal(created.status, 201);
  const archived = await call(verifyBase, '/api/kb/items/' + encodeURIComponent(created.data.item.id) + '/archive', {
    method: 'POST', body: { confirm: true }
  }, relogin.data.token);
  assert.equal(archived.status, 200, 'YDB archive endpoint stores the confirmed state');

  await stopServer(server);
  server = null;
  const archivePort = await freePort();
  const archiveBase = `http://127.0.0.1:${archivePort}`;
  server = startServer(archivePort);
  await ready(archiveBase);
  const archiveLogin = await call(archiveBase, '/api/login', { method: 'POST', body: { name: creds.name, authKey: creds.authKey } });
  assert.equal(archiveLogin.status, 200);
  const archivedCard = await call(archiveBase, '/api/kb/items/' + encodeURIComponent(created.data.item.id), {}, archiveLogin.data.token);
  assert.equal(archivedCard.status, 200);
  assert.equal(archivedCard.data.item.status, 'archived', 'archived card remains archived after YDB process cold start');
  const restored = await call(archiveBase, '/api/kb/items/' + encodeURIComponent(created.data.item.id) + '/restore', {
    method: 'POST', body: { confirm: true }
  }, archiveLogin.data.token);
  assert.equal(restored.status, 200);
  assert.equal(restored.data.status, 'active', 'YDB restore returns the card to the active registry');
  const finalAudit = await call(archiveBase, '/api/kb/audit', {}, archiveLogin.data.token);
  assert.ok(finalAudit.data.audit.some(row => row.action === 'item-archive' && row.itemId === created.data.item.id));
  assert.ok(finalAudit.data.audit.some(row => row.action === 'item-restore' && row.itemId === created.data.item.id));

  const savedKbBackup = await call(archiveBase, '/api/kb/export?format=json', {}, archiveLogin.data.token);
  assert.equal(savedKbBackup.status, 200, 'YDB admin can export a full KB backup before a restore round trip');
  const savedCard = savedKbBackup.data.data.kbItems.find(item => item.id === created.data.item.id);
  await call(archiveBase, '/api/kb/items/' + encodeURIComponent(created.data.item.id), { method: 'PATCH', body: { notes: 'изменено после backup' } }, archiveLogin.data.token);
  const backupBytes = Buffer.from(JSON.stringify(savedKbBackup.data), 'utf8');
  const restoreInit = await call(archiveBase, '/api/kb/restore/upload', { method: 'POST', body: { step: 'init', size: backupBytes.length, parts: Math.ceil(backupBytes.length / (256 * 1024)) } }, archiveLogin.data.token);
  assert.equal(restoreInit.status, 200);
  const restoreId = restoreInit.data.id;
  for (let i = 0; i < Math.ceil(backupBytes.length / (256 * 1024)); i++) {
    const part = backupBytes.subarray(i * 256 * 1024, Math.min(backupBytes.length, (i + 1) * 256 * 1024));
    assert.equal((await call(archiveBase, '/api/kb/restore/upload', { method: 'POST', body: { step: 'chunk', id: restoreId, i, data: part.toString('base64') } }, archiveLogin.data.token)).status, 200);
  }
  const restorePreview = await call(archiveBase, '/api/kb/restore/upload', { method: 'POST', body: { step: 'preview', id: restoreId } }, archiveLogin.data.token);
  assert.equal(restorePreview.status, 200, 'YDB full-backup restore preview reads the uploaded snapshot');
  const fullRestore = await call(archiveBase, '/api/kb/restore/upload', { method: 'POST', body: {
    step: 'apply', id: restoreId, sourceHash: restorePreview.data.sourceHash,
    targetHash: restorePreview.data.targetHash, restoreHash: restorePreview.data.restoreHash, confirm: true
  } }, archiveLogin.data.token);
  assert.equal(fullRestore.status, 200, 'YDB applies a fully validated and separately confirmed KB snapshot: ' + JSON.stringify(fullRestore.data));
  assert.equal((await call(archiveBase, '/api/kb/items/' + encodeURIComponent(created.data.item.id), {}, archiveLogin.data.token)).data.item.notes, savedCard.notes, 'full restore reverts the edited YDB card to the backup snapshot');
  await stopServer(server); server = null;
  const restoreColdPort = await freePort(), restoreColdBase = `http://127.0.0.1:${restoreColdPort}`;
  server = startServer(restoreColdPort);
  await ready(restoreColdBase);
  const afterRestoreLogin = await call(restoreColdBase, '/api/login', { method: 'POST', body: { name: creds.name, authKey: creds.authKey } });
  assert.equal(afterRestoreLogin.status, 200, 'messenger administrator login survives a full KB-only restore');
  const afterRestoreCard = await call(restoreColdBase, '/api/kb/items/' + encodeURIComponent(created.data.item.id), {}, afterRestoreLogin.data.token);
  assert.equal(afterRestoreCard.data.item.notes, savedCard.notes, 'restored KB snapshot persists across a YDB cold start');
  const afterRestoreAudit = await call(restoreColdBase, '/api/kb/audit', {}, afterRestoreLogin.data.token);
  assert.ok(afterRestoreAudit.data.audit.some(row => row.action === 'backup-restore'), 'YDB persists the full restore audit entry');
  console.log('kb-ydb-migration: migration, diagnostics, card archive restore, full backup restore cold starts, source preservation, and audit persistence passed');
} finally {
  for (const child of children) await stopServer(child);
  await mock.close();
}
