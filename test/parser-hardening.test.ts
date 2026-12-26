// Hardening: linear-time parsers, safe markdown cells, bounded file reads, workflow-command escaping.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, symlink, truncate, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { decodeEntities, parseJUnit } from '../src/junit.js';
import { linkedIssues } from '../src/sync.js';
import { renderLedgerMarkdown, safeCell, type Ledger } from '../src/ledger.js';
import { readHeadProofs } from '../src/criteria-diff.js';
import { MAX_PROOF_BYTES } from '../src/proof.js';
import { runReportCommand } from '../src/report.js';

const root = fileURLToPath(new URL('../../', import.meta.url));
const links = await import(pathToFileURL(join(root, 'scripts', 'action-proof-links.mjs')).href);

const timed = <T>(fn: () => T): { value: T; ms: number } => {
  const t = Date.now();
  const value = fn();
  return { value, ms: Date.now() - t };
};

async function trySymlink(target: string, path: string): Promise<boolean> {
  try {
    await symlink(target, path);
    return true;
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'EPERM') return false;
    throw e;
  }
}

test('decodeEntities is linear on a long run of ampersands and still decodes entities', () => {
  const s = '&'.repeat(2_000_000);
  const r = timed(() => decodeEntities(s));
  assert.equal(r.value, s);
  assert.ok(r.ms < 2000, `took ${r.ms} ms`);
  assert.equal(decodeEntities('a&amp;b &#x41;&#65; &lt;&gt;'), 'a&b AA <>');
  // A named entity may have its ';' at most 10 characters after the '&'; a numeric reference may carry leading zeros
  // (valid XML), so it gets a longer, still bounded window (40).
  assert.equal(decodeEntities('&#x0010FFF;'), '\u{10FFF}'); // exactly 10 away
  assert.equal(decodeEntities('&#00000065;'), 'A'); // exactly 10 away
  assert.equal(decodeEntities('&#x00010FFF;'), '𐿿'); // 11 away: numeric, so still decoded
  assert.equal(decodeEntities('&ampampamp;'), '&ampampamp;'); // a named entity 10+ away is left as written
  assert.equal(decodeEntities('&#000000065;'), 'A'); // 12 away: numeric, decoded
  assert.equal(decodeEntities('&#' + '0'.repeat(60) + '65;'), '&#' + '0'.repeat(60) + '65;'); // beyond the window: left as written
  const r2 = timed(() => parseJUnit(`<testsuite><testcase name="${'&'.repeat(2_000_000)}"/></testsuite>`));
  assert.ok(r2.ms < 2000, `took ${r2.ms} ms`);
});

test('linkedIssues stays linear on whitespace runs and keeps its accepted forms', () => {
  const a = timed(() => linkedIssues('close' + ' '.repeat(65_000) + 'x'));
  assert.deepEqual(a.value, []);
  assert.ok(a.ms < 2000, `took ${a.ms} ms`);
  assert.deepEqual(linkedIssues('Closes' + ' '.repeat(60_000) + '#7'), [7]);
  assert.deepEqual(linkedIssues('closes #12, fixes: #3, Resolved #7, fixes : #4'), [12, 3, 7, 4]);
  assert.deepEqual(linkedIssues('fixes:#3 closes#4 closes #1234567890 closes other/repo#5 x-closes #6'), []);
  const nested = timed(() => linkedIssues('Closes #1 ' + '<!--'.repeat(30_000) + '-->'.repeat(30_000) + ' Fixes #2'));
  assert.deepEqual(nested.value, [1]);
  assert.ok(nested.ms < 2000, `took ${nested.ms} ms`);
  assert.deepEqual(linkedIssues('<!-- Closes #8 --> Fixes #9'), [9]);
  assert.deepEqual(linkedIssues('Closes #4 <!-- unterminated Closes #5'), [4]);
  assert.deepEqual(linkedIssues('<!-<!-- x -->- Closes #9 -->\nFixes #3'), [3]);
});

const ledger = (text: string, title: string): Ledger =>
  ({ issue: '1', title: 'T', proven: false, entries: [{ id: '1.1', text, verdict: 'failed', tests: [{ title, status: 'failed', evidence: title }] }] }) as unknown as Ledger;

