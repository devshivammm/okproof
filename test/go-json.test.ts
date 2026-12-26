import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { cleanEnv } from './helpers/clean-env.js';
import { parseResults, loadResults } from '../src/results-merge.js';
import { inspectResults } from '../src/results-meta.js';
import { buildLedger } from '../src/ledger.js';
import { parseProof } from '../src/proof.js';
import { parseMapping, applyMapping } from '../src/mapping.js';

const nd = (...events: object[]) => events.map(x => JSON.stringify(x)).join('\n');
const e = (Action: string, Package: string, Test?: string) => ({Action, Package, ...(Test === undefined ? {} : {Test})});
const a = 'example.test/neutral/alpha', b = 'example.test/neutral/beta';
const pass = nd(e('start',a), e('run',a,'TestShared'), e('pass',a,'TestShared'), e('pass',a));
const mixed = nd(e('start',a),e('start',b),e('run',a,'TestShared'),e('run',b,'TestShared'),e('fail',b,'TestShared'),e('fail',b),e('pass',a,'TestShared'),e('pass',a));
const parse = (x: string) => parseResults(x, 'native.json', 'go-json');
const proof = parseProof('## #501 Neutral trial\n- [ ] {#shared} Required behavior\n');
const mapped = (x: ReturnType<typeof parse>) => applyMapping(x, parseMapping(JSON.stringify({'501.shared':['TestShared']}))).outcomes;

test('explicit Go JSON reader preserves interleaved package identity and named terminal outcomes', () => {
  const results = parse(mixed);
  assert.deepEqual(results, [{classname:a,title:'TestShared',status:'passed'}, {classname:b,title:'TestShared',status:'failed'}]);
  assert.equal(inspectResults(mixed,'native.json','go-json').testcases,2);
  assert.equal(buildLedger(proof,mapped(results)).entries[0]?.verdict,'failed');
  assert.equal(buildLedger(proof,mapped(parse(pass))).entries[0]?.verdict,'met');
  assert.equal(buildLedger(proof,mapped(parse(pass)),{strictAssertions:true}).entries[0]?.verdict,'unproven');
  assert.equal(buildLedger(proof,parse(pass)).entries[0]?.verdict,'untested');
  assert.throws(()=>parseResults(pass,'native.json'),/CTRF|JSON/);
  const reordered = nd(e('start',b),e('run',b,'TestShared'),e('fail',b,'TestShared'),e('fail',b),e('start',a),e('run',a,'TestShared'),e('pass',a,'TestShared'),e('pass',a));
  assert.deepEqual(parse(reordered),results);
});
test('Go output, pause/cont, build output and package no-test skip are not testcase evidence',()=>{
  const x = nd({Action:'build-output',ImportPath:'example.test/dependency',Output:'diagnostic'},e('start',a),
    e('run',a,'TestNested'),e('run',a,'TestNested/child'),e('pause',a,'TestNested/child'),e('cont',a,'TestNested/child'),
    {...e('output',a,'TestNested/child'),Output:'irrelevant assert or fail text'},e('skip',a,'TestNested/child'),
    e('pass',a,'TestNested'),e('pass',a),e('start',b),e('skip',b));
  assert.deepEqual(parse(x),[{classname:a,title:'TestNested',status:'passed'},{classname:a,title:'TestNested/child',status:'skipped'}]);
  assert.deepEqual(parse('\ufeff'+x.replaceAll('\n','\r\n')+'\r\n'),parse(x));
  assert.deepEqual(parse(nd(e('start',b),e('skip',b))),[]);
});
test('Go malformed, build-failed, incomplete, duplicate or contradictory streams fail closed',()=>{
  for(const x of [
    '', pass+'\n{', pass+'\nnot JSON', '{}', '[{}]', pass+'\n'+nd(e('pass',a)),
    nd(e('start',a),e('run',a,'TestShared')), nd(e('start',a),e('run',a,'TestShared'),e('fail',a)),
    nd(e('start',a),e('fail',a)), nd(e('start',a),e('run',a,'TestShared'),e('pass',a,'TestShared'),e('fail',a)),
    nd(e('start',a),e('run',a,'TestShared'),e('fail',a,'TestShared'),e('pass',a)),
    nd(e('start',a),e('run',a,'TestShared'),e('pass',a,'TestShared'),e('run',a,'TestShared'),e('pass',a,'TestShared'),e('pass',a)),
    nd(e('start',a),e('run',a,'TestShared'),e('pass',a,'TestShared'),e('pass',a,'TestShared'),e('pass',a)),
    nd(e('start',a),e('pass',a,'TestShared'),e('pass',a)), nd(e('start',a),e('mystery',a),e('pass',a)),
    pass+'\n'+nd({Action:'build-fail',ImportPath:'example.test/dependency'}),
    pass+'\n'+nd(e('start',b),{...e('fail',b),FailedBuild:'example.test/dependency'}),
    nd(e('start',a),e('run',a,'TestShared'),e('pause',a,'TestShared'),e('pass',a,'TestShared'),e('pass',a)),
    nd(e('start',a),e('run',a,'TestShared'),e('cont',a,'TestShared'),e('pass',a,'TestShared'),e('pass',a)),
    nd(e('start',''),e('pass','')), nd({Action:'start',Package:123},e('pass',a)), pass+'\n'+nd({Action:'pass',Package:b,Test:null})
  ]) assert.throws(()=>parse(x),/Go JSON/i,x);
});
test('Go JSON loader rejects duplicate, mixed, glob and directory inputs and respects buffers',async t=>{
  const cwd=await mkdtemp(join(tmpdir(),'go-json-local-'));
  t.after(()=>rm(cwd,{recursive:true,force:true}));
  await writeFile(join(cwd,'report.json'),pass);
  await writeFile(join(cwd,'junit.xml'),'<testsuite><testcase name="TestShared"/></testsuite>');
  await mkdir(join(cwd,'folder'));
  await writeFile(join(cwd,'folder','one-result.json'),pass);
  const opts={cwd,format:'go-json'};
  assert.deepEqual((await loadResults(['report.json'],opts)).outcomes,parse(pass));
  const output=nd(e('start',a),e('run',a,'TestShared'),{...e('output',a,'TestShared'),Output:'literal [[ATTACHMENT|neutral]] <testsuite'},e('pass',a,'TestShared'),e('pass',a));
  await writeFile(join(cwd,'output.json'),output);
  assert.deepEqual((await loadResults(['output.json'],opts)).warnings,[]);

  for(const specs of [['report.json','report.json'],['report.json','junit.xml'],['*.json'],['folder']])
    await assert.rejects(loadResults(specs,opts),/Go JSON|regular file/i);
  await assert.rejects(loadResults(['junit.xml'],opts),/Go JSON/i);
  await assert.rejects(loadResults(['report.json'],opts,{bufferedFileBytes:10,bufferedRunBytes:100,runBytes:1000}),/larger than/i);
});
test('CLI Go gate keeps ordinary test failures distinct from incomplete reader errors',async t=>{
  const cwd=await mkdtemp(join(tmpdir(),'go-json-cli-'));
  t.after(()=>rm(cwd,{recursive:true,force:true}));
  await mkdir(join(cwd,'.okproof'));
  await writeFile(join(cwd,'.okproof','501.md'),'## #501 Neutral trial\n- [ ] {#shared} Required behavior\n');
  await writeFile(join(cwd,'.okproof','mapping.json'),JSON.stringify({'501.shared':['TestShared']}));
  const cli=fileURLToPath(new URL('../src/cli.js',import.meta.url));
  const run=()=>spawnSync(process.execPath,[cli,'gate','--results','report.json','--format','go-json','--json'],{cwd,encoding:'utf8',env:cleanEnv({}),timeout:30000});
  for(const [data,code] of [[pass,0],[mixed,1],[nd(e('start',a),e('run',a,'TestShared')),2]] as const) {
    await writeFile(join(cwd,'report.json'),data);
    const r=run(); assert.equal(r.status,code,r.stderr);
  }
});

