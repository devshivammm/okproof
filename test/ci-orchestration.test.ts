import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

const workflow = readFileSync('.github/workflows/ci.yml', 'utf8');
const matrix = workflow.slice(workflow.indexOf('  test:\n'), workflow.indexOf('\n  launchers:'));
const blocks = matrix.split(/^      - /m).slice(1);
function find(key: string): string {
  const result = blocks.find(b => b.split('\n').some(l => l.trim() === key));
  assert.ok(result, 'missing CI step: ' + key);
  return result;
}

const keys = {
  setup: 'name: Set up Python for native pytest regressions',
  native: 'name: Run native pytest regressions without skips',
  proof: 'run: node dist/src/cli.js check',
  docs: 'name: llms-full.txt is current',
  changelog: 'name: Changelog fragments are well-formed',
  fragment: 'name: This pull request adds a changelog fragment',
  pack: 'name: Pack smoke test',
  coverage: 'name: Coverage report (informational)',
} as const;
type Step = keyof typeof keys;
type Outcome = 'success' | 'failure' | 'skipped' | 'cancelled';
interface State { cancelled: boolean; install: Outcome; build: Outcome; python: Outcome; previousSuccess: boolean; os: string; node: number; pr: boolean; dependabot: boolean }

function condition(block: string): string {
  const statement = block.match(/^        if: (.+)$/m)?.[1];
  return statement?.replace(/^\$\{\{\s*/, '').replace(/\s*\}\}$/, '') ?? '';
}

// Small, explicit evaluator for the workflow's conjunctions; unknown clauses fail
// the contract test rather than silently falling back to a guessed result.
// This models Actions' implicit success() condition when no status function is
// present. It is not a substitute for hosted workflow execution.
function admitted(step: Step, s: State): boolean {
  const rule = condition(find(keys[step]));
  if (!rule.includes('!cancelled()') && !s.previousSuccess) return false;
  if (!rule) return s.previousSuccess;
  return rule.split(/\s*&&\s*/).every(term => {
    switch (term) {
      case '!cancelled()': return !s.cancelled;
      case "steps.install.outcome == 'success'": return s.install === 'success';
      case "steps.build.outcome == 'success'": return s.build === 'success';
      case "steps.native-python.outcome == 'success'": return s.python === 'success';
      case "matrix.os == 'ubuntu-latest'": return s.os === 'ubuntu-latest';
      case 'matrix.node == 22': return s.node === 22;
      case "github.event_name == 'pull_request'": return s.pr;
      case "github.event.pull_request.user.login != 'dependabot[bot]'": return !s.dependabot;
      default: assert.fail('unrecognized CI condition: ' + term);
    }
  });
}
const all = Object.keys(keys) as Step[];
const healthy: State = { cancelled: false, install: 'success', build: 'success', python: 'success', previousSuccess: true, os: 'ubuntu-latest', node: 22, pr: true, dependabot: false };
function expect(s: Partial<State>, wanted: Step[]): void {
  assert.deepEqual(all.filter(k => admitted(k, { ...healthy, ...s })), wanted);
}

test('CI compiles once before the unchanged full suite and retains fatal job checks', () => {
  const install = find('id: install'), build = find('id: build'), suite = find('id: suite');
  assert.ok(matrix.indexOf(install) < matrix.indexOf(build) && matrix.indexOf(build) < matrix.indexOf(suite));
  assert.match(install, /run: npm ci --ignore-scripts/);
  assert.match(build, /run: npm run build/);
  assert.match(suite, /run: node scripts\/test\.mjs/);
  assert.equal(JSON.parse(readFileSync('package.json','utf8')).scripts.test, 'npm run build && node scripts/test.mjs');
  for (const key of ['install','build','suite']) {
    const block = find('id: ' + key);
    assert.doesNotMatch(block, /^        (?:continue-on-error:|if:)/m);
  }
  for (const step of all.filter(s => s !== 'coverage')) {
    assert.doesNotMatch(find(keys[step]), /^        continue-on-error:/m, step);
    assert.match(condition(find(keys[step])), /^!cancelled\(\)/, step);
  }
  assert.match(find(keys.coverage), /continue-on-error: true/);
});

test('CI independent check prerequisites retain useful results even after the suite fails', () => {
  expect({}, all);
  expect({ previousSuccess: false }, ['setup','native','proof','docs','changelog','fragment','pack']);
  expect({ previousSuccess: false, build:'failure', python:'skipped' }, ['docs','changelog','fragment']);
  expect({ previousSuccess: false, install:'failure', build:'skipped', python:'skipped' }, []);
  expect({ previousSuccess: false, cancelled:true }, []);
  expect({ previousSuccess: false, python:'failure' }, ['setup','proof','docs','changelog','fragment','pack']);
  expect({ os:'windows-latest', python:'skipped' }, ['proof','changelog']);
  expect({ os:'macos-latest', python:'skipped' }, ['proof','changelog']);
  expect({ node:20, python:'skipped' }, ['proof','changelog']);
  expect({ node:24, python:'skipped' }, ['proof','changelog']);
  expect({ pr:false }, all.filter(s => s !== 'fragment'));
  expect({ dependabot:true }, all.filter(s => s !== 'fragment'));
});
