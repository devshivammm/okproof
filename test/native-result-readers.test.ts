import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { fileURLToPath } from 'node:url';
import { parseResults } from '../src/results-merge.js';
import { inspectResults } from '../src/results-meta.js';
import { cleanEnv } from './helpers/clean-env.js';

const fixture = fileURLToPath(new URL('../../test/fixtures/runners/', import.meta.url));
const cli = fileURLToPath(new URL('../src/cli.js', import.meta.url));
const nunit = (name: string) => join(fixture, 'nunit-native', name);
const cuke = (name: string) => join(fixture, 'cucumber-messages', name);
const read = (file: string) => readFileSync(file, 'utf8');
const tag = (id: string) => '[okproof:' + id + ']';
const project = (t: TestContext, issue: string, ids: string[]) => {
  const cwd = mkdtempSync(join(tmpdir(), 'okproof-native-readers-'));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  mkdirSync(join(cwd, '.okproof'));
  writeFileSync(join(cwd, '.okproof', issue + '.md'), ['## #' + issue + ' Neutral criteria', ...ids.map(id => '- [ ] {#' + id + '} The arithmetic ' + id + ' check'), ''].join('\n'));
  return cwd;
};
const gate = (cwd: string, format: string, file: string, flags: string[] = []) => {
  const result = spawnSync(process.execPath, [cli, 'gate', '--format', format, '--results', file, '--json', ...flags], { cwd, env: cleanEnv(), encoding: 'utf8', timeout: 30_000 });
  assert.ifError(result.error);
  return result;
};
const verdicts = (stdout: string) => Object.fromEntries(JSON.parse(stdout).dirs[0].ledgers[0].criteria.map((r: {id: string; verdict: string}) => [r.id, r.verdict]));

test('native NUnit 4 reports preserve assertions, explicit parameter-method properties, and separate same-display case identity', t => {
  const file = nunit('nunit4-mixed.xml');
  const rows = parseResults(read(file), file, 'nunit');
  assert.equal(rows.length, 7);
  const get = (id: string) => rows.filter(r => r.title.includes(tag('158.' + id)));
  assert.deepEqual(get('pass').map(r => [r.status, r.assertions]), [['passed',1]]);
  assert.deepEqual(get('fail').map(r => r.status), ['failed']);
  assert.deepEqual(get('skip').map(r => r.status), ['skipped']);
  assert.deepEqual(get('inconclusive').map(r => r.status), ['inconclusive']);
  assert.deepEqual(get('invalid').map(r => r.status), ['not-runnable']);
  const duplicate = get('rows');
  assert.deepEqual(duplicate.map(r => r.status).sort(), ['failed','passed']);
  assert.equal(duplicate[0]!.title, duplicate[1]!.title);
  assert.equal(new Set(duplicate.map(r => r.nativeCaseDigest)).size, 2);
  assert.ok(duplicate.every(r => /^[0-9a-f]{64}$/.test(r.nativeCaseDigest ?? '')));
  assert.ok(rows.every(r => r.retryHistory === undefined));
  // Independently generated official NUnitLite 3.14.0 output, not converted from 4.x.
  const native3=nunit('nunit3-mixed.xml');
  assert.deepEqual(parseResults(read(native3),native3,'nunit').map(r=>[r.title,r.status,r.assertions]).sort(), rows.map(r=>[r.title,r.status,r.assertions]).sort());
  const meta = inspectResults(read(file), file, 'nunit');
  assert.equal(meta.format, 'nunit'); assert.equal(meta.testcases, 7); assert.equal(meta.declared, 7);
  const cwd = project(t, '158', ['pass','fail','skip','inconclusive','invalid','rows']);
  const mixed = gate(cwd, 'nunit', file, ['--strict-assertions']);
  assert.equal(mixed.status, 1, mixed.stdout + mixed.stderr);
  assert.deepEqual(verdicts(mixed.stdout), {'158.pass':'met','158.fail':'failed','158.skip':'failed','158.inconclusive':'failed','158.invalid':'failed','158.rows':'failed'});
  const justPass = project(t, '158', ['pass']);
  const pass = gate(justPass, 'nunit', nunit('nunit4-pass.xml'), ['--strict-assertions']);
  assert.equal(pass.status, 0, pass.stdout + pass.stderr);
  assert.deepEqual(verdicts(pass.stdout), {'158.pass':'met'});
  const pass3 = gate(justPass, 'nunit', nunit('nunit3-pass.xml'), ['--strict-assertions']);
  assert.equal(pass3.status,0,pass3.stdout+pass3.stderr);
});

