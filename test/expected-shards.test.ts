import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { cleanEnv } from './helpers/clean-env.js';

const cli = fileURLToPath(new URL('../src/cli.js', import.meta.url));
const fixtures = fileURLToPath(new URL('../../test/fixtures/native-playwright-shards/', import.meta.url));
const prefix = 'warning: the test results look incomplete: expected shard inventory ';

test('gate audits explicit native shard identities without changing verdicts or legacy defaults', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'okproof-expected-shards-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, '.okproof'));
  writeFileSync(join(root, '.okproof/901.md'), '## #901 Neutral shard control\n- [ ] Common behavior holds\n');
  for (const name of ['1-2', '2-2', '1-3', '2-3', '3-3', 'failure', 'unsharded']) {
    copyFileSync(join(fixtures, name + '.json'), join(root, name + '.json'));
  }
  copyFileSync(join(root, '1-2.json'), join(root, 'different-path.json'));
  const doc = JSON.parse(readFileSync(join(root, '2-2.json'), 'utf8')) as { config: { shard: unknown } };
  doc.config.shard = { current: 3, total: 2 };
  writeFileSync(join(root, 'out-of-range.json'), JSON.stringify(doc));
  doc.config.shard = { current: '2', total: 2 };
  writeFileSync(join(root, 'noninteger.json'), JSON.stringify(doc));
  writeFileSync(join(root, '2-of-2.xml'), '<testsuite tests="1"><testcase name="beta [okproof:901.1]"/></testsuite>');
  writeFileSync(join(root, '2-of-2.ctrf.json'), JSON.stringify({ config: { shard: { current: 2, total: 2 } }, results: { tests: [{ name: 'beta [okproof:901.1]', status: 'passed' }] } }));

  const run = (reports: string[], flags: string[], json = true) => {
    const r = spawnSync(process.execPath, [cli, 'gate', '--require-issues', '901',
      ...reports.flatMap((name) => ['--results', name]), ...flags, ...(json ? ['--json'] : [])],
    { cwd: root, env: cleanEnv({ NODE_TEST_CONTEXT: undefined }), encoding: 'utf8', timeout: 20_000 });
    assert.ifError(r.error);
    return r;
  };
  const check = (reports: string[], reasons: string[], opts: { expected?: number; verdict?: string; flags?: string[] } = {}) => {
    const flag = opts.expected !== undefined ? [`--expected-shards=${opts.expected}`] : ['--expected-shards', '2'];
    const extra = opts.flags ?? [];
    const verdict = opts.verdict ?? 'met';
    const r = run(reports, [...flag, ...extra]);
    const base = run(reports, extra);
    assert.equal(r.status, verdict === 'met' ? 0 : 1, r.stdout + r.stderr);
    assert.equal(r.status, base.status, 'inventory cannot change ordinary gate policy');
    const packet = JSON.parse(r.stdout);
    const legacy = JSON.parse(base.stdout);
    assert.equal(packet.dirs[0].ledgers[0].criteria[0].verdict, verdict);
    assert.deepEqual({ ...packet, warnings: legacy.warnings }, legacy, 'only warnings may differ');
    const expected = reasons.map((reason) => prefix + reason + '.');
    assert.deepEqual(packet.warnings.filter((w: string) => w.startsWith(prefix)), expected);
    assert.deepEqual(r.stderr.split('\n').filter((w) => w.startsWith(prefix)), expected);
    assert.ok(legacy.warnings.every((w: string) => !w.startsWith(prefix)));
  };

  const missing = 'is missing indices: 2';
  check(['1-2.json', '2-2.json'], []);
  check(['2-2.json', '1-2.json'], [], { flags: ['--format', 'playwright-json'] });
  check(['1-2.json'], [missing]);
  check(['1-2.json', './1-2.json'], [missing]); // existing file-path coalescing
  check(['1-2.json', 'different-path.json'], ['has duplicate indices: 1', missing], { flags: ['--baseline', '2'] });
  check(['1-2.json', '2-2.json', 'different-path.json'], ['has duplicate indices: 1']);
  check(['1-2.json', '3-3.json'], ['expects total 2, but "3-3.json" declares 3/3', missing]);
  check(['1-2.json', 'out-of-range.json'], ['has malformed or out-of-range shard metadata in "out-of-range.json"', missing]);
  check(['1-2.json', 'noninteger.json'], ['has malformed or out-of-range shard metadata in "noninteger.json"', missing]);
  check(['1-2.json', '2-of-2.xml'], ['has no supported shard identity in "2-of-2.xml"', missing]);
  check(['1-2.json', '2-of-2.ctrf.json'], ['has no supported shard identity in "2-of-2.ctrf.json"', missing]);
  check(['unsharded.json'], ['has no supported shard identity in "unsharded.json"', 'is missing indices: 1, 2']);
  check(['1-2.json', 'failure.json'], [], { verdict: 'failed' });
  check(['1-2.json'], [missing], { flags: ['--strict-assertions'], verdict: 'unproven' });
  check(['1-3.json', '2-3.json', '3-3.json'], [], { expected: 3 });

  const human = run(['1-2.json'], ['--expected-shards', '2'], false);
  assert.equal(human.status, 0);
  assert.equal((human.stdout + human.stderr).split('\n').filter((w) => w.startsWith(prefix)).length, 1);
  const help = spawnSync(process.execPath, [cli, 'gate', '--help'], { cwd: root, encoding: 'utf8' });
  assert.equal(help.status, 0);
  assert.match(help.stdout, /--expected-shards N/);

  for (const flags of [['--expected-shards'], ['--expected-shards='], ['--expected-shards=0'],
    ['--expected-shards=1001'], ['--expected-shards=1.5'], ['--expected-shards=2', '--expected-shards', '2']]) {
    const invalid = run(['1-2.json'], flags);
    assert.equal(invalid.status, 2);
    assert.equal(invalid.stderr, '');
    const error = JSON.parse(invalid.stdout);
    assert.equal(error.schemaVersion, 1);
    assert.equal(error.command, 'gate');
    assert.equal(error.ok, false);
    assert.equal(error.error.code, 'usage_error');
    assert.match(error.error.message, /--expected-shards/);
    const text = run(['1-2.json'], flags, false);
    assert.equal(text.status, 2);
    assert.match(text.stderr, /--expected-shards/);
  }
  const noResults = run([], ['--expected-shards=2']);
  assert.equal(noResults.status, 2);
  assert.equal(noResults.stderr, '');
  const missingResults = JSON.parse(noResults.stdout);
  assert.equal(missingResults.schemaVersion, 1);
  assert.equal(missingResults.command, 'gate');
  assert.equal(missingResults.ok, false);
  assert.equal(missingResults.error.code, 'usage_error');
  assert.match(missingResults.error.message, /needs --results/);
  const humanNoResults = run([], ['--expected-shards=2'], false);
  assert.equal(humanNoResults.status, 2);
  assert.match(humanNoResults.stderr, /needs --results/);
});
