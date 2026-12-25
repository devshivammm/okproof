import { cleanEnv } from './helpers/clean-env.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, writeFile } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildLedger } from '../src/ledger.js';
import { parseProof } from '../src/proof.js';
import { parseJUnit } from '../src/junit.js';
import { parseCTRF } from '../src/ctrf.js';
import { expandResults, loadResults, mergeOutcomes, runCommit, runIdentity, runTime } from '../src/results-merge.js';
import { applyQuarantine, readQuarantine } from '../src/quarantine.js';
import { applyTagScope } from '../src/tag-scope.js';
import { danglingTags } from '../src/dangling.js';
import { runUrl, truncateAtRow } from '../src/comment.js';
import { buildCheckOutput, publishCheck } from '../src/checks.js';
import { analyzeSource } from '../src/lint.js';
import { rankSuggestions, scanTestNames, testName } from '../src/suggest.js';
import { explainEntry } from '../src/explain.js';

const cli = fileURLToPath(new URL('../src/cli.js', import.meta.url));
const tmp = () => mkdtemp(join(tmpdir(), 'okproof-ri-'));
const proof = parseProof('## #9 Demo\n- [ ] A user can sign in with a password\n- [ ] The palette shows three colors\n');

async function fixture() {
  const root = await tmp();
  await mkdir(join(root, '.okproof'));
  await mkdir(join(root, 'results'));
  await writeFile(join(root, '.okproof', '9.md'), '## #9 Demo\n- [ ] A user can sign in with a password\n- [ ] The palette shows three colors\n');
  return root;
}
const tc = (name: string, extra = '') => `<testcase name="${name}" classname="c" assertions="1">${extra}</testcase>`;
const suite = (body: string) => `<testsuite name="shard">${body}</testsuite>`;

test('Playwright shards: two JUnit files merge, and a glob finds both', async () => {
  const root = await fixture();
  await writeFile(join(root, 'results', 'a.xml'), suite(tc('sign in [okproof:9.1]')));
  await writeFile(join(root, 'results', 'b.xml'), suite(tc('palette [okproof:9.2]')));
  const files = await expandResults(['results/*.xml'], root);
  assert.equal(files.length, 2);
  const loaded = await loadResults(['results/*.xml', 'results/a.xml'], { cwd: root });
  assert.deepEqual(loaded.files.map((f) => f.path), ['results/a.xml', 'results/b.xml']);
  assert.equal(loaded.outcomes.length, 2);
  assert.equal(buildLedger(proof, loaded.outcomes).proven, true);
});

test('a glob that matches nothing is an error', async () => {
  const root = await fixture();
  await assert.rejects(expandResults(['results/*.xml'], root), /No file matches/);
});

test('Cypress per-spec [hash] files and Jest projects merge; the worst status wins across files', () => {
  const a = parseJUnit(suite(tc('sign in [okproof:9.1]')));
  const b = parseJUnit(suite(tc('sign in [okproof:9.1]', '<failure/>')));
  const merged = mergeOutcomes([a, b]);
  assert.equal(merged.length, 1);
  assert.equal(merged[0]!.status, 'failed');
  // Within one file, identical outcomes are both kept.
  assert.equal(mergeOutcomes([[...a, ...a]]).length, 2);
  const ctrf = parseCTRF(JSON.stringify({ results: { tests: [{ name: 'x [okproof:9.1]', status: 'passed', filePath: 'a.ts', suite: ['p', 'q'] }] } }));
  assert.equal(ctrf[0]!.suite, 'p > q');
  assert.equal(ctrf[0]!.file, 'a.ts');
});

test('run identity only records validated values', () => {
  const r = runIdentity({ GITHUB_RUN_ID: '123', GITHUB_RUN_ATTEMPT: '2', GITHUB_SHA: 'a'.repeat(40) }, new Date(0));
  // Both field sets are written: id/sha/timestamp and run_id/commit/at; readers accept either.
  assert.deepEqual(r, { id: '123.2', run_id: '123', sha: 'a'.repeat(40), commit: 'a'.repeat(40), timestamp: '1970-01-01T00:00:00.000Z', at: '1970-01-01T00:00:00.000Z' });
  assert.equal(runCommit({ sha: 'abc' }), 'abc');
  assert.equal(runCommit({ commit: 'def', sha: 'abc' }), 'def');
  assert.equal(runTime({ timestamp: 'T' }), 'T');
  assert.equal(runIdentity({ GITHUB_RUN_ID: 'x;rm', GITHUB_SHA: 'zz' }).id, undefined);
});