test('NUnit native schema controls cannot invent completed cases from malformed, incomplete, or unrelated nested metadata', () => {
  const file = nunit('nunit4-pass.xml'), xml = read(file);
  assert.throws(() => parseResults(xml.replace(/<\/test-run>\s*$/, ''), file, 'nunit'), /NUnit/i);
  assert.throws(() => parseResults(xml.replace('total="1"', 'total="2"'), file, 'nunit'), /NUnit/i);
  assert.throws(() => parseResults(xml.replace('result="Passed"', 'result="Passed" result="Failed"'), file, 'nunit'), /NUnit/i);
  assert.throws(() => parseResults(xml.replace('<test-case ', '<fake:test-case '), file, 'nunit'), /NUnit/i);
  assert.throws(() => parseResults(xml.replace('runstate="Runnable" seed=', 'runstate="Ignored" seed='), file, 'nunit'), /NUnit/i);
  const ignoredPass = xml.replace(/(<test-case [^>]*?) result="Passed"/,'$1 result="Passed" label="Ignored"');
  assert.throws(() => parseResults(ignoredPass, file, 'nunit'), /NUnit/i);
  const reasonPass = xml.replace('</test-case>', '<reason><message>not run</message></reason></test-case>');
  assert.throws(() => parseResults(reasonPass, file, 'nunit'), /NUnit/i);
  const nestedFailure = xml.replace('</test-suite>', '<failure><message>suite failed</message></failure></test-suite>');
  assert.throws(() => parseResults(nestedFailure, file, 'nunit'), /NUnit/i);
  const noCount = xml.replace(/(<test-case [^>]*?) asserts="1"/, '$1');
  assert.equal(parseResults(noCount, file, 'nunit')[0]!.assertions, undefined);
  // testcasecount is discovery metadata, not the executed total; filters may leave it larger.
  const filtered = xml.replace('testcasecount="1"', 'testcasecount="100"');
  assert.equal(parseResults(filtered, file, 'nunit').length, 1);
});

test('native Cucumber Messages preserve complete retry attempts, hook failures, and distinct same-display scenarios without assertion counts', t => {
  const file = cuke('mixed.ndjson');
  const rows = parseResults(read(file), file, 'cucumber-messages');
  assert.equal(rows.length, 7);
  const get = (id: string) => rows.filter(r => r.title.includes(tag('155.' + id)));
  assert.deepEqual(get('pass').map(r=>r.status), ['passed']);
  assert.deepEqual(get('fail').map(r=>r.status), ['failed']);
  assert.deepEqual(get('skip').map(r=>r.status), ['skipped']);
  assert.deepEqual(get('hook').map(r=>r.status), ['failed']);
  const retry = get('retry')[0]!;
  assert.equal(retry.status, 'flaky');
  assert.deepEqual(retry.retryHistory,[{retry:0,status:'failed'},{retry:1,status:'passed'}]);
  const examples = get('rows');
  assert.deepEqual(examples.map(r=>r.status).sort(),['failed','passed']);
  assert.equal(examples[0]!.title, examples[1]!.title);
  assert.equal(new Set(examples.map(r=>r.nativeCaseDigest)).size,2);
  assert.ok(rows.every(r=>r.assertions===undefined && /^[0-9a-f]{64}$/.test(r.nativeCaseDigest ?? '')));
  assert.equal(inspectResults(read(file), file, 'cucumber-messages').testcases, 7);
  const cwd = project(t,'155',['pass','fail','skip','hook','retry','rows']);
  const mixed = gate(cwd,'cucumber-messages',file);
  assert.equal(mixed.status,1,mixed.stdout+mixed.stderr);
  assert.deepEqual(verdicts(mixed.stdout),{'155.pass':'met','155.fail':'failed','155.skip':'failed','155.hook':'failed','155.retry':'flaky','155.rows':'failed'});
  const single = project(t,'155',['pass']);
  const pass = gate(single,'cucumber-messages',cuke('pass.ndjson'));
  assert.equal(pass.status,0,pass.stdout+pass.stderr);
  const strict = gate(single,'cucumber-messages',cuke('pass.ndjson'),['--strict-assertions']);
  assert.equal(strict.status,1,strict.stdout+strict.stderr);
  assert.deepEqual(verdicts(strict.stdout),{'155.pass':'unproven'});
});

