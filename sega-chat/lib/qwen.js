'use strict';

// Official Alibaba Cloud Model Studio (Qwen) OpenAI-compatible API client.
// Credentials remain server-side. The chat endpoint is deliberately gated on
// an explicit confirmation that Free Quota Only is enabled in the provider console.
const https = require('node:https');
const MAX_RESPONSE = 2 * 1024 * 1024;
const MODEL_CACHE_MS = 5 * 60 * 1000;
const ALLOWED_HOSTS = new Set([
  'dashscope.aliyuncs.com',
  'dashscope-intl.aliyuncs.com',
  'dashscope-us.aliyuncs.com',
  'cn-hongkong.dashscope.aliyuncs.com'
]);
const REGION_SUFFIXES = [
  '.cn-beijing.maas.aliyuncs.com', '.ap-southeast-1.maas.aliyuncs.com',
  '.us-east-1.maas.aliyuncs.com', '.ap-northeast-1.maas.aliyuncs.com',
  '.eu-central-1.maas.aliyuncs.com', '.cn-hongkong.maas.aliyuncs.com'
];

function normalizeBase(raw) {
  let url;
  try { url = new URL(String(raw || 'https://dashscope-intl.aliyuncs.com').trim()); }
  catch (_) { throw new Error('QWEN_API_BASE_URL должен быть корректным HTTPS URL'); }
  const host = url.hostname.toLowerCase();
  const workspaceHost = REGION_SUFFIXES.some(suffix => host.endsWith(suffix)
    && host.length > suffix.length && /^[a-z0-9-]+$/.test(host.slice(0, -suffix.length)));
  if (url.protocol !== 'https:' || url.username || url.password || (!ALLOWED_HOSTS.has(host) && !workspaceHost)) {
    throw new Error('Для Qwen разрешены только официальные HTTPS endpoints Alibaba Cloud Model Studio');
  }
  if (url.search || url.hash || (url.pathname !== '/' && url.pathname !== ''
    && url.pathname !== '/compatible-mode/v1' && url.pathname !== '/api/v1')) {
    throw new Error('QWEN_API_BASE_URL задаётся без произвольного пути, параметров и фрагмента');
  }
  return url.origin;
}

function httpJson(apiKey, base, method, route, body) {
  return new Promise((resolve, reject) => {
    let target;
    try { target = new URL(route, base); }
    catch (_) { reject(new Error('Некорректный endpoint Qwen')); return; }
    const payload = body === undefined ? null : Buffer.from(JSON.stringify(body));
    const headers = { Accept: 'application/json', Authorization: 'Bearer ' + apiKey,
      'User-Agent': 'SEGA-CHAT-Qwen-API' };
    if (payload) { headers['Content-Type'] = 'application/json'; headers['Content-Length'] = String(payload.length); }
    const req = https.request({ hostname: target.hostname, path: target.pathname + target.search,
      method, headers, timeout: 60000 }, res => {
      const parts = []; let length = 0;
      res.on('data', chunk => {
        length += chunk.length;
        if (length > MAX_RESPONSE) { res.destroy(new Error('Ответ Qwen API слишком большой')); return; }
        parts.push(chunk);
      });
      res.on('end', () => {
        const text = Buffer.concat(parts).toString('utf8');
        let data;
        try { data = text ? JSON.parse(text) : {}; }
        catch (_) { reject(new Error('Qwen API вернул некорректный JSON')); return; }
        if (res.statusCode < 200 || res.statusCode >= 300) {
          const detail = data && (data.message || data.error && (data.error.message || data.error))
            || `Qwen API ответил HTTP ${res.statusCode}`;
          const error = new Error(String(detail).slice(0, 500));
          error.statusCode = Number(res.statusCode) || 502;
          error.code = data && data.code || data && data.error && data.error.code || '';
          error.traceId = res.headers['x-dashscope-request-id'] || res.headers['x-request-id'] || '';
          error.retryAfter = Number(res.headers['retry-after']) || 0;
          reject(error); return;
        }
        resolve(data);
      });
      res.on('error', reject);
    });
    req.on('timeout', () => req.destroy(new Error('Истекло время ожидания ответа Qwen API')));
    req.on('error', reject);
    if (payload) req.write(payload);
    req.end();
  });
}

