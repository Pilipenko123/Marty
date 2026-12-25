import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { applyKbIssueRecheck, collectKbFindings, previewKbIssueRecheck } = require('../lib/kb-diagnostics.js');

const db = {
  kbItems: [
    { id: 'parent', designation: 'ЦТНД.001.001', name: 'Родитель ошибочного типа', type: 'detail', status: 'active', sourceParent: '' },
    { id: 'child', designation: 'ЦТНД.001.002', name: 'Дочерний узел', type: 'detail', status: 'active', sourceParent: 'ЦТНД.001.001' }
  ],
  kbUsages: [{ id: 'edge', childItemId: 'child', parentItemId: 'parent' }],
  kbIssues: []
};

const initial = previewKbIssueRecheck(db);
assert.equal(initial.summary.findings, 1);
assert.equal(initial.summary.create, 1);
assert.equal(initial.changes[0].finding.type, 'parent-not-assembly');
assert.equal(db.kbIssues.length, 0, 'preview is read-only');
applyKbIssueRecheck(db, initial, 'admin', 100);
assert.equal(db.kbIssues[0].status, 'new');
assert.equal(previewKbIssueRecheck(db).summary.changes, 0, 'stable findings do not churn on repeated checks');

const stale = previewKbIssueRecheck(db);
db.kbItems[0].type = 'assembly';
assert.throws(() => applyKbIssueRecheck(db, stale, 'admin', 200), /изменились после предварительной диагностики/);
const resolved = previewKbIssueRecheck(db);
assert.equal(resolved.summary.resolve, 1, 'an explicitly confirmed scan proposes closing a finding that disappeared');
applyKbIssueRecheck(db, resolved, 'admin', 300);
assert.equal(db.kbIssues[0].status, 'fixed');
assert.match(db.kbIssues[0].resolution, /больше не обнаружена/);

// A finding that reappears reopens the same record instead of creating a duplicate.
db.kbItems[0].type = 'detail';
const reopened = previewKbIssueRecheck(db);
assert.equal(reopened.summary.reopen, 1);
applyKbIssueRecheck(db, reopened, 'admin', 400);
assert.equal(db.kbIssues.length, 1);
assert.equal(db.kbIssues[0].status, 'new');

const duplicateSource = {
  kbItems: [{ id: 'dup', designation: 'ЦТНД.001.003', name: 'Повтор связи', type: 'detail', status: 'active', sourceParent: 'СБ-1, СБ-1' }],
  kbUsages: [], kbIssues: []
};
assert.ok(collectKbFindings(duplicateSource).some(issue => issue.type === 'missing-parent'));
console.log('kb-diagnostics: read-only preview, hash concurrency, resolve/reopen reconciliation, and missing-parent detection passed');
