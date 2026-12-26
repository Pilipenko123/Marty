'use strict';

const crypto = require('crypto');

const MAX_ITEMS = 100000;
const MAX_EDGES = 500000;
const MAX_LOG_ROWS = 100000;
const ALLOWED_TYPES = new Set(['detail', 'assembly', 'unknown/legacy']);
const ALLOWED_STATUSES = new Set(['active', 'temporary', 'needs-review', 'archived']);
const ALLOWED_ROLES = new Set(['admin', 'editor', 'reader']);

function object(value) { return !!value && typeof value === 'object' && !Array.isArray(value); }
function clone(value) { return JSON.parse(JSON.stringify(value)); }
function hash(value) { return crypto.createHash('sha256').update(value).digest('hex'); }
function canonical(value) {
  if (Array.isArray(value)) return value.map(canonical);
  if (object(value)) return Object.fromEntries(Object.keys(value).sort().map(key => [key, canonical(value[key])]));
  return value;
}
function requireId(row, label) {
  if (!object(row) || typeof row.id !== 'string' || !row.id.trim() || row.id.length > 512) throw new Error(label + ': отсутствует корректный id');
  return row.id;
}

function validateBackup(backup) {
  if (!object(backup) || backup.format !== 'kb-uzntech-backup' || backup.version !== 1 || !object(backup.data)) {
    throw new Error('Файл не является поддерживаемой копией КБ-UZNTECH v1');
  }
  const data = backup.data;
  for (const forbidden of ['users', 'sessions', 'chats', 'messages', 'serverSecret']) {
    if (Object.prototype.hasOwnProperty.call(data, forbidden)) throw new Error('Копия КБ не должна содержать данные учётных записей или чатов');
  }
  for (const field of ['kbItems', 'kbUsages', 'kbIssues', 'kbAudit', 'kbLegacyMap']) {
    if (!Array.isArray(data[field])) throw new Error('В копии отсутствует массив ' + field);
  }
  if (data.kbItems.length > MAX_ITEMS || data.kbUsages.length > MAX_EDGES || data.kbIssues.length > MAX_LOG_ROWS || data.kbAudit.length > MAX_LOG_ROWS || data.kbLegacyMap.length > MAX_LOG_ROWS) {
    throw new Error('В копии превышено допустимое число записей');
  }
  if (!object(data.kbCounters) || !object(data.kbImportState) || !object(data.kbAccess)) throw new Error('В копии повреждены настройки, состояние импорта или назначения ролей');
  const revision = Number(data.kbRevision);
  if (!Number.isSafeInteger(revision) || revision < 0) throw new Error('В копии некорректная ревизия КБ');

  const itemById = new Map();
  for (const item of data.kbItems) {
    const id = requireId(item, 'Карточка');
    if (itemById.has(id)) throw new Error('В копии повторяется id карточки ' + id);
    if (typeof item.designation !== 'string' || item.designation.length > 300) throw new Error('В копии некорректное обозначение карточки ' + id);
    if (!ALLOWED_TYPES.has(item.type) || !ALLOWED_STATUSES.has(item.status)) throw new Error('В копии неизвестный тип или статус карточки ' + id);
    if (item.driveUrl != null && (typeof item.driveUrl !== 'string' || item.driveUrl.length > 2048)) throw new Error('В копии некорректная Drive-ссылка карточки ' + id);
    itemById.set(id, item);
  }
  const usageIds = new Set(), edges = new Set();
  for (const edge of data.kbUsages) {
    const id = requireId(edge, 'Связь');
    if (usageIds.has(id)) throw new Error('В копии повторяется id связи ' + id);
    usageIds.add(id);
    if (!itemById.has(edge.childItemId) || !itemById.has(edge.parentItemId) || edge.childItemId === edge.parentItemId) throw new Error('В копии есть связь с отсутствующей карточкой или самоссылка');
    const key = edge.childItemId + '\u0000' + edge.parentItemId;
    if (edges.has(key)) throw new Error('В копии повторяется связь между карточками');
    edges.add(key);
  }
  for (const [label, rows] of [['Замечание', data.kbIssues], ['Запись аудита', data.kbAudit], ['Карта миграции', data.kbLegacyMap]]) {
    const ids = new Set();
    for (const row of rows) {
      const id = requireId(row, label);
      if (ids.has(id)) throw new Error(label + ': повторяется id ' + id);
      ids.add(id);
    }
  }
  for (const role of Object.values(data.kbAccess)) if (!ALLOWED_ROLES.has(role)) throw new Error('В копии назначена неизвестная роль КБ');
  if (data.kbImportState.status != null && !['empty', 'applied'].includes(data.kbImportState.status)) throw new Error('В копии неизвестный статус первичного импорта');
  return clone({
    kbItems: data.kbItems, kbUsages: data.kbUsages, kbIssues: data.kbIssues, kbAudit: data.kbAudit,
    kbCounters: data.kbCounters, kbLegacyMap: data.kbLegacyMap, kbImportState: data.kbImportState,
    kbRevision: revision, kbAccess: data.kbAccess
  });
}

