import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { cleanEnv } from './helpers/clean-env.js';

const recipe = 'docs/recipes/node-junit.md';
const cli = fileURLToPath(new URL('../src/cli.js', import.meta.url));
const fence = String.fromCharCode(96).repeat(3);

function snippet(doc: string, language: string, firstLine: string): string {
  const candidate = doc.split(fence).find((part) => part.startsWith(language + '\n' + firstLine));
  assert.ok(candidate, 'Missing copyable recipe block: ' + firstLine);
  return candidate.slice(language.length + 1).trimEnd() + '\n';
}

test('native Node JUnit recipe is linked and preserves test-step failure in CI', async () => {
  const doc = await readFile(recipe, 'utf8');
  assert.match(await readFile('docs/recipes/README.md', 'utf8'), /\]\(node-junit\.md\)/);
  assert.match(await readFile('docs/results-and-runners.md', 'utf8'), /\]\(recipes\/node-junit\.md\)/);
  const directReport = /node --test --test-reporter=junit --test-reporter-destination=junit\.xml/;
  assert.match(doc, directReport);
  assert.match(await readFile('README.md', 'utf8'), directReport);
  assert.match(await readFile('docs/results-and-runners.md', 'utf8'), directReport);
  assert.match(doc, /npx okproof gate --results junit\.xml --require-issues 71 --strict-assertions --lint/);
  assert.match(doc, /npx okproof ingest junit\.xml --strict-assertions --lint/);
  assert.match(doc, /npx okproof report --out proof\.html \.okproof\/ledger-71\.json/);
  assert.match(doc, /npx okproof init --issue 71 --title "Parser token behavior" --workflow --runner junit/);
  assert.match(doc, /if: \$\{\{ !cancelled\(\) \}\}/);
  const yaml = snippet(doc, 'yaml', '- name: Run tests (JUnit)');
  assert.match(yaml, directReport);
  assert.doesNotMatch(yaml, /continue-on-error|\|\| true/);
});

test('copyable native Node recipe blocks produce complete, missing, and failed proof decisions', async (t) => {
  const doc = await readFile(recipe, 'utf8');
  const cwd = await mkdtemp(join(tmpdir(), 'okproof-node-recipe-'));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  await mkdir(join(cwd, '.okproof'));
  await mkdir(join(cwd, 'test'));
  await writeFile(join(cwd, '.okproof', '71.md'), snippet(doc, 'markdown', '## #71'));
  await writeFile(join(cwd, 'test', 'literal.test.mjs'), snippet(doc, 'js', '// test/literal.test.mjs'));
  const booleanPath = join(cwd, 'test', 'boolean.test.mjs');
  const booleanSource = snippet(doc, 'js', '// test/boolean.test.mjs');
  await writeFile(booleanPath, booleanSource);

  const run = (args: string[]) => {
    const result = spawnSync(process.execPath, args, { cwd, env: cleanEnv({ NODE_TEST_CONTEXT: undefined }), encoding: 'utf8', timeout: 30_000 });
    assert.ifError(result.error);
    return result;
  };
  const init = run([cli, 'init', '--issue', '71', '--title', 'Parser token behavior', '--workflow', '--runner', 'junit']);
  assert.equal(init.status, 0, init.stdout + init.stderr);
  assert.equal(await readFile(join(cwd, '.okproof', '71.md'), 'utf8'), snippet(doc, 'markdown', '## #71'));
  await assert.rejects(readFile(join(cwd, '.okproof', '1.md'), 'utf8'), { code: 'ENOENT' });
  const workflow = await readFile(join(cwd, '.github', 'workflows', 'okproof.yml'), 'utf8');
  assert.match(workflow, /run: npm test/);
  assert.match(workflow, /if: \$\{\{ !cancelled\(\) \}\}/);

  const report = async (expectedRunner: number, command: string) => {
    const [node, ...args] = command.split(' ');
    assert.equal(node, 'node');
    const result = run(args);
    assert.equal(result.status, expectedRunner, result.stdout + result.stderr);
    const xml = await readFile(join(cwd, 'junit.xml'), 'utf8');
    assert.match(xml, /<testsuites/);
    return xml;
  };
  const wholeSuite = snippet(doc, 'bash', 'node --test ').split('\n')[0]!;
  const missingTest = doc.split('\n').find((line) => line.startsWith('node --test ') && line.includes('test/literal.test.mjs'));
  assert.ok(missingTest);
  function gate(expected: number) {
    const result = run([cli, 'gate', '--results', 'junit.xml', '--require-issues', '71', '--strict-assertions', '--lint', '--json']);
    assert.equal(result.status, expected, result.stdout + result.stderr);
    const json = JSON.parse(result.stdout) as { dirs: Array<{ ledgers: Array<{ criteria: Array<{ id: string; verdict: string; level: number }> }> }> };
    return Object.fromEntries(json.dirs[0]!.ledgers[0]!.criteria.map(({ id, verdict, level }) => [id, [verdict, level]]));
  }

  const complete = await report(0, wholeSuite);
  assert.match(complete, /\[okproof:71\.literal\]/);
  assert.match(complete, /\[okproof:71\.boolean\]/);
  assert.deepEqual(gate(0), { '71.literal': ['met', 2], '71.boolean': ['met', 2] });

  const ingest = run([cli, 'ingest', 'junit.xml', '--strict-assertions', '--lint']);
  assert.equal(ingest.status, 0, ingest.stdout + ingest.stderr);
  const html = run([cli, 'report', '--out', 'proof.html', '.okproof/ledger-71.json']);
  assert.equal(html.status, 0, html.stdout + html.stderr);
  assert.match(await readFile(join(cwd, 'proof.html'), 'utf8'), /71\.literal/);

  const missing = await report(0, missingTest);
  assert.doesNotMatch(missing, /\[okproof:71\.boolean\]/);
  assert.deepEqual(gate(1), { '71.literal': ['met', 2], '71.boolean': ['untested', 0] });

  const wrong = booleanSource.replace("assert.deepEqual(parsed.positionals, ['circle']);", "assert.deepEqual(parsed.positionals, ['triangle']);");
  assert.notEqual(wrong, booleanSource, 'negative control must change the assertion');
  await writeFile(booleanPath, wrong);
  const failed = await report(1, wholeSuite);
  assert.match(failed, /<failure/);
  assert.deepEqual(gate(1), { '71.literal': ['met', 2], '71.boolean': ['failed', 0] });
});
