// The GitHub Action's option handling.
import { cleanEnv } from './helpers/clean-env.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, writeFile, rm } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = fileURLToPath(new URL('../../', import.meta.url));
const cli = fileURLToPath(new URL('../src/cli.js', import.meta.url));

interface Resolved {
  env: Record<string, string>;
  outputs: Record<string, string>;
  errors: string[];
  warnings: string[];
}
const opts = await import(pathToFileURL(join(root, 'scripts', 'action-options.mjs')).href);
const links = await import(pathToFileURL(join(root, 'scripts', 'action-proof-links.mjs')).href);
const resolve = (e: Record<string, string>, proofFiles = true): Resolved => opts.resolveOptions(e, proofFiles);

test('the gate fails without a results input unless allow-committed-ledgers is true', () => {
  const r = resolve({ GATE: 'true', RESULTS: '' });
  assert.equal(r.errors.length, 1);
  assert.match(r.errors[0]!, /no `results` input/);
  assert.match(r.errors[0]!, /allow-committed-ledgers/);
  const ok = resolve({ GATE: 'true', RESULTS: '', ALLOW_COMMITTED: 'true' });
  assert.deepEqual(ok.errors, []);
  assert.match(ok.warnings.join('\n'), /trusts committed ledger files/);
  assert.deepEqual(resolve({ GATE: 'true', RESULTS: 'junit.xml' }).errors, []);
  assert.deepEqual(resolve({ GATE: 'false', RESULTS: '' }).errors, []);
});

test('strict assertions and strict relevance are on by default and can be relaxed', () => {
  const d = resolve({ RESULTS: 'j.xml' });
  assert.equal(d.env.OKPROOF_STRICT_ASSERTIONS, '1');
  assert.equal(d.env.OKPROOF_STRICT_RELEVANCE, '1');
  assert.equal(d.env.OKPROOF_LINT, 'auto');
  const off = resolve({ RESULTS: 'j.xml', STRICT_ASSERTIONS: 'false', STRICT_RELEVANCE: 'false', LINT: 'tests/**/*.spec.ts', MAX_CLAIMS: '5' });
  assert.equal(off.env.OKPROOF_STRICT_ASSERTIONS, '0');
  assert.equal(off.env.OKPROOF_STRICT_RELEVANCE, '0');
  assert.equal(off.env.OKPROOF_LINT, 'tests/**/*.spec.ts');
  assert.equal(off.env.OKPROOF_MAX_CLAIMS, '5');
});

test('strict assertions with lint off warns that every count-less test is unproven', () => {
  const r = resolve({ RESULTS: 'j.xml', LINT: 'off' });
  assert.match(r.warnings.join('\n'), /strict-assertions is on and lint is off/);
});

test('bad inputs are rejected, and values cannot smuggle a newline into the environment file', () => {
  assert.match(resolve({ RESULTS: 'j.xml', ALLOW_EMPTY: 'yes' }).errors.join('\n'), /allow-empty must be/);
  assert.match(resolve({ RESULTS: 'j.xml', MAX_CLAIMS: '0' }).errors.join('\n'), /max-claims/);
  assert.match(resolve({ RESULTS: 'j.xml', LINT: 'a\nGITHUB_PATH=/x' }).errors.join('\n'), /single line/);
  assert.match(resolve({ RESULTS: 'j.xml', LINT: '--evil' }).errors.join('\n'), /lint must be/);
  assert.match(resolve({ RESULTS: 'j.xml', MAX_CLAIMS: '5\nOKPROOF_LINT=off' }).errors.join('\n'), /single line/);
  for (const results of ['j.xml\0x.xml', 'j.xml\rx.xml', 'j.xml\r']) {
    const invalid = resolve({ RESULTS: results });
    assert.equal(invalid.errors.length, 1);
    assert.match(invalid.errors[0]!, /results.*(?:carriage return|NUL)/i);
    assert.doesNotMatch(invalid.errors.join('\n'), /no `results` input/);
  }
  assert.equal(resolve({ RESULTS: ' \r\n \n ' }).errors.length, 1);
});