test('Cucumber Messages schema controls refuse truncated runs, missing step results, orphan events and incomplete retry history', t => {
  const file = cuke('retry.ndjson'), lines = read(file).trimEnd().split('\n');
  const without = (key: string) => { const i=lines.findIndex(row=>Object.hasOwn(JSON.parse(row),key)); return lines.filter((_,n)=>n!==i).join('\n'); };
  for (const key of ['testRunFinished','testStepFinished','testStepStarted','testCaseFinished','testCaseStarted','pickle']) {
    // remove a referenced pickle rather than an arbitrary filtered/unselected definition
    if (key==='pickle') continue;
    assert.throws(()=>parseResults(without(key),file,'cucumber-messages'),/Cucumber Messages/i,key);
  }
  const endedBeforeRetry = lines.map(row=>JSON.parse(row));
  const retryAt = endedBeforeRetry.findIndex(x=>x.testCaseStarted?.attempt===1);
  const runEnd = endedBeforeRetry.at(-1)!;
  assert.throws(()=>parseResults([...endedBeforeRetry.slice(0,retryAt),runEnd].map(x=>JSON.stringify(x)).join('\n'),file,'cucumber-messages'),/Cucumber Messages/i);
  const orphan = endedBeforeRetry.map(x=> x.testStepFinished ? {...x,testStepFinished:{...x.testStepFinished,testCaseStartedId:'nonexistent'}} : x);
  assert.throws(()=>parseResults(orphan.map(x=>JSON.stringify(x)).join('\n'),file,'cucumber-messages'),/Cucumber Messages/i);
  const unknown = endedBeforeRetry.map(x=> x.testStepFinished ? {...x,testStepFinished:{...x.testStepFinished,testStepResult:{...x.testStepFinished.testStepResult,status:'UNKNOWN'}}} : x);
  assert.throws(()=>parseResults(unknown.map(x=>JSON.stringify(x)).join('\n'),file,'cucumber-messages'),/Cucumber Messages/i);
  const undefinedDef = endedBeforeRetry.map(x=> x.testCase ? {...x,testCase:{...x.testCase,testSteps:x.testCase.testSteps.map((step:Record<string,unknown>)=>{const copy={...step};delete copy.stepDefinitionIds;return copy;})}} : x);
  assert.throws(()=>parseResults(undefinedDef.map(x=>JSON.stringify(x)).join('\n'),file,'cucumber-messages'),/Cucumber Messages/i);
  const duplicate = endedBeforeRetry.find(x=>x.testStepFinished)!;
  const withDuplicate = [...endedBeforeRetry.slice(0,-1),duplicate,runEnd];
  assert.throws(()=>parseResults(withDuplicate.map(x=>JSON.stringify(x)).join('\n'),file,'cucumber-messages'),/Cucumber Messages/i);
  assert.throws(()=>parseResults(read(cuke('run-hook-failed.ndjson')),file,'cucumber-messages'),/Cucumber Messages/i);
  const cwd=project(t,'155',['retry']);
  const broken=join(cwd,'broken.ndjson');writeFileSync(broken,without('testRunFinished'));
  const blocked=gate(cwd,'cucumber-messages',broken);
  assert.notEqual(blocked.status,0,blocked.stdout+blocked.stderr);
});

test('new native readers are explicit and refuse ambiguous multi-report merges', t => {
  const n=nunit('nunit4-pass.xml'), c=cuke('pass.ndjson');
  assert.throws(()=>parseResults(read(n),n),/explicit.*nunit/i);
  assert.throws(()=>parseResults(read(c),c),/explicit.*cucumber-messages/i);
  const cwd=project(t,'158',['pass']);
  const multi=spawnSync(process.execPath,[cli,'gate','--format','nunit','--results',n,'--results',nunit('nunit4-mixed.xml')],{cwd,env:cleanEnv(),encoding:'utf8',timeout:30_000});
  assert.ifError(multi.error); assert.notEqual(multi.status,0,multi.stdout+multi.stderr);
  assert.match(multi.stderr+multi.stdout,/one report file/i);
});

test('native case digest schema and runtime validation agree; MCP ingest guidance covers supported explicit reports', async t => {
  const { buildLedger, parseLedgerText } = await import('../src/ledger.js');
  const { parseProof } = await import('../src/proof.js');
  const { runTool, tools } = await import('../src/mcp/tools.js');
  const proof = parseProof('## #158 Neutral criteria\n- [ ] {#pass} Arithmetic pass check\n');
  const native = parseResults(read(nunit('nunit4-pass.xml')), 'native.xml', 'nunit');
  const schema = JSON.parse(readFileSync(new URL('../../docs/schemas/ledger-run.schema.json', import.meta.url), 'utf8'));
  const digestSchema = schema.properties.entries.items.properties.tests.items.properties.nativeCaseDigest;
  assert.equal(digestSchema.minLength,64); assert.equal(digestSchema.maxLength,64);
  const pattern = new RegExp(digestSchema.pattern);
  assert.ok(native.length > 0 && native.every(row => typeof row.nativeCaseDigest === 'string' && pattern.test(row.nativeCaseDigest)));
  assert.equal(pattern.test('A'.repeat(64)),false);
  const ledger = buildLedger(proof,native);
  assert.equal(parseLedgerText(JSON.stringify(ledger)).ok,true);
  const row = ledger.entries.flatMap(entry=>entry.tests).find(row => row.nativeCaseDigest !== undefined);
  assert.ok(row, 'fixture must actually claim proof');
  row.nativeCaseDigest = 'A'.repeat(64);
  assert.equal(parseLedgerText(JSON.stringify(ledger)).ok,false);
  const cwd = project(t,'158',['pass']);
  const tool = tools.find(tool => tool.name === 'okproof_ingest_junit')!;
  assert.match(tool.description,/Produce a supported test report/);
  writeFileSync(join(cwd,'bad.xml'),'<not-nunit/>');
  const bad = await runTool(tool,{file:'bad.xml',format:'nunit'},{cwd});
  assert.equal(bad.isError,true); assert.match(bad.content[0]!.text,/Produce a supported report and pass its exact path/);
  writeFileSync(join(cwd,'empty.xml'),'<testsuite tests="0"/>');
  const empty = await runTool(tool,{file:'empty.xml',format:'junit'},{cwd});
  assert.equal(empty.isError,true); assert.match(empty.content[0]!.text,/contains no supported test results/);
});
