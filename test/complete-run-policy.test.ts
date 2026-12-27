import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, readFile, rm } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { cleanEnv } from './helpers/clean-env.js';

const cli = fileURLToPath(new URL('../src/cli.js', import.meta.url));
const actionOptions = fileURLToPath(new URL('../../scripts/action-options.mjs', import.meta.url));
const actionOutputs = fileURLToPath(new URL('../../scripts/action-outputs.mjs', import.meta.url));
const root = fileURLToPath(new URL('../../', import.meta.url));

test('complete-run policy only blocks confirmed omissions and explicit aborts, preserving criterion evidence [okproof:110.1] [okproof:110.2] [okproof:110.3]', async t => {
  const cwd = await mkdtemp(join(tmpdir(), 'okproof-complete-run-'));
  t.after(() => rm(cwd, {recursive: true, force: true}));
  await mkdir(join(cwd, '.okproof'));
  await writeFile(join(cwd, '.okproof/7.md'), '## #7 Palette\n- [ ] Blue token is accepted\n');
  const env = cleanEnv({ NODE_TEST_CONTEXT: undefined, OKPROOF_NO_COMMENT: '1' });
  const run = (args: string[], overrides: Record<string, string | undefined> = {}) =>
    spawnSync(process.execPath, args, { cwd, env: {...env, ...overrides}, encoding: 'utf8', timeout: 30_000 });
  const intro = "import {test} from 'node:test'; import assert from 'node:assert/strict';\n";
  await writeFile(join(cwd, 'primary.test.mjs'), intro + "test('blue token is accepted [okproof:7.1]', () => assert.equal('blue'.toUpperCase(), 'BLUE'));\n");
  await writeFile(join(cwd, 'redundant.test.mjs'), intro + "test('blue token is accepted again [okproof:7.1]', () => assert.equal('blue'.length, 4));\n");
  for (const [file, name] of [['primary.test.mjs','first.xml'], ['redundant.test.mjs','second.xml']] as const) {
    const native = run(['--test', '--test-reporter=junit', file]);
    assert.equal(native.status, 0, native.stderr);
    await writeFile(join(cwd, name), native.stdout);
  }
  const first = await readFile(join(cwd, 'first.xml'), 'utf8');
  // Native legacy conventions are represented by explicitly synthetic count
  // changes; the actual producer's unmodified report remains the positive control.
  const mismatch = first.replace(/<testsuites(?: tests="\d+")?>/, '<testsuites tests="16">');
  await writeFile(join(cwd, 'ambiguous.xml'), mismatch);
  await writeFile(join(cwd, 'ambiguous-low.xml'), first.replace(/<testsuites(?: tests="\d+")?>/, '<testsuites tests="0">'));
  const row = first.match(/<testcase[^>]*\/>/)?.[0];
  assert.ok(row);
  await writeFile(join(cwd, 'whole-baseline.xml'), '<testsuites>' + row.repeat(2) + '</testsuites>');
  const localProperty = row.replace(/\/>$/, '><properties><property name="partial" value="true"/></properties></testcase>');
  await writeFile(join(cwd,'case-local.xml'), '<testsuite tests="1">'+localProperty+'</testsuite>');
  await writeFile(join(cwd,'suite-aborted.xml'), '<testsuite tests="1"><properties><property name="aborted" value="true"/></properties>'+row+'</testsuite>');
  await writeFile(join(cwd,'suite-attribute.xml'), '<testsuite tests="1" aborted="true">'+row+'</testsuite>');
  const ctrfTest={name:'blue token is accepted [okproof:7.1]',status:'passed',assertions:1};
  await writeFile(join(cwd,'environment-meta.json'), JSON.stringify({results:{summary:{tests:1},tests:[ctrfTest],environment:{partial:true}}}));
  await writeFile(join(cwd,'run-aborted.json'), JSON.stringify({results:{summary:{tests:1},tests:[ctrfTest],extra:{aborted:true}}}));
  assert.notEqual(mismatch, first);
  const missingCount = first.replace(/\s+tests="\d+"/g, '');
  await writeFile(join(cwd, 'unknown.xml'), missingCount);
  await writeFile(join(cwd, 'truncated.xml'), first.replace(/<\/testsuites>\s*$/, ''));
  const cases = [
    { reports: 'first.xml\nsecond.xml', baseline: '2', name: 'full', block: false },
    { reports: 'first.xml', baseline: '2', name: 'baseline deficit', block: true },
    { reports: 'first.xml', baseline: 'whole-baseline.xml', name: 'file baseline deficit', block: true },
    { reports: 'first.xml', name: 'no declared expectation', block: false },
    { reports: 'ambiguous.xml', name: 'legacy ambiguous declaration high', block: false },
    { reports: 'ambiguous-low.xml', name: 'legacy ambiguous declaration low', block: false },
    { reports: 'ambiguous.xml\nsecond.xml', name: 'legacy mismatched count plus unknown report', block: false },
    { reports: 'ambiguous.xml\nambiguous-low.xml', name: 'opposite legacy count mismatches', block: false },
    { reports: 'unknown.xml', name: 'unknown summary count', block: false },
    { reports: 'truncated.xml', name: 'truncation', block: true },
    { reports: 'case-local.xml', name: 'case-local business metadata is advisory', block: false },
    { reports: 'case-local.xml\nsecond.xml', name: 'case-local metadata stays advisory when merged', block: false },
    { reports: 'suite-aborted.xml', name: 'explicit suite abort property', block: true },
    { reports: 'suite-attribute.xml', name: 'explicit suite abort attribute', block: true },
    { reports: 'environment-meta.json', name: 'generic environment metadata advisory', block: false },
    { reports: 'run-aborted.json', name: 'explicit run abort property', block: true },
  ];
  for (const c of cases) {
    const args = [cli, 'gate', '--results', c.reports, '--json', ...(c.baseline ? ['--baseline', c.baseline] : [])];
    const ordinary = run(args);
    assert.equal(ordinary.status, 0, c.name + ': ' + ordinary.stdout + ordinary.stderr);
    const strict = run([...args, '--require-complete-run']);
    assert.equal(strict.status, c.block ? 1 : 0, c.name + ': ' + strict.stdout + strict.stderr);
    const oldDoc = JSON.parse(ordinary.stdout);
    const newDoc = JSON.parse(strict.stdout);
    assert.deepEqual(newDoc.dirs, oldDoc.dirs, c.name + ': all individual verdicts and evidence are unchanged');
    assert.equal(newDoc.ok, !c.block);
    assert.equal(newDoc.problems.some((p: string) => p.includes('--require-complete-run')), c.block);
    if (c.block) {
      const human = run(args.filter(a => a !== '--json').concat('--require-complete-run'));
      assert.equal(human.status, 1);
      assert.ok(human.stderr.includes(newDoc.problems.find((p: string) => p.includes('--require-complete-run'))));
    }
  }
  const noResults = run([cli, 'gate', '--require-complete-run', '--allow-empty', '--json']);
  assert.equal(noResults.status, 2);
  assert.match(noResults.stdout + noResults.stderr, /needs --results/);
  const environment = run([cli, 'gate', '--results', 'first.xml', '--baseline', '2', '--json'], { OKPROOF_REQUIRE_COMPLETE_RUN: '1' });
  assert.equal(environment.status, 1, environment.stdout + environment.stderr);

  const nativeAbort = await readFile(join(root, 'test/fixtures/runners/vstest-17.11.1-aborted.trx'), 'utf8');
  await writeFile(join(cwd, 'aborted.trx'), nativeAbort);
  await rm(join(cwd, '.okproof/7.md'));
  await writeFile(join(cwd, '.okproof/903.md'), '## #903 Offsets\n- [ ] {#offsetone} Token check 03\n- [ ] {#offsetzero} Token check 07\n');
  const ordinaryAbort = run([cli, 'gate', '--results', 'aborted.trx', '--json']);
  const strictAbort = run([cli, 'gate', '--results', 'aborted.trx', '--json', '--require-complete-run']);
  assert.equal(ordinaryAbort.status, 0, ordinaryAbort.stdout + ordinaryAbort.stderr);
  assert.equal(strictAbort.status, 1, strictAbort.stdout + strictAbort.stderr);
  assert.deepEqual(JSON.parse(strictAbort.stdout).dirs, JSON.parse(ordinaryAbort.stdout).dirs);
  assert.match(strictAbort.stdout, /--require-complete-run.*run as aborted/);
  await rm(join(cwd, '.okproof/903.md'));
  await writeFile(join(cwd, '.okproof/901.md'), '## #901 Neutral shard control\n- [ ] Common behavior holds\n');
  for (const file of ['1-2.json','2-2.json']) await writeFile(join(cwd,file), await readFile(join(root,'test/fixtures/native-playwright-shards',file)));
  const missing = run([cli,'gate','--results','1-2.json','--expected-shards','2','--require-complete-run','--json']);
  assert.equal(missing.status, 0, missing.stdout + missing.stderr);
  assert.match(missing.stdout, /missing indices: 2/);
  const baselineMissing = run([cli,'gate','--results','1-2.json','--expected-shards','2','--baseline','2','--require-complete-run','--json']);
  assert.equal(baselineMissing.status, 1, baselineMissing.stdout + baselineMissing.stderr);
  assert.match(baselineMissing.stdout, /--require-complete-run.*baseline of 2/);
  const complete = run([cli,'gate','--results','1-2.json\n2-2.json','--expected-shards','2','--baseline','2','--require-complete-run','--json']);
  assert.equal(complete.status, 0, complete.stdout + complete.stderr);
});

