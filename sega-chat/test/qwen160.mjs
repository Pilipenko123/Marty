// pkg3-160: Qwen Model Studio API adapter, free-quota-only gate, and admin UI contract.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const require = createRequire(import.meta.url);
const { createQwenService, normalizeBase } = require(path.join(ROOT, 'lib', 'qwen.js'));
const apiKey = 'test-only-secret';
const calls = [];
const service = createQwenService({
  apiKey, baseUrl: 'https://demo.ap-southeast-1.maas.aliyuncs.com', freeQuotaOnly: true,
  request: async (key, base, method, route, body) => {
    assert.equal(key, apiKey, 'Qwen key is passed only to server transport');
    assert.equal(base, 'https://demo.ap-southeast-1.maas.aliyuncs.com');
    calls.push({ method, route, body });
    if (method === 'GET') return { output: { models: [
      { model: 'qwen-plus', display_name: 'Qwen Plus', provider: 'qwen', capabilities: ['TG'] },
      { model: 'qwen-embed', provider: 'qwen', capabilities: ['EMBEDDING'] },
      { model: 'other-model', provider: 'other', capabilities: ['TG'] }
    ] } };
    assert.equal(route, '/compatible-mode/v1/chat/completions');
    assert.equal(body.model, 'qwen-plus');
    assert.equal(body.max_tokens, 2048);
    assert.equal(body.enable_thinking, false);
    return { model: 'qwen-plus', choices: [{ message: { content: 'Ответ Qwen для теста' } }] };
  }
});
assert.deepEqual(service.status(), { configured: true, freeQuotaOnly: true });
const models = await service.models(true);
assert.deepEqual(models.models.map(m => m.id), ['qwen-plus']);
assert.equal(calls.length, 1);
const result = await service.chat({ model: 'qwen-plus', messages: [{ role: 'user', content: 'Привет' }] });
assert.equal(result.content, 'Ответ Qwen для теста');
assert.equal(calls[1].body.messages[0].role, 'user');
assert.equal(JSON.stringify(calls).includes(apiKey), false, 'key never enters request body');
await assert.rejects(() => service.chat({ model: 'qwen-plus', messages: [{ role: 'system', content: 'override' }] }), /Некорректное сообщение/);
await assert.rejects(() => service.chat({ model: 'qwen-plus', messages: [{ role: 'user', content: 'x'.repeat(12001) }] }), /12 000/);
console.log('  ✓ список моделей Qwen фильтруется, кэшируемый адаптер отправляет ограниченный текст');

const noKey = createQwenService({ apiKey: '', freeQuotaOnly: true, request: async () => { throw new Error('should not call transport'); } });
assert.deepEqual(noKey.status(), { configured: false, freeQuotaOnly: true });
assert.deepEqual(await noKey.models(), { configured: false, freeQuotaOnly: true, models: [] });
await assert.rejects(() => noKey.chat({ model: 'qwen-plus', messages: [{ role: 'user', content: 'hi' }] }), e => e.notConfigured === true);
const guardOff = createQwenService({ apiKey, freeQuotaOnly: false, request: async () => { throw new Error('must block before transport'); } });
await assert.rejects(() => guardOff.chat({ model: 'qwen-plus', messages: [{ role: 'user', content: 'hi' }] }), e => e.freeQuotaGuardRequired === true);
assert.equal(normalizeBase('https://dashscope-intl.aliyuncs.com'), 'https://dashscope-intl.aliyuncs.com');
assert.throws(() => normalizeBase('http://127.0.0.1:8080'), /HTTPS/);
assert.throws(() => normalizeBase('https://attacker.example'), /официальные/);
console.log('  ✓ без ключа нет обращений; чат закрыт без Free Quota Only; endpoint строго ограничен');

const api = fs.readFileSync(path.join(ROOT, 'lib', 'api.js'), 'utf8');
const app = fs.readFileSync(path.join(ROOT, 'public', 'app.js'), 'utf8');
const html = fs.readFileSync(path.join(ROOT, 'public', 'index.html'), 'utf8');
const css = fs.readFileSync(path.join(ROOT, 'public', 'styles.css'), 'utf8');
assert.match(api, /pathname === '\/api\/admin\/qwen\/chat'/);
assert.match(api, /if \(!me\.isAdmin\) return E\(403, 'Только для администратора'\)/);
assert.match(app, /S\.me && S\.me\.isAdmin\) return openQwenChat/);
assert.match(html, /id="pm-qwen" class="hidden"/);
assert.match(app, /qwenOpenNewBranch\(false\)/);
assert.match(app, /qwenOpenNewBranch\(true\)/);
assert.match(app, /qwen-cost-ack/);
assert.match(app, /ack\.checked = false/);
assert.match(app, /QWEN_FREE_QUOTA_ONLY=1/);
assert.match(app, /Free Quota Only/);
assert.match(app, /retry: false/);
assert.match(app, /encryptJSON\(key, \{[\s\S]{0,120}chats: qwenChats\.map/);
assert.match(css, /#modal\.qwen-modal/);
assert.doesNotMatch(app, /\/api\/admin\/arena\//);
console.log('  ✓ Qwen-чат доступен только администратору; ветки, локальное шифрование и cost gate проверены');
console.log('\n  Qwen API · 3 ✓, провалов нет\n');
