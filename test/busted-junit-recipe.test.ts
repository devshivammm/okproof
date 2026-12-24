import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { cleanEnv } from './helpers/clean-env.js';

const recipe = 'docs/recipes/busted-junit.md';
const cli = fileURLToPath(new URL('../src/cli.js', import.meta.url));
const fence = String.fromCharCode(96).repeat(3);
function snippet(doc: string, language: string, firstLine: string): string {
  const part = doc.split(fence).find(value => value.startsWith(language + '\n' + firstLine));
  assert.ok(part, 'Missing copyable recipe block: ' + firstLine);
  return part.slice(language.length + 1).trimEnd() + '\n';
}

test('Busted native JUnit recipe is linked and retains runner and gate exit status', async () => {
  const doc = await readFile(recipe, 'utf8');
  assert.match(await readFile('docs/recipes/README.md', 'utf8'), /\]\(busted-junit\.md\)/);
  assert.match(await readFile('docs/results-and-runners.md', 'utf8'), /\]\(recipes\/busted-junit\.md\)/);
  assert.match(doc, /Busted 2\.2\.0/);
  assert.match(doc, /--require-issues 367 --strict-assertions/);
  assert.match(doc, /if: \$\{\{ !cancelled\(\) \}\}/);
  const yaml = snippet(doc, 'yaml', '- name: Run Busted tests (JUnit)');
  assert.match(yaml, /busted --output junit spec\/tokens_spec\.lua > junit\.xml/);
  assert.doesNotMatch(yaml, /continue-on-error|\|\| true/);
});

test('Busted native JUnit observed names preserve missing, pending, failed and unknown outcomes', async t => {
  const doc = await readFile(recipe, 'utf8');
  const cwd = await mkdtemp(join(tmpdir(), 'okproof-busted-recipe-'));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  await mkdir(join(cwd, '.okproof'));
  await mkdir(join(cwd, 'spec'));
  await writeFile(join(cwd, '.okproof', '367.md'), snippet(doc, 'markdown', '## #367'));
  await writeFile(join(cwd, '.okproof', 'mapping.json'), snippet(doc, 'json', '{'));
  await writeFile(join(cwd, 'tokens.lua'), snippet(doc, 'lua', '-- tokens.lua'));
  await writeFile(join(cwd, 'spec', 'tokens_spec.lua'), snippet(doc, 'lua', '-- spec/tokens_spec.lua'));
  async function gate(name: string, strict: boolean, expected: number) {
    const xml = await readFile(new URL('../../test/fixtures/runners/busted-native-junit/' + name + '.xml', import.meta.url), 'utf8');
    assert.doesNotMatch(xml, /\bassertions=/);
    await writeFile(join(cwd, 'junit.xml'), xml);
    const r = spawnSync(process.execPath, [cli, 'gate', '--results', 'junit.xml', '--require-issues', '367', ...(strict ? ['--strict-assertions'] : []), '--json'], { cwd, env: cleanEnv(), encoding: 'utf8', timeout: 30_000 });
    assert.ifError(r.error);
    assert.equal(r.status, expected, r.stdout + r.stderr);
    const j = JSON.parse(r.stdout) as { dirs: Array<{ ledgers: Array<{ criteria: Array<{ id: string; verdict: string; level: number }> }> }> };
    return Object.fromEntries(j.dirs[0]!.ledgers[0]!.criteria.map(({ id, verdict, level }) => [id, [verdict, level]]));
  }
  assert.deepEqual(await gate('pass', false, 0), { '367.split': ['met', 2], '367.trim': ['met', 2] });
  assert.deepEqual(await gate('pass', true, 1), { '367.split': ['unproven', 1], '367.trim': ['unproven', 1] });
  assert.deepEqual(await gate('missing', false, 1), { '367.split': ['met', 2], '367.trim': ['untested', 0] });
  assert.deepEqual(await gate('pending', false, 1), { '367.split': ['met', 2], '367.trim': ['failed', 0] });
  assert.deepEqual(await gate('failure', false, 1), { '367.split': ['met', 2], '367.trim': ['failed', 0] });
});
