// Partial and wrong-build verdicts, and the Decision header.
import { cleanEnv } from './helpers/clean-env.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, writeFile } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { inspectCtrf, inspectJUnit, assessCompleteness } from '../src/results-meta.js';
import { parseCTRF } from '../src/ctrf.js';
import { checkBuild, commitMatches, parseCommits, recordedIdentity, resolveExpectation } from '../src/build-identity.js';
import { buildLedger, renderLedgerMarkdown } from '../src/ledger.js';
import { parseProof } from '../src/proof.js';
import { needsLiveCheck } from '../src/decision.js';

const cli = fileURLToPath(new URL('../src/cli.js', import.meta.url));
const SHA_A = 'a'.repeat(40);
const SHA_B = 'b'.repeat(40);

function okproof(args: string[], cwd: string, env: Record<string, string> = {}) {
  const e: NodeJS.ProcessEnv = cleanEnv({ ...env });
  for (const k of ['GITHUB_ACTIONS', 'GITHUB_TOKEN', 'GH_TOKEN', 'GITHUB_SHA', 'OKPROOF_EXPECT_COMMIT', 'OKPROOF_EXPECT_URL', 'OKPROOF_BASELINE']) if (!(k in env)) delete e[k];
  const r = spawnSync(process.execPath, [cli, ...args], { env: e, encoding: 'utf8', cwd });
  return { status: r.status, out: `${r.stdout}${r.stderr}` };
}

const PROOF = '## #7 Demo\n- [ ] First thing works\n- [ ] Second thing works\n';
const tc = (n: number): string => `<testcase name="t${n} [okproof:7.${n}]" assertions="2"/>`;
const junit = (body: string, suiteAttrs = '', props = ''): string => `<?xml version="1.0"?><testsuites><testsuite name="s" ${suiteAttrs}>${props}${body}</testsuite></testsuites>`;

async function project(results: string, file = 'results.xml') {
  const root = await mkdtemp(join(tmpdir(), 'okproof-build-'));
  const dir = join(root, '.okproof');
  await mkdir(dir);
  await writeFile(join(dir, '7.md'), PROOF);
  await writeFile(join(root, file), results);
  return { root, dir, file };
}

test('JUnit: declared count, truncation and identity are read', () => {
  const ok = inspectJUnit(junit(tc(1) + tc(2), 'tests="2"'));
  assert.equal(ok.testcases, 2);
  assert.equal(ok.declared, 2);
  assert.deepEqual(ok.truncated, []);
  assert.equal(assessCompleteness(ok).partial, false);

  const mismatch = inspectJUnit(junit(tc(1), 'tests="5"'));
  assert.equal(mismatch.declared, 5);
  assert.match(assessCompleteness(mismatch).reasons.join(), /summary says 5 tests but holds 1/);

  const cut = inspectJUnit('<testsuites><testsuite name="s" tests="2"><testcase name="a"/><testcase name="b">');
  assert.ok(cut.truncated.length > 0, 'XML that ends inside a suite is a truncated report');

  const marked = inspectJUnit(junit(tc(1), 'tests="1"', '<properties><property name="aborted" value="true"/></properties>'));
  assert.match(marked.truncated.join(), /aborted/);

  const id = inspectJUnit(junit(tc(1), 'tests="1"', `<properties><property name="okproof.commit" value="${SHA_A}"/><property name="okproof.url" value="http://x.test"/></properties>`));
  assert.equal(id.commit, SHA_A);
  assert.equal(id.url, 'http://x.test');
});

test('JUnit: an outer testsuites count is compared with every nested suite, not double counted', () => {
  const nested = '<testsuites tests="3"><testsuite name="a" tests="2"><testcase name="x"/><testcase name="y"/></testsuite><testsuite name="b" tests="1"><testcase name="z"/></testsuite></testsuites>';
  const m = inspectJUnit(nested);
  assert.equal(m.testcases, 3);
  assert.equal(m.declared, 3);
  const noWrapper = '<testsuite name="a" tests="2"><testcase name="x"/><testcase name="y"/></testsuite>';
  assert.equal(inspectJUnit(noWrapper).declared, 2);
});