test('actual Go 1.25.1 neutral captures preserve outcomes and reject damaged or ambiguous native runs',()=>{
  const fixture=(name:string)=>readFileSync(new URL('../../test/fixtures/go-json/'+name+'.json',import.meta.url),'utf8');
  const complete=parse(fixture('complete')), mixed=parse(fixture('mixed'));
  assert.equal(complete.length,7); assert.equal(mixed.length,7);
  assert.deepEqual(complete.filter(x=>x.status==='skipped').map(x=>[x.classname,x.title]),[[a,'TestNested/skip']]);
  assert.deepEqual(mixed.filter(x=>x.title==='TestShared'),[{classname:a,title:'TestShared',status:'passed'},{classname:b,title:'TestShared',status:'failed'}]);
  assert.ok(mixed.every(x=>x.assertions===undefined&&x.file===undefined&&x.retryHistory===undefined));
  assert.deepEqual(parse(fixture('empty')),[]);
  const attr=parse(fixture('attr'));
  assert.ok(attr.every(x=>x.assertions===undefined));
  assert.deepEqual(attr, [{classname:'example.test/neutral/attribute',title:'TestTagged',status:'passed'},
    {classname:'example.test/neutral/attribute',title:'TestTagged/child',status:'passed'}]);
  assert.equal(buildLedger(proof,attr).entries[0]?.verdict,'untested');
  assert.deepEqual(parse(fixture('pausedattr')), [
    {classname:'example.test/neutral/pausedattr',title:'TestParent',status:'passed'},
    {classname:'example.test/neutral/pausedattr',title:'TestParent/child',status:'passed'}]);
  assert.throws(()=>parse(nd(e('start',a),e('run',a,'TestShared'),e('pass',a,'TestShared'),
    {...e('attr',a,'TestShared'),Key:'category'},e('pass',a))),/Go JSON/i);

  for(const event of [{...e('attr',a),Key:'category'},{...e('attr',a,'Other'),Key:'category'},
    {...e('attr',a,'TestShared'),Key:7},{...e('attr',a,'TestShared'),Value:false}])
    assert.throws(()=>parse(nd(e('start',a),e('run',a,'TestShared'),event,e('pass',a,'TestShared'),e('pass',a))),/Go JSON/i);

  for(const f of ['timeout','count','cpu','compile','sigterm','benchmark']) assert.throws(()=>parse(fixture(f)),/Go JSON/i,f);
});
