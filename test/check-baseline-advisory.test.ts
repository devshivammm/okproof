import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { runGate } from '../src/gate-run.js';
import { cleanEnv } from './helpers/clean-env.js';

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
      const exit = await runGate(['--require-issues', '77', ...c.shards.flatMap((s) => ['--results', s.path]), ...(c.multi ? ['--dir', '.okproof', '--dir', '.other', '--allow-empty'] : [])], { checks: true, strictAssertions: true, lint: { tests: 'test/*.test.mjs' }, json: c.json });
      console.log = log; console.error = error;
      assert.equal(exit, c.exit, stderr.join('\n') + stdout.join('\n')); assert.equal(posts.length, 1);
      const post = posts[0]!;
      assert.equal(post.conclusion, c.exit === 0 ? 'success' : 'failure');
      assert.equal(post.output.title, c.exit === 0 ? 'Every criterion proven (2 of 2)' : 'Not proven: 1 of 2 criteria met');
      assert.equal(post.output.annotations.length, c.exit === 0 ? 0 : 1);
      const messages = [...stdout, ...stderr].filter((s) => s.startsWith(warning));
      assert.equal(messages.length, c.incomplete ? 1 : 0);
      if (c.json) {
        const receipt = JSON.parse(stdout.join('\n'));
        assert.equal(receipt.ok, c.exit === 0);
        assert.deepEqual(receipt.warnings.filter((w: string) => w.startsWith(warning)), messages);
        assert.deepEqual(receipt.dirs[0].ledgers[0].criteria.map((e: { verdict: string; level: number }) => [e.verdict, e.level]), c.exit === 0 ? [['met', 2], ['met', 2]] : [['met', 2], ['partial', 0]]);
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
