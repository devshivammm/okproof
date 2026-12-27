import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { cleanEnv } from './helpers/clean-env.js';

const cli = fileURLToPath(new URL('../src/cli.js', import.meta.url));

function fixture(t: TestContext) {
  const cwd = mkdtempSync(join(tmpdir(), 'okproof-adoption-'));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const write = (file: string, text: string) => writeFileSync(join(cwd, file), text);
  const run = (...args: string[]) => spawnSync(process.execPath, [cli, ...args], {
    cwd, encoding: 'utf8', timeout: 15_000, env: cleanEnv({ PATH: cwd }),
  });
  return { cwd, write, run };
}

test('init detects a unique JavaScript or Python runner without executing config [okproof:98.1] [okproof:98.3]', (t) => {
  for (const [file, contents, command] of [
    ['package.json', '{"devDependencies":{"vitest":"*"},"scripts":{"test":"node -e \\"process.exit(44)\\""}}', 'npx vitest run'],
    ['pyproject.toml', '[tool.pytest.ini_options]\naddopts = "-q"\n', 'python -m pytest'],
    ['jest.config.cjs', 'throw new Error("configuration executed");', 'npx jest --ci'],
    ['playwright.config.ts', 'throw new Error("configuration executed");', 'npx playwright test'],
  ] as const) {
    const { cwd, write, run } = fixture(t);
    write(file, contents);
    const result = run('init', '--workflow');
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /Detected test runner/);
    assert.ok(readFileSync(join(cwd, '.github/workflows/okproof.yml'), 'utf8').includes(command));
  }
});

test('init stops before writing on conflicting signals and respects an explicit override [okproof:98.1] [okproof:98.2]', (t) => {
  const { cwd, write, run } = fixture(t);
  write('package.json', '{"devDependencies":{"vitest":"*","jest":"*"}}');
  const ambiguous = run('init', '--workflow', '--yes');
  assert.equal(ambiguous.status, 2);
  assert.match(ambiguous.stderr, /Ambiguous.*vitest.*jest.*--runner/i);
  assert.deepEqual(readdirSync(cwd), ['package.json']);
  const override = run('init', '--workflow', '--runner=pytest');
  assert.equal(override.status, 0, override.stderr);
  assert.match(readFileSync(join(cwd, '.github/workflows/okproof.yml'), 'utf8'), /python -m pytest/);
});

test('audit finds report-shaped input and leaves fixture files unchanged [okproof:99.1] [okproof:99.2] [okproof:99.3]', (t) => {
  const { cwd, write, run } = fixture(t);
  const manifest = '{"jest":{},"scripts":{"test":"node -e \\"require(\x27fs\x27).writeFileSync(\x27ran\x27,\x271\x27)\\""}}';
  const junit = '<?xml version="1.0"?><testsuite tests="1"><testcase name="neutral"/></testsuite>';
  const native = '{"numTotalTests":1,"testResults":[{"assertionResults":[{"title":"neutral","status":"passed"}]}]}';
  write('package.json', manifest);
  mkdirSync(join(cwd, 'test-results'));
  write('test-results/junit.xml', junit);
  write('test-results/jest-results.json', native);
  write('test-results/ctrf.json', '{"results":{"tests":[{"name":"neutral","status":"passed"}]}}');
  write('test-results/results.xml', '<settings><testcase name="not a report"/></settings>');
  write('test-results/empty.xml', '<testsuite');
  const result = run('audit', '--json');
  assert.equal(result.status, 0, result.stderr);
  const audit = JSON.parse(result.stdout);
  assert.equal(audit.command, 'audit');
  assert.deepEqual(audit.runnerDetection, { status: 'detected', candidates: [{ runner: 'jest', sources: ['package.json#jest'] }] });
  assert.deepEqual(audit.reportCandidates, [
    { path: 'test-results/ctrf.json', format: 'ctrf' },
    { path: 'test-results/jest-results.json', format: 'jest' },
    { path: 'test-results/junit.xml', format: 'junit' },
  ]);
  assert.match(audit.nextStep, /Review.*report/i);
  assert.ok(audit.unknowns.some((item: string) => /freshness.*proof/i.test(item)));
  assert.deepEqual(readdirSync(cwd).sort(), ['package.json', 'test-results']);
  assert.equal(readFileSync(join(cwd, 'package.json'), 'utf8'), manifest);
  assert.equal(readFileSync(join(cwd, 'test-results/junit.xml'), 'utf8'), junit);
  assert.equal(readFileSync(join(cwd, 'test-results/jest-results.json'), 'utf8'), native);
  assert.equal(existsSync(join(cwd, '.okproof')), false);
});

test('audit reports unknowns and suggests how to produce results without running anything [okproof:99.2] [okproof:99.3]', (t) => {
  const { cwd, write, run } = fixture(t);
  write('package.json', '{"scripts":{"test":"echo vitest"},"devDependencies":{"jest-junit":"*"}}');
  write('pyproject.toml', '# [tool.pytest.ini_options]\n[project]\nname = "neutral"\n');
  write('junit.xml', 'plain text');
  const result = run('audit');
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /No supported test runner detected/);
  assert.match(result.stdout, /No report candidates found/);
  assert.match(result.stdout, /Configure.*JUnit.*CTRF/i);
  assert.deepEqual(readdirSync(cwd).sort(), ['junit.xml', 'package.json', 'pyproject.toml']);
  const unknown = run('init');
  assert.equal(unknown.status, 0, unknown.stderr);
  assert.match(unknown.stdout, /No supported test runner detected.*--runner/);
});

test('init requests an explicit runner before scaffolding CI for an unknown project and keeps the empty-project default [okproof:98.2]', (t) => {
  const existing = fixture(t);
  existing.write('package.json', '{"devDependencies":{"cypress":"*"}}');
  const unknown = existing.run('init', '--workflow');
  assert.equal(unknown.status, 2);
  assert.match(unknown.stderr, /No supported test runner detected.*--runner/);
  assert.deepEqual(readdirSync(existing.cwd), ['package.json']);
  const override = existing.run('init', '--workflow', '--runner=junit');
  assert.equal(override.status, 0, override.stderr);

  const empty = fixture(t);
  const defaultSetup = empty.run('init', '--workflow');
  assert.equal(defaultSetup.status, 0, defaultSetup.stderr);
  assert.match(readFileSync(join(empty.cwd, '.github/workflows/okproof.yml'), 'utf8'), /npx playwright test/);
});

test('audit skips symbolic links and does not mistake an untrusted report for proof [okproof:99.1] [okproof:99.2]', (t) => {
  const { cwd, run } = fixture(t);
  const outside = fixture(t);
  outside.write('junit.xml', '<testsuite><testcase name="linked"/></testsuite>');
  outside.write('package.json', '{"jest":{}}');
  try {
    symlinkSync(join(outside.cwd, 'package.json'), join(cwd, 'package.json'), 'file');
    symlinkSync(join(outside.cwd, 'junit.xml'), join(cwd, 'junit.xml'), 'file');
    symlinkSync(outside.cwd, join(cwd, 'test-results'), 'junction');
  } catch (e) {
    if (process.platform === 'win32' && (e as NodeJS.ErrnoException).code === 'EPERM') return t.skip('symlinks require privileges');
    throw e;
  }
  const result = run('audit', '--json');
  assert.equal(result.status, 0, result.stderr);
  const audit = JSON.parse(result.stdout);
  assert.equal(audit.runnerDetection.status, 'unknown');
  assert.deepEqual(audit.reportCandidates, []);
});
