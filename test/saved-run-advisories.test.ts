import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import { buildReportHtml } from '../src/report.js';
import { buildProofPage } from '../src/proof-page.js';
import { type Ledger } from '../src/ledger.js';
import { cleanEnv } from './helpers/clean-env.js';

const cli = fileURLToPath(new URL('../src/cli.js', import.meta.url));
const env = cleanEnv({ NODE_TEST_CONTEXT: undefined });
const advisory = /<div class="run-advisories">([\s\S]*?)<\/div>/;

test('saved HTML views show the native incomplete-run advisory, including when every criterion is met', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'okproof-saved-advisory-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const saved: Record<string, { path: string; bytes: string }> = {};
  const cases = [
    ['complete', ['order.test.mjs', 'count.test.mjs', 'redundant.test.mjs'], 0, ['met', 'met']],
    ['redundant-missing', ['order.test.mjs', 'count.test.mjs'], 0, ['met', 'met']],
    ['sole-missing', ['count.test.mjs', 'redundant.test.mjs'], 1, ['partial', 'met']],
  ] as const;
  for (const [label, paths, gateExit, verdicts] of cases) {
    const dir = join(root, label);
    await mkdir(join(dir, '.okproof'), { recursive: true });
    await writeFile(join(dir, '.okproof/7.md'), '## #7 Tokens\n- [ ] {#order} Preserve order\n- [ ] {#count} Count tokens\n');
    const intro = 'import {test} from "node:test"; import assert from "node:assert/strict"; const parse=s=>s.split(",").filter(Boolean);';
    await writeFile(join(dir, 'order.test.mjs'), intro + 'test("order [okproof:7.order]",()=>assert.deepEqual(parse("a,b"),["a","b"]));');
    await writeFile(join(dir, 'count.test.mjs'), intro + 'test("count [okproof:7.count]",()=>assert.equal(parse("a,b").length,2));');
    await writeFile(join(dir, 'redundant.test.mjs'), intro + 'test("nonempty count [okproof:7.count]",()=>assert.equal(parse("a,,b").length,2));');
    const run = (args: string[]) => spawnSync(process.execPath, args, { cwd: dir, env, encoding: 'utf8' });
    assert.equal(run(['--test', '--test-reporter=junit', '--test-reporter-destination=results.xml', ...paths]).status, 0);
    assert.equal(run([cli, 'ingest', 'results.xml', '--baseline', '3']).status, 0);
    const gate = run([cli, 'gate', '--results', 'results.xml', '--baseline', '3']);
    assert.equal(gate.status, gateExit, gate.stderr + gate.stdout);
    const path = join(dir, 'ledger-7.json');
    const bytes = await readFile(join(dir, '.okproof/ledger-7.json'), 'utf8');
    await writeFile(path, bytes);
    saved[label] = { path, bytes };
    const ledger = JSON.parse(bytes) as Ledger;
    assert.deepEqual(ledger.entries.map(e => e.verdict), verdicts);
    assert.equal(ledger.proven, gateExit === 0);
    assert.deepEqual(ledger.incomplete, label === 'complete' ? undefined : ['2 testcases is fewer than the baseline of 3']);
  }
  for (const command of ['report', 'page']) {
    const render = async (...labels: string[]) => {
      const out = join(root, command + '.html');
      const r = spawnSync(process.execPath, [cli, command, '--out', out, ...labels.map(l => saved[l]!.path)], { cwd: root, env, encoding: 'utf8' });
      assert.equal(r.status, 0, r.stderr + r.stdout);
      return readFile(out, 'utf8');
    };
    const complete = await render('complete');
    assert.doesNotMatch(complete, advisory, command);
    const missing = await render('complete', 'redundant-missing');
    const notice = missing.match(advisory)?.[1] ?? '';
    assert.match(notice, /Recorded incomplete-run advisory/);
    assert.match(notice, /redundant-missing\/ledger-7\.json \(latest supplied run\)/);
    assert.match(notice, /2 testcases is fewer than the baseline of 3/);
    assert.match(notice, /A failing result may be missing/);
    assert.match(notice, /rerun the tests before trusting a met criterion/);
    assert.match(missing, /<span class="met">proven<\/span>|<strong class="met">proven<\/strong>/);
    const past = (await render('redundant-missing', 'complete')).match(advisory)?.[1] ?? '';
    assert.match(past, /redundant-missing\/ledger-7\.json/);
    assert.doesNotMatch(past, /latest supplied run/);
    const sole = await render('sole-missing');
    assert.match(sole, advisory);
    assert.match(sole, /not proven/);
  }
  for (const { path, bytes } of Object.values(saved)) assert.equal(await readFile(path, 'utf8'), bytes);
});

test('advisory output is escaped, bounded, retains latest and distinguishes omitted earlier runs', () => {
  const base: Ledger = { issue: '7', title: 'Tokens', proven: true, entries: [] };
  const runs = Array.from({ length: 14 }, (_, i) => ({
    label: 'run-' + i,
    ledger: { ...base, incomplete: i === 13 ? ['<literal> ' + 'x'.repeat(600), ...Array.from({ length: 15 }, (_, j) => 'reason ' + j)] : ['older advisory'] },
    sha256: 'a'.repeat(64),
  }));
  for (const html of [buildReportHtml(runs), buildProofPage(runs)]) {
    const notice = html.match(advisory)?.[1] ?? '';
    assert.match(notice, /run-13 \(latest supplied run\)/);
    assert.match(notice, /&lt;literal&gt;/);
    assert.doesNotMatch(notice, /<literal>|x{301}/);
    assert.match(notice, /more recorded reasons/);
    assert.match(notice, /earlier affected runs not shown/);
  }
});