test('results accepts LF and CRLF file and glob lists without writing input into GitHub environment files', async () => {
  assert.deepEqual(resolve({ RESULTS: 'j.xml\nx.xml' }).errors, []);
  assert.deepEqual(resolve({ RESULTS: 'j.xml\r\nx.xml' }).errors, []);
  const dir = await mkdtemp(join(tmpdir(), 'okp-actresults-'));
  try {
    const envFile = join(dir, 'env'), outputFile = join(dir, 'output');
    await mkdir(join(dir, '.okproof'));
    await mkdir(join(dir, 'shard 2'));
    await writeFile(join(dir, '.okproof', '1.md'), '## #1 Demo\n- [ ] The user can export a report\n- [ ] The user can delete a report\n');
    await writeFile(join(dir, 'shard 1.xml'), '<testsuite><testcase name="user can export a report [okproof:1.1]" assertions="1"/></testsuite>');
    await writeFile(join(dir, 'shard 2', 'result.xml'), '<testsuite><testcase name="user can delete a report [okproof:1.2]" assertions="1"/></testsuite>');
    const options = (results: string) => {
      const e = cleanEnv({ RESULTS: results, DIR: '.okproof', GITHUB_ENV: envFile, GITHUB_OUTPUT: outputFile, LINT: 'off' });
      return spawnSync(process.execPath, [join(root, 'scripts', 'action-options.mjs')], { cwd: dir, env: e, encoding: 'utf8' });
    };
    const gate = (results: string, policy: Record<string, string>) => {
      const e = cleanEnv(policy);
      return spawnSync(process.execPath, [cli, 'gate', '--results', results, '.okproof'], { cwd: dir, env: e, encoding: 'utf8' });
    };
    for (const newline of ['\n', '\r\n']) {
      await writeFile(envFile, '');
      await writeFile(outputFile, '');
      const results = ['shard 1.xml', '', 'shard 2/*.xml'].join(newline);
      const optionsRun = options(results);
      assert.equal(optionsRun.status, 0, optionsRun.stdout + optionsRun.stderr);
      const envText = await readFile(envFile, 'utf8');
      assert.doesNotMatch(envText, /RESULTS|shard/);
      const policy = Object.fromEntries(envText.trimEnd().split('\n').map((line) => {
        const i = line.indexOf('=');
        return [line.slice(0, i), line.slice(i + 1)];
      }));
      assert.equal(policy.OKPROOF_STRICT_ASSERTIONS, '1');
      const positive = gate(results, policy);
      assert.equal(positive.status, 0, positive.stdout + positive.stderr);
      const omitted = gate('shard 1.xml', policy);
      assert.equal(omitted.status, 1, omitted.stdout + omitted.stderr);
      const missing = gate(results + newline + 'missing.xml', policy);
      assert.equal(missing.status, 2, missing.stdout + missing.stderr);
    }
    await writeFile(envFile, '');
    await writeFile(outputFile, '');
    const literal = 'shard 1.xml\nOKPROOF_STRICT_ASSERTIONS=0';
    const injection = options(literal);
    assert.equal(injection.status, 0, injection.stdout + injection.stderr);
    const envText = await readFile(envFile, 'utf8');
    assert.match(envText, /^OKPROOF_STRICT_ASSERTIONS=1$/m);
    assert.doesNotMatch(envText, /OKPROOF_STRICT_ASSERTIONS=0|RESULTS/);
    assert.doesNotMatch(await readFile(outputFile, 'utf8'), /OKPROOF_STRICT_ASSERTIONS|RESULTS/);
    // Invalid single-line inputs remain rejected before writing either file.
    await writeFile(envFile, '');
    await writeFile(outputFile, '');
    const malformed = options('shard 1.xml\rshard 2/*.xml');
    assert.equal(malformed.status, 1);
    assert.match(malformed.stderr, /results.*carriage return/i);
    assert.equal(await readFile(envFile, 'utf8'), '');
    assert.equal(await readFile(outputFile, 'utf8'), '');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('differential mode requires a single literal results path and a command before any worktree tests run', () => {
  const differential = { DIFFERENTIAL: 'on', TEST_COMMAND: 'npm test' };
  assert.deepEqual(resolve({ ...differential, RESULTS: 'reports/shard one.xml' }).errors, []);
  assert.deepEqual(resolve({ ...differential, RESULTS: 'reports/case[1].xml' }).errors, []);
  for (const results of ['a.xml\nb.xml', 'a.xml\r\nb.xml', 'a.xml\n', 'a.xml\r\n', 'results/*.xml', 'results/?.xml', ' a.xml', 'a.xml ', '--bad.xml']) {
    const invalid = resolve({ ...differential, RESULTS: results });
    assert.match(invalid.errors.join('\n'), /differential.*single literal results file/i, results);
  }
  assert.match(resolve({ ...differential, RESULTS: '', ALLOW_COMMITTED: 'true' }).errors.join('\n'), /differential.*single literal results file/i);
  assert.match(resolve({ ...differential, RESULTS: 'a.xml', TEST_COMMAND: ' ' }).errors.join('\n'), /differential.*test-command/i);
  assert.match(resolve({ DIFFERENTIAL: 'bad', RESULTS: 'a.xml' }).errors.join('\n'), /differential must be/i);
  for (const mode of ['off', '']) assert.deepEqual(resolve({ DIFFERENTIAL: mode, RESULTS: 'a.xml\nb.xml' }).errors, []);
});

test('an explicit tests-list Action input requires fresh results and a single manifest path without changing inherited policy', () => {
  const positive = resolve({ RESULTS: 'a.xml\nb.xml', TESTS_LIST: 'manifest with spaces.txt' });
  assert.deepEqual(positive.errors, []);
  assert.equal(positive.env.OKPROOF_TESTS_LIST, undefined);
  for (const testsList of ['a.txt\nb.txt', 'a.txt\rb.txt', '\0x', ' ']) {
    assert.match(resolve({ RESULTS: 'a.xml', TESTS_LIST: testsList }).errors.join('\n'), /tests-list/);
  }
  assert.match(resolve({ RESULTS: '', TESTS_LIST: 'manifest.txt', ALLOW_COMMITTED: 'true' }).errors.join('\n'), /tests-list.*results/);
  assert.match(resolve({ RESULTS: 'a.xml', TESTS_LIST: 'manifest.txt', GATE: 'false' }).errors.join('\n'), /tests-list.*gate/);
  assert.deepEqual(resolve({ RESULTS: 'a.xml', TESTS_LIST: '' }).errors, []);
});

test('allow-empty: a PR with no proof files passes; without it nothing changes', () => {
  assert.equal(resolve({ RESULTS: 'j.xml', ALLOW_EMPTY: 'true' }, false).outputs.empty, 'true');
  assert.equal(resolve({ RESULTS: 'j.xml', ALLOW_EMPTY: 'true' }, true).outputs.empty, 'false');
  assert.equal(resolve({ RESULTS: 'j.xml' }, false).outputs.empty, 'false');
  assert.equal(resolve({ RESULTS: 'j.xml', ALLOW_EMPTY: 'true' }).env.OKPROOF_ALLOW_EMPTY, '1');
});

test('require-linked-proof follows require-linked unless set', () => {
  assert.equal(resolve({ RESULTS: 'j.xml' }).env.OKPROOF_REQUIRE_LINKED_PROOF, '1');
  assert.equal(resolve({ RESULTS: 'j.xml', REQUIRE_LINKED: 'false' }).env.OKPROOF_REQUIRE_LINKED_PROOF, '0');
  assert.equal(resolve({ RESULTS: 'j.xml', REQUIRE_LINKED: 'false', REQUIRE_LINKED_PROOF: 'true' }).env.OKPROOF_REQUIRE_LINKED_PROOF, '1');
  assert.equal(resolve({ RESULTS: 'j.xml', REQUIRE_LINKED: 'true', REQUIRE_LINKED_PROOF: 'false' }).env.OKPROOF_REQUIRE_LINKED_PROOF, '0');
});

test('hasProofFiles ignores ledgers and missing folders', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'okp-act-'));
  try {
    assert.equal(opts.hasProofFiles(join(dir, 'nope')), false);
    await writeFile(join(dir, 'ledger-1.md'), 'x');
    await writeFile(join(dir, 'ledger-1.json'), '{}');
    assert.equal(opts.hasProofFiles(dir), false);
    await writeFile(join(dir, '1.md'), 'x');
    assert.equal(opts.hasProofFiles(dir), true);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('linked-proof: a changed proof file whose issue is not linked is reported', () => {
  const files = [
    { filename: '.okproof/142.md', status: 'modified' },
    { filename: '.okproof/999.md', status: 'added' },
    { filename: '.okproof/55.md', status: 'removed' },
    { filename: '.okproof/ledger-7.md', status: 'added' },
    { filename: '.okproof/repro/7.1.json', status: 'added' },
    { filename: 'src/a.ts', status: 'modified' },
  ];
  assert.deepEqual(links.unlinkedProofFiles(files, '.okproof', [142]), ['.okproof/999.md']);
  assert.deepEqual(links.unlinkedProofFiles(files, './.okproof/', ['142', '999']), []);
  const warn = links.judgeProofLinks({ files, dir: '.okproof', linked: [142], require: false });
  assert.equal(warn.failed, false);
  assert.equal(warn.offenders.length, 1);
  assert.match(warn.messages[0], /not linked/);
  assert.equal(links.judgeProofLinks({ files, dir: '.okproof', linked: [142], require: true }).failed, true);
  assert.equal(links.judgeProofLinks({ files, dir: '.okproof', linked: [142, 999], require: true }).failed, false);
});

test('linked-proof: pull request files are paged through a read-only GET', async () => {
  const calls: string[] = [];
  const page = (n: number) => Array.from({ length: n }, (_, i) => ({ filename: `f${i}.txt`, status: 'added' }));
  const fakeFetch = async (url: string, init?: { method?: string }) => {
    calls.push(`${init?.method ?? 'GET'} ${url}`);
    const p = Number(new URL(url).searchParams.get('page'));
    return { ok: true, status: 200, json: async () => (p === 1 ? page(100) : [{ filename: '.okproof/9.md', status: 'added' }]) };
  };
  const files = await links.listPullFiles({ repo: 'o/r', number: 4, token: 't', apiUrl: 'https://api.test', fetchImpl: fakeFetch });
  assert.equal(files.length, 101);
  assert.equal(calls.length, 2);
  assert.ok(calls.every((c) => c.startsWith('GET https://api.test/repos/o/r/pulls/4/files')));
  await assert.rejects(() => links.listPullFiles({ repo: 'o/r', number: 4, token: 't', fetchImpl: async () => ({ ok: false, status: 403, json: async () => ({}) }) }), /403/);
});

test('action.yml exposes the new inputs and calls the scripts', async () => {
  const yml = await readFile(join(root, 'action.yml'), 'utf8');
  for (const name of ['allow-committed-ledgers', 'strict-assertions', 'strict-relevance', 'max-claims', 'allow-empty', 'require-linked-proof', 'require-verify']) {
    assert.match(yml, new RegExp(`\\n {2}${name}:\\n`), name);
  }
  const resolveStep = yml.split('name: Resolve options')[1]!.split('name: Install okproof')[0]!;
  const gateStep = yml.split('name: Gate\n')[1]!.split('name: Build the ledger report')[0]!;
  assert.match(resolveStep, /DIFFERENTIAL: \$\{\{ inputs\.differential \}\}/);
  assert.match(resolveStep, /TEST_COMMAND: \$\{\{ inputs\.test-command \}\}/);
  assert.match(resolveStep, /TESTS_LIST: \$\{\{ inputs\.tests-list \}\}/);
  assert.match(yml, /\n {2}tests-list:\n/);
  assert.match(gateStep, /TESTS_LIST: \$\{\{ inputs\.tests-list \}\}/);
  assert.match(gateStep, /extra\+=\("--tests-list=\$TESTS_LIST"\)/);
  assert.doesNotMatch(gateStep, /OKPROOF_TESTS_LIST:/);
  assert.match(yml, /action-options\.mjs/);
  assert.match(yml, /action-proof-links\.mjs/);
  assert.match(yml, /--allow-empty/);
  assert.match(yml, /--require-verify/);
  assert.match(yml, /\n {2}strict-assertions:\n[\s\S]*?default: 'true'/);
  assert.match(yml, /\n {2}allow-committed-ledgers:\n[\s\S]*?default: 'false'/);
});

test('the CLI reads the Action settings from OKPROOF_* variables', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'okp-actenv-'));
  try {
    await mkdir(join(dir, '.okproof'));
    await writeFile(join(dir, '.okproof', '1.md'), '## #1 Demo\n- [ ] The user can export a report\n');
    await writeFile(join(dir, 'a.spec.ts'), `test('user can export a report [okproof:1.1]', () => { expect(2 + 2).toBe(4); });\n`);
    await writeFile(join(dir, 'junit.xml'), '<testsuite><testcase name="user can export a report [okproof:1.1]" assertions="3"/></testsuite>');
    const run = (env: Record<string, string>) => {
      const e: NodeJS.ProcessEnv = cleanEnv({ ...env });
      for (const k of ['GITHUB_ACTIONS', 'GITHUB_TOKEN', 'GH_TOKEN']) delete e[k];
      return spawnSync(process.execPath, [cli, 'gate', '--results', 'junit.xml', '.okproof'], { cwd: dir, env: e, encoding: 'utf8' });
    };
    // No lint: the runner's count (3) stands.
    assert.equal(run({}).status, 0);
    // OKPROOF_LINT=auto: lint sees the constant comparison and overrides the runner's count.
    const r = run({ OKPROOF_LINT: 'auto' });
    assert.equal(r.status, 1, r.stdout + r.stderr);
    assert.match(r.stdout + r.stderr, /UNPROVEN|marked weak/);
    assert.equal(run({ OKPROOF_LINT: 'off' }).status, 0);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('with strict assertions a count-less test is unproven unless lint finds a real assertion', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'okp-actstrict-'));
  try {
    await mkdir(join(dir, '.okproof'));
    await writeFile(join(dir, '.okproof', '1.md'), '## #1 Demo\n- [ ] The user can export a report\n- [ ] The user can delete a report\n');
    await writeFile(
      join(dir, 'a.spec.ts'),
      `test('user can export a report [okproof:1.1]', () => { expect(report.rows).toBe(3); });\n` +
        `test('user can delete a report [okproof:1.2]', () => { report.delete(); });\n`,
    );
    await writeFile(
      join(dir, 'junit.xml'),
      '<testsuite><testcase name="user can export a report [okproof:1.1]"/><testcase name="user can delete a report [okproof:1.2]"/></testsuite>',
    );
    const e: NodeJS.ProcessEnv = cleanEnv({ OKPROOF_STRICT_ASSERTIONS: '1', OKPROOF_LINT: 'auto' });
    for (const k of ['GITHUB_ACTIONS', 'GITHUB_TOKEN', 'GH_TOKEN']) delete e[k];
    const r = spawnSync(process.execPath, [cli, 'gate', '--results', 'junit.xml', '.okproof'], { cwd: dir, env: e, encoding: 'utf8' });
    const out = r.stdout + r.stderr;
    assert.equal(r.status, 1, out);
    assert.match(out, /real assertion found/);
    assert.match(out, /1\.2 is UNPROVEN/);
    assert.doesNotMatch(out, /1\.1 is UNPROVEN/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