test('CTRF: summary versus tests array, markers and identity', () => {
  const doc = (tests: number, summary: number, extra: object = {}): string => JSON.stringify({ results: { tool: { name: 'x' }, summary: { tests: summary }, tests: Array.from({ length: tests }, (_, i) => ({ name: `t${i}`, status: 'passed' })), ...extra } });
  assert.equal(assessCompleteness(inspectCtrf(doc(2, 2))).partial, false);
  assert.match(assessCompleteness(inspectCtrf(doc(1, 4))).reasons.join(), /summary says 4 tests but holds 1/);
  assert.match(inspectCtrf(doc(1, 1, { extra: { interrupted: true } })).truncated.join(), /interrupted/);
  assert.equal(inspectCtrf(doc(1, 1, { extra: { commit: SHA_A } })).commit, SHA_A);
  assert.equal(inspectCtrf(doc(1, 1, { environment: { commit: SHA_B } })).commit, SHA_B);
});

test('CTRF completeness honors the same leading UTF-8 BOM as outcome parsing', () => {
  for (const [declared, interrupted] of [[1, false], [2, false], [1, true]] as const) {
    const text = JSON.stringify({ results: { summary: { tests: declared }, tests: [{ name: 'neutral token [okproof:7.1]', status: 'passed' }], extra: { commit: SHA_A, interrupted } } });
    const marked = '\uFEFF' + text;
    assert.deepEqual(parseCTRF(marked), parseCTRF(text));
    assert.deepEqual(inspectCtrf(marked), inspectCtrf(text));
    assert.equal(assessCompleteness(inspectCtrf(marked)).partial, declared !== 1 || interrupted);
  }
  assert.throws(() => inspectCtrf('\uFEFFnot JSON'), /Not valid CTRF JSON/);
});

test('baseline: fewer testcases than the baseline is partial', () => {
  const m = inspectJUnit(junit(tc(1), 'tests="1"'));
  assert.equal(assessCompleteness(m, 1).partial, false);
  assert.match(assessCompleteness(m, 40).reasons.join(), /fewer than the baseline of 40/);
});

test('expectation: parsing, matching and the recorded identity', () => {
  assert.deepEqual(parseCommits(`${SHA_A}, ${SHA_B},`), [SHA_A, SHA_B]);
  assert.throws(() => parseCommits('not-a-sha'), /7 to 64 hex digits/);
  assert.equal(resolveExpectation({}), undefined, 'inactive without an expectation');
  assert.deepEqual(resolveExpectation({ OKPROOF_EXPECT_COMMIT: SHA_A, OKPROOF_EXPECT_URL: 'https://App.example.com/x/y' }), { commits: [SHA_A], url: 'https://app.example.com' });
  assert.throws(() => resolveExpectation({ OKPROOF_EXPECT_URL: 'ftp://x' }), /http\(s\)/);
  assert.equal(commitMatches([SHA_A], SHA_A.slice(0, 8)), true, 'a short sha matches by prefix');
  assert.equal(commitMatches([SHA_A], SHA_B), false);
  assert.equal(commitMatches([SHA_A], 'abc'), false, 'too short to mean anything');
  assert.deepEqual(recordedIdentity({ format: 'junit', testcases: 0, truncated: [], commit: SHA_A }, { GITHUB_SHA: SHA_B }), { commit: SHA_A, source: 'results' });
  assert.deepEqual(recordedIdentity(undefined, { GITHUB_SHA: SHA_B }), { commit: SHA_B, source: 'env' });
  assert.deepEqual(recordedIdentity(undefined, {}), { source: 'none' });
});

test('checkBuild: differs, missing, matches, wrong origin', () => {
  const exp = { commits: [SHA_A] };
  assert.equal(checkBuild(undefined, { source: 'none' }), undefined);
  assert.equal(checkBuild(exp, { commit: SHA_A, source: 'results' })?.ok, true);
  assert.match(checkBuild(exp, { commit: SHA_B, source: 'results' })?.reason ?? '', /different build/);
  assert.match(checkBuild(exp, { source: 'none' })?.reason ?? '', /do not say which commit/);
  const urlExp = { commits: [], url: 'https://app.example.com' };
  assert.equal(checkBuild(urlExp, { url: 'https://app.example.com/page', source: 'results' })?.ok, true);
  assert.match(checkBuild(urlExp, { url: 'https://staging.example.com', source: 'results' })?.reason ?? '', /different deployment/);
  assert.equal(checkBuild(urlExp, { source: 'none' })?.ok, true, 'a missing url is not a mismatch');
});

