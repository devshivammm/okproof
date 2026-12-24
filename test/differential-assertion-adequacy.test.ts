import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { cleanEnv } from './helpers/clean-env.js';
import { gitAvailable } from '../src/worktree.js';

const cli = fileURLToPath(new URL('../src/cli.js', import.meta.url));
const skip = gitAvailable() ? false : 'git is not installed';
const env = cleanEnv({
  NODE_TEST_CONTEXT: undefined,
  GIT_AUTHOR_NAME: 'Neutral Fixture', GIT_AUTHOR_EMAIL: 'fixture@example.invalid',
  GIT_COMMITTER_NAME: 'Neutral Fixture', GIT_COMMITTER_EMAIL: 'fixture@example.invalid',
});
const proof = '## #74 Preserve quoted commas\n- [ ] {#quoted} The parser preserves quoted commas in the first field and the second field.\n';
const baseParser = `
// Limited teaching parser: erroneous splitting ignores quoting.
export function parseRow(line) {
  return [line.split(',').map(field => field.replace(/^"|"$/g, ''))];
}
`;
const fixedParser = `
// Same limited one-line teaching fixture, now preserving quoted commas.
export function parseRow(line) {
  let quoted = false, field = '';
  const fields = [];
  for (const char of line) {
    if (char === '"') quoted = !quoted;
    else if (char === ',' && !quoted) { fields.push(field); field = ''; }
    else field += char;
  }
  fields.push(field);
  return [fields];
}
`;
const testSource = (checks: string) => `
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseRow } from '../parser.mjs';
test('preserves quoted commas in first and second field [okproof:74.quoted]', () => {
  const rows = parseRow('"Paris, France",42');
  ${checks}
});
`;

for (const [kind, checks] of [
  ['row-count', 'assert.equal(rows.length, 1);'],
  ['exact-fields', "assert.equal(rows[0][0], 'Paris, France'); assert.equal(rows[0][1], '42');"],
] as const) {
  test(`native differential separates ${kind} assertions in a committed CSV counterexample`, { skip, timeout: 120_000 }, () => {
    const root = mkdtempSync(join(tmpdir(), 'okproof-paired-csv-'));
    const run = (cmd: string, args: string[]) => {
      const r = spawnSync(cmd, args, { cwd: root, env, encoding: 'utf8', timeout: 30_000 });
      assert.ifError(r.error);
      return r;
    };
    const git = (...args: string[]) => {
      const r = run('git', ['-c', 'commit.gpgsign=false', '-c', 'core.autocrlf=false', ...args]);
      assert.equal(r.status, 0, r.stdout + r.stderr);
      return r.stdout.trim();
    };
    const okproof = (...args: string[]) => run(process.execPath, [cli, ...args]);
    const native = (exit: number) => {
      const r = run(process.execPath, ['--test', '--test-reporter=junit', 'test/csv.test.mjs']);
      assert.equal(r.status, exit, r.stdout + r.stderr);
      assert.match(r.stdout, /\[okproof:74\.quoted\]/);
      assert.doesNotMatch(r.stdout, /<testcase[^>]*\bassertions=/, 'native report has no assertion counts');
      writeFileSync(join(root, 'junit.xml'), r.stdout);
    };
    const gate = (exit: number, verdict: string, level: number) => {
      const r = okproof('gate', '--results', 'junit.xml', '--require-issues', '74', '--strict-assertions', '--lint', '--tests', 'test/csv.test.mjs', '--json');
      assert.equal(r.status, exit, r.stdout + r.stderr);
      const receipt = JSON.parse(r.stdout);
      const criterion = receipt.dirs[0].ledgers[0].criteria[0];
      assert.equal(criterion.id, '74.quoted');
      assert.equal(criterion.verdict, verdict);
      assert.equal(criterion.level, level);
      assert.equal(receipt.ok, exit === 0);
      return receipt.problems.join('\n') as string;
    };
    try {
      mkdirSync(join(root, 'test'));
      mkdirSync(join(root, '.okproof'));
      writeFileSync(join(root, '.gitignore'), 'junit.xml\n');
      writeFileSync(join(root, 'parser.mjs'), baseParser);
      writeFileSync(join(root, 'test/csv.test.mjs'), testSource(checks));
      writeFileSync(join(root, '.okproof/74.md'), proof);
      git('init', '-q');
      git('add', '-A');
      git('commit', '-q', '-m', 'base with seeded quote defect');
      const base = git('rev-parse', 'HEAD');
      const weak = kind === 'row-count';
      native(weak ? 0 : 1);
      gate(weak ? 0 : 1, weak ? 'met' : 'failed', weak ? 2 : 0);

      writeFileSync(join(root, 'parser.mjs'), fixedParser);
      git('add', 'parser.mjs');
      git('commit', '-q', '-m', 'fix quoted fields');
      const head = git('rev-parse', 'HEAD');
      assert.equal(git('diff', '--name-only', base, head), 'parser.mjs', 'keep criterion and test revision identical');
      native(0);
      gate(0, 'met', 2);

      const node = process.execPath.replace(/\\/g, '/');
      const diff = okproof('diff', '--base', base, '--test', `"${node}" --test --test-reporter=junit test/csv.test.mjs > junit.xml`, '--results', 'junit.xml', '--timeout', '30');
      assert.equal(diff.status, weak ? 1 : 0, diff.stdout + diff.stderr);
      const record = JSON.parse(readFileSync(join(root, '.okproof/diff-74.json'), 'utf8'));
      assert.equal(record.base, base);
      assert.equal(record.head, head);
      assert.equal(record.criteria[0].status, weak ? 'not-differential' : 'proven-by-change');
      assert.equal(record.criteria[0].base.state, weak ? 'pass' : 'fail');
      assert.equal(record.criteria[0].head.state, 'pass');

      // The ordinary ledger may still say met E2; technique findings independently block the gate.
      const problems = gate(weak ? 1 : 0, 'met', weak ? 2 : 3);
      if (weak) {
        assert.match(problems, /NOT DIFFERENTIAL/);
        assert.match(problems, /Inspect what the assertion actually checks/);
        assert.match(problems, /representative counterexample/);
      } else {
        assert.equal(problems, '');
      }
    } finally { rmSync(root, { recursive: true, force: true }); }
  });
}
