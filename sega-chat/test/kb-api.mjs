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