test('Action input validates completeness and output follows the actual gate, not a passing ledger [okproof:110.4]', async t => {
  const cwd = await mkdtemp(join(tmpdir(), 'okproof-complete-action-'));
  t.after(() => rm(cwd, {recursive: true, force: true}));
  await mkdir(join(cwd, '.okproof'));
  await writeFile(join(cwd, '.okproof/7.md'), '## #7 Palette\n- [ ] Blue token is accepted\n');
  await writeFile(join(cwd, 'result.xml'), '<testsuite tests="1"><testcase name="blue token is accepted [okproof:7.1]" assertions="1"/></testsuite>');
  const env = cleanEnv({ OKPROOF_NO_COMMENT: '1', GATE: 'true', RESULTS: 'result.xml', REQUIRE_COMPLETE_RUN: 'true', GITHUB_ENV: join(cwd, 'env') });
  const run = (args: string[], overrides: Record<string,string|undefined> = {}) =>
    spawnSync(process.execPath, args, { cwd, env: {...env,...overrides}, encoding: 'utf8', timeout: 30_000 });
  const config = run([actionOptions]);
  assert.equal(config.status, 0, config.stdout + config.stderr);
  assert.match(await readFile(join(cwd,'env'), 'utf8'), /^OKPROOF_REQUIRE_COMPLETE_RUN=1$/m);
  assert.equal(run([actionOptions], { REQUIRE_COMPLETE_RUN: 'yes' }).status, 1);
  assert.equal(run([actionOptions], { RESULTS: '', ALLOW_COMMITTED: 'true' }).status, 1);
  assert.equal(run([actionOptions], { GATE: 'false' }).status, 1);
  const configDefault = run([actionOptions], { REQUIRE_COMPLETE_RUN: undefined, GITHUB_ENV: join(cwd,'default-env') });
  assert.equal(configDefault.status, 0, configDefault.stdout + configDefault.stderr);
  assert.match(await readFile(join(cwd,'default-env'), 'utf8'), /^OKPROOF_REQUIRE_COMPLETE_RUN=0$/m);
  const ingest = run([cli,'ingest','result.xml']);
  assert.equal(ingest.status, 0, ingest.stdout + ingest.stderr);
  for (const baseline of ['1','2']) {
    const gate = run([cli,'gate','--results','result.xml','--baseline',baseline,'--json'], {OKPROOF_REQUIRE_COMPLETE_RUN:'1'});
    assert.equal(gate.status, baseline === '1' ? 0 : 1, gate.stdout + gate.stderr);
    const output = run([actionOutputs], {GATE_OUTCOME: gate.status === 0 ? 'success' : 'failure'});
    assert.equal(output.status, 0);
    assert.match(output.stdout, baseline === '1' ? /^proven=true$/m : /^proven=false$/m);
  }
});


