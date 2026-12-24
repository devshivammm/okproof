import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildLedger } from '../src/ledger.js';
import { parseProof } from '../src/proof.js';
import { buildProofPage, type PageRun } from '../src/proof-page.js';
import { buildReportHtml } from '../src/report.js';
const proof = parseProof('## #42 Toy palette\n- [ ] {#blue} Includes blue\n');
const saved = (label: string, status: 'passed' | 'failed', at?: string): PageRun => ({ label, sha256: (status === 'passed' ? 'a' : 'b').repeat(64), ledger: { ...buildLedger(proof, [{ title: 'blue [okproof:42.blue]', status, assertions: 1 }]), ...(at ? { run: { at } } : {}) } });
const earlier = saved('earlier', 'passed', '2026-12-20T10:00:00Z');
const later = saved('later', 'failed', '2026-12-21T10:00:00Z');
const unknown = saved('undated', 'failed');

test('page and report describe supplied order without changing saved decisions, rows or digests', () => {
  for (const [runs, first, last, firstVerdict, lastVerdict, decision] of [
    [[earlier, later], 'earlier', 'later', 'met', 'failed', 'not proven'],
    [[later, earlier], 'later', 'earlier', 'failed', 'met', 'proven'],
    [[earlier, unknown], 'earlier', 'undated', 'met', 'failed', 'not proven'],
  ] as const) {
    const before = JSON.stringify(runs);
    const report = buildReportHtml([...runs]); const page = buildProofPage([...runs]);
    assert.match(report, /History \(2 runs, supplied order\)/);
    assert.match(report, /Latest supplied result/);
    assert.match(report, new RegExp(`<strong class="${decision === 'proven' ? 'met' : 'failed'}">${decision}<`));
    assert.match(report, new RegExp(`<h3 id="criteria-1" tabindex="-1">Criteria in ${last}<`));
    assert.match(page, /runs in supplied order; each issue status is from its last supplied run/);
    assert.match(page, new RegExp(`<th scope="col">${first}<\\/th><th scope="col">${last}<\\/th>`));
    assert.match(page, new RegExp(`<td class="${firstVerdict}">${firstVerdict}<\\/td><td class="${lastVerdict}">${lastVerdict}<\\/td>`));
    assert.match(page, new RegExp(`<h2 id="issue-1"[^>]*>[^<]+<span class="(?:met|failed)">${decision}<`));
    for (const run of runs) assert.ok(page.includes(run.sha256));
    assert.doesNotMatch(report + page, /runs oldest first|runs, oldest first/);
    assert.equal(JSON.stringify(runs), before, 'saved ledgers unchanged');
  }
});
