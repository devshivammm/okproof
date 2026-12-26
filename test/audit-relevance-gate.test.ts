import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { analyzeSource, lintTests } from '../src/lint.js';
import { cleanEnv } from './helpers/clean-env.js';

const cli = fileURLToPath(new URL('../src/cli.js', import.meta.url));
const imports = "import { test } from 'node:test';\nimport assert from 'node:assert/strict';\n";

async function project(t: TestContext, criteria: string[], source: string) {
  const cwd = await mkdtemp(join(tmpdir(), 'okproof-relevance-native-'));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  await mkdir(join(cwd, '.okproof'));
  await mkdir(join(cwd, 'test'));
  await writeFile(join(cwd, '.okproof', '71.md'), `## #71 Neutral palette\n${criteria.map(c => '- [ ] ' + c).join('\n')}\n`);
  await writeFile(join(cwd, 'test', 'palette.test.mjs'), imports + source);
  const env = cleanEnv({ NODE_TEST_CONTEXT: undefined, OKPROOF_NO_COMMENT: '1' });
  const run = (...args: string[]) => spawnSync(process.execPath, args, { cwd, env, encoding: 'utf8', timeout: 30_000 });
  const native = run('--test', '--test-reporter=junit', 'test/palette.test.mjs');
  assert.equal(native.status, 0, native.stdout + native.stderr);
  await writeFile(join(cwd, 'results.xml'), native.stdout);
  const gate = (...flags: string[]) => run(cli, 'gate', '--results', 'results.xml', '--lint', '--strict-assertions', '--json', ...flags);
  return { cwd, gate, run, env };
}

test('strict relevance is a gate failure with JSON, source SARIF and a failure check even when low-level evidence is met', async t => {
  const p = await project(t, ['{#archive} Retrieve the archive report'], "test('widget renders @neutral-mention [link](https://outside.invalid) [okproof:71.archive]', () => assert.ok(['blue'].includes('blue')));\n");
  const advisory = p.gate('--min-level', 'E1');
  assert.equal(advisory.status, 0, advisory.stdout + advisory.stderr);
  assert.equal(JSON.parse(advisory.stdout).ok, true);
  const strict = p.gate('--strict-relevance', '--min-level', 'E1', '--sarif', 'out.sarif');
  assert.equal(strict.status, 1, strict.stdout + strict.stderr);
  assert.doesNotMatch(strict.stderr, /Could not read test results/);
  const report = JSON.parse(strict.stdout);
  assert.equal(report.ok, false);
  assert.equal(report.dirs[0].ok, false);
  assert.equal(report.dirs[0].ledgers[0].criteria[0].verdict, 'met');
  assert.match(report.problems.join('\n'), /71\.archive.*possibly unrelated/);
  assert.doesNotMatch(report.problems.join('\n'), /neutral-mention|outside\.invalid/);
  assert.deepEqual(report.dirs[0].relevanceFindings, [{ id: '71.archive', rule: 'strict-relevance-unrelated', file: 'test/palette.test.mjs', line: 3 }]);
  const sarif = JSON.parse(await readFile(join(p.cwd, 'out.sarif'), 'utf8'));
  const finding = sarif.runs[0].results.find((r: any) => r.ruleId === 'okproof/strict-relevance-unrelated');
  assert.ok(finding);
  assert.equal(finding.level, 'error');
  assert.equal(finding.partialFingerprints['okproof/criterionId'], '71.archive');
  assert.equal(finding.locations[0].physicalLocation.artifactLocation.uri, 'test/palette.test.mjs');
  assert.equal(finding.locations[0].physicalLocation.region.startLine, 3);
  // The actual CLI publishes into an isolated fake endpoint, not GitHub.
  const capture = join(p.cwd, 'capture # checks.mjs');
  await writeFile(capture, `import { appendFileSync } from 'node:fs';\n globalThis.fetch = async (url, init = {}) => {\n  const method = init.method ?? 'GET';\n  appendFileSync('checks.jsonl', JSON.stringify({method, body: init.body ? JSON.parse(init.body) : null}) + '\\n');\n  return Response.json(method === 'GET' ? {check_runs: []} : {id: 42});\n };\n`);
  const checked = spawnSync(process.execPath, ['--import', pathToFileURL(capture).href, cli, 'gate', '--results', 'results.xml', '--lint', '--min-level', 'E1', '--checks', '--json'], { cwd: p.cwd, encoding: 'utf8', timeout: 30_000, env: { ...p.env, OKPROOF_STRICT_ASSERTIONS: '1', OKPROOF_STRICT_RELEVANCE: '1', GITHUB_ACTIONS: 'true', GITHUB_TOKEN: 'neutral-test', GITHUB_REPOSITORY: 'neutral/repo', GITHUB_SHA: 'a'.repeat(40) } });
  assert.equal(checked.status, 1, checked.stdout + checked.stderr);
  assert.ok(checked.stdout.trim(), checked.stderr || 'gate did not emit JSON');
  assert.equal(JSON.parse(checked.stdout).ok, false);
  const requests = (await readFile(join(p.cwd, 'checks.jsonl'), 'utf8')).trim().split('\n').map(s => JSON.parse(s));
  const post = requests.find(r => r.method === 'POST');
  assert.equal(post?.body.conclusion, 'failure');
  assert.match(post?.body.output.summary ?? '', /possibly unrelated/);
  assert.ok(post?.body.output.annotations.some((a: any) => a.annotation_level === 'failure' && a.path === 'test/palette.test.mjs' && /71\.archive/.test(a.title)));
});

