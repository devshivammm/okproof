import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { cleanEnv } from './helpers/clean-env.js';

const recipe = 'docs/recipes/mocha-xunit.md';
const cli = fileURLToPath(new URL('../src/cli.js', import.meta.url));
const fence = String.fromCharCode(96).repeat(3);

function snippet(doc: string, language: string, firstLine: string): string {
  const candidate = doc.split(fence).find(part => part.startsWith(language + '\n' + firstLine));
  assert.ok(candidate, 'Missing copyable recipe block: ' + firstLine);
  return candidate.slice(language.length + 1).trimEnd() + '\n';
}

test('Mocha native xUnit recipe is linked and retains the runner exit status in CI', async () => {
  const doc = await readFile(recipe, 'utf8');
  assert.match(await readFile('docs/recipes/README.md', 'utf8'), /\]\(mocha-xunit\.md\)/);
  assert.match(await readFile('docs/results-and-runners.md', 'utf8'), /\]\(recipes\/mocha-xunit\.md\)/);
  assert.match(doc, /--reporter xunit > junit\.xml/);
  assert.match(doc, /--strict-assertions --strict-relevance --lint test\/tokens\.test\.cjs/);
  assert.match(doc, /if: \$\{\{ !cancelled\(\) \}\}/);
  const yaml = snippet(doc, 'yaml', '- name: Run tests (JUnit)');
  assert.match(yaml, /--reporter xunit --reporter-option output=junit\.xml/);
  assert.doesNotMatch(yaml, /continue-on-error|\|\| true/);
});

test('native Mocha reports use the recipe’s scoped lint; complete, missing and failure stay distinct', async (t) => {
  const doc = await readFile(recipe, 'utf8');
  const cwd = await mkdtemp(join(tmpdir(), 'okproof-mocha-recipe-'));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  await mkdir(join(cwd, '.okproof'));
  await mkdir(join(cwd, 'test'));
  await writeFile(join(cwd, '.okproof', '294.md'), snippet(doc, 'markdown', '## #294'));
  await writeFile(join(cwd, 'tokens.cjs'), snippet(doc, 'js', '// tokens.cjs'));
  await writeFile(join(cwd, 'test', 'tokens.test.cjs'), snippet(doc, 'js', '// test/tokens.test.cjs'));
  const run = (args: string[]) => spawnSync(process.execPath, [cli, ...args], { cwd, env: cleanEnv(), encoding: 'utf8', timeout: 30_000 });
  const fixture = (name: string) => readFile(new URL('../../test/fixtures/runners/mocha-native-xunit/' + name + '.xml', import.meta.url), 'utf8');
  async function gate(name: string, lint: boolean, expected: number) {
    const xml = await fixture(name);
    assert.doesNotMatch(xml, /\bassertions=/);
    await writeFile(join(cwd, 'junit.xml'), xml);
    const result = run(['gate', '--results', 'junit.xml', '--require-issues', '294', '--strict-assertions', '--strict-relevance', ...(lint ? ['--lint', 'test/tokens.test.cjs'] : []), '--json']);
    assert.ifError(result.error);
    assert.equal(result.status, expected, result.stdout + result.stderr);
    const json = JSON.parse(result.stdout) as { dirs: Array<{ ledgers: Array<{ criteria: Array<{ id: string; verdict: string; level: number }> }> }> };
    return Object.fromEntries(json.dirs[0]!.ledgers[0]!.criteria.map(({ id, verdict, level }) => [id, [verdict, level]]));
  }
  assert.deepEqual(await gate('pass', false, 1), { '294.split': ['unproven', 1], '294.trim': ['unproven', 1] });
  assert.deepEqual(await gate('pass', true, 0), { '294.split': ['met', 2], '294.trim': ['met', 2] });
  assert.deepEqual(await gate('missing', true, 1), { '294.split': ['met', 2], '294.trim': ['untested', 0] });
  assert.deepEqual(await gate('failure', true, 1), { '294.split': ['met', 2], '294.trim': ['failed', 0] });
});