test('buildLedger: wrong-build overrides every criterion; partial replaces untested only', () => {
  const proof = parseProof(PROOF);
  const outcomes = [{ title: 't1 [okproof:7.1]', status: 'passed', assertions: 3 }];
  const bad = buildLedger(proof, outcomes, { run: { build: checkBuild({ commits: [SHA_A] }, { commit: SHA_B, source: 'results' }) } });
  assert.deepEqual(bad.entries.map((e) => e.verdict), ['wrong-build', 'wrong-build']);
  assert.equal(bad.proven, false);
  assert.match(renderLedgerMarkdown(bad), /WRONG BUILD/);
  assert.match(renderLedgerMarkdown(bad), /Blocked because the tests ran against a different build/);

  const part = buildLedger(proof, outcomes, { run: { partial: { partial: true, reasons: ['the report ends inside an open <testsuite>'] } } });
  assert.deepEqual(part.entries.map((e) => e.verdict), ['met', 'partial']);
  assert.equal(part.proven, false);
  assert.match(renderLedgerMarkdown(part), /PARTIAL/);
  assert.match(renderLedgerMarkdown(part), /run looks incomplete/);

  const clean = buildLedger(proof, outcomes, {});
  assert.deepEqual(clean.entries.map((e) => e.verdict), ['met', 'untested'], 'nothing changes without an assessment');
});

test('gate: a truncated run reports partial, never a pass', async () => {
  const cut = `<testsuites><testsuite name="s" tests="2">${tc(1)}`; // second testcase and the closing tags are gone
  const { root, file } = await project(cut);
  const r = okproof(['gate', '--results', file], root);
  assert.equal(r.status, 1, r.out);
  assert.match(r.out, /criterion 7\.2 is partial/);
  assert.match(r.out, /looks incomplete/);
});

test('gate: summary count mismatch is partial; a complete run passes', async () => {
  const short = await project(junit(tc(1), 'tests="2"'));
  const a = okproof(['gate', '--results', short.file], short.root);
  assert.equal(a.status, 1, a.out);
  assert.match(a.out, /7\.2 is partial/);
  const full = await project(junit(tc(1) + tc(2), 'tests="2"'));
  const b = okproof(['gate', '--results', full.file], full.root);
  assert.equal(b.status, 0, b.out);
});

test('gate: --baseline marks a smaller run partial', async () => {
  const { root, file } = await project(junit(tc(1), 'tests="1"'));
  const r = okproof(['gate', '--results', file, '--baseline', '30'], root);
  assert.equal(r.status, 1, r.out);
  assert.match(r.out, /fewer than the baseline of 30/);
});

test('gate: --expect-commit fails a different or unidentified build and passes a matching one', async () => {
  const props = (sha: string): string => `<properties><property name="okproof.commit" value="${sha}"/></properties>`;
  const other = await project(junit(tc(1) + tc(2), 'tests="2"', props(SHA_B)));
  const bad = okproof(['gate', '--results', other.file, '--expect-commit', SHA_A], other.root);
  assert.equal(bad.status, 1, bad.out);
  assert.match(bad.out, /tested a different build/);

  const none = await project(junit(tc(1) + tc(2), 'tests="2"'));
  const missing = okproof(['gate', '--results', none.file, '--expect-commit', SHA_A], none.root);
  assert.equal(missing.status, 1, missing.out);
  assert.match(missing.out, /do not say which commit/);

  const good = await project(junit(tc(1) + tc(2), 'tests="2"', props(SHA_A)));
  const ok = okproof(['gate', '--results', good.file, '--expect-commit', SHA_A], good.root);
  assert.equal(ok.status, 0, ok.out);

  const viaEnv = okproof(['gate', '--results', good.file], good.root, { OKPROOF_EXPECT_COMMIT: `${SHA_B},${SHA_A}` });
  assert.equal(viaEnv.status, 0, viaEnv.out);

  const fromEnvSha = okproof(['gate', '--results', none.file], none.root, { OKPROOF_EXPECT_COMMIT: SHA_A, GITHUB_SHA: SHA_A });
  assert.equal(fromEnvSha.status, 0, fromEnvSha.out);
  const wrongEnvSha = okproof(['gate', '--results', none.file], none.root, { OKPROOF_EXPECT_COMMIT: SHA_A, GITHUB_SHA: SHA_B });
  assert.equal(wrongEnvSha.status, 1, wrongEnvSha.out);
});

test('ingest writes the verdicts, the build record and the Decision header into the ledger', async () => {
  const { root, dir, file } = await project(junit(tc(1) + tc(2), 'tests="2"', `<properties><property name="okproof.commit" value="${SHA_B}"/></properties>`));
  const r = okproof(['ingest', file, '.okproof'], root, { OKPROOF_EXPECT_COMMIT: SHA_A });
  assert.equal(r.status, 0, r.out);
  const ledger = JSON.parse(await readFile(join(dir, 'ledger-7.json'), 'utf8'));
  assert.deepEqual(ledger.entries.map((e: { verdict: string }) => e.verdict), ['wrong-build', 'wrong-build']);
  assert.equal(ledger.build.ok, false);
  assert.equal(ledger.build.recorded.commit, SHA_B);
  const md = await readFile(join(dir, 'ledger-7.md'), 'utf8');
  assert.match(md, /Decision: NOT DONE/);
  // A committed ledger is held to the expectation too.
  const g = okproof(['gate', '.okproof'], root, { OKPROOF_EXPECT_COMMIT: SHA_A });
  assert.equal(g.status, 1, g.out);
  assert.match(g.out, /tested a different build/);
});