test('strict overclaiming fails even if every claim is otherwise met; genuine input errors remain exit 2', async t => {
  const ids = ['first', 'second', 'third', 'fourth'];
  const p = await project(t, ids.map(id => `{#${id}} Blue palette present`), `test('Blue palette present ${ids.map(id => `[okproof:71.${id}]`).join(' ')}', () => assert.ok(['blue'].includes('blue')));\n`);
  const advisory = p.gate('--min-level', 'E1');
  assert.equal(advisory.status, 0, advisory.stdout + advisory.stderr);
  const strict = p.gate('--strict-relevance', '--min-level', 'E1', '--sarif', 'out.sarif');
  assert.equal(strict.status, 1, strict.stdout + strict.stderr);
  const report = JSON.parse(strict.stdout);
  assert.equal(report.ok, false);
  for (const id of ids) assert.ok(report.problems.some((s: string) => s.includes(`71.${id}`) && /over.claim/i.test(s)));
  const sarif = JSON.parse(await readFile(join(p.cwd, 'out.sarif'), 'utf8'));
  assert.deepEqual(sarif.runs[0].results.filter((r: any) => r.ruleId === 'okproof/strict-relevance-overclaim').map((r: any) => r.partialFingerprints['okproof/criterionId']), ids.map(id => `71.${id}`));
  const invalid = p.run(cli, 'gate', '--results', 'missing.xml', '--lint', '--strict-relevance', '--json');
  assert.equal(invalid.status, 2);
  assert.equal(invalid.stderr, '');
  const error = JSON.parse(invalid.stdout);
  assert.equal(error.schemaVersion, 1);
  assert.equal(error.command, 'gate');
  assert.equal(error.ok, false);
  assert.equal(error.error.code, 'read_error');
  assert.match(error.error.message, /Could not read test results/);
});

for (const [language, criterion, related, unrelated] of [
  ['Japanese', 'パレットに青が含まれる', 'パレットに青', '赤いボタンに文字がある'],
  ['Chinese', '颜色列表包括蓝色', '列表包括蓝色', '用户登录成功'],
  ['Korean', '색상 팔레트에 파란색이 포함된다', '팔레트에는 파란색이 있다', '사용자 로그인 성공'],
] as const) {
  test(`${language} relevance uses meaningful shared words without accepting unrelated native results`, async t => {
    const cases = [[related, true], [unrelated, false]] as const;
    for (const [title, expected] of cases) {
      const p = await project(t, [`{#color} ${criterion}`], `test(${JSON.stringify(title + ' [okproof:71.color]')}, () => assert.ok(['blue'].includes('blue')));\n`);
      const lint = await lintTests({ dir: p.cwd, strictRelevance: true });
      assert.equal(lint.ok, expected, lint.lines.join('\n'));
      const r = p.gate('--strict-relevance');
      assert.equal(r.status, expected ? 0 : 1, r.stdout + r.stderr);
      assert.equal(JSON.parse(r.stdout).ok, expected);
    }
  });
}