function currentSnapshot(db) {
  const sorted = rows => (rows || []).slice().sort((a, b) => String(a && a.id || '').localeCompare(String(b && b.id || '')));
  return {
    kbItems: sorted(db.kbItems), kbUsages: sorted(db.kbUsages), kbIssues: sorted(db.kbIssues),
    kbAudit: sorted(db.kbAudit), kbCounters: db.kbCounters || {}, kbLegacyMap: sorted(db.kbLegacyMap),
    kbImportState: db.kbImportState || {}, kbRevision: Number(db.kbRevision || 0), kbAccess: db.kbAccess || {}
  };
}

function prepareRestore(backup, db, userId, sourceHash) {
  const restored = validateBackup(backup);
  if (typeof sourceHash !== 'string' || !/^[a-f0-9]{64}$/.test(sourceHash)) throw new Error('Нет корректной контрольной суммы исходного файла');
  const current = currentSnapshot(db);
  const targetHash = hash(JSON.stringify(canonical(current)));
  const knownUsers = new Set((db.users || []).map(user => user.id));
  const restoredAccess = {};
  for (const [id, role] of Object.entries(restored.kbAccess)) {
    if (knownUsers.has(id) && ALLOWED_ROLES.has(role)) restoredAccess[id] = role;
  }
  // Restore must never remove the administrator who authorized it.
  restoredAccess[userId] = 'admin';
  restored.kbAccess = restoredAccess;
  return {
    backup: restored, targetHash,
    sourceHash,
    restoreHash: hash(sourceHash + '\n' + targetHash),
    summary: {
      backupItems: restored.kbItems.length, currentItems: current.kbItems.length,
      usages: restored.kbUsages.length, issues: restored.kbIssues.length,
      auditRows: restored.kbAudit.length, counters: Object.keys(restored.kbCounters).filter(key => key === 'detail' || key === 'assembly').length,
      legacyMappings: restored.kbLegacyMap.length, roleAssignments: Object.keys(restoredAccess).length,
      exportedAt: backup.exportedAt || null, currentAdminRetained: true,
      preservesMessengerAccountsAndChats: true
    }
  };
}

function applyRestore(plan, db, userId, now = Date.now()) {
  if (!plan || !plan.backup) throw new Error('Нет проверенного снимка для восстановления');
  const restored = clone(plan.backup);
  db.kbItems = restored.kbItems;
  db.kbUsages = restored.kbUsages;
  db.kbIssues = restored.kbIssues;
  db.kbAudit = restored.kbAudit.slice(-4999);
  db.kbCounters = restored.kbCounters;
  db.kbLegacyMap = restored.kbLegacyMap;
  db.kbImportState = restored.kbImportState;
  db.kbAccess = restored.kbAccess;
  db.kbRevision = Math.max(Number(db.kbRevision || 0), restored.kbRevision) + 1;
  db.kbAudit.push({
    id: 'kbaudit-restore-' + crypto.randomBytes(12).toString('hex'), at: now, by: userId,
    action: 'backup-restore', itemId: null, designation: '', oldValue: '',
    details: { sourceHash: plan.sourceHash, restoredItems: db.kbItems.length, priorItems: plan.summary.currentItems }
  });
  return { restoredItems: db.kbItems.length, restoredUsages: db.kbUsages.length, kbRevision: db.kbRevision };
}

module.exports = { validateBackup, currentSnapshot, prepareRestore, applyRestore, MAX_ITEMS, MAX_EDGES, MAX_LOG_ROWS };
