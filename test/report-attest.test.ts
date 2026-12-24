// E-14 report and E-6 attestation: pure builders, no network, no signing.
import { cleanEnv } from './helpers/clean-env.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, writeFile } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { buildReportHtml, countEntries, esc, readRuns } from '../src/report.js';
import { buildStatement, emitAttestation, LEDGER_PREDICATE_TYPE, sha256, verifyLedger, type LedgerFile } from '../src/attestation.js';
import type { Ledger } from '../src/ledger.js';

const root = fileURLToPath(new URL('../../', import.meta.url));
const cli = fileURLToPath(new URL('../src/cli.js', import.meta.url));
const attestScript = await import(pathToFileURL(join(root, 'scripts', 'action-attest.mjs')).href);
const COMMIT = '0123456789abcdef0123456789abcdef01234567';

const ledger = (issue: string, verdicts: string[], extra: Partial<Ledger> = {}): Ledger => ({
  issue,
  title: `Title <${issue}>`,
  proven: verdicts.every((v) => v === 'met'),
  entries: verdicts.map((v, i) => ({
    id: `${issue}.${i + 1}`,
    text: `criterion ${i + 1} <img src=x onerror=alert(1)>`,
    verdict: v as never,
    level: 2,
    required: 2,
    tests: [{ title: `test ${i + 1} "quoted" & <b>`, status: v === 'unproven' ? 'flaky' : 'passed' }],
  })),
  ...extra,
});

test('esc covers the five HTML metacharacters', () => {
  assert.equal(esc(`<a href="x">'&'</a>`), '&lt;a href=&quot;x&quot;&gt;&#39;&amp;&#39;&lt;/a&gt;');
});

