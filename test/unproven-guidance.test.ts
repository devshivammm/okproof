import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { cleanEnv } from './helpers/clean-env.js';
import { gradeEvidence } from '../src/evidence.js';
import { whyVerdict } from '../src/explain.js';
import { buildLedger } from '../src/ledger.js';
import { parseProof } from '../src/proof.js';

const cli = fileURLToPath(new URL('../src/cli.js', import.meta.url));

test('strict unknown-count native evidence and recorded zero give distinct truthful guidance', (t) => {
  const cwd = mkdtempSync(join(tmpdir(), 'okproof-unproven-guidance-'));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  mkdirSync(join(cwd, '.okproof')); mkdirSync(join(cwd, 'test'));
  writeFileSync(join(cwd, '.okproof', '71.md'), '## #71 Palette sequence\n- [ ] {#first} Sorting the palette puts blue before red.\n');
  writeFileSync(join(cwd, 'test/palette.test.mjs'), `import { test } from 'node:test';
import assert from 'node:assert/strict';
test('sorting the palette puts blue before red [okproof:71.first]', () => {
  assert.deepEqual(['red', 'blue'].sort(), ['blue', 'red']);
});
`);
  const env = cleanEnv({ NODE_TEST_CONTEXT: undefined, OKPROOF_NO_COMMENT: '1' });
  const run = (args: string[]) => spawnSync(process.execPath, args, { cwd, env, encoding: 'utf8', timeout: 60000 });
  const report = run(['--test', '--test-reporter=junit', 'test/palette.test.mjs']);
  assert.equal(report.status, 0, report.stderr);
  assert.doesNotMatch(report.stdout, /assertions=/);
  writeFileSync(join(cwd, 'native.xml'), report.stdout);
  // A separate synthetic recorded-zero control; do not rewrite the real runner report.
  writeFileSync(join(cwd, 'zero.xml'), '<testsuite tests="1"><testcase name="sorting the palette puts blue before red [okproof:71.first]" assertions="0"/></testsuite>');
  const gate = (file: string, flags: string[]) => run([cli, 'gate', '--results', file, '--require-issues', '71', '--json', ...flags]);
  const explain = (file: string, flags: string[]) => run([cli, 'explain', '71.first', '--results', file, '--json', ...flags]);
  assert.equal(gate('native.xml', []).status, 0);
  assert.equal(gate('native.xml', ['--strict-assertions', '--lint', '--tests', 'test/']).status, 0);
  assert.equal(gate('zero.xml', []).status, 1);
  for (const [file, zero] of [['native.xml', false], ['zero.xml', true]] as const) {
    const g = gate(file, ['--strict-assertions']);
    const e = explain(file, ['--strict-assertions']);
    assert.equal(g.status, 1, g.stderr); assert.equal(e.status, 0, e.stderr);
    const gj = JSON.parse(g.stdout), ej = JSON.parse(e.stdout);
    assert.equal(gj.schemaVersion, 1); assert.equal(gj.ok, false); assert.equal(ej.schemaVersion, 1);
    assert.equal(gj.dirs[0].ledgers[0].criteria[0].verdict, 'unproven');
    assert.equal(ej.verdict, 'unproven'); assert.equal(ej.level, 1); assert.equal(ej.source, 'results');
    assert.equal(ej.tests[0].assertions, zero ? 0 : undefined);
    const text = run([cli, 'explain', '71.first', '--results', file, '--strict-assertions']);
    assert.equal(text.status, 0, text.stderr);
    if (zero) {
      assert.match(gj.problems[0], /UNPROVEN \(no assertions\).*add a real assertion to/);
      assert.match(ej.why, /recorded zero qualifying assertions/i);
      assert.match(ej.gaps[0], /add a real, non-trivial assertion/i);
      assert.match(text.stdout, /UNPROVEN \(no assertions\)/);
    } else {
      for (const guidance of [gj.problems[0], ej.why, ej.gaps[0], text.stdout]) {
        assert.match(guidance, /assertion counts are unknown/i);
        assert.match(guidance, /assertion-aware reporter/i);
        assert.doesNotMatch(guidance, /none asserted anything|UNPROVEN \(no assertions\)/i);
      }
    }
  }
  // New and old saved ledgers stay unproven: explanation of recorded evidence does not regrade them.
  assert.equal(run([cli, 'ingest', 'native.xml', '--strict-assertions']).status, 0);
  const saved = run([cli, 'explain', '71.first', '--json']);
  assert.equal(saved.status, 0, saved.stderr);
  const sj = JSON.parse(saved.stdout);
  assert.equal(sj.source, 'committed-ledger'); assert.equal(sj.verdict, 'unproven'); assert.equal(sj.level, 1);
  assert.match(sj.why, /assertion counts are unknown/i); assert.match(sj.gaps[0], /assertion-aware reporter/i);
  // Simulate only a legacy saved message, retaining the actual runner outcome and grade.
  const ledgerPath = join(cwd, '.okproof', 'ledger-71.json');
  const legacy = JSON.parse(readFileSync(ledgerPath, 'utf8'));
  legacy.entries[0].gaps[0] = 'add a real, non-trivial assertion to the tagged test';
  const original = JSON.stringify(legacy); writeFileSync(ledgerPath, original);
  const old = run([cli, 'explain', '71.first', '--json']);
  assert.equal(old.status, 0, old.stderr);
  const oj = JSON.parse(old.stdout);
  assert.equal(oj.level, 1); assert.equal(oj.verdict, 'unproven');
  assert.match(oj.gaps[0], /assertion-aware reporter/i);
  assert.equal(readFileSync(ledgerPath, 'utf8'), original, 'explain must not rewrite the saved ledger');
});

test('nonqualifying recorded lint evidence gives policy advice without claiming no assertions', () => {
  const proof = parseProof('## #71 Colors\n- [ ] {#first} Sort colors\n');
  const title = 'sort colors [okproof:71.first]';
  const tests = [{ title, status: 'passed', assertions: 1, assertionsFrom: 'lint' as const }];
  const entry = buildLedger(proof, tests, { strictAssertions: true, excludeLintUpgraded: true }).entries[0]!;
  assert.equal(entry.verdict, 'unproven'); assert.equal(entry.level, 1);
  assert.match(whyVerdict(entry, proof.criteria[0]!), /review.*evidence.*policy/i);
  assert.doesNotMatch(whyVerdict(entry, proof.criteria[0]!), /none asserted anything/i);
  const g = gradeEvidence({ id: entry.id, base: 'unproven', tests, weak: [title] });
  assert.equal(g.level, 1); assert.match(g.gaps[0]!, /review.*evidence.*policy/i);
});


test('mixed recorded weak sources remain separate, including repeated titles', () => {
  const proof = parseProof('## #71 Colors\n- [ ] {#first} Sort colors\n');
  const title = 'sort colors [okproof:71.first]';
  const entry = buildLedger(proof, [
    { title, status: 'passed', assertions: 0, file: 'test/zero.mjs' },
    { title, status: 'passed', file: 'test/unknown.mjs' },
    { title, status: 'passed', assertions: 1, assertionsFrom: 'lint', file: 'test/static.mjs' },
  ], { strictAssertions: true, excludeLintUpgraded: true }).entries[0]!;
  assert.equal(entry.verdict, 'unproven'); assert.equal(entry.level, 1);
  const why = whyVerdict(entry, proof.criteria[0]!);
  assert.match(why, /assertion counts are unknown/);
  assert.match(why, /recorded zero qualifying assertions/);
  assert.match(why, /review recorded assertion evidence and policy/);
  assert.doesNotMatch(why, /none asserted anything/);
});
