import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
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
  assert.equal((await call('/api/kb/seed')).status, 401, 'seed endpoint rejects requests without an existing SEGA-CHAT session');
  const credentials = { name: 'KB test admin', saltAuth: hex(16), authKey: hex(32), saltWrap: hex(16), wrappedKeyByPass: 'w:' + hex(32), codeProofSalt: hex(16), codeProof: hex(32), codeSalt: hex(16), wrappedKeyByCode: 'k:' + hex(32) };
  const setup = await call('/api/setup', { method: 'POST', body: credentials });
  assert.equal(setup.status, 200, 'setup creates first SEGA-CHAT session');
  const seeded = await call('/api/kb/seed', {}, setup.data.token);
  assert.equal(seeded.status, 200);
  assert.equal(seeded.data.rows.length, 141);
  assert.equal(seeded.data.rows[0].id, 'ЦТНД.672661.013');
  console.log('kb-api: seed access is session-gated; authenticated request returns 141 records');
} finally {
  proc.kill('SIGTERM');
  await new Promise(resolve => proc.once('exit', resolve));
  fs.rmSync(temp, { recursive: true, force: true });
}