test('source weak detection handles an unreferenced expression-bodied closure and a direct assertion tautology conservatively', () => {
  const bodies = [
    ['const check = () => assert.ok(palette.includes("blue"));', true],
    ['assert.ok(palette.includes("blue") || true);', true],
    ['const check = () => assert.ok(palette.includes("blue")); check();', false],
    ['assert.ok(palette.includes("blue") ?? true);', false],
    ['assert.ok((palette.includes("blue") || true) && ready);', false],
    ['assert.ok(ready ? palette.includes("blue") : other || true);', false],
    ['assert.ok(yield palette.includes("blue") || true);', false],
    ['assert.ok(ready &&= condition || true);', false],
    ['assert.ok(score += delta || true);', false],
    ['assert.equal(palette.includes("blue") || true, ready);', false],
    ['assert.ok(palette.includes("blue") || true); assert.ok(ready);', false],
  ] as const;
  for (const [body, expected] of bodies) {
    const found = analyzeSource(`test('blue [okproof:71.color]', () => { ${body} });`, false).tests;
    assert.equal(found.length, 1);
    assert.equal(found[0]!.weak, expected, body);
  }
});


test('native passing tests with unexecuted or tautological assertions do not prove strict evidence', async t => {
  for (const [body, exit] of [
    ['const palette = ["red"]; const check = () => assert.ok(palette.includes("blue"));', 1],
    ['const palette = ["red"]; assert.ok(palette.includes("blue") || true);', 1],
    ['const palette = ["blue"]; const check = () => assert.ok(palette.includes("blue")); check();', 0],
    ['const palette = ["blue"]; assert.ok(palette.includes("blue") ?? true);', 0],
  ] as const) {
    const p = await project(t, ['{#color} Blue palette present'], `test('Blue palette present [okproof:71.color]', () => { ${body} });\n`);
    const result = p.gate('--strict-relevance');
    assert.equal(result.status, exit, result.stdout + result.stderr);
    const criterion = JSON.parse(result.stdout).dirs[0].ledgers[0].criteria[0];
    assert.equal(criterion.verdict, exit === 1 ? 'unproven' : 'met');
  }
});


test('CJK fallback does not mistake the same object with the wrong action, or shared particles, for related work', async t => {
  for (const [criterion, title] of [
    ['予約を取り消す', '予約を表示する'],
    ['用户可以登录的页面', '产品的名称'],
    ['用户在登录页面输入密码', '商品在购物车'],
    ['用户可以登录系统', '商品可以删除'],
  ]) {
    const p = await project(t, [`{#task} ${criterion}`], `test(${JSON.stringify(title + ' [okproof:71.task]')}, () => assert.ok(['blue'].includes('blue')));\n`);
    const lint = await lintTests({ dir: p.cwd, strictRelevance: true });
    assert.equal(lint.ok, false, lint.lines.join('\n'));
    const result = p.gate('--strict-relevance');
    assert.equal(result.status, 1, result.stdout + result.stderr);
    assert.equal(JSON.parse(result.stdout).ok, false);
  }
});

const actionRoot = fileURLToPath(new URL('../../', import.meta.url));
function bashStep(action: string, name: string): string {
  const marker = `\n    - name: ${name}\n`;
  const block = action.split(marker)[1]?.split('\n    - name: ')[0];
  assert.ok(block, name);
  const lines = block.split('\n');
  const start = lines.findIndex(line => line.startsWith('      run: '));
  assert.ok(start >= 0, name);
  if (lines[start] !== '      run: |') return lines[start]!.slice('      run: '.length);
  const script: string[] = [];
  for (const line of lines.slice(start + 1)) {
    if (!line.startsWith('        ')) break;
    script.push(line.slice(8));
  }
  return script.join('\n');
}