function createQwenService(options = {}) {
  const getKey = typeof options.getKey === 'function' ? options.getKey
    : () => String(options.apiKey === undefined ? process.env.DASHSCOPE_API_KEY || '' : options.apiKey).trim();
  const getBase = typeof options.getBaseUrl === 'function' ? options.getBaseUrl
    : () => options.baseUrl === undefined ? process.env.QWEN_API_BASE_URL || 'https://dashscope-intl.aliyuncs.com'
      : options.baseUrl;
  const request = options.request || httpJson;
  const quotaGuard = typeof options.freeQuotaOnly === 'function' ? options.freeQuotaOnly
    : () => options.freeQuotaOnly === undefined ? process.env.QWEN_FREE_QUOTA_ONLY === '1' : !!options.freeQuotaOnly;
  let cachedModels = null, modelsAt = 0;

  function config() {
    const key = String(getKey() || '').trim();
    if (!key) return { key: '', base: '', valid: false };
    try { return { key, base: normalizeBase(getBase()), valid: true }; }
    catch (error) { return { key, base: '', valid: false, configError: error.message }; }
  }
  function keyOrThrow() {
    const c = config();
    if (!c.key) { const e = new Error('Qwen API не настроен. Задайте DASHSCOPE_API_KEY на сервере.'); e.notConfigured = true; throw e; }
    if (!c.valid) { const e = new Error(c.configError); e.configInvalid = true; throw e; }
    return c;
  }
  async function models(force = false) {
    const c = config();
    if (!c.key) return { configured: false, freeQuotaOnly: !!quotaGuard(), models: [] };
    if (!c.valid) { const e = new Error(c.configError); e.configInvalid = true; throw e; }
    if (!force && cachedModels && Date.now() - modelsAt < MODEL_CACHE_MS)
      return { configured: true, freeQuotaOnly: !!quotaGuard(), models: cachedModels };
    const query = new URLSearchParams({ providers: 'qwen', supports: 'inference', page_size: '100', language: 'en-US' });
    const response = await request(c.key, c.base, 'GET', '/api/v1/models?' + query.toString());
    const rows = Array.isArray(response && response.output && response.output.models) ? response.output.models
      : Array.isArray(response && response.models) ? response.models
        : Array.isArray(response && response.data) ? response.data : [];
    const clean = rows.filter(row => row && typeof (row.model || row.id) === 'string')
      .filter(row => !row.provider || String(row.provider).toLowerCase() === 'qwen')
      .filter(row => !Array.isArray(row.capabilities) || !row.capabilities.length
        || row.capabilities.some(cap => /^(tg|text_generation|text-generation)$/i.test(String(cap))))
      .map(row => {
        const id = String(row.model || row.id).trim();
        return { id, name: String(row.display_name || row.name || id).slice(0, 160),
          owned_by: String(row.provider || 'Qwen').slice(0, 100) };
      }).filter(row => row.id && row.id.length <= 160 && /^[\p{L}\p{N}._:/-]+$/u.test(row.id))
      .slice(0, 500);
    cachedModels = clean; modelsAt = Date.now();
    return { configured: true, freeQuotaOnly: !!quotaGuard(), models: clean };
  }
  async function chat(input = {}) {
    if (!quotaGuard()) {
      const error = new Error('Для защиты от списаний сначала включите Free Quota Only для выбранной модели в Alibaba Cloud Model Studio и задайте QWEN_FREE_QUOTA_ONLY=1 на сервере.');
      error.freeQuotaGuardRequired = true; throw error;
    }
    const c = keyOrThrow();
    const model = String(input.model || '').trim();
    if (!model || model.length > 160 || !/^[\p{L}\p{N}._:/-]+$/u.test(model))
      throw new Error('Выберите модель Qwen из списка');
    const messages = input.messages;
    if (!Array.isArray(messages) || messages.length < 1 || messages.length > 40)
      throw new Error('В чате должно быть от 1 до 40 сообщений');
    const normalized = []; let total = 0;
    for (const message of messages) {
      if (!message || !['user', 'assistant'].includes(message.role) || typeof message.content !== 'string')
        throw new Error('Некорректное сообщение чата');
      const content = message.content.trim();
      if (!content || content.length > 12000) throw new Error('Сообщение пустое или превышает 12 000 символов');
      total += content.length;
      if (total > 48000) throw new Error('История этого запроса превышает 48 000 символов');
      normalized.push({ role: message.role, content });
    }
    const result = await request(c.key, c.base, 'POST', '/compatible-mode/v1/chat/completions', {
      model, messages: normalized, max_tokens: 2048, enable_thinking: false
    });
    const raw = result && Array.isArray(result.choices) && result.choices[0]
      && result.choices[0].message && result.choices[0].message.content;
    const content = typeof raw === 'string' ? raw
      : Array.isArray(raw) ? raw.filter(x => x && x.type === 'text').map(x => x.text || '').join('') : '';
    if (!content) throw new Error('Qwen API вернул пустой ответ');
    return { model: String(result.model || model).slice(0, 160), content: content.slice(0, 12000) };
  }
  function status() {
    const c = config();
    return { configured: !!c.key && c.valid, freeQuotaOnly: !!quotaGuard(),
      ...(c.configError ? { configError: c.configError } : {}) };
  }
  return { status, models, chat };
}

module.exports = { createQwenService, normalizeBase };
