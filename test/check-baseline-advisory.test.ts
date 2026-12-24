import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { runGate } from '../src/gate-run.js';
import { cleanEnv } from './helpers/clean-env.js';

const cli = fileURLToPath(new URL('../src/cli.js', import.meta.url));
const actionOutputs = fileURLToPath(new URL('../../scripts/action-outputs.mjs', import.meta.url));
const warning = 'warning: the test results look incomplete:';
test('native shard baseline advisories survive to a mocked check without changing its conclusion', { timeout: 120_000 }, async () => {
  const root = await mkdtemp(join(tmpdir(), 'okproof-check-advisory-'));
  const cwd = process.cwd(), oldEnv = { ...process.env }, log = console.log, error = console.error, fetchBefore = globalThis.fetch;
  const setEnv = (env: NodeJS.ProcessEnv) => { for (const k of Object.keys(process.env)) if (!(k in env)) delete process.env[k]; Object.assign(process.env, env); };
  try {
    for (const dir of ['.okproof', '.other', 'test', 'reports']) await mkdir(join(root, dir));
    await writeFile(join(root, '.okproof/77.md'), '## #77 Token sequence\n- [ ] {#order} Preserve token order.\n- [ ] {#empty} Drop empty tokens.\n');
    await writeFile(join(root, 'parser.mjs'), "export const parseTokens = input => input.split(',').filter(x => x !== '');\n");
    const files = [
      ['a-order.test.mjs', 'preserve token order [okproof:77.order]', "assert.deepEqual(parseTokens('blue,green'), ['blue','green']);"],
      ['b-empty.test.mjs', 'drop empty tokens [okproof:77.empty]', "assert.deepEqual(parseTokens('blue,,green'), ['blue','green']);"],
      ['c-order.test.mjs', 'preserve token order for three tokens [okproof:77.order]', "assert.deepEqual(parseTokens('red,blue,green'), ['red','blue','green']);"],
    ] as const;
    for (const [file, title, body] of files) await writeFile(join(root, 'test', file), `import { test } from 'node:test'; import assert from 'node:assert/strict'; import { parseTokens } from '../parser.mjs';\ntest('${title}', () => { ${body} });\n`);
    const shards = [] as { path: string; xml: string }[];
    for (const index of [1, 2, 3]) {
      const r = spawnSync(process.execPath, ['--test', '--test-shard=' + index + '/3', '--test-reporter=junit', ...files.map(([f]) => 'test/' + f)], { cwd: root, encoding: 'utf8', timeout: 30_000, env: cleanEnv({ NODE_TEST_CONTEXT: undefined }) });
      assert.ifError(r.error); assert.equal(r.status, 0, r.stderr);
      const path = `reports/shard-${index}.xml`;
      await writeFile(join(root, path), r.stdout); shards.push({ path, xml: r.stdout });
    }
    const redundantOmitted = shards.filter((s) => !s.xml.includes('three tokens'));
    const soleOmitted = shards.filter((s) => !s.xml.includes('drop empty tokens'));
    assert.equal(redundantOmitted.length, 2); assert.equal(soleOmitted.length, 2);
    setEnv(cleanEnv({ GITHUB_ACTIONS: 'true', GITHUB_TOKEN: 'test-only-mock', GITHUB_REPOSITORY: 'example/toy', GITHUB_SHA: 'a'.repeat(40), GITHUB_API_URL: 'https://api.github.com', OKPROOF_BASELINE: '3' }));
    process.chdir(root);
    const cases = [
      { shards, exit: 0, incomplete: false, json: true, multi: false, strict: true },
      { shards: redundantOmitted, exit: 1, incomplete: true, json: true, multi: true, strict: true },
      { shards: redundantOmitted, exit: 1, incomplete: true, json: false, multi: false, strict: true },
      { shards: soleOmitted, exit: 1, incomplete: true, json: true, multi: false, strict: true },
      { shards, exit: 0, incomplete: false, json: true, multi: false },
      { shards: redundantOmitted, exit: 0, incomplete: true, json: true, multi: false },
      { shards: soleOmitted, exit: 1, incomplete: true, json: true, multi: false },
      { shards: redundantOmitted, exit: 0, incomplete: true, json: true, multi: true },
      { shards: redundantOmitted, exit: 0, incomplete: true, json: false, multi: true },
    ];
    for (const c of cases) {
      const posts: Array<{ conclusion: string; output: { title: string; summary: string; annotations: Array<{ title: string }> } }> = [];
      globalThis.fetch = async (input, init = {}) => {
        assert.ok(String(input).startsWith('https://api.github.com/repos/example/toy/'));
        if (init.method === 'POST') { posts.push(JSON.parse(String(init.body))); return new Response('{"id":1}', { status: 201 }); }
        return new Response('{"check_runs":[]}', { status: 200 });
      };
      const stdout: string[] = [], stderr: string[] = [];
      console.log = (...a: unknown[]) => stdout.push(a.join(' ')); console.error = (...a: unknown[]) => stderr.push(a.join(' '));
      const exit = await runGate(['--require-issues', '77', ...c.shards.flatMap((s) => ['--results', s.path]), ...('strict' in c && c.strict ? ['--require-complete-run'] : []), ...(c.multi ? ['--dir', '.okproof', '--dir', '.other', '--allow-empty'] : [])], { checks: true, strictAssertions: true, lint: { tests: 'test/*.test.mjs' }, json: c.json });
      console.log = log; console.error = error;
      assert.equal(exit, c.exit, stderr.join('\n') + stdout.join('\n')); assert.equal(posts.length, 1);
      const post = posts[0]!;
      assert.equal(post.conclusion, c.exit === 0 ? 'success' : 'failure');
      const strict = 'strict' in c && c.strict;
      const soleMissing = c.shards === soleOmitted;
      assert.equal(post.output.title, c.exit === 0 ? 'Every criterion proven (2 of 2)' : `Not proven: ${soleMissing ? 1 : 2} of 2 criteria met`);
      assert.equal(post.output.annotations.length, soleMissing ? 1 : 0);
      const messages = [...stdout, ...stderr].filter((s) => s.startsWith(warning));
      assert.equal(messages.length, c.incomplete ? 1 : 0);
      if (c.json) {
        const receipt = JSON.parse(stdout.join('\n'));
        assert.equal(receipt.ok, c.exit === 0);
        assert.deepEqual(receipt.warnings.filter((w: string) => w.startsWith(warning)), messages);
        assert.deepEqual(receipt.dirs[0].ledgers[0].criteria.map((e: { verdict: string; level: number }) => [e.verdict, e.level]), soleMissing ? [['met', 2], ['partial', 0]] : [['met', 2], ['met', 2]]);
      }
      if (strict && c.incomplete) {
        assert.match(post.output.summary, /require-complete-run/);
        assert.doesNotMatch(post.output.summary, /Run advisories/);
        if (c.json) assert.equal(JSON.parse(stdout.join('\n')).problems.filter((p: string) => p.includes('require-complete-run')).length, 1);
        continue;
      }
      assert.equal(post.output.summary.split('\n').filter((l) => l.startsWith('- ' + warning)).length, c.incomplete ? 1 : 0);
      if (c.incomplete) {
        assert.ok(post.output.summary.includes(messages[0]!));
        assert.match(post.output.summary, /\*\*Run advisories \(non-blocking\):\*\*/);
        assert.ok(post.output.summary.indexOf('Run advisories') < post.output.summary.indexOf('| Criterion |'));
      } else assert.doesNotMatch(post.output.summary, /Run advisories/);
    }
  } finally {
    globalThis.fetch = fetchBefore; console.log = log; console.error = error; process.chdir(cwd); setEnv(oldEnv);
    await rm(root, { recursive: true, force: true });
  }
});

