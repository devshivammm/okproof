import assert from 'node:assert/strict';
import { test } from 'node:test';
import { buildLedger, VERDICTS, type Ledger } from '../src/ledger.js';
import { parseProof } from '../src/proof.js';
import { buildReportHtml } from '../src/report.js';
import { COMMENT_MARKER, renderReport, truncateAtRow } from '../src/comment.js';

const proof = parseProof('## #42 Toy palette\n- [ ] {#blue} Includes blue\n- [ ] {#green} Includes green\n- [ ] {#red} Includes red\n');
const mixed = buildLedger(proof, [
  { title: 'blue [okproof:42.blue]', status: 'passed', assertions: 1 },
  { title: 'green [okproof:42.green]', status: 'failed', assertions: 1 },
]);
const allMet = buildLedger(proof, ['blue', 'green', 'red'].map(color => ({ title: `${color} [okproof:42.${color}]`, status: 'passed', assertions: 1 })));

test('report leads with latest saved verdict counts and blocking entries, and keeps the full accessible table', () => {
  const html = buildReportHtml([{ label: 'current', ledger: mixed }]);
  const decision = html.indexOf('class="report-decision"');
  const attention = html.indexOf('class="report-attention"');
  const table = html.indexOf('aria-label="Criteria for issue #42"');
  assert.ok(decision >= 0 && decision < attention && attention < table);
  assert.match(html, /class="report-decision"[\s\S]*?<strong class="failed">not proven<\/strong>[\s\S]*?1 \/ 3 criteria met/);
  const blockers = html.slice(attention, table);
  assert.match(blockers, /42\.green[\s\S]*?failed/);
  assert.match(blockers, /42\.red[\s\S]*?untested/);
  assert.doesNotMatch(blockers, /42\.blue/);
  assert.match(html.slice(table), /42\.blue[\s\S]*?42\.green[\s\S]*?42\.red/);
  assert.match(html, /aria-label="Criteria for issue #42" tabindex="0"/);
  assert.match(html, /Verdicts are those in the ledger files; this report does not re-judge them/);
  assert.doesNotMatch(html, /<script|<link|<img|<iframe|https?:\/\//i);
});

test('latest proven run is separate from historical failures; all known non-met verdicts have textual labels', () => {
  const html = buildReportHtml([{ label: 'prior', ledger: mixed }, { label: 'current', ledger: allMet }]);
  assert.match(html, /class="report-decision"[\s\S]*?<strong class="met">proven<\/strong>[\s\S]*?3 \/ 3 criteria met/);
  assert.doesNotMatch(html, /class="report-attention"/);
  assert.match(html, /History \(2 runs, supplied order\)/);
  assert.match(html, /prior[\s\S]*?not proven/);
  const ledger: Ledger = { issue: '99', title: '<unsafe>', proven: false, entries: VERDICTS.map((verdict, i) => ({ id: `99.${i + 1}`, text: '<script>criterion</script>', verdict, tests: [], level: 0, required: 2, reason: '<reason>' })) };
  const multi = buildReportHtml([{ label: 'all verdicts', ledger }]);
  for (const v of VERDICTS.filter(v => v !== 'met')) assert.match(multi, new RegExp(`class="report-status ${v}">${v}<`));
  assert.doesNotMatch(multi, /<script>criterion<\/script>|<reason>/);
  assert.match(multi, /&lt;reason&gt;/);
});

test('CI summary leads with reported counts but an actual failed gate remains authoritative', () => {
  const gate = { ok: false, problems: ['The saved ledger is stale; rerun the tests.'] };
  const summary = renderReport([{ ledgers: [allMet] }], gate);
  assert.ok(summary.startsWith(`${COMMENT_MARKER}\n## okproof: not proven yet\n`));
  assert.match(summary, /\*\*Reported ledger entries:\*\* 3 \/ 3 met/);
  assert.ok(summary.indexOf('Reported ledger entries:') < summary.indexOf('The saved ledger is stale'));
  assert.ok(summary.indexOf('The saved ledger is stale') < summary.indexOf('| Criterion | Verdict | Level | Evidence |'));
  const blocks = renderReport([{ ledgers: [mixed] }], { ok: false, problems: ['42.green failed', '42.red untested'] });
  assert.match(blocks, /\*\*Reported ledger entries:\*\* 1 \/ 3 met · 1 failed · 1 untested/);
  assert.match(blocks, /42\.green failed/);
  assert.match(blocks, /42\.red untested/);
  assert.doesNotMatch(blocks, /<details>/);
  assert.match(blocks, /\| Criterion \| Verdict \| Level \| Evidence \|/);
  const cut = truncateAtRow(blocks, 420);
  assert.ok(cut.length <= 420);
  assert.match(cut, /Ledger truncated|criteria not shown|criterion not shown/);
});
