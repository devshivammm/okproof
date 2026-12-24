// A verify/diff/revert file is evidence only when okproof wrote it for this proof file and, in GitHub Actions,
// in this very job. A file committed in a pull request must lift nothing. See docs/adversarial-evidence.md.
import { cleanEnv } from './helpers/clean-env.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readAdversarial, readAdversarialDetailed, producedStamp } from '../src/evidence.js';
import { parseProof } from '../src/proof.js';
import { criteriaHash } from '../src/verify/ledger.js';
import { diffCriteria, criteriaProblems, describeChange, weakening, CRITERIA_OVERRIDE_LABEL } from '../src/criteria-diff.js';

const cli = fileURLToPath(new URL('../src/cli.js', import.meta.url));
const PROOF = '## #7 Counter\n- [ ] {E3} The counter advances once\n';
const proof = parseProof(PROOF);
const hash = criteriaHash(proof);
const id = proof.criteria[0]!.id;
const CI = { ci: { runId: '9001', runAttempt: '1' } };
const stamp = (runId: string, runAttempt = '1') => ({ runId, runAttempt, repository: 'o/r', sha: 'abc' });
const change = (h: string | undefined, produced?: unknown) => ({ ...(h === undefined ? {} : { criteriaHash: h }), ...(produced === undefined ? {} : { produced }), criteria: [{ id, status: 'proven-by-change' }] });
const reverted = (h: string | undefined, produced?: unknown) => ({
  version: 2, allowUncovered: false, changedSourceFiles: ['src/x.ts'], ...(h === undefined ? {} : { criteriaHash: h }), ...(produced === undefined ? {} : { produced }),
  runs: [{ label: 'src/x.ts', files: ['src/x.ts'], flipped: [id], unobserved: [], observedPassing: [], resultsMissing: false }],
  criteria: [{ id, status: 'covered', allowed: false, coveredBy: ['src/x.ts'] }],
});
const held = (h: string | undefined, produced?: unknown) => ({
  issue: '7',
  title: 'Counter',
  baseUrl: 'http://x',
  ...(h === undefined ? {} : { criteriaHash: h }),
  ...(produced === undefined ? {} : { produced }),
  results: [{ criterionId: id, verdict: 'held', outcome: 'concluded', findings: [], actions: [], screenshots: [], steps: 1, usage: { input: 1, output: 1 }, criterion: 'x' }],
});

async function folder(files: Record<string, unknown>): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'okproof-bind-'));
  await writeFile(join(dir, '7.md'), PROOF);
  for (const [name, body] of Object.entries(files)) await writeFile(join(dir, name), JSON.stringify(body));
  return dir;
}
const got = async (dir: string, opts: Parameters<typeof readAdversarial>[2]) => (await readAdversarial(dir, proof, opts)).get(id);

for (const kind of ['diff', 'revert', 'verify'] as const) {
  const body = (h: string | undefined, p?: unknown) => (kind === 'verify' ? held(h, p) : kind === 'revert' ? reverted(h, p) : change(h, p));
  const file = `${kind}-7.json`;
  const mark = (a: { verified?: boolean; byChange?: boolean } | undefined) => (kind === 'verify' ? a?.verified : a?.byChange);

  test(`${kind}: a hand-written file with no criteriaHash supplies no evidence, locally and in CI`, async () => {
    const dir = await folder({ [file]: body(undefined) });
    assert.equal(mark(await got(dir, { ci: false })), undefined);
    assert.equal(mark(await got(dir, CI)), undefined);
    const d = await readAdversarialDetailed(dir, proof, { ci: false });
    assert.ok(d.ignored.some((m) => m.startsWith(`${file} ignored: it has no criteriaHash`)), d.ignored.join('\n'));
  });

  test(`${kind}: a wrong criteriaHash supplies no evidence`, async () => {
    const dir = await folder({ [file]: body('0'.repeat(64), stamp('9001')) });
    assert.equal(mark(await got(dir, { ci: false })), undefined);
    assert.equal(mark(await got(dir, CI)), undefined);
  });

  test(`${kind}: in CI a correct criteriaHash without a produced stamp is ignored, with the reason`, async () => {
    const dir = await folder({ [file]: body(hash) });
    const d = await readAdversarialDetailed(dir, proof, CI);
    assert.equal(mark(d.evidence.get(id)), undefined);
    assert.equal(d.ignored.length, 1);
    assert.match(d.ignored[0]!, /was not produced by this CI job/);
  });

  test(`${kind}: in CI a file from another run or another attempt is ignored`, async () => {
    for (const p of [stamp('1234'), stamp('9001', '2'), stamp('')]) {
      const dir = await folder({ [file]: body(hash, p) });
      assert.equal(mark(await got(dir, CI)), undefined, JSON.stringify(p));
    }
  });

  test(`${kind}: in CI a file produced by this run counts`, async () => {
    const dir = await folder({ [file]: body(hash, stamp('9001')) });
    const d = await readAdversarialDetailed(dir, proof, CI);
    assert.equal(mark(d.evidence.get(id)), true);
    assert.deepEqual(d.ignored, []);
  });

  test(`${kind}: outside CI a correct hash counts, with or without a produced stamp (a developer may inspect a CI artifact)`, async () => {
    assert.equal(mark(await got(await folder({ [file]: body(hash) }), { ci: false })), true);
    assert.equal(mark(await got(await folder({ [file]: body(hash, stamp('555')) }), { ci: false })), true);
  });
}

