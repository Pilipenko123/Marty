'use strict';

const crypto = require('crypto');
const { buildStructureTree } = require('../public/kb-structure.js');

function issueKey(issue) {
  return [issue.type || '', issue.itemId || '', issue.value || ''].join('\u0000');
}

function stableIssueId(issue) {
  return 'kbissue-' + crypto.createHash('sha256').update(issueKey(issue)).digest('hex').slice(0, 32);
}

function collectKbFindings(db) {
  const items = Array.isArray(db.kbItems) ? db.kbItems : [];
  const usages = Array.isArray(db.kbUsages) ? db.kbUsages : [];
  const itemById = new Map(items.map(item => [item.id, item]));
  const itemByDesignation = new Map();
  for (const item of items) if (item.status !== 'available' && item.designation && !itemByDesignation.has(item.designation)) itemByDesignation.set(item.designation, item);
  const parentExpressions = new Map();
  for (const edge of usages) {
    const list = parentExpressions.get(edge.childItemId) || [];
    const parent = itemById.get(edge.parentItemId);
    list.push(parent ? parent.designation : String(edge.parentItemId || ''));
    parentExpressions.set(edge.childItemId, list);
  }

  // sourceParent tracks unresolved source references and is updated together
  // with edited usages. For older rows without it, reconstruct parents from edges.
  const parentText = item => item.sourceParent != null
    ? String(item.sourceParent)
    : (parentExpressions.get(item.id) || []).join(', ');
  const rows = items.filter(item => item.status !== 'available').map(item => ({
    id: item.id, designation: item.designation, name: item.name,
    parent: parentText(item), type: item.type, status: item.status
  }));
  const tree = buildStructureTree(rows);
  const findings = new Map();
  function add(finding) {
    if (!finding.itemId || !finding.type) return;
    const row = {
      itemId: finding.itemId, designation: finding.designation || '', type: finding.type,
      value: finding.value || '', description: finding.description || 'Обнаружено диагностикой структуры КД',
      sourceRow: finding.sourceRow || null
    };
    const key = issueKey(row);
    if (!findings.has(key)) findings.set(key, row);
  }
  for (const error of tree.errors) {
    const item = itemById.get(error.itemId);
    add({
      itemId: error.itemId, designation: item && item.designation || error.designation,
      type: error.type, value: error.value, description: error.text,
      sourceRow: item && item.sourceRow
    });
  }

  // The middle three-digit group is odd for details and even for assemblies.
  // Main products use their dedicated six-digit middle segment and are exempt.
  for (const item of items) {
    if (item.status === 'available' || !['detail', 'assembly'].includes(item.type)) continue;
    const match = /^ЦТНД\.(\d{3})\.\d{3}$/.exec(String(item.designation || ''));
    if (!match) continue;
    const group = Number(match[1]), expectedParity = item.type === 'detail' ? 1 : 0;
    const minimum = item.type === 'detail' ? 1 : 2;
    if (group < minimum || group % 2 !== expectedParity) add({
      itemId: item.id, designation: item.designation, type: 'designation-type-parity', value: item.designation,
      description: item.type === 'detail' ? 'Для детали требуется нечётная группа обозначения, начиная с 001' : 'Для сборочной единицы требуется чётная группа обозначения, начиная с 002',
      sourceRow: item.sourceRow
    });
  }

  // The shared graph validator deliberately does not infer item classes. The
  // source explicitly defines that a known detail cannot be a parent assembly.
  for (const item of items) {
    const parents = parentText(item).split(',').map(value => value.trim()).filter(Boolean);
    for (const designation of parents) {
      const parent = itemByDesignation.get(designation);
      if (!parent || parent.type !== 'detail') continue;
      add({
        itemId: item.id, designation: item.designation, type: 'parent-not-assembly',
        value: designation, description: 'Родитель имеет тип «Деталь», а не сборочную единицу', sourceRow: item.sourceRow
      });
    }
  }

  // A dangling usage is a persisted relation whose target card is missing; it
  // may not be represented in sourceParent after older/manual data edits.
  for (const edge of usages) {
    if (itemById.has(edge.parentItemId)) continue;
    const child = itemById.get(edge.childItemId);
    if (!child) continue;
    add({
      itemId: child.id, designation: child.designation, type: 'missing-parent',
      value: String(edge.parentItemId || ''), description: 'Не найдена родительская сборка', sourceRow: child.sourceRow
    });
  }

  const byDesignation = new Map();
  for (const item of items) {
    const designation = String(item.designation || '').trim();
    if (!designation || item.status === 'available') continue;
    const list = byDesignation.get(designation) || [];
    list.push(item); byDesignation.set(designation, list);
  }
  for (const [designation, duplicates] of byDesignation) {
    if (duplicates.length < 2) continue;
    for (const item of duplicates) add({
      itemId: item.id, designation, type: 'duplicate-designation', value: designation,
      description: 'Децимальный номер используется несколькими карточками: ' + duplicates.map(row => row.id).join(', '),
      sourceRow: item.sourceRow
    });
  }
  return [...findings.values()].sort((a, b) => issueKey(a).localeCompare(issueKey(b), 'ru'));
}

