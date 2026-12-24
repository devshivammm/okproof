import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtemp, rm, writeFile, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { scanSpecImport } from '../src/specs/index.js';
import { parseProof } from '../src/proof.js';
import { cleanEnv } from './helpers/clean-env.js';
const cli = fileURLToPath(new URL('../src/cli.js', import.meta.url));
const valid = [
  '## ADDED Requirements',
  '### Requirement: Palette',
  'The palette SHALL display the chosen color.',
  '#### Scenario: Blue option',
  '- **WHEN** Blue is selected',
  '- **THEN** blue is displayed',
].join('\n') + '\n';
const prose = valid + '#### Scenario: Red option\nRed is displayed after selecting red.\n';
const empty = valid + '#### Scenario: Red option\n';
test('OpenSpec names with no supported steps report a diagnostic without changing permissive criterion IDs [okproof:313.1] [okproof:313.3]', () => {
  for (const source of [prose, empty, valid + '#### Scenario: Red option\n~~~\n- **THEN** fenced example\n~~~\n']) {
    const result = scanSpecImport(source, 'openspec');
    assert.deepEqual(result.criteria.map(c => c.id), ['palette-blue-option', 'palette-red-option']);
    assert.equal(result.criteria[1]?.text, 'Red option');
    assert.equal(result.omissions.length, 1);
    assert.equal(result.omissions[0]?.line, 7);
    assert.equal(result.omissions[0]?.kind, 'unrecognized');
    assert.match(result.omissions[0]?.reason ?? '', /scenario.*supported steps/i);
  }
  const thenOnly = valid + '#### Scenario: Red option\n- **THEN** red is displayed\n';
  assert.deepEqual(scanSpecImport(thenOnly, 'openspec').omissions, []);
  const skipped = valid + '## REMOVED Requirements\n### Requirement: Legacy\n#### Scenario: Empty skipped\n';
  assert.deepEqual(scanSpecImport(skipped, 'openspec').omissions.map(o => o.kind), ['skipped']);
});

test('OpenSpec real CLI rejects name-only scenario in strict mode without writing or changing proof [okproof:313.2] [okproof:313.4]', async t => {
  const cwd = await mkdtemp(join(tmpdir(), 'okproof-openspec-steps-'));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  const spec = join(cwd, 'spec.md');
  const proof = join(cwd, '.okproof/7.md');
  const run = (...args: string[]) => spawnSync(process.execPath, [
    cli, 'sync', '--issue', '7', '--from', 'openspec', '--body-file', 'spec.md', '--title', 'Palette', ...args,
  ], { cwd, encoding: 'utf8', env: cleanEnv() });
  await writeFile(spec, prose);
  const blocked = run('--strict-import');
  assert.equal(blocked.status, 2, blocked.stdout + blocked.stderr);
  assert.match(blocked.stderr, /line 7: unrecognized: .*scenario.*supported steps/i);
  assert.doesNotMatch(blocked.stderr, /Red is displayed after selecting red/);
  await assert.rejects(readFile(proof), { code: 'ENOENT' });
  const permissive = run();
  assert.equal(permissive.status, 0, permissive.stderr);
  assert.match(permissive.stderr, /1 unrecognized/);
  const prior = await readFile(proof, 'utf8');
  assert.deepEqual(parseProof(prior).criteria.map(c => c.stableId), ['palette-blue-option', 'palette-red-option']);
  await writeFile(spec, valid + '#### Scenario: Red option\n- **THEN** red is displayed\n');
  assert.equal(run('--strict-import').status, 0);
  const corrected = await readFile(proof, 'utf8');
  assert.deepEqual(parseProof(corrected).criteria.map(c => c.stableId), ['palette-blue-option', 'palette-red-option']);
  await writeFile(spec, prose);
  assert.equal(run('--strict-import').status, 2);
  assert.equal(await readFile(proof, 'utf8'), corrected);
  assert.equal(run('--strict-import', '--check').status, 2);
  assert.equal(await readFile(proof, 'utf8'), corrected);
});
