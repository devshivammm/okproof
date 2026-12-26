import assert from 'node:assert/strict';
import { test } from 'node:test';
import { renderLedgerMarkdown, safeCell, type Ledger } from '../src/ledger.js';
import { renderFindingsJson, renderFindingsMarkdown, mdSafe, type FindingResult } from '../src/verify-findings.js';
import { renderReport } from '../src/comment.js';

const refs = ['#123', 'GH-456', 'owner/repo#789', 'https://example.invalid/a?x=1&y=2', 'www.example.invalid/path', 'abcdef1234567890', '[okproof:7.blue#0000]'];
const text = refs.join(' ') + ' | `not-code` @someone <img> &#10;';
const literal = refs.map(x => '`' + x + '`');

function assertLiteralRefs(markdown: string): void {
  for (const expected of literal) assert.ok(markdown.includes(expected), `missing deliberate literal ${expected}: ${markdown}`);
  const remaining = literal.reduce((s, ref) => s.replaceAll(ref, ''), markdown);
  for (const raw of refs) assert.ok(!remaining.includes(raw), `raw reference ${raw}: ${remaining}`);
  assert.doesNotMatch(remaining, /(^|[^\\])`not-code`|@someone|<img>/);
}

test('untrusted ledger and reviewer display fields isolate autolink-shaped references as literal text', () => {
  assertLiteralRefs(safeCell(text));
  assertLiteralRefs(mdSafe(text));
  assert.equal(safeCell('#\u0000123'), '`#123`'); // controls must be removed before scanning references
  assert.equal(mdSafe('#\u200b123'), '`#123`');
  assert.equal(safeCell('plain [okproof:7.blue]'), 'plain [okproof:7.blue]');
  assert.equal(safeCell('#123#456'), '`#123#456`', 'adjacent references use a single delimiter pair');
  assert.equal(mdSafe('`#123`'), '&#96;`#123`&#96;', 'user backticks cannot join generated delimiters');
  assert.equal(mdSafe('x &#10; y'), 'x `&#10;` y', 'entity text stays literal');

});

test('ledger, report Gate findings, and quarantine isolate untrusted refs while explicit run links and evidence data stay intact', () => {
  const ledger: Ledger = {
    issue: '7', title: text, proven: false, entries: [{ id: '7.blue', text, verdict: 'failed',
      tests: [{ title: text, status: 'failed', evidence: text }], quarantined: [{ title: text, owner: 'person#123', expires: '2030-01-01' }] }],
  } as unknown as Ledger;
  const before = JSON.stringify(ledger), link = 'https://github.com/o/r/actions/runs/1';
  const md = renderLedgerMarkdown(ledger, { evidenceUrl: link });
  const report = renderReport([{ ledgers: [ledger] }], { ok: false, problems: [text] }, { runUrl: link });
  assert.ok(md.includes('](' + link + ')'), 'trusted link stays a link');
  assert.ok(report.includes('](' + link + ')'));
  assert.match(md, /^### okproof · #7 /);
  assertLiteralRefs(md);
  assertLiteralRefs(report);
  assert.equal(JSON.stringify(ledger), before);
});

test('findings Markdown isolates references but JSON retains original raw values', () => {
  const finding: FindingResult = { id: 'F1', title: text, severity: 'high', verdict: 'confirmed', reason: text };
  assertLiteralRefs(renderFindingsMarkdown([finding]));
  assert.deepEqual(JSON.parse(renderFindingsJson([finding])).results, [finding]);
});
