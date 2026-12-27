'use strict';
/**
 * Хранение в Yandex Database (бессерверный режим, Document API).
 *
 * Данные разложены по мелким записям, чтобы облачная функция при запуске
 * читала считанные килобайты, а не всю переписку:
 *
 *   ('meta','root')            общие настройки, счётчики и присутствие
 *   ('user', <id>)             карточка участника (без аватара)
 *   ('av',   <id>)             аватар (зашифрован, качается отдельно)
 *   ('chat', <id>)             чат: состав, ключи, название
 *   ('cstat',<id>)             счётчики чата: сообщений, байт, последний seq
 *   ('sess', <токен>)          сессия
 *   ('m#<чат>', <seq>|<id>)    сообщение
 *   ('mid',  <id>)             указатель «сообщение -> чат» для быстрых ссылок
 *   ('chg',  <отметка>|<id>)   журнал мелких изменений (реакции, правки, удаления)
 *   ('arcidx',<файл>)          запись об архиве
 *   ('arc',  <файл>)           сам архив
 *
 * Длинные записи режутся на куски: <ключ>, <ключ>#1, <ключ>#2 …
 */

const crypto = require('crypto');
const { Ydb, YdbError, S, N, str, num } = require('./ydb');
const { emptyDb, migrate } = require('./model');

const CHUNK = 48000;               // символов в одном куске
const pad = (n) => String(Math.max(0, Math.floor(Number(n) || 0))).padStart(12, '0');
const pad16 = (n) => String(Math.max(0, Math.floor(Number(n) || 0))).padStart(16, '0');
const msgSk = (m) => pad(m.seq) + '|' + m.id;
const K = (pk, sk) => ({ pk: S(pk), sk: S(sk) });

// Журнал мелких изменений (реакция, правка, удаление одного сообщения) живёт
// в отдельном разделе 'chg' и хранится сутки: браузер вместо перечитывания всей
// истории спрашивает только то, что поменялось с прошлого опроса.
const CHG_TTL = Number(process.env.CHANGE_TTL || 24 * 60 * 60 * 1000);
const CHG_LIMIT = 200;             // сколько записей журнала отдаём за один опрос