test('ingest --results with a glob writes results[] and run identity into the ledger; --dir is repeatable', async () => {
  const root = await fixture();
  await mkdir(join(root, 'pkg'));
  await writeFile(join(root, 'pkg', '10.md'), '## #10 Pkg\n- [ ] Exports are listed alphabetically\n');
  await writeFile(join(root, 'results', 'a.xml'), suite(tc('sign in [okproof:9.1]') + tc('palette [okproof:9.2]') + tc('exports listed alphabetically [okproof:10.1]')));
  const r = spawnSync(process.execPath, [cli, 'ingest', '--results', 'results/*.xml', '--dir', '.okproof', '--dir', 'pkg'], { cwd: root, encoding: 'utf8', env: cleanEnv({ GITHUB_RUN_ID: '77' }) });
  assert.equal(r.status, 0, r.stderr + r.stdout);
  const l9 = JSON.parse(await readFile(join(root, '.okproof', 'ledger-9.json'), 'utf8'));
  assert.equal(l9.results[0].path, 'results/a.xml');
  assert.match(l9.results[0].sha256, /^[0-9a-f]{64}$/);
  assert.equal(l9.run.id, '77');
  assert.ok(JSON.parse(await readFile(join(root, 'pkg', 'ledger-10.json'), 'utf8')).proven);
});

test('a flaky pass is the flaky verdict, not failed; failed still wins over flaky', () => {
  const l = buildLedger(proof, [
    { title: 'a [okproof:9.1]', status: 'flaky', assertions: 1 },
    { title: 'b [okproof:9.2]', status: 'flaky', assertions: 1 },
    { title: 'c [okproof:9.2]', status: 'failed', assertions: 1 },
  ]);
  assert.deepEqual(l.entries.map((e) => e.verdict), ['flaky', 'failed']);
});

test('quarantine: honoured only with a clean second pass, expired entries ignored, owner and expiry kept', async () => {
  const root = await fixture();
  const dir = join(root, '.okproof');
  await writeFile(join(dir, 'quarantine.json'), JSON.stringify([
    { test: 'flaky one [okproof:9.1]', owner: 'team-a', expires: '2999-01-01' },
    { test: 'old [okproof:9.2]', owner: 'team-b', expires: '2001-01-01' },
    { test: 'typo [okproof:9.2]', owner: 'team-b', expires: 'next week' },
  ]));
  const state = await readQuarantine(dir, new Date('2026-11-29'));
  assert.equal(state.active.length, 1);
  assert.equal(state.expired.length, 2);
  const outcomes = [
    { title: 'flaky one [okproof:9.1]', status: 'flaky', assertions: 1 },
    { title: 'old [okproof:9.2]', status: 'flaky', assertions: 1 },
  ];
  const applied = applyQuarantine(outcomes, state);
  assert.equal(applied.honoured[0]!.owner, 'team-a');
  // Sole evidence: still not met.
  assert.equal(buildLedger(proof, applied.outcomes).entries[0]!.verdict, 'flaky');
  // With another clean asserting pass it is met, and the quarantined test is listed.
  const withPass = applyQuarantine([...outcomes, { title: 'solid [okproof:9.1]', status: 'passed', assertions: 2 }], state);
  const e = buildLedger(proof, withPass.outcomes).entries[0]!;
  assert.equal(e.verdict, 'met');
  assert.equal(e.quarantined![0]!.owner, 'team-a');
  assert.equal(e.quarantined![0]!.expires, '2999-01-01');
  // An expired entry does not apply.
  assert.equal(buildLedger(proof, applied.outcomes).entries[1]!.verdict, 'flaky');
  // Only flaky tests can be quarantined.
  assert.equal(applyQuarantine([{ title: 'flaky one [okproof:9.1]', status: 'failed' }], state).honoured.length, 0);
});