function diagnosticHash(db) {
  const items = (db.kbItems || []).map(item => ({
    id: item.id, designation: item.designation, name: item.name, type: item.type,
    status: item.status, sourceParent: item.sourceParent, sourceRow: item.sourceRow
  })).sort((a, b) => String(a.id).localeCompare(String(b.id)));
  const usages = (db.kbUsages || []).map(edge => ({ id: edge.id, childItemId: edge.childItemId, parentItemId: edge.parentItemId }))
    .sort((a, b) => String(a.id).localeCompare(String(b.id)));
  const issues = (db.kbIssues || []).map(issue => ({
    id: issue.id, itemId: issue.itemId, type: issue.type, value: issue.value,
    status: issue.status, description: issue.description, resolution: issue.resolution || ''
  })).sort((a, b) => String(a.id).localeCompare(String(b.id)));
  return crypto.createHash('sha256').update(JSON.stringify({ items, usages, issues })).digest('hex');
}

function previewKbIssueRecheck(db) {
  const findings = collectKbFindings(db);
  const findingsByKey = new Map(findings.map(finding => [issueKey(finding), finding]));
  const existing = Array.isArray(db.kbIssues) ? db.kbIssues : [];
  const existingByKey = new Map();
  for (const issue of existing) {
    const key = issueKey(issue);
    const list = existingByKey.get(key) || [];
    list.push(issue);
    existingByKey.set(key, list);
  }
  const changes = [];

  for (const finding of findings) {
    const matches = existingByKey.get(issueKey(finding)) || [];
    const issue = matches.find(row => row.status !== 'fixed' && row.status !== 'rejected') || matches[0];
    if (!issue) {
      changes.push({ action: 'create', issueId: stableIssueId(finding), finding });
    } else if (issue.status === 'fixed') {
      changes.push({ action: 'reopen', issueId: issue.id, finding });
    } else if (issue.status !== 'rejected' && (issue.description !== finding.description || issue.designation !== finding.designation)) {
      changes.push({ action: 'refresh', issueId: issue.id, finding });
    }
  }

  for (const issue of existing) {
    if (issue.status === 'fixed' || issue.status === 'rejected' || findingsByKey.has(issueKey(issue))) continue;
    changes.push({ action: 'resolve', issueId: issue.id, finding: {
      itemId: issue.itemId || null, designation: issue.designation || '', type: issue.type,
      value: issue.value || '', description: issue.description || '', sourceRow: issue.sourceRow || null
    } });
  }

  const summary = { findings: findings.length, changes: changes.length, create: 0, resolve: 0, reopen: 0, refresh: 0 };
  for (const change of changes) summary[change.action]++;
  return { sourceHash: diagnosticHash(db), summary, findings, changes };
}

function applyKbIssueRecheck(db, preview, userId, now = Date.now()) {
  if (!preview || preview.sourceHash !== diagnosticHash(db)) throw new Error('Данные изменились после предварительной диагностики');
  db.kbIssues = Array.isArray(db.kbIssues) ? db.kbIssues : [];
  const byId = new Map(db.kbIssues.map(issue => [issue.id, issue]));
  for (const change of preview.changes) {
    const finding = change.finding;
    let issue = byId.get(change.issueId);
    if (change.action === 'create') {
      issue = {
        id: change.issueId, itemId: finding.itemId, designation: finding.designation,
        type: finding.type, value: finding.value, description: finding.description,
        status: 'new', detectedAt: now, sourceRow: finding.sourceRow,
        resolution: '', resolvedAt: null, resolvedBy: null, recheckedAt: now, recheckedBy: userId
      };
      db.kbIssues.push(issue); byId.set(issue.id, issue);
    } else if (issue) {
      issue.designation = finding.designation;
      issue.description = finding.description;
      issue.value = finding.value;
      issue.sourceRow = finding.sourceRow;
      issue.recheckedAt = now; issue.recheckedBy = userId;
      if (change.action === 'resolve') {
        issue.status = 'fixed';
        issue.resolution = 'Повторная диагностика: проблема больше не обнаружена.';
        issue.resolvedAt = now; issue.resolvedBy = userId;
      } else if (change.action === 'reopen') {
        issue.status = 'new'; issue.resolution = '';
        issue.resolvedAt = null; issue.resolvedBy = null;
        issue.detectedAt = now;
      }
    }
  }
  return preview.summary;
}

function issueIsCurrentlyPresent(db, issue) {
  return collectKbFindings(db).some(finding => issueKey(finding) === issueKey(issue));
}

module.exports = { collectKbFindings, previewKbIssueRecheck, applyKbIssueRecheck, issueIsCurrentlyPresent };
