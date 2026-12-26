import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test, type TestContext } from 'node:test';
import { cleanEnv } from './helpers/clean-env.js';

const script = fileURLToPath(new URL('../../scripts/test.mjs', import.meta.url));
const pkg = fileURLToPath(new URL('../../package.json', import.meta.url));
// Explicit portable, deterministic core files deliberately exclude large streaming, timing and browser suites.
const names = ['ledger', 'taghash', 'formats', 'ctrf', 'junit-status', 'retry-history', 'results-budget', 'ledger-boundary', 'cli-required-values'];

function fixture(t: TestContext) {
  const cwd = mkdtempSync(join(tmpdir(), 'okproof-fast-run-'));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const dir = join(cwd, 'dist', 'test');
  mkdirSync(dir, { recursive: true });
  const pass = (name: string) => `require('node:test')('${name}', () => {});\n`;
  for (const name of names) writeFileSync(join(dir, name + '.test.js'), pass(name));
  const run = (...args: string[]) => spawnSync(process.execPath, [script, ...args], {
    cwd, env: cleanEnv({ NODE_TEST_CONTEXT: undefined, OKPROOF_NO_RETRY: undefined }), encoding: 'utf8', timeout: 30000,
  });
  return { cwd, dir, run };
}

test('fast script runs its exact stable subset, not unrelated files, and advertises non-release scope', t => {
  const p = fixture(t);
  writeFileSync(join(p.dir, 'outside.test.js'), 'require("node:test")("outside sentinel", () => { throw Error("outside sentinel") });\n');
  const fast = p.run('--fast');
  assert.equal(fast.status, 0, fast.stdout + fast.stderr);
  assert.match(fast.stdout + fast.stderr, /non-release/i);
  assert.match(fast.stdout, /\btests 9\b/);
  assert.doesNotMatch(fast.stdout, /outside sentinel/);
  const scripts = JSON.parse(readFileSync(pkg, 'utf8')).scripts;
  assert.equal(scripts['test:fast'], 'npm run build && node scripts/test.mjs --fast');
  assert.equal(scripts.test, 'npm run build && node scripts/test.mjs');
  assert.equal(scripts['test:coverage'], 'npm run build && node scripts/test.mjs --coverage');
  assert.equal(scripts.prepublishOnly, 'npm test');
});

test('fast script refuses a missing or empty selected compiled file instead of silently reducing coverage', t => {
  const p = fixture(t);
  rmSync(join(p.dir, 'ledger.test.js'));
  let result = p.run('--fast');
  assert.notEqual(result.status, 0);
  assert.match(result.stdout + result.stderr, /ledger\.test\.js/);
  writeFileSync(join(p.dir, 'ledger.test.js'), '');
  result = p.run('--fast');
  assert.notEqual(result.status, 0);
  assert.match(result.stdout + result.stderr, /ledger\.test\.js/);
});

test('fast script reports first failure without retry even though a second run would pass', t => {
  const p = fixture(t);
  writeFileSync(join(p.dir, 'ledger.test.js'), [
    'const fs = require("node:fs");',
    'require("node:test")("one failure", () => {',
    '  if (!fs.existsSync("attempt")) { fs.writeFileSync("attempt", "1"); throw Error("first failure"); }',
    '  fs.writeFileSync("attempt", "2");',
    '});',
  ].join('\n'));
  const result = p.run('--fast');
  assert.notEqual(result.status, 0, result.stdout + result.stderr);
  assert.match(result.stdout + result.stderr, /first failure/);
  assert.equal(readFileSync(join(p.cwd, 'attempt'), 'utf8'), '1');
  assert.doesNotMatch(result.stdout + result.stderr, /Retrying|FLAKY:/);
});