test('gate --allow-quarantined agrees with ingest; without the flag the flaky test blocks', async () => {
  const root = await fixture();
  await writeFile(join(root, '.okproof', 'quarantine.json'), JSON.stringify([{ test: 'sign in flaky [okproof:9.1]', owner: 'o', expires: '2999-12-31' }]));
  const flakyXml = suite(tc('sign in flaky [okproof:9.1]', '<flakyFailure message="m"/>') + tc('sign in solid [okproof:9.1]') + tc('palette [okproof:9.2]'));
  await writeFile(join(root, 'results', 'a.xml'), flakyXml);
  const run = (...a: string[]) => spawnSync(process.execPath, [cli, ...a], { cwd: root, encoding: 'utf8', env: cleanEnv() });
  assert.equal(run('gate', '--results', 'results/a.xml').status, 1);
  const ok = run('gate', '--results', 'results/a.xml', '--allow-quarantined');
  assert.equal(ok.status, 0, ok.stderr + ok.stdout);
  assert.match(ok.stdout, /quarantined flaky test.*owner o, expires 2999-12-31/);
});

test('--tag-scope suite lets a classname or suite tag claim its tests', () => {
  const o = [{ title: 'works', status: 'passed', assertions: 1, classname: 'Palette [okproof:9.2]', suite: 'S [okproof:9.1]' }];
  assert.deepEqual(buildLedger(proof, o).entries.map((e) => e.verdict), ['untested', 'untested']);
  const scoped = applyTagScope(o, 'suite');
  assert.deepEqual(buildLedger(proof, scoped).entries.map((e) => e.verdict), ['met', 'met']);
  assert.equal(o[0]!.title, 'works');
});

test('dangling tags in results are reported', () => {
  const d = danglingTags([{ title: 'x [okproof:9.7]', status: 'passed' }, { title: 'y [okproof:9.1]', status: 'passed' }], new Set(['9.1']));
  assert.deepEqual(d.map((x) => x.id), ['9.7']);
});

test('comment truncation cuts at a row boundary and says how many criteria are hidden', () => {
  const rows = Array.from({ length: 100 }, (_, i) => `| 9.${i} criterion ${'x'.repeat(40)} | met | E2 | ok |`);
  const body = ['head', '| Criterion | Verdict | Level | Evidence |', '| --- | --- | --- | --- |', ...rows].join('\n');
  const cut = truncateAtRow(body, 2000);
  assert.ok(cut.length <= 2000);
  const kept = cut.split('\n').filter((l) => l.startsWith('| 9.'));
  assert.ok(kept.every((l) => l.endsWith('| ok |')), 'no row is cut in half');
  assert.match(cut, new RegExp(`${100 - kept.length} more criteria not shown`));
});

test('run URL is built only from validated parts', () => {
  assert.equal(runUrl({ GITHUB_SERVER_URL: 'https://github.com', GITHUB_REPOSITORY: 'a/b', GITHUB_RUN_ID: '5' }), 'https://github.com/a/b/actions/runs/5');
  assert.equal(runUrl({ GITHUB_SERVER_URL: 'http://github.com', GITHUB_REPOSITORY: 'a/b', GITHUB_RUN_ID: '5' }), undefined);
  assert.equal(runUrl({ GITHUB_SERVER_URL: 'https://github.com', GITHUB_REPOSITORY: 'a/b', GITHUB_RUN_ID: '5/../x' }), undefined);
});

function fakeChecks(listJson: unknown, status = 200) {
  const calls: { url: string; method: string; body?: string }[] = [];
  const f = (async (url: string, init?: RequestInit) => {
    calls.push({ url, method: init?.method ?? 'GET', body: init?.body as string | undefined });
    if (!init?.method) return new Response(JSON.stringify(listJson), { status });
    return new Response(JSON.stringify({ id: 99 }), { status: status === 200 ? 201 : status });
  }) as unknown as typeof fetch;
  return { f, calls };
}

