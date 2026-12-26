import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { test } from 'node:test';
import { cleanEnv } from './helpers/clean-env.js';

const cli = fileURLToPath(new URL('../src/cli.js', import.meta.url));
const digest = (historyId: string) => createHash('sha256').update(historyId).digest('hex');

test('native stable mappings survive title changes and abstain on missing or colliding identities [okproof:114.1]', (t) => {
  const cwd = mkdtempSync(join(tmpdir(), 'okproof-stable-mapping-'));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  mkdirSync(join(cwd, '.okproof'));
  writeFileSync(join(cwd, '.okproof', '41.md'), '## #41 Check labels\n- [ ] Checks the selected label\n');
  const map = (entry: unknown) => writeFileSync(join(cwd, '.okproof/mapping.json'), JSON.stringify({ '41.1': [entry] }));
  const identity = (historyId: string) => ({ runnerIdentity: { kind: 'allure-history', digest: digest(historyId) } });
  const allure = (name: string, historyId: string, status = 'passed') => ({ name, historyId, status });
  const evaluate = (results: unknown[], format = 'allure') => {
    writeFileSync(join(cwd, 'result.json'), JSON.stringify(results));
    const run = spawnSync(process.execPath, [cli, 'gate', '--results', 'result.json', '--format', format, '--json'], { cwd, env: cleanEnv(), encoding: 'utf8', timeout: 10_000 });
    assert.ifError(run.error);
    return { code: run.status, diagnostics: run.stderr };
  };
  const duplicateNames = [allure('the updated title', 'selected'), allure('the updated title', 'other', 'failed')];
  map(identity('selected'));
  assert.equal(evaluate(duplicateNames).code, 0, 'exact native identity selects the passing case');
  map(identity('absent'));
  const stale = evaluate(duplicateNames);
  assert.equal(stale.code, 1);
  assert.match(stale.diagnostics, /no test with that native identity/);
  map(identity('selected'));
  assert.equal(evaluate([allure('first title', 'selected'), allure('second title', 'selected')]).code, 1, 'duplicate identity cannot attach a claim');
  writeFileSync(join(cwd, 'first.json'), JSON.stringify([allure('shared title', 'selected')]));
  writeFileSync(join(cwd, 'second.json'), JSON.stringify([allure('shared title', 'other'), allure('changed title', 'selected')]));
  writeFileSync(join(cwd, 'unidentified.json'), JSON.stringify([{ name: 'shared title', uuid: 'neutral-uuid', status: 'passed' }]));
  const collision = spawnSync(process.execPath, [cli, 'gate', '--results', 'first.json', '--results', 'second.json',
    '--results', 'unidentified.json', '--format', 'allure', '--json'],
    { cwd, env: cleanEnv(), encoding: 'utf8', timeout: 10_000 });
  assert.equal(collision.status, 1);
  assert.match(collision.stderr, /several tests share that native identity/);
  map('the updated title');
  assert.equal(evaluate([allure('the updated title', 'selected')]).code, 0, 'legacy title mapping still works');
});
