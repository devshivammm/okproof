import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { applyMapping, parseMapping } from '../src/mapping.js';
import { parseJUnit } from '../src/junit.js';

const root = process.cwd();
const fixtures = join(root, 'test', 'fixtures', 'runners', 'pytest-mapping');
const cli = join(root, 'dist', 'src', 'cli.js');
const load = (name: string) => parseJUnit(readFileSync(join(fixtures, name), 'utf8'));
const mapping = (file = 'test_tokens.py') => parseMapping(JSON.stringify({ '7.chunks': [{ title: 'test_chunk_sizes', file }] }));

test('mapping diagnoses native pytest missing file metadata, wrong path and absent title separately', () => {
  const noFile = load('xunit2.xml');
  const withFile = load('xunit1.xml');
  const omitted = load('omitted.xml');
  assert.ok(noFile.some((t) => t.title === 'test_chunk_sizes' && t.file === undefined));
  assert.ok(withFile.some((t) => t.title === 'test_chunk_sizes' && t.file === 'test_tokens.py'));
  const missing = applyMapping(noFile, mapping());
  const wrong = applyMapping(withFile, mapping('other.py'));
  const absent = applyMapping(omitted, mapping());
  assert.deepEqual(missing.outcomes, noFile);
  assert.deepEqual(wrong.outcomes, withFile);
  assert.deepEqual(absent.outcomes, omitted);
  assert.match(missing.lines[0]!, /title ran.*without usable file metadata/i);
  assert.match(missing.lines[0]!, /pytest.*junit_family=xunit1/i);
  assert.match(wrong.lines[0]!, /title ran.*nonmatching file/i);
  assert.doesNotMatch(wrong.lines[0]!, /without usable file metadata/);
  assert.match(absent.lines[0]!, /no test with that title ran/);
  const ok = applyMapping(withFile, mapping());
  assert.deepEqual(ok.lines, []);
  assert.match(ok.outcomes.find((t) => t.title.includes('test_chunk_sizes'))!.title, /\[okproof:7\.chunks\]/);
  const titleOnly = applyMapping(noFile, parseMapping('{"7.chunks":["test_chunk_sizes"]}'));
  assert.deepEqual(titleOnly.lines, []);
  assert.match(titleOnly.outcomes[0]!.title, /\[okproof:7\.chunks\]/);
});

test('mapping reports both rejected file conditions without copying unrelated paths, but a valid file wins', () => {
  const candidates = [
    { title: 'test_chunk_sizes', status: 'passed' as const },
    { title: 'test_chunk_sizes', status: 'passed' as const, file: '  ' },
    { title: 'test_chunk_sizes', status: 'passed' as const, file: '/elsewhere/other.py' },
  ];
  const miss = applyMapping(candidates, mapping());
  assert.deepEqual(miss.outcomes, candidates);
  assert.match(miss.lines[0]!, /without usable file metadata.*nonmatching file/i);
  assert.doesNotMatch(miss.lines[0]!, /\/elsewhere\/other\.py/);
  const good = { title: 'test_chunk_sizes', status: 'passed' as const, file: 'tests/test_tokens.py' };
  const result = applyMapping([...candidates, good], mapping());
  assert.deepEqual(result.lines, []);
  assert.deepEqual(result.outcomes.slice(0, 3), candidates);
  assert.equal(result.outcomes[3]!.title, 'test_chunk_sizes [okproof:7.chunks]');
});

test('gate verdict stays blocked for missing identity, wrong file and absent title', () => {
  const cwd = mkdtempSync(join(tmpdir(), 'okproof-map-file-'));
  try {
    const dir = join(cwd, '.okproof');
    mkdirSync(dir);
    writeFileSync(join(dir, '7.md'), '## #7 Chunks\n- [ ] {#chunks} A final shorter chunk stays in order\n');
    const gate = (report: string, file: string, reason: RegExp, met: boolean, strict = false) => {
      writeFileSync(join(dir, 'mapping.json'), JSON.stringify({ '7.chunks': [{ title: 'test_chunk_sizes', file }] }));
      const r = spawnSync(process.execPath, [cli, 'gate', '--results', join(fixtures, report), '--require-issues', '7', '--json', ...(strict ? ['--strict-assertions'] : [])], { cwd, encoding: 'utf8' });
      assert.equal(r.status, met && !strict ? 0 : 1, r.stderr || r.stdout);
      const json = JSON.parse(r.stdout);
      assert.equal(json.ok, met && !strict);
      const c = json.dirs[0].ledgers[0].criteria[0];
      assert.deepEqual([c.verdict, c.level, c.tests], met ? (strict ? ['unproven', 1, 1] : ['met', 2, 1]) : ['untested', 0, 0]);
      assert.match(r.stderr, reason);
    };
    gate('xunit1.xml', 'test_tokens.py', /^$/, true);
    gate('xunit2.xml', 'test_tokens.py', /without usable file metadata/i, false);
    gate('xunit1.xml', 'other.py', /nonmatching file/i, false);
    gate('omitted.xml', 'test_tokens.py', /no test with that title ran/i, false);
    gate('xunit1.xml', 'test_tokens.py', /^$/, true, true);
    gate('xunit2.xml', 'test_tokens.py', /without usable file metadata/i, false, true);
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
});