test('check run: head sha from the event, annotations for non-met criteria, 50 per request', async () => {
  const root = await tmp();
  const event = join(root, 'e.json');
  const head = 'b'.repeat(40);
  await writeFile(event, JSON.stringify({ pull_request: { head: { sha: head, repo: { full_name: 'o/r' } } } }));
  const ledger = buildLedger(proof, [{ title: 'sign in [okproof:9.1]', status: 'failed' }]);
  const many = { ...ledger, entries: Array.from({ length: 120 }, (_, i) => ({ ...ledger.entries[1]!, id: `9.${i + 10}` })) };
  const locations = new Map(many.entries.map((e, i) => [e.id, { file: 'tests/a.spec.ts', line: i + 1 }]));
  const out = buildCheckOutput([{ dir: '.okproof', ledgers: [many], locations }], { ok: false, problems: ['p'] });
  assert.equal(out.annotations.length, 120);
  assert.equal(out.conclusion, 'failure');
  const { f, calls } = fakeChecks({ check_runs: [] });
  const r = await publishCheck(out, { GITHUB_ACTIONS: 'true', GITHUB_TOKEN: 't', GITHUB_REPOSITORY: 'o/r', GITHUB_EVENT_PATH: event, GITHUB_SHA: 'c'.repeat(40) }, f);
  assert.equal(r.status, 'created');
  const posts = calls.filter((c) => c.method !== 'GET');
  assert.equal(posts.length, 3);
  assert.equal(JSON.parse(posts[0]!.body!).head_sha, head);
  assert.equal(JSON.parse(posts[0]!.body!).output.annotations.length, 50);
  assert.equal(posts[1]!.method, 'PATCH');
});

test('check run: a fork, a 403, a bad repository and a bad sha fall back without throwing', async () => {
  const out = buildCheckOutput([{ dir: 'd', ledgers: [buildLedger(proof, [])] }], { ok: false, problems: [] });
  const root = await tmp();
  const event = join(root, 'e.json');
  await writeFile(event, JSON.stringify({ pull_request: { head: { sha: 'a'.repeat(40), repo: { full_name: 'fork/r' } } } }));
  const base = { GITHUB_ACTIONS: 'true', GITHUB_TOKEN: 't', GITHUB_REPOSITORY: 'o/r', GITHUB_SHA: 'a'.repeat(40) };
  const a = fakeChecks({ check_runs: [] });
  assert.match((await publishCheck(out, { ...base, GITHUB_EVENT_PATH: event }, a.f)).reason!, /fork/);
  assert.equal(a.calls.length, 0);
  const b = fakeChecks({}, 403);
  const r = await publishCheck(out, base, b.f);
  assert.equal(r.status, 'skipped');
  assert.match(r.reason!, /checks: write/);
  assert.match((await publishCheck(out, { ...base, GITHUB_REPOSITORY: '../x' }, b.f)).reason!, /GITHUB_REPOSITORY/);
  assert.match((await publishCheck(out, { ...base, GITHUB_SHA: 'nope' }, b.f)).reason!, /sha/);
});

test('lint reads Java, Kotlin and C# test methods from the annotation tag to the method body', () => {
  const java = `class T {\n  @Test\n  @DisplayName("sign in works [okproof:9.1]")\n  void signIn() {\n    assertEquals(1, 1);\n  }\n  @Test\n  @DisplayName("weak [okproof:9.2]")\n  void weak() {\n    login();\n  }\n}\n`;
  const j = analyzeSource(java, false, true);
  assert.deepEqual(j.tests.map((t) => [t.ids[0], t.weak]), [['9.1', false], ['9.2', true]]);
  assert.equal(j.tests[0]!.name, 'sign in works');
  const kt = 'class T {\n  @Test fun `login [okproof:9.1]`() {\n    assertThat(x).isEqualTo(1)\n  }\n  @Test @DisplayName("e [okproof:9.2]") fun e() = runTest { }\n}\n';
  const k = analyzeSource(kt, false, true);
  assert.deepEqual(k.tests.map((t) => [t.ids[0], t.weak]), [['9.1', false]], 'an expression body is not judged');
  const cs = 'public class T {\n  [Fact(DisplayName = "draws [okproof:9.1]")]\n  public void Draws() {\n    Assert.Equal(1, 1);\n    x.Should().Be(2);\n  }\n  [Fact(DisplayName = "empty [okproof:9.2]")]\n  public void Empty() { var s = "}"; }\n}\n';
  const c = analyzeSource(cs, false, true);
  assert.deepEqual(c.tests.map((t) => [t.ids[0], t.weak]), [['9.1', false], ['9.2', true]]);
});

