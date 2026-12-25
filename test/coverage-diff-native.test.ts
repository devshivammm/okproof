import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import * as reporters from 'node:test/reporters';
import { fileURLToPath } from 'node:url';
import { cleanEnv } from './helpers/clean-env.js';

const cli = fileURLToPath(new URL('../src/cli.js', import.meta.url));

// Read the native producer's reported totals, not an assumed number of logical branches in a ternary.
function sourceCoverage(raw: string) {
  const trace = raw.split('end_of_record').find(record => record.split(/\r?\n/).some(line =>
    line.startsWith('SF:') && line.endsWith('palette.mjs')));
  assert.ok(trace, 'the native LCOV report includes the changed source file');
  const lines = trace.split(/\r?\n/);
  const total = (key: string) => {
    const row = lines.find(line => line.startsWith(key + ':'));
    assert.ok(row, 'native LCOV contains ' + key);
    const n = Number(row.slice(key.length + 1));
    assert.ok(Number.isSafeInteger(n) && n >= 0, 'native LCOV has a numeric ' + key);
    return n;
  };
  const missing = lines.filter(line => line.startsWith('BRDA:')).flatMap(line => {
    const [number, block, branch, taken] = line.slice(5).split(',');
    assert.ok(number && block && branch && taken);
    assert.equal(Number(number), 1, 'branch outcomes refer to the changed line');
    return taken === '0' || taken === '-' ? [{ line: Number(number), block, branch }] : [];
  }).sort((a, b) => a.line - b.line || a.block.localeCompare(b.block) || a.branch.localeCompare(b.branch));
  const changed = total('LF'), covered = total('LH');
  const branches = total('BRF'), branchHits = total('BRH');
  assert.deepEqual([changed, covered], [1, 1]);
  assert.ok(branches > 0);
  assert.equal(missing.length, branches - branchHits);
  return { changed, covered, branches, branchHits, missing };
}

test('native LCOV changed-line coverage passes before all reported changed branch outcomes are taken', {
  // Older supported Node versions may not expose this reporter; existing LCOV tests run independently.
  skip: typeof reporters.lcov === 'function' ? false : 'native Node LCOV reporter is not available',
}, async t => {
  const cwd = await mkdtemp(join(tmpdir(), 'okproof-native-lcov-'));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  const env = cleanEnv({ NODE_TEST_CONTEXT: undefined });
  const run = (command: string, ...args: string[]) =>
    spawnSync(command, args, { cwd, env, encoding: 'utf8', timeout: 30_000 });
  const git = (...args: string[]) => {
    const r = run('git', '-c', 'user.name=Local QA', '-c', 'user.email=qa@example.invalid', '-c', 'commit.gpgsign=false', ...args);
    assert.equal(r.status, 0, r.stderr);
  };
  git('init', '-q', '-b', 'main');
  git('commit', '--allow-empty', '-qm', 'base');
  git('checkout', '-qb', 'candidate');
  await mkdir(join(cwd, 'src'));
  await mkdir(join(cwd, 'test'));
  await writeFile(join(cwd, 'src', 'palette.mjs'), "export const tone = bright => bright ? 'yellow' : 'navy';\n");
  const tests = join(cwd, 'test', 'palette.test.mjs');
  const bright = `import { test } from 'node:test';
import assert from 'node:assert/strict';
import { tone } from '../src/palette.mjs';
test('bright tone', () => assert.equal(tone(true), 'yellow'));
`;
  await writeFile(tests, bright);
  git('add', 'src', 'test');
  git('commit', '-qm', 'candidate');

  for (const both of [false, true]) {
    if (both) await writeFile(tests, bright + "test('dark tone', () => assert.equal(tone(false), 'navy'));\n");
    const file = both ? 'both.lcov' : 'bright.lcov';
    const native = run(process.execPath, '--test', '--experimental-test-coverage', '--test-reporter=lcov',
      '--test-reporter-destination=' + file, 'test/palette.test.mjs');
    assert.equal(native.status, 0, native.stdout + native.stderr);
    const raw = await readFile(join(cwd, file), 'utf8');
    const reported = sourceCoverage(raw);
    assert.equal(reported.missing.length === 0, both);

    const args = [cli, 'coverage-diff', '--base', 'main', '--lcov', file, '--json'];
    const lineOnly = run(process.execPath, ...args);
    assert.equal(lineOnly.status, 0, lineOnly.stderr);
    const lineDoc = {
      schema: 'okproof/coverage-diff', schemaVersion: 1, ok: true, percent: 100, min: 100,
      changed: reported.changed, covered: reported.covered, files: [],
    };
    assert.deepEqual(JSON.parse(lineOnly.stdout), lineDoc);

    const branches = run(process.execPath, ...args, '--min-branches', '100');
    assert.equal(branches.status, both ? 0 : 1, branches.stdout + branches.stderr);
    assert.deepEqual(JSON.parse(branches.stdout), {
      ...lineDoc, ok: both,
      branches: {
        status: 'available', changed: reported.branches, covered: reported.branchHits,
        percent: Math.floor(1000 * reported.branchHits / reported.branches) / 10,
        min: 100, ok: both, unavailable: [],
        files: both ? [] : [{ file: 'src/palette.mjs', outcomes: reported.missing }],
      },
    });
    assert.equal(await readFile(join(cwd, file), 'utf8'), raw);
  }
});