test('ledger markdown cells are one line and carry no live HTML, mentions, code or links', () => {
  const hostile = [
    { input: 'a\nb\r\nc\td\u0000e' }, { input: '<img src=x onerror=1>' }, { input: '@someone' }, { input: '`code`' },
    // Each literal destination is checked as complete Markdown, never authorized by a URL substring.
    { input: '[x](http://evil.test)', literal: '[x&#93;(`http://evil.test`)' },
    { input: '![i](http://evil.test/p.png)', literal: '!&#91;i&#93;(`http://evil.test/p.png`)' },
    { input: '[x](http://evil.test.attacker.invalid)', literal: '[x&#93;(`http://evil.test.attacker.invalid`)' },
    { input: '[x](http://not-evil.test)', literal: '[x&#93;(`http://not-evil.test`)' },
    { input: '[x](https://example.invalid/http://evil.test)', literal: '[x&#93;(`https://example.invalid/http://evil.test`)' },
    { input: '[x](http://evil.test@elsewhere.invalid)', literal: '[x&#93;(`http://evil.test@elsewhere.invalid`)' },
    { input: '[x](http://evil.test/p.png?target=other)', literal: '[x&#93;(`http://evil.test/p.png?target=other`)' },
    { input: '[x](http://evil.\u0000test)', literal: '[x&#93;(`http://evil.test`)' },
  ];
  for (const { input, literal } of hostile) {
    for (const evidenceUrl of [undefined, 'https://github.com/o/r/actions/runs/1']) {
      const md = renderLedgerMarkdown(ledger(input, input), evidenceUrl ? { evidenceUrl } : {});
      const row = md.split('\n').find((l) => l.startsWith('| 1.1'))!;
      assert.ok(row, 'the row stays on one line');
      assert.ok(row.endsWith('|'));
      if (literal !== undefined) {
        assert.equal(safeCell(input), literal, 'the complete untrusted link/image is literal display text');
        const evidence = `${literal}; 1 test(s): assertion count unknown`;
        const expectedEvidence = evidenceUrl ? `[${evidence}](${evidenceUrl})` : evidence;
        // Assert both cells in full: a correct evidence span must not mask a different/bare URL in the criterion.
        // A trusted CI run is the only generated link; an @ in a literal URL is not a live mention.
        assert.equal(row, `| 1.1 ${literal} | FAILED | — | ${expectedEvidence} |`);
      } else {
        assert.doesNotMatch(row, /[<>`]/);
        assert.doesNotMatch(row, /@\w/);
      }
      assert.doesNotMatch(row, /[\u0000-\u0008\u000b-\u001f]/);
      assert.equal(md.split('\n').filter((l) => l.startsWith('|')).length, 3);
    }
  }
  assert.equal(safeCell('plain text, 100% fine'), 'plain text, 100% fine');
  assert.equal(safeCell('a|b\\'), 'a\\|b\\\\');
  assert.equal(safeCell('x &#10; y'), 'x `&#10;` y'); // visible literal entity, never an active newline
  assert.equal(safeCell('add a real assertion: a [okproof:7.1]'), 'add a real assertion: a [okproof:7.1]', 'a plain tag stays readable');
  assert.ok(!safeCell('[x](http://evil.test)').includes('](') && !safeCell('![i](http://e.test/p.png)').includes('!['), 'link and image syntax is broken');
  const titled = renderLedgerMarkdown({ ...ledger('t', 't'), title: 'Hi\n<b>@x</b>' });
  assert.equal(titled.split('\n')[0], '### okproof · #1 Hi &lt;b&gt;&#64;x&lt;/b&gt;');
});

test('report refuses to write through a symlinked output and refuses a huge ledger', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'okproof-report-'));
  const input = join(dir, 'ledger-1.json');
  await writeFile(input, JSON.stringify({ issue: '1', title: 'T', proven: true, entries: [] }));
  const target = join(dir, 'target.html');
  await writeFile(target, 'keep');
  const out = join(dir, 'out.html');
  const origErr = console.error;
  const origLog = console.log;
  const errs: string[] = [];
  console.error = (m: unknown) => void errs.push(String(m));
  console.log = () => {};
  try {
    if (await trySymlink(target, out)) {
      assert.equal(await runReportCommand(['--out', out, input]), 2);
      assert.match(errs.join('\n'), /symbolic link/);
      assert.equal(await readFile(target, 'utf8'), 'keep');
    } else t.diagnostic('symlinks not permitted here; symlink case skipped');
    const big = join(dir, 'ledger-2.json');
    await writeFile(big, '');
    await truncate(big, 50 * 1024 * 1024 + 1);
    await assert.rejects(runReportCommand(['--out', join(dir, 'ok.html'), big]), /larger than/);
  } finally {
    console.error = origErr;
    console.log = origLog;
  }
});

test('head proof loading skips symlinks and oversize files', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'okproof-heads-'));
  const proofs = join(dir, 'p');
  await mkdir(proofs);
  const body = (n: number) => `## #${n} T\n- [ ] a\n`;
  await writeFile(join(proofs, '1.md'), body(1));
  await writeFile(join(dir, 'outside.md'), body(2));
  const linked = await trySymlink(join(dir, 'outside.md'), join(proofs, '2.md'));
  await writeFile(join(proofs, '3.md'), body(3) + ' '.repeat(MAX_PROOF_BYTES));
  const notes: string[] = [];
  const got = await readHeadProofs(proofs, notes);
  assert.deepEqual([...got.keys()], ['1']);
  assert.ok(notes.some((n) => n.includes('3.md')));
  if (linked) assert.ok(notes.some((n) => n.includes('2.md') && /symlink/.test(n)));
  else t.diagnostic('symlinks not permitted here; symlink case skipped');
});

test('workflow command messages encode a hostile file name', () => {
  const evil = '.okproof/9\n::add-mask::x\n%0A\r.md';
  assert.equal(links.escapeWorkflowData(evil), '.okproof/9%0A::add-mask::x%0A%250A%0D.md');
  assert.equal(links.escapeWorkflowData('a\u0007b'), 'a?b');
  const r = links.judgeProofLinks({ files: [{ filename: evil, status: 'added' }], dir: '.okproof', linked: [1], require: true });
  assert.equal(r.offenders.length, 1);
  assert.equal(r.messages.length, 1);
  assert.doesNotMatch(r.messages[0], /[\r\n]/);
  assert.match(r.messages[0], /^\.okproof\/9%0A::add-mask::x%0A/);
});
