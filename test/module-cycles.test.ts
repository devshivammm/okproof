import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { API } from 'typescript/sync';
import { cyclicEdges, readModuleGraph, staticSpecifiers, type Graph } from './helpers/static-module-graph.js';

const graph = (...entries: [string, string[]][]): Graph =>
  new Map(entries.map(([name, targets]) => [name, new Set(targets)]));

test('static graph recognizes imports, side effects and re-exports but not strings or dynamic imports', () => {
  const api = new API();
  try {
    assert.deepEqual(staticSpecifiers(api, 'neutral.js', `
      // import ignored from './comment.js';
      const example = "export * from './string.js'";
      import { value } from "./value.js";
      import './side-effect.js';
      export * from './barrel.js';
      export { named } from './named.js';
      export * as ns from './namespace.js';
      import { ext } from 'external-package';
      async function lazy() { return import('./lazy.js'); }
    `), ['./value.js', './side-effect.js', './barrel.js', './named.js', './namespace.js']);
  } finally {
    api.close();
  }
});

test('graph detects indirect cycles, self loops and new cyclic edges within old components', () => {
  assert.deepEqual(cyclicEdges(graph(['a', ['b']], ['b', ['c']], ['c', []])), []);
  assert.deepEqual(cyclicEdges(graph(['a', ['a']], ['b', ['missing']])), ['a -> a']);
  assert.deepEqual(cyclicEdges(graph(
    ['a', ['b', 'c']], ['b', ['c']], ['c', ['a', 'd']], ['d', ['e']], ['e', ['d']],
  )), ['a -> b', 'a -> c', 'b -> c', 'c -> a', 'd -> e', 'e -> d']);
});

test('compiler-erased type dependencies do not appear in the emitted runtime graph', t => {
  const dir = mkdtempSync(join(tmpdir(), 'okproof-module-graph-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  writeFileSync(join(dir, 'package.json'), '{"type":"module"}');
  writeFileSync(join(dir, 'a.ts'), "import type { B } from './b.js'; export interface A { b?: B }");
  writeFileSync(join(dir, 'b.ts'), "import type { A } from './a.js'; export interface B { a?: A }");
  const compile = spawnSync(process.execPath, [
    resolve('node_modules/typescript/bin/tsc'), '--ignoreConfig', '--strict', '--target', 'ES2022',
    '--module', 'NodeNext', '--outDir', 'dist', 'a.ts', 'b.ts',
  ], { cwd: dir, encoding: 'utf8', timeout: 30000 });
  assert.equal(compile.status, 0, compile.stdout + compile.stderr);
  const emitted = readModuleGraph(join(dir, 'dist'));
  assert.equal(emitted.size, 2);
  assert.deepEqual([...emitted.values()].map(deps => deps.size), [0, 0]);
  assert.deepEqual(cyclicEdges(emitted), []);
});

test('emitted static module graph creates no new cyclic edges and removes stale exceptions', () => {
  const known = new Set(readFileSync('test/fixtures/module-cycle-edges.txt', 'utf8').split(/\r?\n/).filter(Boolean));
  const found = cyclicEdges(readModuleGraph('dist/src'));
  assert.deepEqual({
    added: found.filter(edge => !known.has(edge)),
    obsolete: [...known].filter(edge => !found.includes(edge)),
  }, { added: [], obsolete: [] }, 'remove the new cyclic dependency; remove obsolete exceptions instead of keeping dormant debt');
});
