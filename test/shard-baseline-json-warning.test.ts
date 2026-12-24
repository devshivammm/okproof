import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { cleanEnv } from './helpers/clean-env.js';

const cli = fileURLToPath(new URL('../src/cli.js', import.meta.url));
const incompleteWarning = 'warning: the test results look incomplete:';

test('native shard baseline warning appears once in gate JSON without changing ordinary evidence or exit', { timeout: 120_000 }, () => {
  const root = mkdtempSync(join(tmpdir(), 'okproof-native-shard-warning-'));
  try {
    mkdirSync(join(root, '.okproof'));
    mkdirSync(join(root, '.other'));
    mkdirSync(join(root, 'test'));
    mkdirSync(join(root, 'reports'));
    writeFileSync(join(root, '.okproof/77.md'), '## #77 Token sequence\n- [ ] {#order} Preserve token order.\n- [ ] {#empty} Drop empty tokens.\n');
    writeFileSync(join(root, 'parser.mjs'), "export const parseTokens = input => input.split(',').filter(x => x !== '');\n");
    const files = [
      ['a-order.test.mjs', 'preserve token order [okproof:77.order]', "assert.deepEqual(parseTokens('blue,green'), ['blue','green']);"],
      ['b-empty.test.mjs', 'drop empty tokens [okproof:77.empty]', "assert.deepEqual(parseTokens('blue,,green'), ['blue','green']);"],
      ['c-order.test.mjs', 'preserve token order for three tokens [okproof:77.order]', "assert.deepEqual(parseTokens('red,blue,green'), ['red','blue','green']);"],
    ] as const;
    for (const [file, title, body] of files) writeFileSync(join(root, 'test', file), `import { test } from 'node:test'; import assert from 'node:assert/strict'; import { parseTokens } from '../parser.mjs';\ntest('${title}', () => { ${body} });\n`);
    const run = (args: string[]) => {
      const r = spawnSync(process.execPath, args, { cwd: root, encoding: 'utf8', timeout: 30_000, env: cleanEnv({ NODE_TEST_CONTEXT: undefined }) });
      assert.ifError(r.error);
      return r;
    };
    const nativeFiles = files.map(([f]) => 'test/' + f);
    const shards = [1, 2, 3].map((index) => {
      const r = run(['--test', '--test-shard=' + index + '/3', '--test-reporter=junit', ...nativeFiles]);
      assert.equal(r.status, 0, r.stdout + r.stderr);
      assert.match(r.stdout, /\[okproof:77\./);
      const path = 'reports/shard-' + index + '.xml';
      writeFileSync(join(root, path), r.stdout);
      return { path, title: r.stdout };
    });
    const all = shards.map((s) => s.path);
    const omittedRedundant = shards.filter((s) => !s.title.includes('three tokens')).map((s) => s.path);
    const omittedSole = shards.filter((s) => !s.title.includes('drop empty tokens')).map((s) => s.path);
    assert.equal(omittedRedundant.length, 2);
    assert.equal(omittedSole.length, 2);
    const baseline = run(['--test', '--test-reporter=junit', ...nativeFiles]);
    assert.equal(baseline.status, 0, baseline.stdout + baseline.stderr);
    writeFileSync(join(root, 'reports/baseline.xml'), baseline.stdout);
    const args = (paths: string[]) => ['gate', '--require-issues', '77', '--strict-assertions', '--lint', '--tests', 'test/*.test.mjs', ...paths.flatMap((p) => ['--results', p])];
    const warningLines = (s: string) => s.split('\n').filter((l) => l.startsWith(incompleteWarning));
    const gate = (paths: string[], extra: string[], exit: number, expected: [string, string, number, number][], shouldWarn: boolean) => {
      const r = run([cli, ...args(paths), ...extra, '--json']);
      assert.equal(r.status, exit, r.stdout + r.stderr);
      const receipt = JSON.parse(r.stdout) as {
        schemaVersion: number; command: string; ok: boolean; warnings: string[];
        dirs: Array<{ ledgers?: Array<{ issue: string; criteria: Array<{ id: string; verdict: string; level: number; tests: number }> }> }>;
      };
      assert.equal(receipt.schemaVersion, 1);
      assert.equal(receipt.command, 'gate');
      assert.equal(receipt.ok, exit === 0);
      const ledger = receipt.dirs.flatMap((d) => d.ledgers ?? []).find((l) => l.issue === '77');
      assert.ok(ledger);
      const by = ledger.criteria.map((c) => [c.id, c.verdict, c.level, c.tests]);
      assert.deepEqual(by, expected);
      const warned = warningLines(r.stderr);
      assert.equal(warned.length, shouldWarn ? 1 : 0, r.stderr);
      assert.deepEqual(receipt.warnings.filter((w: string) => w.startsWith(incompleteWarning)), warned, 'JSON includes the exact same incomplete warning once');
      if (shouldWarn) assert.match(warned[0]!, /2 testcases is fewer than the baseline of 3/);
    };
    const full: [string, string, number, number][] = [['77.order', 'met', 2, 2], ['77.empty', 'met', 2, 1]];
    const stillMet: [string, string, number, number][] = [['77.order', 'met', 2, 1], ['77.empty', 'met', 2, 1]];
    gate(all, ['--baseline', '3'], 0, full, false);
    gate([...all].reverse(), ['--baseline', '3'], 0, full, false);
    gate(omittedRedundant, [], 0, stillMet, false);
    gate(omittedRedundant, ['--baseline', '3'], 0, stillMet, true);
    gate(omittedRedundant, ['--baseline', 'reports/baseline.xml'], 0, stillMet, true);
    gate(omittedSole, [], 1, [['77.order', 'met', 2, 2], ['77.empty', 'untested', 0, 0]], false);
    gate(omittedSole, ['--baseline', '3'], 1, [['77.order', 'met', 2, 2], ['77.empty', 'partial', 0, 0]], true);
    gate(omittedRedundant, ['--baseline', '3', '--dir', '.okproof', '--dir', '.other', '--allow-empty'], 0, stillMet, true);

    const text = run([cli, ...args(omittedRedundant), '--baseline', '3', '--dir', '.okproof', '--dir', '.other', '--allow-empty']);
    assert.equal(text.status, 0, text.stdout + text.stderr);
    assert.equal(warningLines(text.stdout + text.stderr).length, 1, 'text mode preserves warning without duplication');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
