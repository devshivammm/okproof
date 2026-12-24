import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { cleanEnv } from './helpers/clean-env.js';

const recipe = 'docs/recipes/robot-xunit.md';
const cli = fileURLToPath(new URL('../src/cli.js', import.meta.url));
const fence = String.fromCharCode(96).repeat(3);

function snippet(doc: string, language: string, firstLine: string): string {
  const part = doc.split(fence).find(value => value.startsWith(language + '\n' + firstLine));
  assert.ok(part, 'Missing copyable recipe block: ' + firstLine);
  return part.slice(language.length + 1).trimEnd() + '\n';
}

test('Robot native xUnit recipe is linked and preserves CI runner and gate status', async () => {
  const doc = await readFile(recipe, 'utf8');
  assert.match(await readFile('docs/recipes/README.md', 'utf8'), /\]\(robot-xunit\.md\)/);
  assert.match(await readFile('docs/results-and-runners.md', 'utf8'), /\]\(recipes\/robot-xunit\.md\)/);
  assert.match(doc, /robotframework==7\.3\.2/);
  assert.match(doc, /robot --exclude trim --xunit junit\.xml/);
  assert.match(doc, /robot --skip trim --xunit junit\.xml/);
  assert.match(doc, /--require-issues 364 --strict-assertions/);
  assert.match(doc, /if: \$\{\{ !cancelled\(\) \}\}/);
  const yaml = snippet(doc, 'yaml', '- name: Run Robot tests (xUnit)');
  assert.match(yaml, /robot --xunit junit\.xml/);
  assert.doesNotMatch(yaml, /continue-on-error|\|\| true/);
});

test('native Robot xUnit observed-name mapping keeps missing, skipped, failed and unknown evidence distinct', async t => {
  const doc = await readFile(recipe, 'utf8');
  const cwd = await mkdtemp(join(tmpdir(), 'okproof-robot-recipe-'));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  await mkdir(join(cwd, '.okproof'));
  await mkdir(join(cwd, 'test'));
  await writeFile(join(cwd, '.okproof', '364.md'), snippet(doc, 'markdown', '## #364'));
  await writeFile(join(cwd, '.okproof', 'mapping.json'), snippet(doc, 'json', '{'));
  await writeFile(join(cwd, 'test', 'tokens.robot'), snippet(doc, 'robot', '*** Settings ***'));
  async function gate(name: string, strict: boolean, expected: number) {
    const xml = await readFile(new URL('../../test/fixtures/runners/robot-native-xunit/' + name + '.xml', import.meta.url), 'utf8');
    assert.doesNotMatch(xml, /\bassertions=/);
    await writeFile(join(cwd, 'junit.xml'), xml);
    const result = spawnSync(process.execPath, [cli, 'gate', '--results', 'junit.xml', '--require-issues', '364', ...(strict ? ['--strict-assertions'] : []), '--json'], { cwd, env: cleanEnv(), encoding: 'utf8', timeout: 30_000 });
    assert.ifError(result.error);
    assert.equal(result.status, expected, result.stdout + result.stderr);
    const json = JSON.parse(result.stdout) as { dirs: Array<{ ledgers: Array<{ criteria: Array<{ id: string; verdict: string; level: number }> }> }> };
    return Object.fromEntries(json.dirs[0]!.ledgers[0]!.criteria.map(({ id, verdict, level }) => [id, [verdict, level]]));
  }
  assert.deepEqual(await gate('pass', false, 0), { '364.upper': ['met', 2], '364.trim': ['met', 2] });
  assert.deepEqual(await gate('pass', true, 1), { '364.upper': ['unproven', 1], '364.trim': ['unproven', 1] });
  assert.deepEqual(await gate('missing', false, 1), { '364.upper': ['met', 2], '364.trim': ['untested', 0] });
  assert.deepEqual(await gate('skipped', false, 1), { '364.upper': ['met', 2], '364.trim': ['failed', 0] });
  assert.deepEqual(await gate('failure', false, 1), { '364.upper': ['met', 2], '364.trim': ['failed', 0] });
});
