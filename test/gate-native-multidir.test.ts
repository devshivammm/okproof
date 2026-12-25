import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { cleanEnv } from './helpers/clean-env.js';

const cli = fileURLToPath(new URL('../src/cli.js', import.meta.url));
type Criterion = { id: string; verdict: string; level: number; tests: number };
type Directory = { dir: string; ledgers: { issue: string; criteria: Criterion[] }[] };

test('native gate resolves required issues across proof folders without filtering other configured issues', async t => {
  const cwd = await mkdtemp(join(tmpdir(), 'okproof-native-multidir-'));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  await mkdir(join(cwd, '.okproof'));
  await mkdir(join(cwd, 'other-proofs'));
  await mkdir(join(cwd, 'reports'));
  const proofA = '## #71 Toy palette\n- [ ] {#blue} The palette includes blue\n- [ ] {#red} The palette includes red\n';
  const proofB = '## #77 Neutral palette checks\n- [ ] {#color} Trim color token to blue\n- [ ] {#shape} Select round shape\n- [ ] {#width} Measure token width\n';
  const pathA = join(cwd, '.okproof', '71.md');
  const pathB = join(cwd, 'other-proofs', '77.md');
  await writeFile(pathA, proofA);
  await writeFile(pathB, proofB);
  const env = cleanEnv({ NODE_TEST_CONTEXT: undefined, OKPROOF_NO_COMMENT: '1' });
  const run = (...args: string[]) => spawnSync(process.execPath, args, { cwd, env, encoding: 'utf8', timeout: 30_000 });
  // Existing ordinary neutral palette cases, executed by the built-in Node runner.
  const intro = "import { test } from 'node:test';\nimport assert from 'node:assert/strict';\n";
  await writeFile(join(cwd, 'palette.test.mjs'), intro +
    "const palette = ['red', 'blue'];\n" +
    "test('The palette includes red [okproof:71.red]', () => assert.ok(palette.includes('red')));\n" +
    "test('The palette includes blue [okproof:71.blue]', () => assert.ok(palette.includes('blue')));\n");
  const palette = run('--test', '--test-reporter=junit', 'palette.test.mjs');
  assert.equal(palette.status, 0, palette.stdout + palette.stderr);
  const reportA = join(cwd, 'reports', 'palette.xml');
  await writeFile(reportA, palette.stdout);
  const otherTest = join(cwd, 'tokens.test.mjs');
  const expectedA = [['71.blue', 'met', 2, 1], ['71.red', 'met', 2, 1]];
  const toRows = (directory: Directory) => directory.ledgers.flatMap(ledger =>
    ledger.criteria.map(c => [c.id, c.verdict, c.level, c.tests]));
  for (const state of ['complete', 'failure', 'omitted'] as const) {
    const failed = state === 'failure';
    const omitted = state === 'omitted';
    await writeFile(otherTest, intro + "const trim = s => s.trim();\n" +
      "test('trim color [okproof:77.color]', () => assert.equal(trim(' blue '), 'blue'));\n" +
      "test('select shape [okproof:77.shape]', () => assert.equal(trim(" +
      (failed ? "' square '" : "' round '") + "), 'round'));\n" +
      (omitted ? '' : "test('measure width [okproof:77.width]', () => assert.equal('blue'.length, 4));\n"));
    const other = run('--test', '--test-reporter=junit', 'tokens.test.mjs');
    assert.equal(other.status, failed ? 1 : 0, other.stdout + other.stderr);
    const report = 'reports/' + state + '.xml';
    await writeFile(join(cwd, report), other.stdout);

    const expectedB = [
      ['77.color', 'met', 2, 1],
      ['77.shape', failed ? 'failed' : 'met', failed ? 0 : 2, 1],
      ['77.width', omitted ? 'untested' : 'met', omitted ? 0 : 2, omitted ? 0 : 1],
    ];
    const expectedProblem = failed ? /\[other-proofs\] #77 criterion 77\.shape is failed/
      : /\[other-proofs\] #77 criterion 77\.width is untested/;
    const full = state === 'complete';
    const check = (dirs: string[], required: string, missingRequired = false) => {
      const r = run(cli, 'gate', '--results', 'reports/palette.xml', '--results', report,
        '--dir', dirs[0]!, '--dir', dirs[1]!, '--require-issues', required, '--json');
      const ok = full && !missingRequired;
      assert.equal(r.status, ok ? 0 : 1, r.stdout + r.stderr);
      const doc = JSON.parse(r.stdout);
      assert.equal(doc.ok, ok);
      const receipts = doc.dirs as Directory[];
      assert.deepEqual(receipts.map(x => x.dir), dirs);
      assert.deepEqual(receipts.map(x => x.ledgers.map(l => l.issue)),
        dirs.map(dir => [dir === '.okproof' ? '71' : '77']));
      for (const dir of receipts) assert.deepEqual(toRows(dir), dir.dir === '.okproof' ? expectedA : expectedB);
      assert.deepEqual(doc.warnings, [], 'tags from either configured folder are known');
      if (missingRequired) {
        assert.equal(doc.problems.length, 1);
        assert.match(doc.problems[0], /#88 is linked by the pull request but there is no proof file \.okproof\/88\.md/);
      } else if (full) assert.deepEqual(doc.problems, []);
      else {
        assert.equal(doc.problems.length, 1);
        assert.match(doc.problems[0], expectedProblem);
      }
    };
    check(['.okproof', 'other-proofs'], '71,77');
    check(['other-proofs', '.okproof'], '71,77');
    // Both reports are complete, but a newly linked issue still needs its own proof file.
    if (full) {
      check(['.okproof', 'other-proofs'], '71,77,88', true);
      // A deliberately single-folder run still sees both reports, but only that folder's criteria are known.
      for (const scope of [
        { dir: '.okproof', issue: '71', rows: expectedA, outside: ['77.color', '77.shape', '77.width'] },
        { dir: 'other-proofs', issue: '77', rows: expectedB, outside: ['71.blue', '71.red'] },
      ]) {
        const r = run(cli, 'gate', '--results', 'reports/palette.xml', '--results', report,
          '--dir', scope.dir, '--require-issues', scope.issue, '--json');
        assert.equal(r.status, 0, r.stdout + r.stderr);
        const doc = JSON.parse(r.stdout);
        assert.equal(doc.ok, true);
        assert.deepEqual(doc.problems, []);
        const receipts = doc.dirs as Directory[];
        assert.deepEqual(receipts.map(dir => dir.dir), [scope.dir]);
        assert.deepEqual(receipts[0]!.ledgers.map(l => l.issue), [scope.issue]);
        assert.deepEqual(toRows(receipts[0]!), scope.rows);
        const warningIds = (doc.warnings as string[]).map(w =>
          /^warning: a test claims criterion (\d+\.[a-z-]+), which no proof file lists/.exec(w)?.[1]);
        assert.deepEqual(warningIds.sort(), scope.outside, 'only the nonconfigured folder tags are warned about, once each');
      }
    }
    // The required issue list is a presence requirement, not a filter on configured proof folders.
    if (failed) check(['.okproof', 'other-proofs'], '71');
    assert.equal(await readFile(pathA, 'utf8'), proofA);
    assert.equal(await readFile(pathB, 'utf8'), proofB);
    assert.equal(await readFile(reportA, 'utf8'), palette.stdout);
    assert.equal(await readFile(join(cwd, report), 'utf8'), other.stdout);
  }
});