test('report: static, escaped, no script or external asset, counts and history', () => {
  const html = buildReportHtml([
    { label: 'run-1', ledger: ledger('7', ['met', 'failed', 'untested']) },
    { label: 'run-2', ledger: ledger('7', ['met', 'met', 'unproven']) },
    { label: 'run-2', ledger: ledger('8', ['met']) },
  ]);
  assert.ok(html.startsWith('<!doctype html>'));
  assert.match(html, /Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src data:"/);
  assert.doesNotMatch(html, /<script|<link|<img|<iframe|https?:\/\//i, 'nothing external, nothing executable');
  const links = [...html.matchAll(/href="([^"]*)"/g)].map(([, href]) => href);
  assert.deepEqual(links, ['#issue-1', '#criteria-1', '#issue-2', '#criteria-2']);
  for (const href of links) assert.ok(html.includes(`id="${href!.slice(1)}" tabindex="-1"`));
  assert.match(html, /<nav aria-label="On this page">/);
  assert.match(html, /<main>/);
  assert.match(html, /<div class="wrap" role="region" aria-label="Latest supplied run for issue #7" tabindex="0"><table><caption>Latest supplied run for issue #7<\/caption>/);
  assert.match(html, /<th scope="col">Verdict<\/th>/);
  assert.match(html, /<th scope="row"><code>7\.2<\/code><\/th>/);
  assert.match(html, /<td class="unproven">unproven<\/td>/);
  assert.ok(!html.includes('<img src=x'), 'criterion text is escaped');
  assert.ok(html.includes('&lt;img src=x onerror=alert(1)&gt;'));
  assert.ok(html.includes('Title &lt;7&gt;'));
  assert.match(html, /History \(2 runs, supplied order\)/);
  assert.match(html, /#8 /);
  const c = countEntries(ledger('7', ['met', 'failed', 'unproven', 'untested', 'insufficient']).entries);
  assert.deepEqual(c.verdicts, { met: 1, failed: 1, unproven: 1, untested: 1, insufficient: 1, flaky: 0, partial: 0, 'wrong-build': 0 });
  assert.equal(c.flaky, 1);
  assert.match(html, /1 flaky test result/);
});

test('report CLI: reads files and a ledger directory, rejects non-ledgers', async () => {
  const d = await mkdtemp(join(tmpdir(), 'okproof-report-'));
  await mkdir(join(d, 'a'));
  await writeFile(join(d, 'a', 'ledger-7.json'), JSON.stringify(ledger('7', ['met'])));
  await writeFile(join(d, 'a', 'ledger-8.json'), JSON.stringify(ledger('8', ['failed'])));
  await writeFile(join(d, 'bad.json'), '{"nope":1}');
  const out = join(d, 'r.html');
  const r = spawnSync(process.execPath, [cli, 'report', '--out', out, join(d, 'a')], { encoding: 'utf8', env: cleanEnv() });
  assert.equal(r.status, 0, r.stderr);
  const html = await readFile(out, 'utf8');
  assert.ok(html.includes('#7 ') && html.includes('#8 '));
  const bad = spawnSync(process.execPath, [cli, 'report', '--out', out, join(d, 'bad.json')], { encoding: 'utf8', env: cleanEnv() });
  assert.notEqual(bad.status, 0);
  assert.equal(spawnSync(process.execPath, [cli, 'report'], { encoding: 'utf8', env: cleanEnv() }).status, 2);
  assert.equal((await readRuns([join(d, 'a')])).length, 2);
});

function files(): LedgerFile[] {
  const l = ledger('7', ['met', 'failed']);
  return [{ name: 'ledger-7.json', bytes: JSON.stringify(l), ledger: l }];
}

test('statement: in-toto v1, ledger digests and the commit as subjects, ledger predicate type', () => {
  const st = buildStatement(files(), { result: 'not-proven', repository: 'o/r', commit: COMMIT, runUrl: 'https://github.com/o/r/actions/runs/1', version: '0.3.0' }) as Record<string, any>;
  assert.equal(st._type, 'https://in-toto.io/Statement/v1');
  assert.equal(st.predicateType, LEDGER_PREDICATE_TYPE);
  assert.deepEqual(st.subject[0], { name: 'ledger-7.json', digest: { sha256: sha256(files()[0]!.bytes) } });
  assert.deepEqual(st.subject[1], { name: 'git+https://github.com/o/r', digest: { gitCommit: COMMIT } });
  assert.equal(st.predicate.result, 'not-proven');
  assert.equal(st.predicate.runUrl, 'https://github.com/o/r/actions/runs/1');
  assert.deepEqual(st.predicate.ledgers[0].criteria, [
    { id: '7.1', verdict: 'met', level: 2, required: 2 },
    { id: '7.2', verdict: 'failed', level: 2, required: 2 },
  ]);
  assert.throws(() => buildStatement(files(), { result: 'proven', repository: 'o/r', commit: 'abc' }), /40-character/);
  assert.throws(() => buildStatement(files(), { result: 'proven', repository: 'nope', commit: COMMIT }), /owner\/name/);
  assert.throws(() => buildStatement([], { result: 'proven', repository: 'o/r', commit: COMMIT }), /No ledger files/);
});

test('emitAttestation writes statement and predicate and lists the ledger files as subjects', async () => {
  const d = await mkdtemp(join(tmpdir(), 'okproof-att-'));
  await writeFile(join(d, 'ledger-7.json'), files()[0]!.bytes);
  const r = await emitAttestation(d, d, { result: 'proven', repository: 'o/r', commit: COMMIT });
  assert.deepEqual(r.ledgers, [join(d, 'ledger-7.json')]);
  const predicate = JSON.parse(await readFile(r.predicate, 'utf8'));
  assert.equal(predicate.ledgers[0].sha256, sha256(files()[0]!.bytes));
  assert.equal(JSON.parse(await readFile(r.statement, 'utf8')).predicate.result, 'proven');
});

test('verify: needs a valid signature, a listed digest and result "proven"; says a signature is not a pass', async () => {
  const d = await mkdtemp(join(tmpdir(), 'okproof-ver-'));
  const f = join(d, 'ledger-7.json');
  const bytes = JSON.stringify({ ...JSON.parse(files()[0]!.bytes), proven: true }); // a ledger that agrees with its signed result
  await writeFile(f, bytes);
  const answer = (result: string, digest = sha256(bytes)) => () => ({
    status: 0,
    stderr: '',
    stdout: JSON.stringify([{ verificationResult: { statement: { predicate: { result, commit: COMMIT, runUrl: 'https://x/run', ledgers: [{ file: 'ledger-7.json', sha256: digest }] } } } }]),
  });
  const calls: string[][] = [];
  const spy = (cmd: string, args: string[]) => {
    calls.push([cmd, ...args]);
    return answer('proven')();
  };
  const good = await verifyLedger(f, 'o/r', spy);
  assert.equal(good.ok, true);
  assert.deepEqual(calls[0]!.slice(0, 3), ['gh', 'attestation', 'verify']);
  assert.ok(calls[0]!.includes('--predicate-type') && calls[0]!.includes(LEDGER_PREDICATE_TYPE));
  assert.match(good.lines.join('\n'), /does not say the criteria were met/);

  const failed = await verifyLedger(f, 'o/r', answer('not-proven'));
  assert.equal(failed.ok, false, 'a valid signature on a failed gate is not a pass');
  assert.match(failed.lines.join('\n'), /predicate result: not-proven/);
  const other = await verifyLedger(f, 'o/r', answer('proven', 'f'.repeat(64)));
  assert.equal(other.ok, false);
  assert.match(other.lines.join('\n'), /different ledger bytes/);
  const bad = await verifyLedger(f, 'o/r', () => ({ status: 1, stdout: '', stderr: 'no matching attestations' }));
  assert.equal(bad.ok, false);
  assert.equal((await verifyLedger(f, 'bad repo', spy)).ok, false);
});

test('action-attest skips without OIDC, for forks, and unless attest is true', () => {
  const base = { ATTEST: 'true', ACTIONS_ID_TOKEN_REQUEST_URL: 'https://token', GITHUB_REPOSITORY: 'o/r' };
  assert.equal(attestScript.skipReason(base, undefined), undefined);
  assert.match(attestScript.skipReason({ ...base, ACTIONS_ID_TOKEN_REQUEST_URL: '' }, undefined), /id-token: write/);
  assert.match(attestScript.skipReason(base, { pull_request: { head: { repo: { full_name: 'fork/r' } } } }), /fork/);
  assert.equal(attestScript.skipReason(base, { pull_request: { head: { repo: { full_name: 'o/r' } } } }), undefined);
  assert.match(attestScript.skipReason({ ...base, ATTEST: 'false' }, undefined), /not true/);
});

test('action.yml: attest is off by default, signs with a pinned action, uploads ledgers after the gate', async () => {
  const yml = await readFile(join(root, 'action.yml'), 'utf8');
  assert.match(yml, /\n {2}attest:[\s\S]*?default: 'false'/);
  assert.match(yml, /\n {2}upload-ledgers:[\s\S]*?default: 'true'/);
  assert.match(yml, /uses: actions\/attest@[0-9a-f]{40} # v/);
  assert.match(yml, /uses: actions\/upload-artifact@[0-9a-f]{40} # v/);
  assert.ok(yml.indexOf('- name: Gate') < yml.indexOf('- name: Sign the ledgers'), 'signing comes after the gate');
  assert.ok(yml.indexOf('- name: Gate') < yml.indexOf('- name: Upload ledgers'));
  assert.match(yml, /Upload ledgers\n {6}if: \$\{\{ !cancelled\(\)/);
  assert.match(yml, /Upload ledgers[\s\S]*?continue-on-error: true/);
});

test('verify: pins reach gh, the file goes after "--", the attestation for THIS file is read, and a ledger that disagrees with its signed predicate fails', async () => {
  const d = await mkdtemp(join(tmpdir(), 'okproof-ver2-'));
  const f = join(d, 'ledger-7.json');
  const bytes = JSON.stringify({ ...JSON.parse(files()[0]!.bytes), proven: true });
  await writeFile(f, bytes);
  const digest = sha256(bytes);
  const att = (subjectDigest: string, result: string, listed = digest) => ({
    verificationResult: { statement: { subject: [{ digest: { sha256: subjectDigest } }], predicate: { result, commit: COMMIT, runUrl: 'https://x/run', ledgers: [{ file: 'ledger-7.json', sha256: listed }] } } },
  });
  const calls: string[][] = [];
  const two = (cmd: string, args: string[]) => {
    calls.push([cmd, ...args]);
    // the first attestation is for another file and says not-proven; the second is for this file
    return { status: 0, stderr: '', stdout: JSON.stringify([att('a'.repeat(64), 'not-proven'), att(digest, 'proven')]) };
  };
  const r = await verifyLedger(f, 'o/r', two, { signerWorkflow: 'o/r/.github/workflows/ci.yml', sourceRef: 'refs/heads/main' });
  assert.equal(r.ok, true, r.lines.join('\n'));
  const args = calls[0]!;
  assert.ok(args.includes('--signer-workflow') && args.includes('o/r/.github/workflows/ci.yml'));
  assert.ok(args.includes('--source-ref') && args.includes('refs/heads/main'));
  assert.equal(args[args.length - 2], '--');
  assert.equal(args[args.length - 1], f);
  assert.equal((await verifyLedger(f, 'o/r', two, { signerWorkflow: '--evil' })).ok, false, 'a pin that looks like a flag is refused');
  assert.equal(calls.length, 1, 'the refused pin never reached gh');
  // the ledger claims proven=false but the signed predicate says proven
  const falseLedger = JSON.stringify({ ...JSON.parse(bytes), proven: false });
  const g = join(d, 'ledger-8.json');
  await writeFile(g, falseLedger);
  const d2 = sha256(falseLedger);
  const lying = () => ({ status: 0, stderr: '', stdout: JSON.stringify([att(d2, 'proven', d2)]) });
  const bad = await verifyLedger(g, 'o/r', lying);
  assert.equal(bad.ok, false);
  assert.match(bad.lines.join('\n'), /they disagree/);
});