test('without an expectation nothing changes: the same results pass', async () => {
  const { root, file } = await project(junit(tc(1) + tc(2), 'tests="2"', `<properties><property name="okproof.commit" value="${SHA_B}"/></properties>`));
  const r = okproof(['gate', '--results', file], root);
  assert.equal(r.status, 0, r.out);
});

test('Decision header: counts, one blocking reason, live-check list', () => {
  const proof = parseProof(PROOF);
  const ok = buildLedger(proof, [
    { title: 't1 [okproof:7.1]', status: 'passed', assertions: 3, evidence: 'passed in 0.1s (unit)' },
    { title: 't2 [okproof:7.2]', status: 'passed', assertions: 3, evidence: 'test-results/trace.zip' },
  ]);
  const live = needsLiveCheck(ok);
  assert.deepEqual(live.map((l) => [l.id, l.why]), [['7.1', 'E2, unit-level'], ['7.2', 'E2, test-only']]);
  const md = renderLedgerMarkdown(ok);
  assert.match(md, /Decision: DONE/);
  assert.match(md, /Still needs a live check after deploy: 7\.1 \(E2, unit-level\), 7\.2 \(E2, test-only\)/);

  const failing = buildLedger(proof, [{ title: 't1 [okproof:7.1]', status: 'failed' }]);
  const fmd = renderLedgerMarkdown(failing);
  assert.match(fmd, /Decision: NOT DONE/);
  assert.match(fmd, /Blocked because criterion 7\.1 failed/);
});

test('results inspection is linear on hostile input', () => {
  const big = '<testsuite>' + '<testcase name="a"'.repeat(20000) + '</testsuite>';
  const t0 = Date.now();
  inspectJUnit(big);
  inspectJUnit('<'.repeat(200000));
  assert.ok(Date.now() - t0 < 3000);
});

test('a tagged testcase left open at the end of a truncated report is not a pass', async () => {
  // 7.1 finished; 7.2 is the test the run was killed inside. parseJUnit would call it passed.
  const cut = `<testsuites><testsuite name="s" tests="2">${tc(1)}<testcase name="t2 [okproof:7.2]" assertions="2">`;
  assert.equal(inspectJUnit(cut).openCase, 't2 [okproof:7.2]');
  const { root, dir, file } = await project(cut);
  const gate = okproof(['gate', '--results', file], root);
  assert.equal(gate.status, 1, gate.out);
  assert.match(gate.out, /criterion 7\.2 is partial/);
  const ing = okproof(['ingest', file, '.okproof'], root);
  assert.equal(ing.status, 0, ing.out);
  const ledger = JSON.parse(await readFile(join(dir, 'ledger-7.json'), 'utf8'));
  assert.deepEqual(ledger.entries.map((e: { verdict: string }) => e.verdict), ['met', 'partial']);
  assert.match(ledger.entries[1].reason, /the report ends inside the test/);
});

test('OKPROOF_RECORDED_COMMIT: below the results file own commit, above GITHUB_SHA, ignored unless it is a hex commit', async () => {
  const { recordedIdentity } = await import('../src/build-identity.js');
  const a = 'a'.repeat(40);
  const b = 'b'.repeat(40);
  const c = 'c'.repeat(40);
  const noMeta = recordedIdentity(undefined, { GITHUB_SHA: a, OKPROOF_RECORDED_COMMIT: b });
  assert.equal(noMeta.commit, b);
  assert.equal(noMeta.source, 'env');
  assert.equal(recordedIdentity({ commit: c } as never, { GITHUB_SHA: a, OKPROOF_RECORDED_COMMIT: b }).commit, c, 'the results own commit wins');
  assert.equal(recordedIdentity(undefined, { GITHUB_SHA: a, OKPROOF_RECORDED_COMMIT: 'not-a-sha' }).commit, a, 'a value that is not a commit is ignored');
  assert.equal(recordedIdentity(undefined, { GITHUB_SHA: a }).commit, a, 'without it nothing changes');
  assert.equal(recordedIdentity(undefined, { OKPROOF_RECORDED_COMMIT: b.toUpperCase() }).commit, b, 'case is normalised');
});
