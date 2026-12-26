import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import { cleanEnv } from './helpers/clean-env.js';

const cli = fileURLToPath(new URL('../src/cli.js', import.meta.url));

test('explicit required option values are validated before command dispatch', t => {
  const cwd = mkdtempSync(join(tmpdir(), 'okproof-required-values-'));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  mkdirSync(join(cwd, '.okproof'));
  writeFileSync(join(cwd, '.okproof/18.md'), '## #18 Palette\n- [ ] {#blue} Display blue.\n');
  const run = (argv: string[]) => spawnSync(process.execPath, [cli, ...argv], {
    cwd, env: cleanEnv({ NODE_TEST_CONTEXT: undefined }), encoding: 'utf8', timeout: 30_000,
  });
  for (const flag of ['--min-level', '--tag-scope', '--expect-commit', '--expect-url', '--baseline', '--tests', '--format']) {
    for (const args of [[flag], [flag + '='], [flag, '  '], [flag, '--json']]) {
      const r = run(['check', '--json', ...args]);
      assert.ifError(r.error);
      assert.equal(r.status, 2, flag);
      assert.equal(r.stderr, '', flag);
      const packet = JSON.parse(r.stdout);
      assert.equal(packet.error.code, 'usage_error', flag);
      assert.ok(packet.error.message.includes(flag), flag);
    }
  }
  for (const command of ['ingest', 'gate']) {
    for (const args of [['--require-issues'], ['--require-issues='], ['--require-issues', '  '], ['--require-issues', '--allow-empty'], ['--require-issues=, ,']]) {
      const r = run([command, ...args]);
      assert.ifError(r.error);
      assert.equal(r.status, 2, command);
      assert.equal(r.stdout, '', command);
      assert.match(r.stderr, /--require-issues/);
    }
  }
  for (const flag of ['--dir', '--results']) {
    for (const args of [[flag], [flag + '='], [flag + '=  '], [flag, '  '], [flag, '--allow-empty']]) {
      const r = run(['gate', ...args]);
      assert.ifError(r.error);
      assert.equal(r.status, 2, flag);
      assert.equal(r.stdout, '', flag);
      assert.ok(r.stderr.includes(flag), flag);
    }
  }
  const emptyList = run(['check', '--expect-commit=, ,', '--json']);
  assert.equal(emptyList.status, 2);
  assert.equal(emptyList.stderr, '');
  assert.match(JSON.parse(emptyList.stdout).error.message, /--expect-commit/);
  assert.deepEqual(readdirSync(join(cwd, '.okproof')), ['18.md']);
  for (const args of [[], ['--min-level=E2', '--tag-scope', 'suite'], ['--expect-commit', 'off'], ['--expect-commit=' + 'a'.repeat(40)], ['--baseline', '1'], ['--format=junit'], ['--lint']]) {
    const r = run(['check', '--json', ...args]);
    assert.ifError(r.error);
    assert.equal(r.status, 0, r.stderr);
    assert.doesNotThrow(() => JSON.parse(r.stdout));
  }
});


test('verify and check reject explicit missing required values before running', t => {
  const cwd = mkdtempSync(join(tmpdir(), 'okproof-required-verify-'));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  mkdirSync(join(cwd, '.okproof'));
  writeFileSync(join(cwd, '.okproof/18.md'), '## #18 Palette\n- [ ] {#blue} Display blue.\n');
  const run = (argv: string[]) => spawnSync(process.execPath, [cli, ...argv], { cwd, env: cleanEnv({ NODE_TEST_CONTEXT: undefined }), encoding: 'utf8', timeout: 30_000 });
  for (const flag of ['--dir', '--issue', '--storage-state', '--storage-state-b', '--login', '--model', '--effort', '--concurrency']) {
    for (const opts of [[flag], [flag + '='], [flag, '  '], [flag, '--dry-run']]) {
      const r = run(['verify', '--dry-run', ...opts]);
      assert.ifError(r.error);
      assert.equal(r.status, 2, `${flag} ${JSON.stringify(opts)}: ${r.stderr}`);
      assert.equal(r.stdout, '', flag);
      assert.ok(r.stderr.includes(flag), flag);
    }
  }
  for (const opts of [['--dir', ''], ['--dir', '  '], ['--dir', '\n'], ['--dir=  ']]) {
    const r = run(['check', '--json', ...opts]);
    assert.equal(r.status, 2, JSON.stringify(opts));
    assert.equal(r.stderr, '');
    const packet = JSON.parse(r.stdout);
    assert.equal(packet.error.code, 'usage_error');
    assert.match(packet.error.message, /--dir/);
  }
  for (const opts of [['--issue='], ['--issue', '  '], ['--issue', '#']]) {
    const r = run(['manual', 'check', ...opts]);
    assert.equal(r.status, 2, JSON.stringify(opts));
    assert.match(r.stderr, /--issue/);
  }
  assert.equal(run(['check', '--json']).status, 0);
  assert.equal(run(['verify', '--dry-run', '--dir', '.okproof']).status, 0);
});
