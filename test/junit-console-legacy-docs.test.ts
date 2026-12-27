import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { cleanEnv } from './helpers/clean-env.js';

const cli = fileURLToPath(new URL('../src/cli.js', import.meta.url));

test('runner guide explains JUnit Console display-name identity without weakening strict evidence', async () => {
  const doc = await readFile('docs/results-and-runners.md', 'utf8');
  assert.match(doc, /JUnit Platform Console legacy XML/);
  assert.match(doc, /<testcase name=/);
  assert.match(doc, /formatBytes\(\)/);
  assert.match(doc, /parseBytes\(\)/);
  assert.match(doc, /mapping\.json/);
  assert.match(doc, /do not infer assertion counts from a criterion tag alone/i);
  assert.match(doc, /keep strict assertions enabled/i);
});

// Minimized native-report-shaped control based on a real JUnit Platform
// Console 1.11.4 trial. No report properties, host paths or logs are carried
// over. This tests the existing conservative policy, not a new identity
// matcher or a complete JUnit Platform integration.
test('legacy Console method-name mapping stays fail-closed in strict source-lint mode', async (t) => {
  const cwd = await mkdtemp(join(tmpdir(), 'okproof-legacy-junit-'));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  await mkdir(join(cwd, '.okproof'));
  await mkdir(join(cwd, 'src'));
  await writeFile(join(cwd, '.okproof', '81.md'), '## #81 Hex token conversion\n- [ ] {#format} Formatting neutral bytes produces lowercase hexadecimal tokens.\n- [ ] {#parse} Parsing hexadecimal tokens preserves the original byte values.\n');
  await writeFile(join(cwd, 'src', 'FormatTest.java'), [
    'package neutral;',
    'import java.util.HexFormat;',
    'import org.junit.jupiter.api.DisplayName;',
    'import org.junit.jupiter.api.Test;',
    'import static org.junit.jupiter.api.Assertions.assertEquals;',
    'public class FormatTest {',
    '  @Test @DisplayName("formats neutral bytes [okproof:81.format]")',
    '  void formatBytes() { assertEquals("01ff", HexFormat.of().formatHex(new byte[]{1, (byte) 255})); }',
    '}',
  ].join('\n'));
  await writeFile(join(cwd, 'src', 'ParseTest.java'), [
    'package neutral;',
    'import java.util.HexFormat;',
    'import org.junit.jupiter.api.DisplayName;',
    'import org.junit.jupiter.api.Test;',
    'import static org.junit.jupiter.api.Assertions.assertArrayEquals;',
    'public class ParseTest {',
    '  @Test @DisplayName("parses hexadecimal tokens [okproof:81.parse]")',
    '  void parseBytes() { assertArrayEquals(new byte[]{10, 27}, HexFormat.of().parseHex("0a1b")); }',
    '}',
  ].join('\n'));
  const format = '<testcase name="formatBytes()" classname="neutral.FormatTest" time="0.001"><system-out>display-name: formats neutral bytes [okproof:81.format]</system-out></testcase>';
  const parse = '<testcase name="parseBytes()" classname="neutral.ParseTest" time="0.001"><system-out>display-name: parses hexadecimal tokens [okproof:81.parse]</system-out></testcase>';
  const whole = (cases: string[], failures: number = 0) => '<testsuite name="JUnit Jupiter" tests="' + cases.length + '" failures="' + failures + '">' + cases.join('') + '</testsuite>';
  await writeFile(join(cwd, 'complete.xml'), whole([format, parse]));
  await writeFile(join(cwd, 'missing.xml'), whole([format]));
  await writeFile(join(cwd, 'failed.xml'), whole([format, parse.replace('</testcase>', '<failure message="controlled mismatch"/></testcase>')], 1));

  const run = (args: string[], status: number) => {
    const result = spawnSync(process.execPath, [cli, ...args], { cwd, env: cleanEnv(), encoding: 'utf8', timeout: 30_000 });
    assert.ifError(result.error);
    assert.equal(result.status, status, result.stdout + result.stderr);
    return result.stdout;
  };
  function gate(report: string, status: number, strict: string[] = []) {
    const json = JSON.parse(run(['gate', '--results', report, '--require-issues', '81', '--json', ...strict], status)) as {
      dirs: Array<{ ledgers: Array<{ criteria: Array<{ id: string; verdict: string; level: number }> }> }>;
    };
    return Object.fromEntries(json.dirs[0]!.ledgers[0]!.criteria.map(({ id, verdict, level }) => [id, [verdict, level]]));
  }

  // Tags appearing only inside system-out must not earn evidence.
  assert.deepEqual(gate('complete.xml', 1), { '81.format': ['untested', 0], '81.parse': ['untested', 0] });
  await writeFile(join(cwd, '.okproof', 'mapping.json'), JSON.stringify({ '81.format': ['formatBytes()'], '81.parse': ['parseBytes()'] }));
  assert.deepEqual(gate('complete.xml', 0), { '81.format': ['met', 2], '81.parse': ['met', 2] });
  assert.deepEqual(gate('missing.xml', 1), { '81.format': ['met', 2], '81.parse': ['untested', 0] });
  assert.deepEqual(gate('failed.xml', 1), { '81.format': ['met', 2], '81.parse': ['failed', 0] });

  const source = JSON.parse(run(['lint', '--tests', 'src/', '--json'], 0)) as { asserting: Array<{ ids: string[] }>; weak: unknown[] };
  assert.deepEqual(source.asserting.flatMap((item) => item.ids).sort(), ['81.format', '81.parse']);
  assert.deepEqual(source.weak, []);
  const strict = ['--strict-assertions', '--lint', '--tests', 'src/'];
  // The display name in lint and method name in the report are not the same
  // source/runtime identity. Mapping adds criterion tags, not assertion counts.
  assert.deepEqual(gate('complete.xml', 1, strict), { '81.format': ['unproven', 1], '81.parse': ['unproven', 1] });
  const explained = run(['explain', '81.parse', '--results', 'complete.xml', ...strict], 0);
  assert.match(explained, /assertions unknown/);
  assert.match(explained, /asserting source.*could not be associated with the reported test identity/);
  const diagnostic = JSON.parse(run(['explain', '81.parse', '--results', 'complete.xml', '--json', ...strict], 0));
  assert.equal(diagnostic.verdict, 'unproven');
  assert.equal(diagnostic.level, 1);
  assert.equal(diagnostic.tests[0].assertions, undefined);
  assert.ok(diagnostic.warnings.some((w: string) => w.includes('could not be associated with the reported test identity')));
  const noOptIn = run(['explain', '81.parse', '--results', 'complete.xml', '--strict-assertions'], 0);
  assert.doesNotMatch(noOptIn, /could not be associated with the reported test identity/);
  // The parse-only scan has no matching criterion in the format-only report.
  const unrelatedScope = run(['explain', '81.parse', '--results', 'missing.xml', '--strict-assertions', '--lint', 'src/ParseTest.java'], 0);
  assert.doesNotMatch(unrelatedScope, /could not be associated with the reported test identity/);
  const known = whole([format.replace('time="0.001"', 'time="0.001" assertions="0"'), parse.replace('time="0.001"', 'time="0.001" assertions="1"')]);
  await writeFile(join(cwd, 'known.xml'), known);
  const knownCounts = run(['explain', '81.parse', '--results', 'known.xml', ...strict], 0);
  assert.doesNotMatch(knownCounts, /could not be associated with the reported test identity/);
  await writeFile(join(cwd, 'aligned.xml'), whole([parse.replace('name="parseBytes()"', 'name="parses hexadecimal tokens [okproof:81.parse]"')]));
  const aligned = JSON.parse(run(['explain', '81.parse', '--results', 'aligned.xml', '--json', ...strict], 0));
  assert.equal(aligned.verdict, 'met');
  assert.doesNotMatch(JSON.stringify(aligned.warnings ?? []), /could not be associated with the reported test identity/);
});
