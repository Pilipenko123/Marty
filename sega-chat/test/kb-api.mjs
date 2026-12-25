import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const require = createRequire(import.meta.url);
const { emptyDb, migrate } = require('../lib/model.js');
const workbookFixture = require('./fixtures/Generator_app.json');
const oldDb = emptyDb(); oldDb.users.push({ id: 'existing-owner', isAdmin: true }); delete oldDb.kbAccess; delete oldDb.kbAdminId; migrate(oldDb);
assert.equal(oldDb.kbAccess['existing-owner'], 'admin', 'legacy database seeds KB access to its first existing project admin');
const hex = n => crypto.randomBytes(n).toString('hex');
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'sega-kb-api-'));
const net = await import('node:net');
const port = await new Promise(resolve => { const server = net.createServer(); server.listen(0, '127.0.0.1', () => { const value = server.address().port; server.close(() => resolve(value)); }); });
const proc = spawn(process.execPath, ['server.js'], { cwd: ROOT, stdio: 'ignore', env: { ...process.env, PORT: String(port), HOST: '127.0.0.1', DATA_DIR: temp, STORE: 'file', HTTPS: '', PRESENCE_EVERY: '0' } });
const base = `http://127.0.0.1:${port}`;
async function call(route, options = {}, token) {
  const headers = { 'Content-Type': 'application/json' };
  if (token) headers.Authorization = 'Bearer ' + token;
  const response = await fetch(base + route, { ...options, headers, body: options.body ? JSON.stringify(options.body) : undefined });
  const data = await response.json();
  return { status: response.status, data };
}
try {
  let ready = false;
  for (let i = 0; i < 100; i++) { try { if ((await fetch(base + '/api/state')).ok) { ready = true; break; } } catch (_) {} await wait(100); }
  assert.equal(ready, true, 'server starts for API test');
  assert.equal((await call('/api/kb/seed')).status, 401, 'seed endpoint rejects requests without a SEGA-CHAT session');
  const shell = await fetch(base + '/');
  const shellHtml = await shell.text();
  assert.ok(shellHtml.includes('href="kb-rbac.css"') && shellHtml.includes('id="kb-mem-pct"'), 'KB shell loads its role styles and visible server-storage meter');
  assert.ok(shellHtml.includes('>КБ</span>') && shellHtml.includes('id="kb-access-dialog"'), 'KB is named КБ and contains the role manager');
  const proof = hex(32);
  const credentials = { name: 'KB test admin', saltAuth: hex(16), authKey: hex(32), saltWrap: hex(16), wrappedKeyByPass: 'w:' + hex(32), codeProofSalt: hex(16), codeProof: proof, codeSalt: hex(16), wrappedKeyByCode: 'k:' + hex(32) };
  const setup = await call('/api/setup', { method: 'POST', body: credentials });
  assert.equal(setup.status, 200, 'setup creates first SEGA-CHAT session');
  const adminToken = setup.data.token;
  const seed = await call('/api/kb/seed', {}, adminToken);
  assert.equal(seed.status, 200);
  assert.equal(seed.data.role, 'admin', 'first project administrator is the initial KB administrator');
  assert.equal(seed.data.rows.length, 141);
  assert.equal(seed.data.rows[0].id, 'ЦТНД.672661.013');
  const beforePreview = fs.readFileSync(path.join(temp, 'db.json'), 'utf8');
  const importPreview = await call('/api/kb/import/preview', { method: 'POST', body: { workbook: workbookFixture } }, adminToken);
  const afterPreview = fs.readFileSync(path.join(temp, 'db.json'), 'utf8');
  assert.equal(afterPreview, beforePreview, 'dry-run endpoint does not write to the database');
  assert.equal(importPreview.status, 200, 'KB admin can request a non-mutating workbook import preview');
  assert.equal(importPreview.data.applied, false, 'preview does not apply or alter imported data');
  assert.equal(importPreview.data.preview.summary.rows, 141, 'preview reads all STORY rows from the full workbook JSON');
  assert.equal(importPreview.data.preview.summary.filenameFormulas, 64, 'preview preserves formula-derived file names');
  assert.equal('rows' in importPreview.data.preview, false, 'serverless preview does not echo the full workbook payload');
  assert.deepEqual(importPreview.data.preview.legacyMappings.map(x => [x.oldIdentifier, x.newIdentifier, x.status]), [
    ['ЛЭУТ.002.081', 'ЦТНД.002.081', 'ready'],
    ['ЛЭУТ.002.082 ГЧ', 'ЦТНД.002.082 ГЧ', 'ready'],
    ['ЛЭУТ.002.083 ГЧ', 'ЦТНД.002.083 ГЧ', 'ready']
  ], 'prefix migration candidates preserve each suffix and are collision-checked');
  assert.deepEqual(importPreview.data.preview.counters.map(x => x.nextIdentifier), ['ЦТНД.001.041', 'ЦТНД.002.084']);
  assert.equal((await call('/api/kb/import/preview', { method: 'POST', body: { workbook: workbookFixture } }, 'not-a-token')).status, 401);
  const badConfirm = await call('/api/kb/import/apply', { method: 'POST', body: { workbook: workbookFixture, sourceHash: 'wrong', confirm: true } }, adminToken);
  assert.equal(badConfirm.status, 409, 'changed source hash cannot bypass the prior preview');
  const applied = await call('/api/kb/import/apply', { method: 'POST', body: { workbook: workbookFixture, sourceHash: importPreview.data.preview.sourceHash, confirm: true } }, adminToken);
  assert.equal(applied.status, 200, 'admin can explicitly apply the reviewed import');
  assert.equal(applied.data.importState.status, 'applied');
  assert.equal(applied.data.summary.rows, 141);
  const appliedAgain = await call('/api/kb/import/apply', { method: 'POST', body: { workbook: workbookFixture, sourceHash: importPreview.data.preview.sourceHash, confirm: true } }, adminToken);
  assert.equal(appliedAgain.data.alreadyApplied, true, 'same workbook import is idempotent');
  const postImportSeed = await call('/api/kb/seed', {}, adminToken);
  assert.equal(postImportSeed.data.rows.length, 141);
  assert.equal(postImportSeed.data.rows[0].designation, 'ЦТНД.672661.013');
  assert.notEqual(postImportSeed.data.dataVersion, 'seed-v1');
  assert.equal(postImportSeed.data.rows.find(row => row.designation === 'ЦТНД.001.010').parent, 'ЦТНД.002.005, ЦТНД.002.006', 'API builds tree parents from normalized, de-duplicated links');
  assert.equal(postImportSeed.data.rows.find(row => row.designation === 'ЦТНД.002.023').parent, '', 'self-link is not returned as a valid usage edge');
  assert.ok(postImportSeed.data.issues.some(issue => issue.type === 'self-reference' && issue.designation === 'ЦТНД.002.023'));
  assert.equal(postImportSeed.data.rows.find(row => row.designation === 'ЛЭУТ.002.081').status, 'temporary');
  assert.ok(postImportSeed.data.issues.some(issue => issue.type === 'temporary-parent' && issue.designation === 'ЛЭУТ.002.081'));
  const importedDb = JSON.parse(fs.readFileSync(path.join(temp, 'db.json'), 'utf8'));
  assert.equal(importedDb.kbItems.length, 141, 'full item cards persist in the existing file database');
  assert.equal(importedDb.kbLegacyMap.length, 3, 'prefix-only migration candidates are recorded without applying them');
  assert.equal(importedDb.kbCounters.detail.prefix, 'ЦТНД.', 'imported generator counter is configured to issue CTND');
  assert.equal(importedDb.kbItems.find(row => row.designation === 'ЛЭУТ.002.081').sourceParent, 'нет', 'temporary parent value survives import');
  const conflictBook = JSON.parse(JSON.stringify(workbookFixture)); conflictBook.source_file = 'different-source';
  const secondImport = await call('/api/kb/import/apply', { method: 'POST', body: { workbook: conflictBook, sourceHash: (await call('/api/kb/import/preview', { method: 'POST', body: { workbook: conflictBook } }, adminToken)).data.preview.sourceHash, confirm: true } }, adminToken);
  assert.equal(secondImport.status, 409, 'different source cannot silently overwrite the existing register');

  const opened = await call('/api/admin/emergency-reg', { method: 'POST', body: { open: true } }, adminToken);
  assert.equal(opened.status, 200, 'existing emergency registration flow opens for test member');
  const member = await call('/api/register', { method: 'POST', body: {
    name: 'KB reader', saltAuth: hex(16), authKey: hex(32), saltWrap: hex(16), wrappedKeyByPass: 'w:' + hex(32), codeProof: proof
  } });
  assert.equal(member.status, 200);
  assert.equal((await call('/api/kb/seed', {}, member.data.token)).status, 403, 'ordinary signed-in member has no implicit KB access');
  const grant = await call('/api/kb/access', { method: 'POST', body: { userId: member.data.user.id, role: 'reader' } }, adminToken);
  assert.equal(grant.status, 200, 'KB admin can grant an explicit reader role');
  const readerSeed = await call('/api/kb/seed', {}, member.data.token);
  assert.equal(readerSeed.status, 200);
  assert.equal(readerSeed.data.role, 'reader');
  assert.equal((await call('/api/kb/import/preview', { method: 'POST', body: { workbook: workbookFixture } }, member.data.token)).status, 403, 'reader cannot run the administrator-only import preview');
  const syncReader = await call('/api/sync?since=0&rsince=0&cchg=0', {}, member.data.token);
  assert.equal(syncReader.data.me.kbRole, 'reader', 'the existing sync sends the KB role to the client');
  assert.equal((await call('/api/kb/access', {}, member.data.token)).status, 403, 'reader cannot manage KB access');
  const stored = JSON.parse(fs.readFileSync(path.join(temp, 'db.json'), 'utf8'));
  assert.equal(stored.kbAccess[member.data.user.id], 'reader', 'grant persists in the existing file database');
  const lastAdmin = await call('/api/kb/access', { method: 'POST', body: { userId: setup.data.user.id, role: 'reader' } }, adminToken);
  assert.equal(lastAdmin.status, 400, 'cannot remove the last KB administrator');
  const revoke = await call('/api/kb/access', { method: 'POST', body: { userId: member.data.user.id, role: '' } }, adminToken);
  assert.equal(revoke.status, 200, 'KB administrator can revoke a member role');
  assert.equal((await call('/api/kb/seed', {}, member.data.token)).status, 403, 'revoked member cannot reuse the protected API');
  console.log('kb-api: session-gated seed, explicit roles, revocation, and last-admin guard passed');
} finally {
  proc.kill('SIGTERM');
  await new Promise(resolve => proc.once('exit', resolve));
  fs.rmSync(temp, { recursive: true, force: true });
}
