import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { applyKbIssueRecheck, collectKbFindings, previewKbIssueRecheck } = require('../lib/kb-diagnostics.js');

const db = {
  kbItems: [
    { id: 'parent', designation: 'ЦТНД.672661.001', name: 'Родитель ошибочного типа', type: 'detail', status: 'active', sourceParent: '' },
    { id: 'child', designation: 'ЦТНД.001.002', name: 'Дочерний узел', type: 'detail', status: 'active', sourceParent: 'ЦТНД.672661.001' }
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
const repeatedDesignation = {
  kbItems: [
    { id: 'same-a', designation: 'ЦТНД.003.001', name: 'A', type: 'detail', status: 'active', sourceParent: '' },
    { id: 'same-b', designation: 'ЦТНД.003.001', name: 'B', type: 'detail', status: 'active', sourceParent: '' }
  ], kbUsages: [], kbIssues: []
};
const duplicateFindings = collectKbFindings(repeatedDesignation).filter(issue => issue.type === 'duplicate-designation');
assert.equal(duplicateFindings.length, 2, 'both cards receive a duplicate-decimal finding');
assert.ok(duplicateFindings.every(issue => issue.value === 'ЦТНД.003.001'));
repeatedDesignation.kbItems[1].status = 'active';
repeatedDesignation.kbItems[1].designation = 'ЦТНД.004.002';
repeatedDesignation.kbItems[1].type = 'detail';
assert.ok(collectKbFindings(repeatedDesignation).some(issue => issue.type === 'designation-type-parity' && issue.itemId === 'same-b'), 'diagnostics report a designation group with the wrong type parity');
repeatedDesignation.kbItems[1].status = 'available';
assert.equal(collectKbFindings(repeatedDesignation).filter(issue => issue.type === 'duplicate-designation').length, 0, 'released numbers are not counted as occupied duplicates');
console.log('kb-diagnostics: read-only preview, hash concurrency, resolve/reopen reconciliation, and missing-parent detection passed');