test('the CI job is read from GITHUB_ACTIONS, GITHUB_RUN_ID and GITHUB_RUN_ATTEMPT when no option is given', async () => {
  const keys = ['GITHUB_ACTIONS', 'GITHUB_RUN_ID', 'GITHUB_RUN_ATTEMPT'] as const;
  const saved = keys.map((k) => process.env[k]);
  try {
    const dir = await folder({ 'diff-7.json': change(hash, stamp('9001')) });
    process.env.GITHUB_ACTIONS = 'true';
    process.env.GITHUB_RUN_ID = '9001';
    process.env.GITHUB_RUN_ATTEMPT = '1';
    assert.equal((await readAdversarial(dir, proof)).get(id)?.byChange, true);
    process.env.GITHUB_RUN_ID = '9002';
    assert.equal((await readAdversarial(dir, proof)).get(id)?.byChange, undefined);
    process.env.GITHUB_RUN_ID = '';
    const empty = await folder({ 'diff-7.json': change(hash, stamp('')) });
    assert.equal((await readAdversarial(empty, proof)).get(id)?.byChange, undefined, 'an empty run id never matches');
    delete process.env.GITHUB_ACTIONS;
    assert.equal((await readAdversarial(dir, proof)).get(id)?.byChange, true, 'not in Actions: the local behaviour');
  } finally {
    keys.forEach((k, i) => {
      const v = saved[i];
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    });
  }
});

test('producedStamp reads the GitHub Actions variables and is empty elsewhere', () => {
  assert.deepEqual(producedStamp({}), { runId: '', runAttempt: '', repository: '', sha: '' });
  assert.deepEqual(producedStamp({ GITHUB_RUN_ID: '1', GITHUB_RUN_ATTEMPT: '2', GITHUB_REPOSITORY: 'o/r', GITHUB_SHA: 'abc' }), { runId: '1', runAttempt: '2', repository: 'o/r', sha: 'abc' });
});

// ------------------------------------------------------------------ the guard

function git(cwd: string, ...args: string[]): string {
  const r = spawnSync('git', args, { cwd, encoding: 'utf8' });
  assert.equal(r.status, 0, `git ${args.join(' ')}: ${r.stderr}`);
  return r.stdout;
}

async function repo(): Promise<{ root: string; base: string }> {
  const root = await mkdtemp(join(tmpdir(), 'okproof-guard-'));
  git(root, 'init', '-q', '-b', 'main');
  git(root, 'config', 'user.email', 't@example.com');
  git(root, 'config', 'user.name', 't');
  git(root, 'config', 'commit.gpgsign', 'false');
  git(root, 'config', 'core.autocrlf', 'false');
  await mkdir(join(root, '.okproof', 'repro'), { recursive: true });
  await writeFile(join(root, '.okproof', '7.md'), PROOF);
  await writeFile(join(root, '.okproof', 'diff-1.json'), '{"old":true}\n');
  await writeFile(join(root, '.okproof', 'repro', '1.json'), '{"version":1}\n');
  await writeFile(join(root, '.okproof', 'quarantine.json'), '[]\n');
  git(root, 'add', '-A');
  git(root, 'commit', '-qm', 'base');
  return { root, base: git(root, 'rev-parse', 'HEAD').trim() };
}
const w = (root: string, rel: string, text: string) => writeFile(join(root, '.okproof', rel), text);
/** What a pull request is: its changes, committed. The guard reads git objects, not the working tree. */
const commit = (root: string): void => {
  git(root, 'add', '-A');
  git(root, 'commit', '-qm', 'pull request change');
};

test('guard: a pull request that adds verify-1.json or changes diff-1.json is flagged, naming the file and the fix', async () => {
  const { root, base } = await repo();
  await w(root, 'verify-1.json', '{"results":[]}');
  await w(root, 'diff-1.json', '{"new":true}');
  await w(root, 'revert-1.json', '{}');
  commit(root);
  const changes = await diffCriteria(root, '.okproof', base);
  const files = weakening(changes).filter((c) => c.kind === 'artifact-committed').map((c) => c.file);
  assert.deepEqual(files, ['.okproof/diff-1.json', '.okproof/revert-1.json', '.okproof/verify-1.json']);
  const text = describeChange(changes.find((c) => c.file === '.okproof/verify-1.json')!);
  assert.match(text, /\.okproof\/verify-1\.json was added/);
  assert.match(text, /Remove the committed file/);
  assert.ok(text.includes(CRITERIA_OVERRIDE_LABEL));
  assert.ok(describeChange(changes.find((c) => c.file === '.okproof/diff-1.json')!).includes('was changed'));
  const problems = criteriaProblems(changes);
  assert.equal(problems.length, 1);
  assert.ok(problems[0]!.includes(CRITERIA_OVERRIDE_LABEL));
});