test('check advisories are escaped, bounded, deduplicated and leave non-check output unchanged', async () => {
  const { buildCheckOutput } = await import('../src/checks.js');
  const { renderReport } = await import('../src/comment.js');
  const gate = { ok: true, problems: [] };
  const raw = 'warning: <script> @name [link](https://example.invalid)\nnot a heading';
  const advisories = [raw, raw, ...Array.from({ length: 10 }, (_, i) => `warning ${i}: ${'x'.repeat(2000)}`)];
  const out = buildCheckOutput([], gate, { advisories });
  assert.equal(out.conclusion, 'success');
  assert.equal(out.title, buildCheckOutput([], gate).title);
  assert.deepEqual(out.annotations, []);
  assert.doesNotMatch(out.summary, /<script>|@name|\]\(https:|\nnot a heading/i);
  assert.match(out.summary, /&lt;script&gt; &#64;name/);
  assert.equal(out.summary.split('\n').filter((s) => s.startsWith('- warning:')).length, 1);
  assert.match(out.summary, /3 more advisories; see the gate log/);
  assert.ok(out.summary.length < 9000);
  assert.doesNotMatch(renderReport([], gate), /Run advisories/);
});

test('complete run policy: gate JSON, human output and Action outputs agree about truncation and abort markers', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'okproof-complete-policy-'));
  try {
    await mkdir(join(dir, '.okproof'));
    await writeFile(join(dir, '.okproof/7.md'), '## #7 Demo\n- [ ] First thing works\n');
    const testcase = '<testcase name="works [okproof:7.1]" assertions="1"/>';
    const ctrf = JSON.stringify({ results: { summary: { tests: 1, passed: 1, failed: 0, pending: 0, skipped: 0, other: 0, start: 0, stop: 1 }, extra: { aborted: true }, tests: [{ name: 'works [okproof:7.1]', status: 'passed', extra: { assertions: 1 } }] } });
    const cases = [
      { name: 'complete.xml', body: '<testsuite tests="1">' + testcase + '</testsuite>', reason: '' },
      { name: 'unknown.xml', body: '<testsuite>' + testcase + '</testsuite>', reason: '' },
      { name: 'truncated.xml', body: '<testsuite tests="1">' + testcase, reason: 'open <testsuite>' },
      { name: 'count.xml', body: '<testsuite tests="2">' + testcase + '</testsuite>', reason: 'summary says 2 tests but holds 1' },
      { name: 'baseline.xml', body: '<testsuite tests="1">' + testcase + '</testsuite>', reason: 'fewer than the baseline of 2', baseline: '2' },
      { name: 'aborted.json', body: ctrf, reason: 'marks the run as aborted' },
    ];
    const run = (script: string, args: string[], env: NodeJS.ProcessEnv) => spawnSync(process.execPath, [script, ...args], { cwd: dir, encoding: 'utf8', env, timeout: 15_000 });
    for (const c of cases) {
      await writeFile(join(dir, c.name), c.body);
      for (const strict of [false, true]) {
        const env = cleanEnv({ OKPROOF_REQUIRE_COMPLETE_RUN: strict ? '1' : '0', RESULTS: c.name, OKPROOF_BASELINE: 'baseline' in c ? c.baseline : undefined });
        const gate = run(cli, ['gate', '--results', c.name, '--strict-assertions', '--json'], env);
        const expected = strict && c.reason ? 1 : 0;
        assert.equal(gate.status, expected, c.name + gate.stderr);
        const json = JSON.parse(gate.stdout);
        assert.equal(json.ok, expected === 0);
        assert.equal(json.dirs[0].ledgers[0].criteria[0].verdict, 'met');
        assert.equal(json.dirs[0].ledgers[0].criteria[0].level, 2);
        const ingest = run(cli, ['ingest', '--results', c.name, '--strict-assertions'], env);
        assert.equal(ingest.status, 0, ingest.stderr);
        const output = run(actionOutputs, [], env);
        assert.equal(output.status, 0, output.stderr);
        assert.match(output.stdout, expected === 0 ? /^proven=true$/m : /^proven=false$/m);
        const human = run(cli, ['gate', '--results', c.name, '--strict-assertions'], env);
        assert.equal(human.status, expected);
        if (expected) {
          assert.equal(json.problems.length, 1);
          assert.ok(json.problems[0].includes(c.reason));
          assert.ok(output.stdout.includes(json.problems[0]), output.stdout);
          assert.ok(human.stderr.includes(json.problems[0]), human.stderr);
        }
      }
    }
    const noResults = run(cli, ['gate', '--require-complete-run'], cleanEnv());
    assert.equal(noResults.status, 2);
    assert.match(noResults.stderr, /needs --results/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('complete run policy remembers individual count mismatches hidden by merging native reports', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'okproof-complete-merged-'));
  try {
    await mkdir(join(dir, '.okproof'));
    await mkdir(join(dir, 'test'));
    await writeFile(join(dir, '.okproof/7.md'), '## #7 Demo\n- [ ] Preserve token order\n');
    await writeFile(join(dir, 'parser.mjs'), "export const parse = value => value.split(',');\n");
    const reports: string[] = [];
    await writeFile(join(dir, 'test/0.test.mjs'), "import {test} from 'node:test'; import assert from 'node:assert/strict'; import {parse} from '../parser.mjs'; test('preserve token order 0 [okproof:7.1]', () => assert.deepEqual(parse('blue,green'), ['blue','green']));\n");
    await writeFile(join(dir, 'test/1.test.mjs'), "import {test} from 'node:test'; import assert from 'node:assert/strict'; import {parse} from '../parser.mjs'; test('preserve token order 1 [okproof:7.1]', () => assert.deepEqual(parse('red,white'), ['red','white']));\n");
    for (const file of ['test/0.test.mjs', 'test/1.test.mjs']) {
      const native = spawnSync(process.execPath, ['--test', '--test-reporter=junit', file], { cwd: dir, env: cleanEnv({ NODE_TEST_CONTEXT: undefined }), encoding: 'utf8', timeout: 15_000 });
      assert.equal(native.status, 0, native.stderr);
      assert.match(native.stdout, /<testsuites>/);
      assert.equal((native.stdout.match(/<testcase\b/g) ?? []).length, 1);
      reports.push(native.stdout);
    }
    // Change only the root count, not the actual native outcomes. An omitted
    // count can hide a sibling contradiction; opposite contradictions can cancel.
    const counted = (xml: string, count: number) => xml.replace('<testsuites>', `<testsuites tests="${count}">`);
    const cases = [
      { a: counted(reports[0]!, 1), b: reports[1]!, incomplete: false, defaultWarning: false },
      { a: counted(reports[0]!, 1), b: counted(reports[1]!, 1), incomplete: false, defaultWarning: false },
      { a: counted(reports[0]!, 2), b: reports[1]!, incomplete: true, defaultWarning: false },
      { a: counted(reports[0]!, 2), b: counted(reports[1]!, 0), incomplete: true, defaultWarning: false },
      { a: counted(reports[0]!, 2), b: counted(reports[1]!, 1), incomplete: true, defaultWarning: true },
    ];
    for (const c of cases) {
      await writeFile(join(dir, 'a.xml'), c.a);
      await writeFile(join(dir, 'b.xml'), c.b);
      for (const strict of [false, true]) {
        const env = cleanEnv({ OKPROOF_LINT: 'auto', OKPROOF_STRICT_ASSERTIONS: '1', OKPROOF_REQUIRE_COMPLETE_RUN: strict ? '1' : '0', RESULTS: 'a.xml\nb.xml' });
        const run = (script: string, args: string[]) => spawnSync(process.execPath, [script, ...args], { cwd: dir, env, encoding: 'utf8', timeout: 15_000 });
        const args = ['--results', 'a.xml', '--results', 'b.xml'];
        const gate = run(cli, ['gate', ...args, '--json']);
        const receipt = JSON.parse(gate.stdout);
        const expected = strict && c.incomplete ? 1 : 0;
        assert.equal(gate.status, expected, gate.stdout + gate.stderr);
        assert.equal(receipt.ok, expected === 0);
        const criterion = receipt.dirs[0].ledgers[0].criteria[0];
        assert.deepEqual([criterion.verdict, criterion.level], ['met', 2]);
        assert.equal(receipt.warnings.filter((w: string) => w.startsWith(warning)).length, c.defaultWarning ? 1 : 0);
        const ingest = run(cli, ['ingest', ...args]);
        assert.equal(ingest.status, 0, ingest.stderr);
        const output = run(actionOutputs, []);
        assert.equal(output.status, 0, output.stderr);
        assert.match(output.stdout, expected ? /^proven=false$/m : /^proven=true$/m);
        if (expected) {
          assert.equal(receipt.problems.length, 1);
          assert.match(receipt.problems[0], /individual report.*2 tests but holds 1 testcase/);
          assert.ok(output.stdout.includes(receipt.problems[0]), output.stdout);
          if (c.b.includes('tests="0"')) assert.match(receipt.problems[0], /0 tests but holds 1 testcase/);
        }
      }
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
