import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { parseResults } from '../src/results-merge.js';
import { inspectResults } from '../src/results-meta.js';

const TRX = `<?xml version="1.0" encoding="UTF-8"?>
<TestRun id="1" xmlns="http://microsoft.com/schemas/VisualStudio/TeamTest/2010">
  <Results>
    <UnitTestResult testId="a1" testName="Signs in [okproof:7.1]" outcome="Passed" duration="00:00:01.5000000" />
    <UnitTestResult testId="a2" testName="Shows errors [okproof:7.2]" outcome="Failed" duration="00:00:00.2000000" />
    <UnitTestResult testId="a3" testName="Skipped one" outcome="NotExecuted" />
  </Results>
  <TestDefinitions>
    <UnitTest name="Signs in" id="a1"><TestMethod className="Auth.LoginTests" name="SignsIn" /></UnitTest>
  </TestDefinitions>
</TestRun>`;

test('TRX: outcomes, class as suite, duration', () => {
  const r = parseResults(TRX, 'results.trx');
  assert.deepEqual(r.map((t) => [t.title, t.status]), [['Signs in [okproof:7.1]', 'passed'], ['Shows errors [okproof:7.2]', 'failed'], ['Skipped one', 'skipped']]);
  assert.equal(r[0]!.suite, 'Auth.LoginTests');
  assert.equal(inspectResults(TRX, 'results.trx').testcases, 3);
  assert.equal(parseResults(TRX, 'noext.xml', 'trx').length, 3);
});

const TAP = `TAP version 13
1..4
ok 1 - signs in [okproof:7.1]
not ok 2 - shows errors [okproof:7.2]
  ---
  message: boom
  ...
ok 3 - later # SKIP not now
ok 4 - nested
    ok 1 - inner
`;

test('TAP: ok, not ok, skip, unclosed indentation is not evidence, plan counted', () => {
  const r = parseResults(TAP, 'out.tap');
  assert.deepEqual(r.map((t) => t.status), ['passed', 'failed', 'skipped', 'passed']);
  assert.equal(r[0]!.title, 'signs in [okproof:7.1]');
  const short = parseResults('TAP version 13\n1..3\nok 1 - a\n', 'x.tap');
  assert.equal(short.length, 1);
  const meta = inspectResults('TAP version 13\n1..3\nok 1 - a\n', 'x.tap');
  assert.equal(meta.declared, 3);
  assert.equal(meta.testcases, 1);
  assert.equal(inspectResults('TAP version 13\nok 1 - a\nBail out! db down\n', 'x.tap').truncated.length, 1);
});

test('TAP format reference states that parent group tags require suite scope', () => {
  const reference = readFileSync('docs/results-formats.md', 'utf8');
  assert.match(reference, /TAP reads leaf tests in indented subtest blocks.*Tags on parent groups count only with `--tag-scope suite`/);
});

test('TAP: a SKIP or TODO directive with no description, or without a space before it, is never a pass', () => {
  const r = parseResults('TAP version 13\n1..4\nok 1 # SKIP [okproof:7.1]\nok 2 #skip later [okproof:7.2]\nok 3 - x # TODO [okproof:7.3]\nok 4 - keeps [okproof:7.4#a1b2c3d4]\n', 'x.tap');
  assert.deepEqual(r.map((t) => t.status), ['skipped', 'skipped', 'skipped', 'passed']);
  assert.equal(r[3]!.title, 'keeps [okproof:7.4#a1b2c3d4]');
});

const CUKE = JSON.stringify([
  {
    uri: 'features/login.feature',
    name: 'Login',
    elements: [
      { type: 'background', name: 'bg', steps: [] },
      { type: 'scenario', name: 'Sign in', tags: [{ name: '@okproof:7.1' }], steps: [{ result: { status: 'passed' } }, { result: { status: 'passed' } }] },
      { type: 'scenario', name: 'Bad password', tags: [], steps: [{ result: { status: 'passed' } }, { result: { status: 'failed' } }] },
      { type: 'scenario', name: 'Pending', steps: [{ result: { status: 'undefined' } }] },
    ],
  },
]);

test('Cucumber JSON: scenarios, @okproof tags become title tags, background skipped', () => {
  const r = parseResults(CUKE, 'cucumber.json');
  assert.deepEqual(r.map((t) => [t.title, t.status]), [['Sign in [okproof:7.1]', 'passed'], ['Bad password', 'failed'], ['Pending', 'skipped']]);
  assert.equal(r[0]!.file, 'features/login.feature');
});

const JEST = JSON.stringify({
  numTotalTests: 3,
  testResults: [
    {
      name: '/repo/test/a.test.js',
      assertionResults: [
        { fullName: 'login signs in [okproof:7.1]', title: 'signs in [okproof:7.1]', ancestorTitles: ['login'], status: 'passed', duration: 12 },
        { fullName: 'login fails', title: 'fails', ancestorTitles: ['login'], status: 'failed' },
        { fullName: 'login todo', title: 'todo', ancestorTitles: ['login'], status: 'todo' },
      ],
    },
  ],
});

test('Jest JSON: statuses, suite and file; not mistaken for CTRF', () => {
  const r = parseResults(JEST, 'jest.json');
  assert.deepEqual(r.map((t) => t.status), ['passed', 'failed', 'skipped']);
  assert.equal(r[0]!.suite, 'login');
  assert.equal(inspectResults(JEST, 'jest.json').declared, 3);
  // A CTRF file still goes to the CTRF reader.
  assert.equal(parseResults(JSON.stringify({ results: { tests: [{ name: 'a', status: 'passed' }] } }), 'c.json').length, 1);
});

test('unknown --format is refused with the new list', () => {
  assert.throws(() => parseResults('x', 'f', 'nope'), /trx, tap, cucumber, jest, allure or playwright-json/);
});