test('guard: an unchanged committed file is not flagged, and line endings alone are not a change', async () => {
  const { root, base } = await repo();
  assert.deepEqual(await diffCriteria(root, '.okproof', base), []);
  await w(root, 'diff-1.json', '{"old":true}\r\n');
  commit(root);
  assert.deepEqual(await diffCriteria(root, '.okproof', base), []);
});

test('guard: a file the job wrote during this run (not committed) is not a pull request change', async () => {
  const { root, base } = await repo();
  // what the differential step does before the gate runs, and a stray verifier file: output of THIS job, never committed
  await w(root, 'diff-2.json', '{"fresh":true}');
  await w(root, 'verify-9.json', '{"results":[]}');
  await w(root, join('repro', '3.json'), '{"version":1}');
  await w(root, 'quarantine.json', '[{"test":"x"}]');
  assert.deepEqual(await diffCriteria(root, '.okproof', base), [], 'only commits count');
  // once it is committed it is a change like any other
  commit(root);
  const files = (await diffCriteria(root, '.okproof', base)).map((c) => c.file).sort();
  assert.deepEqual(files, ['.okproof/diff-2.json', '.okproof/quarantine.json', '.okproof/verify-9.json']);
});

test('guard: a removed or changed repro file and any quarantine.json change are flagged; a new repro file is not', async () => {
  const { root, base } = await repo();
  await w(root, join('repro', '2.json'), '{"version":1}');
  commit(root);
  assert.deepEqual(await diffCriteria(root, '.okproof', base), [], 'adding a repro file is allowed');

  await w(root, join('repro', '1.json'), '{"version":1,"edited":true}');
  commit(root);
  let c = await diffCriteria(root, '.okproof', base);
  assert.deepEqual(c.map((x) => [x.kind, x.file]), [['repro-changed', '.okproof/repro/1.json']]);

  await rm(join(root, '.okproof', 'repro', '1.json'));
  commit(root);
  c = await diffCriteria(root, '.okproof', base);
  assert.deepEqual(c.map((x) => [x.kind, x.file]), [['repro-removed', '.okproof/repro/1.json']]);
  assert.match(describeChange(c[0]!), /\.okproof\/repro\/1\.json was REMOVED/);

  await w(root, 'quarantine.json', '[{"test":"x","owner":"me","expires":"2099-01-01"}]');
  commit(root);
  c = await diffCriteria(root, '.okproof', base);
  assert.ok(c.some((x) => x.kind === 'quarantine-changed' && x.file === '.okproof/quarantine.json'));
  assert.ok(c.every((x) => x.weakens));
});

test('guard: the criteria-diff command fails on a committed verify file and passes with --allow-criteria-change', async () => {
  const { root, base } = await repo();
  await w(root, 'verify-1.json', '{}');
  commit(root);
  const env = cleanEnv({ OKPROOF_NO_COMMENT: '1' });
  const bad = spawnSync(process.execPath, [cli, 'criteria-diff', '--base', base, '.okproof'], { cwd: root, encoding: 'utf8', env });
  assert.equal(bad.status, 1, bad.stdout + bad.stderr);
  assert.ok(bad.stdout.includes('verify-1.json was added'), bad.stdout);
  const allowed = spawnSync(process.execPath, [cli, 'criteria-diff', '--base', base, '--allow-criteria-change', '.okproof'], { cwd: root, encoding: 'utf8', env });
  assert.equal(allowed.status, 0, allowed.stdout + allowed.stderr);
});

test('ledgersFromResults tells the user why a committed evidence file was ignored, and the criterion is not lifted by it', async () => {
  const { mkdtemp, writeFile } = await import('node:fs/promises');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const { ledgersFromResults } = await import('../src/trust.js');
  const dir = await mkdtemp(join(tmpdir(), 'okproof-ignored-'));
  await writeFile(join(dir, '7.md'), '## #7 Thing\n- [ ] one\n');
  await writeFile(join(dir, 'r.xml'), '<testsuite><testcase classname="a" name="works [okproof:7.1]" assertions="2"/></testsuite>');
  // a forged file: no criteriaHash, claims the change proves the criterion
  await writeFile(join(dir, 'diff-7.json'), JSON.stringify({ criteria: [{ id: '7.1', status: 'proven-by-change' }] }));
  const notes: string[] = [];
  const saved = process.env.GITHUB_ACTIONS;
  delete process.env.GITHUB_ACTIONS;
  try {
    const ledgers = await ledgersFromResults(dir, join(dir, 'r.xml'), { report: (m: string) => notes.push(m) });
    assert.ok(notes.some((n) => n.includes('diff-7.json') && n.includes('ignored')), notes.join('\n'));
    const entry = ledgers[0]!.entries[0]!;
    assert.ok((entry.level ?? 0) < 3, `the forged file must not lift the criterion to E3 (level ${String(entry.level)})`);
  } finally {
    if (saved !== undefined) process.env.GITHUB_ACTIONS = saved;
  }
});
