import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

const workflow = readFileSync('.github/workflows/ci.yml', 'utf8');
const designated = "matrix.os == 'ubuntu-latest' && matrix.node == 22";

function step(name: string): string {
  const start = workflow.indexOf('      - name: ' + name + '\n');
  assert.ok(start >= 0, 'missing CI step ' + name);
  const end = workflow.indexOf('\n      - ', start + 1);
  return workflow.slice(start, end >= 0 ? end : undefined);
}

test('native pytest CI is isolated to the existing Ubuntu Node 22 job after its normal suite', () => {
  const setup = step('Set up Python for native pytest regressions');
  const native = step('Run native pytest regressions without skips');
  const build = step('Build compiled package');
  const suite = step('Run full test suite');
  assert.ok(workflow.indexOf(build) < workflow.indexOf(suite));
  assert.ok(workflow.indexOf(suite) < workflow.indexOf(setup));
  assert.ok(workflow.indexOf(setup) < workflow.indexOf(native));
  assert.match(build, /id: build[\s\S]*run: npm run build/);
  assert.match(suite, /id: suite[\s\S]*run: node scripts\/test\.mjs/);
  for (const block of [setup, native]) {
    assert.ok(block.includes(designated));
    assert.ok(block.includes("!cancelled() && steps.build.outcome == 'success'"));
  }
  assert.ok(native.includes("steps.native-python.outcome == 'success'"));
  assert.match(setup, /uses: actions\/setup-python@[a-f0-9]{40}/);
  assert.match(setup, /update-environment: false/);
  assert.match(setup, /python-version: '3\.12'/);
  assert.match(native, /NATIVE_PYTHON: \$\{\{ steps\.native-python\.outputs\.python-path \}\}/);
  assert.match(native, /"\$NATIVE_PYTHON" -m venv "\$work\/venv"/);
  assert.match(native, /PATH="\$work\/venv\/bin:\$PATH" PYTEST_DISABLE_PLUGIN_AUTOLOAD=1 PYTHONDONTWRITEBYTECODE=1 node --test/);
  assert.doesNotMatch(setup + native, /GITHUB_PATH|continue-on-error|sudo |--upgrade/);
});

test('native pytest CI pins every wheel and rejects a missing or skipped regression', () => {
  const native = step('Run native pytest regressions without skips');
  assert.match(native, /-m pip --isolated install --require-hashes --only-binary=:all: --index-url https:\/\/pypi\.org\/simple -r test\/requirements-native-pytest\.txt/);
  assert.match(native, /"\$py" -m pytest --version/);
  assert.match(native, /set -euo pipefail/);
  assert.match(native, /dist\/test\/\{pytest-marker,draft-pytest-names\}\.test\.js \| tee "\$work\/native\.tap"/);
  assert.match(native, /node scripts\/check-native-pytest-summary\.mjs < "\$work\/native\.tap"/);
  assert.doesNotMatch(native, /# (?:tests|pass) \d+/);
  const requirements = readFileSync('test/requirements-native-pytest.txt', 'utf8').trim().split('\n');
  assert.equal(requirements.length, 5);
  const names = requirements.map(line => {
    const match = /^([a-z]+)==\d+\.\d+(?:\.\d+)? --hash=sha256:[0-9a-f]{64}$/.exec(line);
    assert.ok(match, 'require exact wheel version and SHA-256');
    return match[1];
  });
  assert.deepEqual(names, ['iniconfig', 'packaging', 'pluggy', 'pygments', 'pytest']);
});


const summary = (tests: number, pass = tests, fail = 0, cancelled = 0, skipped = 0, todo = 0) =>
  ['TAP version 13', '# tests ' + tests, '# pass ' + pass, '# fail ' + fail,
    '# cancelled ' + cancelled, '# skipped ' + skipped, '# todo ' + todo].join('\n') + '\n';
const check = (input: string) => spawnSync(process.execPath, ['scripts/check-native-pytest-summary.mjs'], { input, encoding: 'utf8' });

test('native summary accepts all passing nonzero counts, including an expanded suite', () => {
  for (const input of [summary(6), summary(7), summary(1).replaceAll('\n', '\r\n')]) {
    const result = check(input);
    assert.equal(result.status, 0, result.stderr);
  }
});

test('native summary fails closed for missing, duplicate, malformed, incomplete or nonpassing counts', () => {
  const good = summary(6);
  for (const input of [
    '', summary(0), summary(6, 4, 0, 0, 2), summary(6, 5, 1),
    summary(6, 5, 0, 1), summary(6, 6, 0, 0, 1), summary(6, 5, 0, 0, 0, 1),
    summary(6, 7), summary(6, 5), summary(6, 6, 1), summary(6, 6, 0, 1),
    good.replace('# tests 6\n', ''), good.replace('# pass 6\n', ''),
    good.replace('# fail 0\n', ''), good.replace('# cancelled 0\n', ''),
    good.replace('# skipped 0\n', ''), good.replace('# todo 0\n', ''),
    good + '# tests 6\n', good + '# pass 6\n', good + '# skipped 0\n',
    good + '# pass unknown\n', good.replace('# tests 6', '# tests 06'),
    good.replace('# fail 0', '# fail zero'), good.replace('# skipped 0', '# skipped -1'),
    good.replace('# tests 6', '# tests 3.5'), good.replace('# pass 6', '# pass 6 trailing'),
    good.replace('# tests 6', '# tests 9007199254740992'),
    good.replace('# pass 6', '# pass\t6'),
  ]) {
    const result = check(input);
    assert.equal(result.status, 1, 'must reject: ' + JSON.stringify(input));
    assert.match(result.stderr, /native pytest summary/i);
  }
});
