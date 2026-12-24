import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { cleanEnv } from './helpers/clean-env.js';

const cli = fileURLToPath(new URL('../src/cli.js', import.meta.url));
const header = "import { test } from 'node:test';\nimport assert from 'node:assert/strict';\n";
const source = (titles: string[]) => header + titles.map(title => `test(${JSON.stringify(title)}, () => assert.equal('blue'.toUpperCase(), 'BLUE'));\n`).join('');

function fixture(t: { after: (fn: () => void) => void }) {
  const cwd = mkdtempSync(join(tmpdir(), 'okproof-suggest-identity-'));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  mkdirSync(join(cwd, '.okproof'));
  mkdirSync(join(cwd, 'test'));
  writeFileSync(join(cwd, '.okproof/82.md'), '## #82 Palette\n- [ ] {#format} Format blue token.\n');
  const run = (args: string[], expected = 0) => {
    const r = spawnSync(process.execPath, args, { cwd, env: cleanEnv({ NODE_TEST_CONTEXT: undefined }), encoding: 'utf8', timeout: 30_000 });
    assert.ifError(r.error);
    assert.equal(r.status, expected, r.stdout + r.stderr);
    return r.stdout;
  };
  const suggest = (...args: string[]) => (JSON.parse(run([cli, 'suggest', '--tests', 'test', '--json', ...args])).suggestions[0].candidates) as Array<{title: string; file?: string; line?: number; score: number}>;
  const native = (reporter: 'junit' | 'tap', file: string, paths: string[], filter?: string, expected = 0) => run(['--test', `--test-reporter=${reporter}`, `--test-reporter-destination=${file}`, ...(filter ? ['--test-name-pattern', filter] : []), ...paths], expected);
  return { cwd, suggest, native };
}

test('suggest coalesces exact native JUnit title and full file into source locator before applying cap', t => {
  const { cwd, suggest, native } = fixture(t);
  const titles = ['format blue token alpha', 'format blue token beta', 'format blue token gamma'];
  writeFileSync(join(cwd, 'test/palette.test.mjs'), source(titles));
  native('junit', 'junit.xml', ['test/palette.test.mjs']);
  const expected = suggest();
  assert.deepEqual(expected.map(c => c.title), titles);
  for (const max of [[], ['--max', '3'], ['--max', '10']]) {
    const combined = suggest('--results', 'junit.xml', ...max);
    assert.deepEqual(combined, expected);
    assert.deepEqual(combined.map(c => c.line), [3, 4, 5]);
  }
});

test('suggest preserves same title different files and native-only/source-only candidates', t => {
  const { cwd, suggest, native } = fixture(t);
  writeFileSync(join(cwd, 'test/a.test.mjs'), source(['format blue token same']));
  writeFileSync(join(cwd, 'test/b.test.mjs'), source(['format blue token same', 'format blue token source only']));
  mkdirSync(join(cwd, 'native-only'));
  writeFileSync(join(cwd, 'native-only/c.test.mjs'), source(['format blue token native only']));
  native('junit', 'junit.xml', ['test/a.test.mjs', 'test/b.test.mjs', 'native-only/c.test.mjs'], 'same|native only');
  const rows = suggest('--results', 'junit.xml', '--max', '10');
  assert.deepEqual(rows.map(c => c.title), ['format blue token native only', 'format blue token same', 'format blue token same', 'format blue token source only']);
  assert.deepEqual(rows.map(c => resolve(cwd, c.file ?? '')), ['native-only/c.test.mjs', 'test/a.test.mjs', 'test/b.test.mjs', 'test/b.test.mjs'].map(f => resolve(cwd, f)));
  assert.deepEqual(rows.map(c => c.line), [undefined, 3, 3, 4]);
});

test('suggest leaves ambiguous same-file title occurrences and no-file native titles separate', t => {
  const { cwd, suggest, native } = fixture(t);
  const title = 'format blue token repeated';
  writeFileSync(join(cwd, 'test/palette.test.mjs'), source([title, title]));
  native('junit', 'junit.xml', ['test/palette.test.mjs']);
  const rows = suggest('--results', 'junit.xml', '--max', '10');
  assert.equal(rows.length, 4);
  assert.deepEqual(rows.map(c => c.line), [undefined, undefined, 3, 4]);
  writeFileSync(join(cwd, 'test/palette.test.mjs'), source([title]));
  native('tap', 'native.tap', ['test/palette.test.mjs']);
  const noFile = suggest('--results', 'native.tap', '--max', '10');
  assert.deepEqual(noFile.map(c => [c.title, c.file, c.line]), [[title, undefined, undefined], [title, 'test/palette.test.mjs', 3]]);
});

test('suggest keeps independent report identities while coalescing their exact source locators', t => {
  const { cwd, suggest, native } = fixture(t);
  writeFileSync(join(cwd, 'test/a.test.mjs'), source(['format blue token same']));
  writeFileSync(join(cwd, 'test/b.test.mjs'), source(['format blue token same']));
  native('junit', 'a.xml', ['test/a.test.mjs']);
  native('junit', 'b.xml', ['test/b.test.mjs']);
  const rows = suggest('--results', 'a.xml', '--results', 'b.xml', '--max', '10');
  assert.deepEqual(rows.map(c => [c.file, c.line]), [['test/a.test.mjs', 3], ['test/b.test.mjs', 3]]);
});

test('suggest does not coalesce the native retry interpretation of repeated observations', t => {
  const { cwd, suggest, native } = fixture(t);
  const title = 'format blue token repeated';
  writeFileSync(join(cwd, 'test/palette.test.mjs'), header +
    'for (const value of ["red", "blue"]) {\n' +
    `test(${JSON.stringify(title)}, () => assert.equal(value, 'blue'));\n` +
    '}\n');
  native('junit', 'junit.xml', ['test/palette.test.mjs'], undefined, 1);
  const rows = suggest('--results', 'junit.xml', '--max', '10');
  // The ordinary JUnit reader combines failed-then-passed same identities
  // as flaky. Do not fold that result into the single static test locator.
  assert.deepEqual(rows.map(c => [c.title, c.line]), [[title, undefined], [title, 4]]);
});

test('suggest does not infer an identity from matching basenames and titles', t => {
  const { cwd, suggest, native } = fixture(t);
  const title = 'format blue token same';
  mkdirSync(join(cwd, 'native-only'));
  writeFileSync(join(cwd, 'test/palette.test.mjs'), source([title]));
  writeFileSync(join(cwd, 'native-only/palette.test.mjs'), source([title]));
  native('junit', 'junit.xml', ['native-only/palette.test.mjs']);
  const rows = suggest('--results', 'junit.xml', '--max', '10');
  assert.deepEqual(rows.map(c => resolve(cwd, c.file ?? '')), ['native-only/palette.test.mjs', 'test/palette.test.mjs'].map(f => resolve(cwd, f)));
  assert.deepEqual(rows.map(c => c.line), [undefined, 3]);
});
