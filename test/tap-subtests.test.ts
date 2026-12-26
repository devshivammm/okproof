import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { cleanEnv } from './helpers/clean-env.js';
import { parseResults } from '../src/results-merge.js';
import { inspectResults } from '../src/results-meta.js';
const cli = fileURLToPath(new URL('../src/cli.js', import.meta.url));

test('native Node TAP subtests preserve leaf results and suite tag scope without crediting skipped work', async (t) => {
  const cwd = await mkdtemp(join(tmpdir(), 'okproof-tap-native-'));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  await mkdir(join(cwd, '.okproof'));
  await mkdir(join(cwd, 'test'));
  await writeFile(join(cwd, '.okproof', '142.md'), '## #142 Palette\n- [ ] {#skip} The palette includes blue\n- [ ] {#todo} The palette includes gold\n- [ ] {#pass} The palette includes green\n- [ ] {#fail} The palette includes purple\n- [ ] {#scope} The palette includes orange\n- [ ] {#plain} The palette includes red\n- [ ] {#empty} The palette includes white\n');
  await writeFile(join(cwd, 'test', 'palette.test.mjs'), `import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
const palette = ['red', 'green', 'orange'];
const needsEnv = { skip: !process.env.PALETTE_E2E };
describe('The palette includes blue [okproof:142.skip]', () => {
  test('blue is present', needsEnv, () => assert.ok(palette.includes('blue')));
});
describe('The palette includes gold [okproof:142.todo]', () => {
  test('gold is present', { todo: true }, () => assert.ok(palette.includes('gold')));
});
describe('Nested palette', () => {
  describe('Green tests', () => {
    test('The palette includes green [okproof:142.pass]', () => assert.ok(palette.includes('green')));
  });
  test('The palette includes purple [okproof:142.fail]', () => assert.ok(palette.includes('purple')));
});
describe('The palette includes orange [okproof:142.scope]', () => {
  test('The palette includes orange', () => assert.ok(palette.includes('orange')));
});
test('The palette includes red [okproof:142.plain]', () => assert.ok(palette.includes('red')));
describe('The palette includes white [okproof:142.empty]', () => {});
`);
  const run = (args: string[]) => {
    const r = spawnSync(process.execPath, args, { cwd, env: cleanEnv({ NODE_TEST_CONTEXT: undefined, PALETTE_E2E: undefined }), encoding: 'utf8', timeout: 30_000 });
    assert.ifError(r.error);
    return r;
  };
  for (const [reporter, path] of [['tap', 'out.tap'], ['junit', 'out.xml']]) {
    const native = run(['--test', '--test-reporter=' + reporter, 'test/palette.test.mjs']);
    assert.equal(native.status, 1, native.stdout + native.stderr);
    await writeFile(join(cwd, path!), native.stdout);
  }
  const gate = (path: string, flags: string[]) => {
    const r = run([cli, 'gate', '--results', path, '--require-issues', '142', '--json', ...flags]);
    assert.equal(r.status, 1, r.stdout + r.stderr);
    const json = JSON.parse(r.stdout) as { dirs: Array<{ ledgers: Array<{ criteria: Array<{ id: string; verdict: string }> }> }> };
    return Object.fromEntries(json.dirs[0]!.ledgers[0]!.criteria.map(({ id, verdict }) => [id, verdict]));
  };
  // A child in a failed suite is not automatically unexecuted: the green leaf ran and should count.
  const defaultExpected = { '142.skip': 'untested', '142.todo': 'untested', '142.pass': 'met', '142.fail': 'failed', '142.scope': 'untested', '142.plain': 'met', '142.empty': 'untested' };
  assert.deepEqual(gate('out.tap', ['--strict-assertions', '--lint', '--strict-relevance']), defaultExpected);
  // The native JUnit reporter emits an empty suite as an ordinary unknown-assertion
  // testcase, with no per-case suite marker. Strict mode still blocks that outcome.
  assert.deepEqual(gate('out.xml', ['--strict-assertions', '--lint', '--strict-relevance']), { ...defaultExpected, '142.empty': 'unproven' });
  const suiteExpected = { ...defaultExpected, '142.skip': 'failed', '142.todo': 'failed', '142.scope': 'met', '142.empty': 'failed' };
  assert.deepEqual(gate('out.tap', ['--tag-scope', 'suite']), suiteExpected);
});

test('nested TAP plans, failures, skips and diagnostic blocks are not independent passing claims', () => {
  const flat = parseResults('TAP version 13\n# Subtest: suite [okproof:7.1]\n    # Subtest: inner\n    ok 1 - inner # SKIP reason\n    1..1\nok 1 - suite [okproof:7.1]\n1..1\n', 'x.tap');
  assert.deepEqual(flat.map(({title, suite, status}) => [title, suite, status]), [['inner', 'suite [okproof:7.1]', 'skipped']]);
  const truncated = 'TAP version 13\n# Subtest: suite\n    ok 1 - leaf [okproof:7.1]\n    1..2\nok 1 - suite\n1..1\n';
  assert.ok(parseResults(truncated, 'x.tap').every(row => row.status !== 'passed'));
  assert.ok(inspectResults(truncated, 'x.tap').truncated.length > 0);
  const yaml = 'TAP version 13\n# Subtest: ordinary\nok 1 - ordinary\n  ---\n    ok 1 - fake [okproof:7.1]\n  ...\n1..1\n';
  assert.deepEqual(parseResults(yaml, 'x.tap').map(row => row.title), ['ordinary']);
});

test('native empty Node suites are nonpassing group outcomes, not phantom leaf tests', () => {
  // Node reports an empty describe as a successful parent but no executed leaf tests.
  const empty = 'TAP version 13\n# Subtest: empty [okproof:7.1]\nok 1 - empty [okproof:7.1]\n  ---\n  duration_ms: 0.5\n  type: \'suite\'\n  ...\n1..1\n# tests 0\n# suites 1\n';
  const outcomes = parseResults(empty, 'x.tap');
  assert.equal(outcomes.length, 1);
  assert.equal(outcomes[0]!.status, 'skipped');
  assert.doesNotMatch(outcomes[0]!.title, /okproof:/);
  assert.equal(outcomes[0]!.suite, 'empty [okproof:7.1]');
});

test('TAP14 bare and unnamed commented subtests follow four-space nesting', () => {
  // TAP14 specification, "Bare Subtests" and "Commented Subtests".
  const bare = 'TAP version 14\n        ok 1 - deep [okproof:7.1]\n        1..1\n    ok 1 - middle\n    1..1\nok 1 - outer\n1..1\n';
  assert.deepEqual(parseResults(bare, 'x.tap').map(({title, suite, status}) => [title, suite, status]), [['deep [okproof:7.1]', 'outer > middle', 'passed']]);
  const unnamed = 'TAP version 14\n# Subtest\n    ok 1 - no work [okproof:7.1] # SKIP\n    1..1\nok 1\n1..1\n';
  assert.deepEqual(parseResults(unnamed, 'x.tap').map(({title, suite, status}) => [title, suite, status]), [['no work [okproof:7.1]', 'test 1', 'skipped']]);
});