test('actual composite ingest/gate/output scripts preserve strict failure, failure diagnostics and fail closed on infrastructure or disabled gate', async t => {
  const action = await readFile(join(actionRoot, 'action.yml'), 'utf8');
  const bash = process.platform === 'win32' ? 'C:/Program Files/Git/bin/bash.exe' : 'bash';
  const available = spawnSync(bash, ['--version'], { encoding: 'utf8' });
  if ((available.error as NodeJS.ErrnoException | undefined)?.code === 'ENOENT') return t.skip('Git Bash is not installed');
  assert.equal(available.status, 0, available.stdout + available.stderr);
  const p = await project(t, ['{#archive} Retrieve the archive report'], "test('widget renders [okproof:71.archive]', () => assert.ok(['blue'].includes('blue')));\n");
  const path = (s: string) => s.replace(/\\/g, '/');
  const env = { ...p.env, GITHUB_ACTION_PATH: path(actionRoot), GITHUB_OUTPUT: path(join(p.cwd, 'ingest.out')), GITHUB_ACTIONS: 'true', GITHUB_STEP_SUMMARY: path(join(p.cwd, 'summary.md')), OKPROOF_NO_COMMENT: '0', OKPROOF_LINT: 'auto', OKPROOF_STRICT_ASSERTIONS: '1', OKPROOF_STRICT_RELEVANCE: '1', GATE: 'true', DIR: '.okproof', PROOF_DIRS: '', RESULTS: 'results.xml', MIN_LEVEL: 'E1', BASE_MATCH: 'false', BASE_SHA: '', BASE_REF: '', CRITERIA_GUARD: 'false', TAMPER_GUARD: 'false', CRITERIA_OK: 'false', TAMPER_OK: 'false', REQUIRED: '', REPLAYS: '', SARIF_FILE: 'action.sarif', OKPROOF_ALLOW_EMPTY: '0', OKPROOF_REQUIRE_VERIFY: '0' };
  const call = (name: string, extra: Record<string, string> = {}) => spawnSync(bash, ['-e', '-o', 'pipefail', '-c', bashStep(action, name)], { cwd: p.cwd, env: { ...env, ...extra }, encoding: 'utf8', timeout: 30_000 });
  const rawIngest = p.run(cli, 'ingest', '--results', 'results.xml', '--lint', '--strict-relevance', '--min-level', 'E1');
  assert.equal(rawIngest.status, 1, rawIngest.stdout + rawIngest.stderr);
  const build = call('Build ledgers from test results');
  assert.equal(build.status, 0, build.stdout + build.stderr);
  assert.match(await readFile(join(p.cwd, 'ingest.out'), 'utf8'), /^strict-relevance-failed=true$/m);
  const summary = await readFile(join(p.cwd, 'summary.md'), 'utf8');
  assert.match(summary, /^## okproof: not proven yet/m);
  assert.match(summary, /71\.archive.*possibly unrelated/);
  const marker = { OKPROOF_INGEST_STRICT_RELEVANCE_FAILED: 'true' };
  const gate = call('Gate', marker);
  assert.equal(gate.status, 1, gate.stdout + gate.stderr);
  assert.match(gate.stdout + gate.stderr, /71\.archive.*possibly unrelated/);
  assert.ok(JSON.parse(await readFile(join(p.cwd, 'action.sarif'), 'utf8')).runs[0].results.some((r: any) => r.ruleId === 'okproof/strict-relevance-unrelated'));
  const outFile = path(join(p.cwd, 'outputs.out'));
  const out = call('Set outputs', { GITHUB_OUTPUT: outFile, GATE_OUTCOME: 'failure' });
  assert.equal(out.status, 0, out.stdout + out.stderr);
  assert.match(await readFile(outFile, 'utf8'), /^proven=false$/m);
  assert.ok(action.indexOf('    - name: Gate\n') < action.indexOf('    - name: Set outputs\n'));
  const disabled = call('Build ledgers from test results', { GATE: 'false', GITHUB_OUTPUT: path(join(p.cwd, 'disabled.out')) });
  assert.equal(disabled.status, 1, disabled.stdout + disabled.stderr);
  const missing = call('Build ledgers from test results', { RESULTS: 'missing.xml', GITHUB_OUTPUT: path(join(p.cwd, 'missing.out')) });
  assert.equal(missing.status, 2, missing.stdout + missing.stderr);
  await writeFile(join(p.cwd, 'malformed.json'), '{not-json');
  const malformed = call('Build ledgers from test results', { RESULTS: 'malformed.json', GITHUB_OUTPUT: path(join(p.cwd, 'malformed.out')) });
  assert.equal(malformed.status, 2, malformed.stdout + malformed.stderr);
  // A policy initially failed, so even a subsequent clean recomputation must not authorize the run.
  const anomaly = spawnSync(process.execPath, [cli, 'gate', '--results', 'results.xml', '--min-level', 'E1', '--lint', '--json'], { cwd: p.cwd, encoding: 'utf8', env: { ...p.env, ...marker } });
  assert.equal(anomaly.status, 1, anomaly.stdout + anomaly.stderr);
  assert.equal(JSON.parse(anomaly.stdout).ok, false);
  assert.match(JSON.parse(anomaly.stdout).problems.join('\n'), /strict relevance.*ingest/i);
});

test('actual Action output reflects a failed final manifest guard even if the ingested ledger is met', async t => {
  const action = await readFile(join(actionRoot, 'action.yml'), 'utf8');
  const bash = process.platform === 'win32' ? 'C:/Program Files/Git/bin/bash.exe' : 'bash';
  const available = spawnSync(bash, ['--version'], { encoding: 'utf8' });
  if ((available.error as NodeJS.ErrnoException | undefined)?.code === 'ENOENT') return t.skip('Git Bash is not installed');
  const p = await project(t, ['{#color} Blue palette present'], "test('Blue palette present [okproof:71.color]', () => assert.ok(['blue'].includes('blue')));\n");
  const path = (s: string) => s.replace(/\\/g, '/');
  const env = { ...p.env, GITHUB_ACTION_PATH: path(actionRoot), GITHUB_OUTPUT: path(join(p.cwd, 'outputs.out')), OKPROOF_LINT: 'auto', OKPROOF_STRICT_ASSERTIONS: '1', OKPROOF_STRICT_RELEVANCE: '1', GATE: 'true', DIR: '.okproof', PROOF_DIRS: '', RESULTS: 'results.xml', MIN_LEVEL: 'E2', BASE_MATCH: 'false', BASE_SHA: '', BASE_REF: '', CRITERIA_GUARD: 'false', TAMPER_GUARD: 'false', CRITERIA_OK: 'false', TAMPER_OK: 'false', REQUIRED: '', REPLAYS: '', SARIF_FILE: '', OKPROOF_ALLOW_EMPTY: '0', OKPROOF_REQUIRE_VERIFY: '0' };
  const call = (name: string, extra: Record<string, string> = {}) => spawnSync(bash, ['-e', '-o', 'pipefail', '-c', bashStep(action, name)], { cwd: p.cwd, env: { ...env, ...extra }, encoding: 'utf8', timeout: 30_000 });
  const build = call('Build ledgers from test results');
  assert.equal(build.status, 0, build.stdout + build.stderr);
  const ledger = JSON.parse(await readFile(join(p.cwd, '.okproof', 'ledger-71.json'), 'utf8'));
  assert.equal(ledger.proven, true);
  await writeFile(join(p.cwd, 'tests.txt'), 'a different test [okproof:71.color]\n');
  const failure = call('Gate', { OKPROOF_TESTS_LIST: 'tests.txt' });
  assert.equal(failure.status, 1, failure.stdout + failure.stderr);
  assert.match(failure.stdout + failure.stderr, /phantom result/);
  const failedOutput = call('Set outputs', { GATE_OUTCOME: 'failure' });
  assert.equal(failedOutput.status, 0, failedOutput.stdout + failedOutput.stderr);
  assert.match(await readFile(join(p.cwd, 'outputs.out'), 'utf8'), /^proven=false$/m);
  const success = call('Gate');
  assert.equal(success.status, 0, success.stdout + success.stderr);
  const successPath = path(join(p.cwd, 'success.out'));
  assert.equal(call('Set outputs', { GATE_OUTCOME: 'success', GITHUB_OUTPUT: successPath }).status, 0);
  assert.match(await readFile(successPath, 'utf8'), /^proven=true$/m);
  const disabledPath = path(join(p.cwd, 'disabled-output.out'));
  assert.equal(call('Set outputs', { GATE: 'false', GATE_OUTCOME: 'success', GITHUB_OUTPUT: disabledPath }).status, 0);
  assert.match(await readFile(disabledPath, 'utf8'), /^proven=true$/m);
});