function createYdbStore(opts = {}) {
  const table = opts.table || process.env.YDB_TABLE || 'sega_chat';
  const ydb = opts.client || new Ydb(opts);
  const presenceEvery = Number(opts.presenceEvery || process.env.PRESENCE_EVERY || 60000);

  let db = null;                  // переживает вызовы функции, пока экземпляр «тёплый»
  let cache = { dv: -1, sv: -1, rv: -1, zv: -1 };
  // pkg3-40: тёплый кэш сессий — пустой опрос больше не ходит в базу за токеном.
  // Кэш сбрасывается по счётчику «zv» в мете (растёт при любой записи/удалении
  // сессии), поэтому выход на соседнем экземпляре доезжает сюда к следующему запросу.
  let sessCache = new Map();      // токен -> { v, at }
  const SESS_TTL = Number(process.env.SESS_CACHE_MS || 5 * 60 * 1000);
  let lastSeq = {};               // чат -> последний seq (чтобы не опрашивать пустое)
  let chunkK = new Map();         // сколько кусков у записи
  let loadedFull = new Set();
  let presence = {};              // uid -> { s: заходил, a: активен }
  let presenceWritten = 0;
  let snap = null;
  let pend = null;
  let opened = false;

  const fresh = () => ({
    dropMsg: [], dropChats: [], dropUsers: [], dropSessions: [],
    avatars: new Set(), presence: false, maxSeq: {}, changes: []
  });
  const ck = (pk, sk) => pk + '\u0000' + sk;

  // ------------------------------------------------------------- куски
  function slice(text) {
    const out = [];
    for (let i = 0; i < text.length; i += CHUNK) out.push(text.slice(i, i + CHUNK));
    return out.length ? out : [''];
  }
  async function putDoc(pk, sk, obj, extra) {
    const parts = slice(JSON.stringify(obj));
    const prev = chunkK.get(ck(pk, sk)) || 1;
    await Promise.all(parts.map((p, i) => ydb.put(table, Object.assign(
      { pk: S(pk), sk: S(i ? sk + '#' + i : sk), d: S(p) },
      i === 0 ? Object.assign({ k: N(parts.length) }, extra || {}) : {}
    ))));
    for (let i = parts.length; i < prev; i++) await ydb.del(table, K(pk, sk + '#' + i)).catch(() => {});
    chunkK.set(ck(pk, sk), parts.length);
  }
  async function delDoc(pk, sk) {
    const k = chunkK.get(ck(pk, sk)) || 1;
    await ydb.del(table, K(pk, sk));
    for (let i = 1; i < k; i++) await ydb.del(table, K(pk, sk + '#' + i)).catch(() => {});
    chunkK.delete(ck(pk, sk));
  }
  /** Удалить запись, число кусков которой неизвестно. */
  async function delByPrefix(pk, prefix) {
    const items = await ydb.queryAll(table, {
      KeyConditionExpression: 'pk = :p AND begins_with(sk, :s)',
      ExpressionAttributeValues: { ':p': S(pk), ':s': S(prefix) },
      ProjectionExpression: 'pk, sk'
    });
    for (const it of items) await ydb.del(table, K(pk, str(it.sk)));
    chunkK.delete(ck(pk, prefix));
  }
  /**
   * Собрать документы из строк с кусками. Порядок строк из базы может быть любым
   * (YDB отдаёт ключи лексикографически: «#10» раньше «#2»), поэтому куски
   * расставляем по их номерам, а не по порядку прихода.
   */
  function parseDocs(items, pk) {
    const map = new Map();
    for (const it of items) {
      const sk = str(it.sk);
      const h = sk.lastIndexOf('#');
      const isPart = h > 0 && /^\d+$/.test(sk.slice(h + 1));
      const base = isPart ? sk.slice(0, h) : sk;
      const idx = isPart ? Number(sk.slice(h + 1)) : 0;
      let d = map.get(base);
      if (!d) { d = { sk: base, k: 1, parts: new Map(), item: it }; map.set(base, d); }
      if (idx === 0) { d.k = num(it.k) || 1; d.item = it; }
      d.parts.set(idx, str(it.d) || '');
    }
    const docs = [];
    for (const d of map.values()) {
      if (!d.parts.has(0)) continue;             // осиротевшие куски без головы — мимо
      if (pk) chunkK.set(ck(pk, d.sk), d.k);
      let text = '';
      for (let i = 0; i < d.k; i++) text += d.parts.get(i) || '';
      let value = null;
      try { value = JSON.parse(text); } catch (e) { value = null; }
      if (value !== null) docs.push({ sk: d.sk, item: d.item, value });
    }
    docs.sort((a, b) => (a.sk < b.sk ? -1 : a.sk > b.sk ? 1 : 0));
    return docs;
  }
  const queryPk = (pk, extra) => ydb.queryAll(table, Object.assign({
    KeyConditionExpression: 'pk = :p', ExpressionAttributeValues: { ':p': S(pk) }
  }, extra || {}));
  /** Читает документ целиком по точным ключам кусков (порядок выдачи базы не важен). */
  async function readDocParts(pk, sk) {
    const exact = s => ydb.queryAll(table, {
      KeyConditionExpression: 'pk = :p AND sk = :s',
      ExpressionAttributeValues: { ':p': S(pk), ':s': S(s) }
    });
    const head = await exact(sk);
    if (!head.length) return null;
    const k = num(head[0].k) || 1;
    let text = str(head[0].d) || '';
    for (let i = 1; i < k; i++) {
      const row = await exact(sk + '#' + i);
      text += row.length ? (str(row[0].d) || '') : '';
    }
    return text;
  }
  async function readDocJson(pk, sk) {
    const text = await readDocParts(pk, sk);
    if (text == null) return null;
    try { return JSON.parse(text); } catch (e) { return null; }
  }
  async function countParts(pk, sk) {
    const head = await ydb.queryAll(table, {
      KeyConditionExpression: 'pk = :p AND sk = :s',
      ExpressionAttributeValues: { ':p': S(pk), ':s': S(sk) }
    });
    return head.length ? (num(head[0].k) || 1) : 0;
  }

  // ------------------------------------------------------------- отпечатки
  function userDoc(u) {
    const o = {};
    for (const k of Object.keys(u)) if (k !== 'avatar' && k !== 'lastSeen' && k !== 'activeAt') o[k] = u[k];
    return o;
  }
  const userFp = (u) => JSON.stringify(userDoc(u));
  const msgFp = (m) => `${m.seq}|${m.parent || ''}|${m.quote || ''}|${m.rev || 0}|${m.editedAt || 0}`;
  const coreFp = () => JSON.stringify({ v: db.version, c: db.createdAt, r: db.room, s: db.serverSecret, u: db.upBytes || 0,
    // pkg3-45: приглашения, политика блокировок и журнал живут в общей записи,
    // иначе в облачном режиме они терялись бы между экземплярами и перезапусками
    i: db.invites, p: db.invitePolicy, l: db.adminLog, e: db.emergencyRegUntil || 0,
    // pkg3-49: связи «Приглашенные» и запросы-согласия тоже должны жить в облачной
    // записи — раньше они держались только в памяти экземпляра и терялись при
    // перезапуске функции (в файле связи восстанавливались из invitedBy, а вот
    // принятые запросы и нерешённые запросы исчезали бесследно)
    b: db.bonds, q: db.bondReqs, x49: !!db.dmSaved49,
    kbAccess: db.kbAccess || {}, kbAdminId: db.kbAdminId || null,
    kbCounters: db.kbCounters || { detail: null, assembly: null, groupIncrement: 2 },
    kbImportState: db.kbImportState || { status: 'empty' }, kbRevision: db.kbRevision || 0 });

  function takeSnapshot() {
    return {
      users: new Map(db.users.map(u => [u.id, userFp(u)])),
      chats: new Map(db.chats.map(c => [c.id, JSON.stringify(c)])),
      archives: new Set(db.archives.map(a => a.file)),
      kbItems: new Map((db.kbItems || []).map(item => [item.id, JSON.stringify(item)])),
      kbUsages: new Map((db.kbUsages || []).map(usage => [usage.id, JSON.stringify(usage)])),
      kbAudit: new Map((db.kbAudit || []).map(entry => [entry.id, JSON.stringify(entry)])),
      kbIssues: new Map((db.kbIssues || []).map(entry => [entry.id, JSON.stringify(entry)])),
      kbLegacyMap: new Map((db.kbLegacyMap || []).map(entry => [entry.id, JSON.stringify(entry)])),
      sessions: new Map(),
      messages: new Map(),
      stats: new Map(Object.entries(db.stats.chats).map(([k, v]) => [k, Object.assign({}, v)])),
      core: coreFp(), seq: db.seq, gen: db.gen, chg: db.chg || 0, dv: cache.dv, sv: cache.sv
    };
  }

  // ------------------------------------------------------------- загрузка
  async function initMeta() {
    const core = { version: 3, createdAt: Date.now(), room: null, serverSecret: crypto.randomBytes(32).toString('hex') };
    try {
      await ydb.put(table, { pk: S('meta'), sk: S('root'), d: S(JSON.stringify(core)), k: N(1), seq: N(0), gen: N(0), rev: N(0), chg: N(0), dv: N(0), sv: N(0), zv: N(0), pres: S('{}') },
        { ConditionExpression: 'attribute_not_exists(pk)' });
    } catch (e) {
      if (!(e instanceof YdbError) || !e.conditionFailed) throw e;
    }
    return (await ydb.get(table, K('meta', 'root'))).Item;
  }

  async function loadDirectory() {
    db.users = parseDocs(await queryPk('user'), 'user').map(d => d.value);
    db.chats = parseDocs(await queryPk('chat'), 'chat').map(d => d.value);
    db.archives = parseDocs(await queryPk('arcidx'), 'arcidx').map(d => d.value)
      .sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0));
    db.kbItems = parseDocs(await queryPk('kbitem'), 'kbitem').map(d => d.value);
    db.kbUsages = parseDocs(await queryPk('kbusage'), 'kbusage').map(d => d.value);
    db.kbAudit = parseDocs(await queryPk('kbaudit'), 'kbaudit').map(d => d.value);
    db.kbIssues = parseDocs(await queryPk('kbissue'), 'kbissue').map(d => d.value);
    db.kbLegacyMap = parseDocs(await queryPk('kbmap'), 'kbmap').map(d => d.value);
  }

  async function loadStats() {
    const items = await queryPk('cstat');
    const chats = {}; let bytes = 0, count = 0;
    lastSeq = {};
    for (const it of items) {
      const id = str(it.sk);
      const rec = { n: num(it.n), b: num(it.b), t: num(it.t) };
      chats[id] = rec; lastSeq[id] = num(it.ls);
      bytes += rec.b; count += rec.n;
    }
    db.stats = { bytes, count, chats };
  }

  async function load() {
    pend = fresh();
    store.dirty = false;

    // таблицу не проверяем каждый раз: если её нет, база сама скажет об этом
    let m;
    try {
      m = (await ydb.get(table, K('meta', 'root'))).Item;
    } catch (e) {
      if (!e || !e.notFound) throw e;
      await ydb.ensureTable(table);
      opened = true;
      m = null;
    }
    if (!m) m = await initMeta();

    // «поколение восстановления»: если таблицу целиком заменили из копии,
    // все кэши экземпляра (справочник, сообщения, аватары) больше не верны
    const rvNow = num(m.rv);
    if (cache.rv !== rvNow) {
      db = null; chunkK = new Map(); loadedFull = new Set(); lastSeq = {};
      presence = {}; snap = null; sessCache = new Map();
      cache = { dv: -1, sv: -1, rv: rvNow, zv: -1 };
    }

    if (!db) db = emptyDb();
    const core = JSON.parse(str(m.d) || '{}');
    db.version = core.version || 3;
    db.createdAt = core.createdAt || Date.now();
    db.room = core.room || null;
    db.serverSecret = core.serverSecret || crypto.randomBytes(32).toString('hex');
    db.upBytes = Number(core.upBytes) || 0;   // занятый объём загрузок переживает холодный старт
    // pkg3-45: приглашения, политика и журнал приезжают вместе с общей записью
    if (Array.isArray(core.invites)) db.invites = core.invites;
    if (core.invitePolicy && typeof core.invitePolicy === 'object') {
      db.invitePolicy = Object.assign({ globalOff: false, blockedUsers: [], blockedChats: [] }, core.invitePolicy);
    }
    if (Array.isArray(core.adminLog)) db.adminLog = core.adminLog;
    if (typeof core.emergencyRegUntil === 'number') db.emergencyRegUntil = core.emergencyRegUntil;
    // pkg3-49: связи «Приглашенные» и запросы-согласия возвращаются из облачной записи
    if (Array.isArray(core.bonds)) db.bonds = core.bonds;
    if (Array.isArray(core.bondReqs)) db.bondReqs = core.bondReqs;
    db.dmSaved49 = !!core.dmSaved49;
    if (core.kbAccess && typeof core.kbAccess === 'object' && !Array.isArray(core.kbAccess)) db.kbAccess = core.kbAccess;
    if (typeof core.kbAdminId === 'string') db.kbAdminId = core.kbAdminId;
    if (core.kbCounters && typeof core.kbCounters === 'object') db.kbCounters = core.kbCounters;
    if (core.kbImportState && typeof core.kbImportState === 'object') db.kbImportState = core.kbImportState;
    db.kbRevision = Number.isSafeInteger(core.kbRevision) && core.kbRevision >= 0 ? core.kbRevision : 0;
    db.seq = num(m.seq);
    db.gen = num(m.gen);
    db.chg = num(m.chg);
    presence = JSON.parse(str(m.pres) || '{}');

    const dv = num(m.dv), sv = num(m.sv);
    if (process.env.YDB_DEBUG) console.error(`[ydb] load dv=${dv} cache=${cache.dv} sv=${sv}/${cache.sv}`);
    const cold = cache.dv !== dv;
    if (cold) { await loadDirectory(); cache.dv = dv; }
    // pkg3-49: на холодном старте счётчики читаем ДО migrate() — переносу старой
    // базы нужно знать, в каких личных чатах есть история, чтобы сохранить их
    // у обоих участников (иначе старая переписка свалилась бы в «Новые»)
    if (cold || cache.sv !== sv) { await loadStats(); cache.sv = sv; }
    // версия сессий: сдвинулась — значит соседний экземпляр записал или удалил
    // сессию; свой тёплый кэш сбрасываем, чтобы не пустить никого по старому токену
    const zvNow = num(m.zv);
    if (cache.zv !== zvNow) { sessCache = new Map(); cache.zv = zvNow; }

    for (const u of db.users) {
      const p = presence[u.id] || {};
      u.lastSeen = p.s || 0; u.activeAt = p.a || 0;
      delete u.avatar;                       // подгружается по требованию
    }
    db.messages = [];
    db.sessions = {};
    // pkg3-48: приведение старых баз к текущей схеме должно идти и в облачном
    // режиме — раньше migrate() вызывался только файловым хранилищем, из-за чего
    // в облаке не нормализовались политика приглашений и новые коллекции
    migrate(db);
    loadedFull = new Set();
    snap = takeSnapshot();
    return db;
  }

  // ------------------------------------------------------------- сообщения по требованию
  function addMessages(list) {
    const known = new Set(db.messages.map(m => m.id));
    for (const m of list) {
      if (known.has(m.id)) continue;
      db.messages.push(m);
      snap.messages.set(m.id, msgFp(m));
    }
    db.messages.sort((a, b) => a.seq - b.seq);
  }

  async function loadSince(chatIds, since) {
    for (const id of chatIds) {
      if (loadedFull.has(id)) continue;
      if ((lastSeq[id] || 0) <= since) continue;
      const items = await ydb.queryAll(table, {
        KeyConditionExpression: 'pk = :p AND sk > :s',
        ExpressionAttributeValues: { ':p': S('m#' + id), ':s': S(pad(since) + '|~') }
      });
      addMessages(parseDocs(items, 'm#' + id).map(d => d.value));
      if (!since) loadedFull.add(id);
    }
  }

  async function loadChats(chatIds) {
    for (const id of chatIds) {
      if (loadedFull.has(id)) continue;
      addMessages(parseDocs(await queryPk('m#' + id), 'm#' + id).map(d => d.value));
      loadedFull.add(id);
    }
  }

  async function getMessage(id) {
    const ptr = (await ydb.get(table, K('mid', id))).Item;
    if (!ptr) return null;
    const chat = str(ptr.c), seq = num(ptr.s);
    const items = await ydb.queryAll(table, {
      KeyConditionExpression: 'pk = :p AND begins_with(sk, :s)',
      ExpressionAttributeValues: { ':p': S('m#' + chat), ':s': S(pad(seq) + '|' + id) }
    });
    const docs = parseDocs(items, 'm#' + chat);
    if (!docs.length) return null;
    addMessages([docs[0].value]);
    return db.messages.find(m => m.id === id) || null;
  }

  // ------------------------------------------------------------- журнал изменений
  // Одна запись — одно мелкое изменение (реакция, правка, удаление сообщения).
  // Отметка r — время в миллисекундах, поэтому строки сразу лежат по порядку.
  let changeStamp = 0;
  let lastTrim = 0;

  function stamp() {
    changeStamp = Math.max(Date.now(), changeStamp + 1);
    return changeStamp;
  }
  const chgSk = (r, id) => pad16(r) + '|' + id;

  /** Запомнить изменение. Запись в базу произойдёт вместе с остальными в flush(). */
  function pushChange(rec) {
    const r = rec.r || stamp();
    const item = { i: rec.i, c: rec.c, r, d: rec.d ? 1 : 0 };
    pend.changes.push(item);
    db.changes.push(item);
    if (db.changes.length > CHG_LIMIT) db.changes = db.changes.slice(-CHG_LIMIT);
    db.chg = (db.chg || 0) + 1;
    store.dirty = true;
    return item;
  }

  /**
   * Что изменилось после отметки sinceR. Берём с запасом в пару секунд: запись
   * могла лечь в базу чуть позже, чем соседний экземпляр функции сообщил счётчик.
   * Повторная выдача одного и того же изменения безопасна — клиент применяет их
   * как «обновить сообщение», а не «добавить ещё раз».
   */
  async function loadChanges(sinceR, overlap) {
    const from = Math.max(0, Number(sinceR || 0) - Number(overlap || 0));
    const items = await ydb.queryAll(table, {
      KeyConditionExpression: 'pk = :p AND sk > :s',
      ExpressionAttributeValues: { ':p': S('chg'), ':s': S(chgSk(from, '~')) },
      ProjectionExpression: 'pk, sk, d'
    });
    const out = [];
    for (const it of items.slice(0, CHG_LIMIT)) {
      const sk = str(it.sk) || '';
      const bar = sk.indexOf('|');
      if (bar < 0) continue;
      let v = {};
      try { v = JSON.parse(str(it.d) || '{}'); } catch (e) {}
      out.push({ i: sk.slice(bar + 1), c: v.c || null, r: Number(sk.slice(0, bar)), d: v.x ? 1 : 0 });
    }
    out.sort((a, b) => a.r - b.r);
    return out;
  }

  /** Раз в час подчищаем журнал старше суток, чтобы раздел не рос вечно. */
  async function trimChanges() {
    if (Date.now() - lastTrim < 60 * 60 * 1000) return 0;
    lastTrim = Date.now();
    const cut = chgSk(Date.now() - CHG_TTL, '~');
    const items = await ydb.queryAll(table, {
      KeyConditionExpression: 'pk = :p AND sk < :s',
      ExpressionAttributeValues: { ':p': S('chg'), ':s': S(cut) },
      ProjectionExpression: 'pk, sk'
    }).catch(() => []);
    for (const it of items) await ydb.del(table, K('chg', str(it.sk))).catch(() => {});
    return items.length;
  }

  // ------------------------------------------------------------- сохранение
  async function flush(cur) {
    db = cur;
    const jobs = [];
    let dirChanged = false, statsChanged = false, sessChanged = false;

    // участники
    for (const u of db.users) {
      if (snap.users.get(u.id) !== userFp(u)) { jobs.push(() => putDoc('user', u.id, userDoc(u))); dirChanged = true; }
    }
    for (const id of snap.users.keys()) {
      if (!db.users.some(u => u.id === id)) { jobs.push(() => delDoc('user', id)); dirChanged = true; }
    }
    for (const id of pend.dropUsers) {
      delete presence[id]; pend.presence = true;
      jobs.push(() => delByPrefix('av', id));
    }
    // аватары
    for (const u of pend.avatars) {
      jobs.push(() => u.avatar ? putDoc('av', u.id, { a: u.avatar }) : delByPrefix('av', u.id));
    }
    // чаты
    for (const c of db.chats) {
      if (snap.chats.get(c.id) !== JSON.stringify(c)) { jobs.push(() => putDoc('chat', c.id, c)); dirChanged = true; }
    }
    for (const id of snap.chats.keys()) {
      if (!db.chats.some(c => c.id === id)) { jobs.push(() => delDoc('chat', id)); dirChanged = true; }
    }
    // сессии
    for (const [t, s] of Object.entries(db.sessions)) {
      if (snap.sessions.get(t) !== JSON.stringify(s)) { jobs.push(() => ydb.put(table, { pk: S('sess'), sk: S(t), d: S(JSON.stringify(s)), k: N(1) })); sessChanged = true; }
    }
    for (const t of snap.sessions.keys()) if (!db.sessions[t]) { jobs.push(() => ydb.del(table, K('sess', t))); sessChanged = true; }
    for (const t of pend.dropSessions) if (!db.sessions[t]) { jobs.push(() => ydb.del(table, K('sess', t))); sessChanged = true; }
    // сообщения
    for (const m of db.messages) {
      const was = snap.messages.get(m.id);
      const fp = msgFp(m);
      if (was === undefined) {
        jobs.push(() => putDoc('m#' + m.chat, msgSk(m), m));
        jobs.push(() => ydb.put(table, { pk: S('mid'), sk: S(m.id), c: S(m.chat), s: N(m.seq) }));
        pend.maxSeq[m.chat] = Math.max(pend.maxSeq[m.chat] || 0, m.seq);
      } else if (was !== fp) {
        jobs.push(() => putDoc('m#' + m.chat, msgSk(m), m));
      }
    }
    for (const m of pend.dropMsg) {
      jobs.push(() => delDoc('m#' + m.chat, msgSk(m)));
      jobs.push(() => ydb.del(table, K('mid', m.id)));
    }
    for (const id of pend.dropChats) {
      jobs.push(async () => {
        const items = await queryPk('m#' + id, { ProjectionExpression: 'pk, sk' });
        for (const it of items) {
          const sk = str(it.sk);
          await ydb.del(table, K('m#' + id, sk));
          const base = sk.split('#')[0], mid = base.split('|')[1];
          if (mid && !sk.includes('#')) await ydb.del(table, K('mid', mid));
        }
      });
    }
    // архивы
    for (const a of db.archives) if (!snap.archives.has(a.file)) { jobs.push(() => putDoc('arcidx', a.file, a)); dirChanged = true; }
    // удалённые архивы убираем и из индекса, иначе после перечитывания они «воскреснут»
    const aliveFiles = new Set(db.archives.map(a => a.file));
    for (const f of snap.archives) if (!aliveFiles.has(f)) { jobs.push(() => delDoc('arcidx', f)); dirChanged = true; }
    // KB-UZNTECH: карточки, нормализованные связи, журнал и карта миграции живут
    // отдельными документами в той же таблице; не раздуваем общую meta-запись.
    for (const [pk, rows, before] of [
      ['kbitem', db.kbItems || [], snap.kbItems],
      ['kbusage', db.kbUsages || [], snap.kbUsages],
      ['kbaudit', db.kbAudit || [], snap.kbAudit],
      ['kbissue', db.kbIssues || [], snap.kbIssues],
      ['kbmap', db.kbLegacyMap || [], snap.kbLegacyMap]
    ]) {
      const alive = new Set();
      for (const row of rows) {
        const id = String(row.id || '');
        if (!id) continue;
        alive.add(id);
        if (before.get(id) !== JSON.stringify(row)) { jobs.push(() => putDoc(pk, id, row)); dirChanged = true; }
      }
      for (const id of before.keys()) if (!alive.has(id)) { jobs.push(() => delDoc(pk, id)); dirChanged = true; }
    }
    // счётчики чатов
    for (const [id, curSt] of Object.entries(db.stats.chats)) {
      const was = snap.stats.get(id) || { n: 0, b: 0, t: 0 };
      const dn = curSt.n - was.n, dbytes = curSt.b - was.b;
      const ls = pend.maxSeq[id] || 0;
      if (!dn && !dbytes && curSt.t === was.t && !ls && snap.stats.has(id)) continue;
      statsChanged = true;
      const names = { '#n': 'n', '#b': 'b', '#t': 't' };
      const values = { ':dn': N(dn), ':db': N(dbytes), ':t': N(curSt.t || 0) };
      let expr = 'SET #t = :t';
      if (ls) { names['#ls'] = 'ls'; values[':ls'] = N(ls); expr += ', #ls = :ls'; }
      expr += ' ADD #n :dn, #b :db';
      jobs.push(() => ydb.update(table, K('cstat', id), {
        UpdateExpression: expr, ExpressionAttributeNames: names, ExpressionAttributeValues: values
      }));
      lastSeq[id] = Math.max(lastSeq[id] || 0, ls);
    }
    for (const id of snap.stats.keys()) {
      if (!db.stats.chats[id]) { jobs.push(() => ydb.del(table, K('cstat', id))); statsChanged = true; delete lastSeq[id]; }
    }
    for (const id of pend.dropChats) if (!db.stats.chats[id]) jobs.push(() => ydb.del(table, K('cstat', id)));

    // журнал изменений: по одной крошечной строке на реакцию/правку/удаление
    for (const rec of pend.changes) {
      jobs.push(() => ydb.put(table, {
        pk: S('chg'), sk: S(chgSk(rec.r, rec.i)),
        d: S(JSON.stringify({ c: rec.c, x: rec.d ? 1 : 0 })), k: N(1)
      }));
    }

    await runAll(jobs);

    // общая запись: счётчики, настройки, присутствие
    const names = {}, values = {};
    const sets = [], adds = [];
    adds.push('#rev :one'); names['#rev'] = 'rev'; values[':one'] = N(1);
    if (coreFp() !== snap.core) {
      sets.push('#d = :d'); names['#d'] = 'd';
      values[':d'] = S(JSON.stringify({ version: db.version, createdAt: db.createdAt, room: db.room, serverSecret: db.serverSecret, upBytes: db.upBytes || 0,
        invites: db.invites, invitePolicy: db.invitePolicy, adminLog: db.adminLog, emergencyRegUntil: db.emergencyRegUntil || 0,
        bonds: db.bonds, bondReqs: db.bondReqs, dmSaved49: !!db.dmSaved49,
        kbAccess: db.kbAccess || {}, kbAdminId: db.kbAdminId || null,
        kbCounters: db.kbCounters || { detail: null, assembly: null, groupIncrement: 2 },
        kbImportState: db.kbImportState || { status: 'empty' }, kbRevision: db.kbRevision || 0 }));   // KB-UZNTECH settings share the common YDB record
    }
    if (db.seq !== snap.seq) { adds.push('#seq :dseq'); names['#seq'] = 'seq'; values[':dseq'] = N(db.seq - snap.seq); }
    if (db.gen !== snap.gen) { adds.push('#gen :dgen'); names['#gen'] = 'gen'; values[':dgen'] = N(db.gen - snap.gen); }
    if ((db.chg || 0) !== (snap.chg || 0)) { adds.push('#chg :dchg'); names['#chg'] = 'chg'; values[':dchg'] = N((db.chg || 0) - (snap.chg || 0)); }
    if (dirChanged) { adds.push('#dv :one'); names['#dv'] = 'dv'; }
    if (statsChanged) { adds.push('#sv :one'); names['#sv'] = 'sv'; }
    if (sessChanged) { adds.push('#zv :one'); names['#zv'] = 'zv'; }   // pkg3-40: версия сессий — соседние экземпляры сбросят свои кэши
    const wantPresence = pend.presence && Date.now() - presenceWritten > presenceEvery;
    if (wantPresence) {
      for (const u of db.users) presence[u.id] = { s: u.lastSeen || 0, a: u.activeAt || 0 };
      sets.push('#pres = :pres'); names['#pres'] = 'pres'; values[':pres'] = S(JSON.stringify(presence));
      presenceWritten = Date.now();
    }
    const expr = (sets.length ? 'SET ' + sets.join(', ') + ' ' : '') + 'ADD ' + adds.join(', ');
    const r = await ydb.update(table, K('meta', 'root'), {
      UpdateExpression: expr, ExpressionAttributeNames: names, ExpressionAttributeValues: values,
      ReturnValues: 'UPDATED_NEW'
    });
    const back = r.Attributes || {};
    if (process.env.YDB_DEBUG) console.error(`[ydb] flush dir=${dirChanged} stats=${statsChanged} back=${JSON.stringify(back)} snap.dv=${snap.dv} users=${db.users.length}`);
    if (back.seq !== undefined) db.seq = num(back.seq);
    if (back.gen !== undefined) db.gen = num(back.gen);
    if (back.chg !== undefined) db.chg = num(back.chg);   // счётчик могли сдвинуть соседи — берём итог из базы
    if (sessChanged) {
      // мы сами меняли сессии: тёплый кэш больше не достоверен, а версию берём из базы
      sessCache = new Map();
      cache.zv = back.zv !== undefined ? num(back.zv) : -1;
    }
    // если счётчик версии сдвинулся не только нами — при следующем запросе перечитаем
    cache.dv = dirChanged ? (num(back.dv) === snap.dv + 1 ? num(back.dv) : -1) : cache.dv;
    cache.sv = statsChanged ? (num(back.sv) === snap.sv + 1 ? num(back.sv) : -1) : cache.sv;
    snap = takeSnapshot();
    pend = fresh();
    store.dirty = false;
  }

  /** Выполнить задания небольшими пачками, чтобы не открывать сотни соединений. */
  async function runAll(jobs, width = 8) {
    for (let i = 0; i < jobs.length; i += width) {
      await Promise.all(jobs.slice(i, i + width).map(f => f()));
    }
  }

  // ------------------------------------------------------------- интерфейс
  const store = {
    name: 'ydb',
    dirty: false,
    table, client: ydb,

    async open() { await ydb.ensureTable(table); opened = true; },

    /**
     * Атомно занять номер сообщения: счётчик живёт в мете и увеличивается
     * операцией ADD на стороне базы — два «тёплых» экземпляра функции
     * физически не могут выдать один seq двум сообщениям.
     */
    async reserveSeq() {
      const r = await ydb.update(table, K('meta', 'root'), {
        UpdateExpression: 'ADD #s :n',
        ExpressionAttributeNames: { '#s': 'seq' },
        ExpressionAttributeValues: { ':n': N(1) },
        ReturnValues: 'UPDATED_NEW'
      });
      db.seq = Math.max(db.seq, num(r.Attributes && r.Attributes.seq));
      return db.seq;
    },
    load, flush, loadSince, loadChats, getMessage,
    pushChange, loadChanges, trimChanges,
    async reserveKbImport(sourceHash, ttlMs = 120000) {
      const now = Date.now();
      try {
        await ydb.put(table, { pk: S('kbctl'), sk: S('import-lock'), hash: S(sourceHash), expires: N(now + ttlMs) }, {
          ConditionExpression: 'attribute_not_exists(pk) OR #exp < :now',
          ExpressionAttributeNames: { '#exp': 'expires' }, ExpressionAttributeValues: { ':now': N(now) }
        });
        return true;
      } catch (error) {
        if (error instanceof YdbError && error.conditionFailed) return false;
        throw error;
      }
    },
    async reserveKbRestore(sourceHash, ttlMs = 120000) {
      return store.reserveKbImport('restore:' + String(sourceHash || ''), ttlMs);
    },
    async releaseKbWriteLock(sourceHash) {
      try {
        await ydb.del(table, K('kbctl', 'import-lock'), {
          ConditionExpression: '#hash = :hash',
          ExpressionAttributeNames: { '#hash': 'hash' }, ExpressionAttributeValues: { ':hash': S(sourceHash) }
        });
        return true;
      } catch (error) {
        if (error instanceof YdbError && error.conditionFailed) return false;
        throw error;
      }
    },
    /** Distributed compare-and-swap counter. A cancelled form never calls this. */
    async getKbNumberState(type) {
      if (!['detail', 'assembly'].includes(type)) throw new Error('Недопустимый тип счётчика КБ');
      const item = (await ydb.get(table, K('kbctl', 'counter-' + type))).Item;
      if (!item) return null;
      return { group: num(item.g), sequence: num(item.s), groupIncrement: 2 };
    },
    /**
     * Уникальная атомарная бронь ручного обозначения КБ. Это не счётчик:
     * номер не вычисляется и запись сохраняется после создания карточки.
     */
    async claimKbDesignation(designation) {
      const value = String(designation || '');
      if (!/^ЦТНД\.672661\.\d{3}$/.test(value)) throw new Error('Недопустимый формат обозначения основного изделия');
      const key = 'designation-' + crypto.createHash('sha256').update(value).digest('hex');
      try {
        await ydb.put(table, { pk: S('kbctl'), sk: S(key), designation: S(value), createdAt: N(Date.now()) }, {
          ConditionExpression: 'attribute_not_exists(pk)'
        });
        return true;
      } catch (error) {
        if (error instanceof YdbError && error.conditionFailed) return false;
        throw error;
      }
    },
    async setKbNumberState(type, expected, next) {
      if (!['detail', 'assembly'].includes(type)) throw new Error('Недопустимый тип счётчика КБ');
      const key = K('kbctl', 'counter-' + type);
      if (expected && expected.present) {
        try {
          await ydb.update(table, key, {
            UpdateExpression: 'SET #g = :ng, #s = :ns, #r = :nr',
            ConditionExpression: '#g = :g AND #s = :s',
            ExpressionAttributeNames: { '#g': 'g', '#s': 's', '#r': 'r' },
            ExpressionAttributeValues: { ':g': N(expected.group), ':s': N(expected.sequence), ':ng': N(next.group), ':ns': N(next.sequence), ':nr': N(2) }
          });
          return true;
        } catch (error) {
          if (error instanceof YdbError && error.conditionFailed) return false;
          throw error;
        }
      }
      try {
        await ydb.put(table, { pk: S('kbctl'), sk: S('counter-' + type), g: N(next.group), s: N(next.sequence), r: N(next.groupIncrement) }, { ConditionExpression: 'attribute_not_exists(pk)' });
        return true;
      } catch (error) {
        if (error instanceof YdbError && error.conditionFailed) return false;
        throw error;
      }
    },
    async getKbAvailableNumber(designation) {
      const hash = crypto.createHash('sha256').update(String(designation || '')).digest('hex');
      const item = (await ydb.get(table, K('kbctl', 'available-' + hash))).Item;
      return item ? num(item.a) === 1 : null;
    },
    async setKbAvailableNumber(designation, expectedAvailable, nextAvailable) {
      const hash = crypto.createHash('sha256').update(String(designation || '')).digest('hex');
      const key = K('kbctl', 'available-' + hash);
      try {
        if (expectedAvailable == null) {
          await ydb.put(table, { pk: S('kbctl'), sk: S('available-' + hash), a: N(nextAvailable ? 1 : 0) }, { ConditionExpression: 'attribute_not_exists(pk)' });
        } else {
          await ydb.update(table, key, {
            UpdateExpression: 'SET #a = :next', ConditionExpression: '#a = :expected',
            ExpressionAttributeNames: { '#a': 'a' },
            ExpressionAttributeValues: { ':expected': N(expectedAvailable ? 1 : 0), ':next': N(nextAvailable ? 1 : 0) }
          });
        }
        return true;
      } catch (error) {
        if (error instanceof YdbError && error.conditionFailed) return false;
        throw error;
      }
    },
    async reserveKbNumber(type, initial, groupIncrement = 2) {
      if (!['detail', 'assembly'].includes(type)) throw new Error('Недопустимый тип счётчика КБ');
      const sk = 'counter-' + type;
      const initGroup = Number(initial && initial.group), initSequence = Number(initial && initial.sequence);
      const rollover = 2;
      const minimumGroup = type === 'detail' ? 1 : 2, expectedParity = type === 'detail' ? 1 : 0;
      if (!Number.isInteger(initGroup) || initGroup < minimumGroup || initGroup > 999 || initGroup % 2 !== expectedParity || !Number.isInteger(initSequence) || initSequence < 0 || initSequence > 999) throw new Error('Счётчик КБ не настроен или группа не соответствует типу');
      try {
        await ydb.put(table, { pk: S('kbctl'), sk: S(sk), g: N(initGroup), s: N(initSequence), r: N(rollover) }, { ConditionExpression: 'attribute_not_exists(pk)' });
      } catch (error) {
        if (!(error instanceof YdbError) || !error.conditionFailed) throw error;
      }
      for (let attempt = 0; attempt < 64; attempt++) {
        const current = (await ydb.get(table, K('kbctl', sk))).Item;
        if (!current) throw new Error('Не удалось прочитать счётчик КБ');
        const group = num(current.g), sequence = num(current.s), step = 2;
        if (group < minimumGroup || group % 2 !== expectedParity) throw new Error('Счётчик КБ имеет неверную чётность группы; обратитесь к администратору');
        let nextGroup = group, nextSequence;
        if (sequence >= 999) { nextGroup += step; nextSequence = 1; }
        else nextSequence = sequence + 1;
        if (nextGroup > 999) throw new Error('Группа обозначений исчерпана; обратитесь к администратору КБ');
        try {
          await ydb.update(table, K('kbctl', sk), {
            UpdateExpression: 'SET #g = :ng, #s = :ns',
            ConditionExpression: '#g = :g AND #s = :s',
            ExpressionAttributeNames: { '#g': 'g', '#s': 's' },
            ExpressionAttributeValues: { ':g': N(group), ':s': N(sequence), ':ng': N(nextGroup), ':ns': N(nextSequence) }
          });
          return {
            designation: 'ЦТНД.' + String(nextGroup).padStart(3, '0') + '.' + String(nextSequence).padStart(3, '0'),
            previousCounter: { group, sequence, groupIncrement: 2 },
            counter: { prefix: 'ЦТНД.', group: nextGroup, sequence: nextSequence, groupIncrement: 2, configurable: false }
          };
        } catch (error) {
          if (error instanceof YdbError && error.conditionFailed) continue;
          throw error;
        }
      }
      throw new Error('Не удалось атомарно получить номер. Повторите запрос.');
    },


    async getSession(token) {
      // pkg3-40: пустой опрос не стоит обращения к базе — тёплый экземпляр
      // помнит токен. Кэш действителен, пока не сдвинулся счётчик «zv»
      // (проверяется в load()) и не истёк короткий срок.
      const hit = sessCache.get(token);
      if (hit && Date.now() - hit.at < SESS_TTL) {
        db.sessions[token] = hit.v;
        snap.sessions.set(token, JSON.stringify(hit.v));   // иначе flush перезаписал бы строку без нужды
        return hit.v;
      }
      const it = (await ydb.get(table, K('sess', token))).Item;
      if (!it) { sessCache.delete(token); return null; }
      let v = null;
      try { v = JSON.parse(str(it.d)); } catch (e) { return null; }
      db.sessions[token] = v;
      snap.sessions.set(token, JSON.stringify(v));
      sessCache.set(token, { v, at: Date.now() });
      return v;
    },
    dropSession(token) { pend.dropSessions.push(token); sessCache.delete(token); },
    async loadSessions() {
      for (const d of parseDocs(await queryPk('sess'), 'sess')) {
        if (db.sessions[d.sk] === undefined) db.sessions[d.sk] = d.value;
        snap.sessions.set(d.sk, JSON.stringify(d.value));
      }
    },

    dropMessages(list) { for (const m of list) pend.dropMsg.push({ id: m.id, chat: m.chat, seq: m.seq }); },
    dropChat(chatId) { pend.dropChats.push(chatId); loadedFull.add(chatId); delete lastSeq[chatId]; },
    dropUser(id) { pend.dropUsers.push(id); },

    touchPresence(u, strong) {
      pend.presence = true;
      if (strong && Date.now() - presenceWritten > presenceEvery) store.dirty = true;
    },
    touchAvatar(u) { pend.avatars.add(u); },
    async loadAvatar(u) {
      if (u.avatar !== undefined && u.avatar !== null) return;
      const docs = parseDocs(await ydb.queryAll(table, {
        KeyConditionExpression: 'pk = :p AND begins_with(sk, :s)',
        ExpressionAttributeValues: { ':p': S('av'), ':s': S(u.id) }
      }), 'av');
      u.avatar = docs.length ? (docs[0].value.a || null) : null;
    },

    async putArchive(file, text) { await putDoc('arc', file, { t: text }); },
    async delArchive(file) { await delByPrefix('arc', file); },   // chunkK на холодном старте пуст, поэтому по префиксу
    // фон и иконка чата хранятся отдельными документами (как аватары),
    // чтобы не раздувать запись чата и синхронизацию
    async putWall(id, data) { await putDoc('wall', id, { w: data }); },
    async getWall(id) { const v = await readDocJson('wall', id); return v ? (v.w || null) : null; },
    async putIcon(id, data) { await putDoc('cicon', id, { w: data }); },
    async getIcon(id) { const v = await readDocJson('cicon', id); return v ? (v.w || null) : null; },
    // кусковые загрузки больших вложений
    async putUpMeta(id, meta) { await putDoc('upmeta', id, meta); },
    async getUpMeta(id) { return await readDocJson('upmeta', id); },
    async putUpPart(chatId, upId, i, data) { await putDoc('up', upId + '#' + i, { d: data }); },
    async getUpPart(chatId, upId, i) { const v = await readDocJson('up', upId + '#' + i); return v ? (v.d || null) : null; },
    async delUp(upId) { await delByPrefix('up', upId + '#'); await delDoc('upmeta', upId); },
    // pkg3-74: пульт памяти — перечень всех загрузок и удаление только кусков
    async listUpMeta() { return parseDocs(await queryPk('upmeta'), 'upmeta').map(d => Object.assign({ id: d.sk }, d.value || {})); },
    async delUpParts(upId) { await delByPrefix('up', upId + '#'); },
    // «тёплый» экземпляр функции мог загрузить список архивов при старте раньше,
    // чем архивы появились: перед любым обращением к архивам перечитываем индекс
    async loadArchives() {
      db.archives = parseDocs(await queryPk('arcidx'), 'arcidx').map(d => d.value);
    },
    async getArchive(file) { const v = await readDocJson('arc', file); return v ? (v.t || null) : null; },
    async countArchiveParts(file) { return countParts('arc', file); },

    /**
     * Восстановление таблицы из резервной копии: убрать всё текущее,
     * записать строки копии как есть (куски и счётчики уже внутри строк).
     * Мета-строка приходит из копии, поэтому версии откатываются вместе с ней;
     * сверху restore ставит свежий «rv» — по нему соседние экземпляры функции
     * понимают, что таблицу заменили, и сбрасывают свои кэши целиком.
     */
    async restoreRows(rows) {
      let start = null, dropped = 0;
      do {
        const r = await ydb.call('Scan', Object.assign(
          { TableName: table, Limit: 500, ProjectionExpression: 'pk, sk' },
          start ? { ExclusiveStartKey: start } : {}));
        const items = r.Items || [];
        await Promise.all(items.map(it => ydb.del(table, { pk: it.pk, sk: it.sk })));
        dropped += items.length;
        start = r.LastEvaluatedKey && Object.keys(r.LastEvaluatedKey).length ? r.LastEvaluatedKey : null;
      } while (start);
      for (let i = 0; i < rows.length; i += 12) {
        await Promise.all(rows.slice(i, i + 12).map(row => {
          const Item = row.item || Object.assign(
            { pk: S(row.pk), sk: S(row.sk) },
            row.d !== undefined && row.d !== null ? { d: S(row.d) } : {},
            row.k !== undefined && row.k !== null ? { k: N(row.k) } : {});
          return ydb.put(table, Item);
        }));
      }

      // ── починка копий, сделанных старым («сжимающим») дампом: у таких строк
      // нет служебных колонок. Восстанавливаем счётчики чатов, указатели
      // сообщений и версии меты из самого содержимого сообщений.
      const legacy = rows.some(row => !row.item);
      let maxSeq = 0;
      for (const row of rows) {
        if (String(row.pk).startsWith('m#')) {
          const q = Number(String(row.sk).split('|')[0]);
          if (q > maxSeq) maxSeq = q;
        }
      }
      if (legacy) {
        const msgs = [];
        for (const row of rows) {
          if (String(row.pk).startsWith('m#') && row.d) {
            try { msgs.push(JSON.parse(row.d)); } catch (e) {}
          }
        }
        const per = new Map();
        for (const m of msgs) {
          const rec = per.get(m.chat) || { n: 0, b: 0, ls: 0 };
          rec.n++; rec.b += (m.blob || '').length + 40; rec.ls = Math.max(rec.ls, m.seq || 0);
          per.set(m.chat, rec);
        }
        const jobs = [];
        for (const [chatId, rec] of per) {
          jobs.push(ydb.put(table, { pk: S('cstat'), sk: S(chatId), n: N(rec.n), b: N(rec.b), t: N(0), ls: N(rec.ls) }));
        }
        for (const m of msgs) jobs.push(ydb.put(table, { pk: S('mid'), sk: S(m.id), c: S(m.chat), s: N(m.seq) }));
        for (let i = 0; i < jobs.length; i += 12) await Promise.all(jobs.slice(i, i + 12));
      }

      // помечаем «поколение восстановления» и освежаем версии меты: соседние
      // экземпляры функции и клиенты поймут, что таблицу заменили целиком
      const meta = await ydb.get(table, K('meta', 'root'));
      if (meta && meta.Item) {
        const it = Object.assign({}, meta.Item);
        it.seq = N(Math.max(maxSeq, num(it.seq)));
        it.gen = N(num(it.gen) + 1);
        it.dv = N(num(it.dv) + 1);
        it.sv = N(num(it.sv) + 1);
        it.chg = N(num(it.chg));
        if (it.pres === undefined) it.pres = S('{}');
        it.rv = N(Date.now());
        await ydb.put(table, it);
      }
      db = null; opened = false; cache = { dv: -1, sv: -1, rv: -1 }; chunkK = new Map();
      loadedFull = new Set(); lastSeq = {}; presence = {}; snap = null; pend = null;
      return { dropped, written: rows.length };
    },

    /**
     * Полная выгрузка таблицы — для резервной копии.
     *
     * В отличие от обычной загрузки (которая читает только нужные чаты), здесь
     * таблица обходится целиком постранично (Scan) и возвращается ровно в том
     * виде, в каком лежит в базе: pk, sk, число кусков k и текст куска d.
     * Из такого набора строк базу можно восстановить один в один.
     */
    async dumpAll() {
      const rows = [];
      const counts = {};
      let start = null;
      let guard = 0;
      do {
        const r = await ydb.call('Scan', Object.assign(
          { TableName: table, Limit: 500 },
          start ? { ExclusiveStartKey: start } : {}
        ));
        for (const it of (r.Items || [])) {
          const pk = str(it.pk);
          // строка копии хранит ВСЕ колонки как есть (seq, gen, dv, sv, счётчики
          // чатов, указатели сообщений) — иначе восстановить базу невозможно
          rows.push({ pk, sk: str(it.sk), item: it });
          // «m#abc» -> «m»: считаем разделы, чтобы в отчёте было видно состав
          const group = pk.indexOf('#') > 0 ? pk.slice(0, pk.indexOf('#')) : pk;
          counts[group] = (counts[group] || 0) + 1;
        }
        start = r.LastEvaluatedKey && Object.keys(r.LastEvaluatedKey).length ? r.LastEvaluatedKey : null;
      } while (start && ++guard < 4000);   // защита от бесконечного цикла (2 млн строк)
      return { table, rows, counts };
    },

    async close() {}
  };
  return store;
}

module.exports = { createYdbStore };
