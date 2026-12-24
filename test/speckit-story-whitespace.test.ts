import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { parseSpecKit } from '../src/specs/speckit.js';
import { parseProof } from '../src/proof.js';
import { cleanEnv } from './helpers/clean-env.js';
const cli = fileURLToPath(new URL('../src/cli.js', import.meta.url));
const scenario = '1. Given a palette, When Blue is selected, Then blue is displayed';
const fixture = (heading: string) => [
  heading, scenario,
  '## Functional Requirements',
  '- **FR-001**: Palette MUST display the selected color',
  '## Other Scenarios',
  '1. Given a palette, When reset is selected, Then defaults are displayed',
  '',
].join('\n');

test('Spec Kit story IDs are stable across heading whitespace and keep other ID kinds [okproof:293.1] [okproof:293.3]', () => {
  const standard = parseSpecKit(fixture('### User Story 1 - Palette'));
  assert.deepEqual(standard.map(c => c.id), ['us1-1', 'fr-001', 'as-1']);
  for (const heading of ['### User  Story 1 - Palette', '### User Story  1 - Palette', '### User\tStory\t1 - Palette', '### User    Story\t 1 - Palette']) {
    assert.deepEqual(parseSpecKit(fixture(heading)), standard, heading);
  }
});

test('actual Spec Kit CLI imports keep stable IDs and check formatting changes without warning [okproof:293.2] [okproof:293.4]', async t => {
  const cwd = await mkdtemp(join(tmpdir(), 'okproof-speckit-whitespace-'));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  await writeFile(join(cwd, 'spec.md'), fixture('### User Story 1 - Palette'));
  const run = (issue: string, ...extra: string[]) => spawnSync(process.execPath, [
    cli, 'sync', '--issue', issue, '--from', 'speckit', '--body-file', 'spec.md', '--strict-import', '--title', 'Palette', ...extra,
  ], { cwd, encoding: 'utf8', env: cleanEnv() });
  assert.equal(run('7').status, 0);
  const original = await readFile(join(cwd, '.okproof/7.md'), 'utf8');
  for (const [issue, heading] of [['8', '### User  Story 1 - Palette'], ['9', '### User\tStory\t1 - Palette']] as const) {
    await writeFile(join(cwd, 'spec.md'), fixture(heading));
    const fresh = run(issue);
    assert.equal(fresh.status, 0, fresh.stderr);
    assert.match(fresh.stderr, /3 imported, 0 skipped, 0 unrecognized/);
    assert.deepEqual(parseProof(await readFile(join(cwd, '.okproof', issue + '.md'), 'utf8')).criteria.map(c => c.stableId), ['us1-1', 'fr-001', 'as-1']);
    const checked = run('7', '--check');
    assert.equal(checked.status, 0, checked.stderr);
    assert.doesNotMatch(checked.stderr, /keeps id|spec now implies|re-tag/);
    assert.equal(await readFile(join(cwd, '.okproof/7.md'), 'utf8'), original);
  }
});