test('lint warns when a tag is only on a describe block', () => {
  const only = analyzeSource("describe('Palette [okproof:9.1]', () => {\n  test('a', () => { expect(1).toBe(1); });\n});\n", false);
  assert.equal(only.tests[0]!.suite, true);
  assert.equal(only.tests[0]!.inner, undefined);
  const leaf = analyzeSource("describe('Palette [okproof:9.1]', () => {\n  test('a [okproof:9.1]', () => { expect(2).toBe(1); });\n});\n", false);
  assert.equal(leaf.tests[0]!.inner, 1);
});

test('suggest ranks untagged tests by keyword overlap', () => {
  const tests = [testName('user can sign in with a password', 'a.spec.ts', 3), testName('renders footer', 'a.spec.ts', 9)];
  const s = rankSuggestions([{ id: '9.1', text: 'A user can sign in with a password' }, { id: '9.2', text: 'zebra crossing' }], tests);
  assert.equal(s[0]!.candidates[0]!.title, 'user can sign in with a password');
  assert.equal(s[0]!.candidates[0]!.tag, '[okproof:9.1]');
  assert.equal(s[1]!.candidates.length, 0);
  assert.deepEqual(scanTestNames("test('does a thing', () => {})\ndef test_sign_in():\n", 'x').map((t) => t.title), ['does a thing', 'test_sign_in']);
});

test('explain says why a criterion is in its state', () => {
  const l = buildLedger(proof, [{ title: 'a [okproof:9.1]', status: 'passed', assertions: 0 }]);
  const x = explainEntry(proof, proof.criteria[0]!, l.entries[0], 'results');
  assert.equal(x.verdict, 'unproven');
  assert.equal(x.tests[0]?.assertions, 0);
  assert.match(x.why, /add a real assertion to.*recorded zero qualifying assertions/i);
  assert.doesNotMatch(x.why, /assertion counts are unknown/i);
  const untested = explainEntry(proof, proof.criteria[1]!, l.entries[1], 'results');
  assert.equal(untested.verdict, 'untested');
  assert.match(untested.why, /no test title carries \[okproof:9\.2\]/);
});

test('--json output is exactly one JSON document on stdout for check, lint, gate and explain', async () => {
  const root = await fixture();
  await writeFile(join(root, 'results', 'a.xml'), suite(tc('sign in [okproof:9.1]') + tc('palette [okproof:9.2]')));
  const run = (...a: string[]) => spawnSync(process.execPath, [cli, ...a], { cwd: root, encoding: 'utf8', env: cleanEnv() });
  const check = JSON.parse(run('check', '--json').stdout);
  assert.equal(check.schemaVersion, 1);
  assert.equal(check.dirs[0].proofs[0].criteria.length, 2);
  const lint = JSON.parse(run('lint', '--json').stdout);
  assert.equal(lint.command, 'lint');
  assert.ok(Array.isArray(lint.untested));
  const gate = run('gate', '--results', 'results/a.xml', '--json');
  const g = JSON.parse(gate.stdout);
  assert.equal(g.ok, true);
  assert.equal(g.dirs[0].ledgers[0].criteria[0].verdict, 'met');
  const ex = JSON.parse(run('explain', '9.1', '--results', 'results/a.xml', '--json').stdout);
  assert.equal(ex.verdict, 'met');
  assert.equal(ex.tests.length, 1);
});

test('a shell-expanded results glob gets a clear error', async () => {
  const root = await fixture();
  const r = spawnSync(process.execPath, [cli, 'ingest', 'a.xml', '.okproof', 'b.xml'], { cwd: root, encoding: 'utf8', env: cleanEnv() });
  assert.equal(r.status, 2);
  assert.match(r.stderr, /quote the glob/);
});