test('actual Action gate supplies the strict flag, including to an old runtime [okproof:110.4]', async t => {
  const cwd=await mkdtemp(join(tmpdir(),'okproof-complete-old-action-'));
  t.after(()=>rm(cwd,{recursive:true,force:true}));
  const bash=process.platform==='win32'?'C:/Program Files/Git/bin/bash.exe':'bash';
  const available=spawnSync(bash,['--version'],{encoding:'utf8'});
  if((available.error as NodeJS.ErrnoException|undefined)?.code==='ENOENT') return t.skip('Git Bash is not installed');
  assert.equal(available.status,0,available.stderr);
  const yml=await readFile(join(root,'action.yml'),'utf8');
  const block=yml.split('\n    - name: Gate\n')[1]!.split('\n    - name: ')[0]!;
  const script=block.split('      run: |\n')[1]!.split('\n').filter(line=>line.startsWith('        ')).map(line=>line.slice(8)).join('\n');
  await mkdir(join(cwd,'runtime','dist','src'),{recursive:true});
  // An old runtime ignores the opt-in env but recognizes unknown argv as a usage failure.
  await writeFile(join(cwd,'runtime','dist','src','cli.js'),"console.log(JSON.stringify(process.argv.slice(2))); process.exit(process.argv.includes('--require-complete-run') ? 2 : 0);\n");
  const call=(strict:string)=>spawnSync(bash,['-e','-o','pipefail','-c',script],{cwd,encoding:'utf8',timeout:30_000,env:cleanEnv({GITHUB_ACTION_PATH:join(cwd,'runtime').replace(/\\/g,'/'),DIR:'.okproof',GATE:'true',RESULTS:'report.xml',OKPROOF_REQUIRE_COMPLETE_RUN:strict})});
  const off=call('0'); assert.equal(off.status,0,off.stdout+off.stderr);assert.doesNotMatch(off.stdout,/--require-complete-run/);
  const on=call('1'); assert.equal(on.status,2,on.stdout+on.stderr);assert.match(on.stdout,/--require-complete-run/);
});
