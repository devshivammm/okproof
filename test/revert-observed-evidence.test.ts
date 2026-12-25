import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { cleanEnv } from './helpers/clean-env.js';
import { gitAvailable } from '../src/worktree.js';
import { readAdversarialDetailed } from '../src/evidence.js';
import { techniqueFindings } from '../src/techniques.js';
import { parseProof } from '../src/proof.js';
import { criteriaHash } from '../src/verify/ledger.js';

const proofText = '## #77 Neutral tokens\n- [ ] {#join} Join tokens with a separator.\n- [ ] {#independent} Preserve independent token count.\n';
const source = "export const joinTokens=(a,b)=>a+':'+b;\n";
const nativeTest = `import {test} from 'node:test'; import assert from 'node:assert/strict'; import {joinTokens} from '../src/join.mjs';
test('joins tokens [okproof:77.join]',()=>assert.equal(joinTokens('blue','red'),'blue:red'));
test('independent length [okproof:77.independent]',()=>assert.equal(['blue','red'].length,2));`;
const cli = join(process.cwd(), 'dist/src/cli.js');
const env = cleanEnv({ GIT_AUTHOR_NAME: 'QA fixture', GIT_AUTHOR_EMAIL: 'qa@example.invalid', GIT_COMMITTER_NAME: 'QA fixture', GIT_COMMITTER_EMAIL: 'qa@example.invalid', NODE_TEST_CONTEXT: undefined, GITHUB_ACTIONS: undefined, GITHUB_TOKEN: undefined, GH_TOKEN: undefined });

test('revert evidence requires an observed tagged failure, not a native file-load failure', { skip: !gitAvailable() }, (t) => {
  for (const added of [true, false]) {
    const root = mkdtempSync(join(tmpdir(), 'okproof-observed-revert-'));
    t.after(() => rmSync(root, { recursive: true, force: true }));
    const git = (...args: string[]) => { const r = spawnSync('git', ['-c', 'commit.gpgsign=false', ...args], { cwd: root, env, encoding:'utf8' }); assert.equal(r.status, 0, r.stderr); };
    git('init','-q');
    for (const dir of ['.okproof','src','test']) mkdirSync(join(root,dir));
    writeFileSync(join(root,'.okproof','77.md'), proofText);
    writeFileSync(join(root,'test','tokens.test.mjs'), nativeTest);
    if (!added) writeFileSync(join(root,'src','join.mjs'), 'export const joinTokens=(a,b)=>a+b;\n');
    git('add','.okproof','test',...(added?[]:['src'])); git('commit','-qm','base');
    writeFileSync(join(root,'src','join.mjs'), source); git('add','src'); git('commit','-qm','head');
    const result = spawnSync(process.execPath,[cli,'revert-check','--base','HEAD~1','--test','node --test --test-reporter=junit test/tokens.test.mjs > results.xml','--results','results.xml','--issue','77'],{cwd:root,env,encoding:'utf8'});
    const receipt = JSON.parse(readFileSync(join(root,'.okproof','revert-77.json'),'utf8'));
    assert.equal(result.status,1,result.stdout+result.stderr);
    assert.equal(receipt.version,2);
    assert.deepEqual(receipt.criteria.map((c:any)=>[c.id,c.status,c.coveredBy]), added ? [['77.join','inconclusive',[]],['77.independent','inconclusive',[]]] : [['77.join','covered',['src/join.mjs']],['77.independent','uncovered',[]]]);
    assert.deepEqual(receipt.runs[0].flipped,added?[]:['77.join']);
    assert.deepEqual(receipt.runs[0].unobserved,added?['77.join','77.independent']:[]);
    assert.deepEqual(receipt.runs[0].observedPassing,added?[]:['77.independent']);
    const head = spawnSync(process.execPath, ['--test','--test-reporter=junit','test/tokens.test.mjs'], {cwd: root, env, encoding:'utf8'});
    assert.equal(head.status,0,head.stderr);
    writeFileSync(join(root,'results.xml'),head.stdout);
    const gate = spawnSync(process.execPath,[cli,'gate','--results','results.xml','--require-issues','77','--min-level','E3','--strict-assertions','--lint','test/tokens.test.mjs','--allow-uncovered','--json'],{cwd:root,env,encoding:'utf8'});
    assert.equal(gate.status,1,gate.stdout+gate.stderr);
    const entries = JSON.parse(gate.stdout).dirs[0].ledgers[0].criteria;
    assert.deepEqual(entries.map((c:any)=>[c.id,c.level]),added?[['77.join',2],['77.independent',2]]:[['77.join',3],['77.independent',2]]);
    if (added) assert.match(gate.stdout,/INCONCLUSIVE/);
  }
});

test('legacy or inconsistent revert receipts never supply E3 and require a fresh run', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'okproof-revert-version-'));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  const proof = parseProof(proofText), hash=criteriaHash(proof);
  const criterion = {id:'77.join',status:'covered',allowed:false,coveredBy:['src/join.mjs']};
  const path = join(root,'revert-77.json');
  const receipt = (version:number,runs:unknown[]) => ({version,criteriaHash:hash,allowUncovered:false,changedSourceFiles:['src/join.mjs'],criteria:[criterion,{id:'77.independent',status:'untested',allowed:false,coveredBy:[]}],runs});
  const valid = {label:'src/join.mjs',files:['src/join.mjs'],flipped:['77.join'],unobserved:[],observedPassing:[],resultsMissing:false};
  for (const bad of [receipt(1,[valid]),receipt(2,[]),receipt(2,[{...valid,resultsMissing:true}]),receipt(2,[{...valid,unobserved:['77.join']}]), {...receipt(2,[valid]),criteria:[criterion]}, {...receipt(2,[valid]),criteria:[criterion,criterion]}, {...receipt(2,[valid]),changedSourceFiles:['src/join.mjs','src/other.mjs']}, {...receipt(2,[{...valid,observedPassing:['77.independent']}])}]) {
    writeFileSync(path,JSON.stringify(bad));
    const ad = await readAdversarialDetailed(root,proof,{ci:false});
    assert.notEqual(ad.evidence.get('77.join')?.byChange,true);
    assert.ok(ad.ignored.some(s=>/revert-check|re-run/i.test(s)));
    assert.match((await techniqueFindings(root,proof)).map(f=>f.message).join('\n'),/re-run okproof revert-check/i);
  }
  writeFileSync(path,JSON.stringify(receipt(2,[valid])));
  assert.equal((await readAdversarialDetailed(root,proof,{ci:false})).evidence.get('77.join')?.byChange,true);
  assert.deepEqual(await techniqueFindings(root,proof),[]);
  // A claimed uncovered criterion with a missing outcome is not equivalent to observed green.
  for (const allowed of [false,true]) {
    writeFileSync(path,JSON.stringify({...receipt(2,[{...valid,flipped:[],unobserved:['77.join']}]),criteria:[{...criterion,status:'uncovered',coveredBy:[],allowed},{id:'77.independent',status:'untested',allowed:false,coveredBy:[]}]}));
    assert.match((await techniqueFindings(root,proof,{allowUncovered:true})).map(f=>f.message).join('\n'),/re-run okproof revert-check/i);
  }
  const empty = {...receipt(2,[]),changedSourceFiles:[],criteria:[{...criterion,status:'uncovered',coveredBy:[],allowed:true},{id:'77.independent',status:'untested',allowed:false,coveredBy:[]}],allowUncovered:true};
  writeFileSync(path,JSON.stringify(empty));
  assert.deepEqual(await techniqueFindings(root,proof),[]);
  assert.equal((await readAdversarialDetailed(root,proof,{ci:false})).evidence.get('77.join')?.byChange,undefined);
  writeFileSync(path,JSON.stringify({...empty,changedSourceFiles:['src/join.mjs'],criteria:empty.criteria.map(c=>({...c,status:'untested',allowed:false}))}));
  assert.deepEqual(await techniqueFindings(root,proof),[]);
});

test('a skipped or absent report is inconclusive and the uncovered allowance cannot hide it', { skip: !gitAvailable() }, (t) => {
  const root = mkdtempSync(join(tmpdir(),'okproof-revert-incomplete-'));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  const git = (...args: string[]) => { const r = spawnSync('git',['-c','commit.gpgsign=false',...args],{cwd:root,env,encoding:'utf8'}); assert.equal(r.status,0,r.stderr); };
  git('init','-q'); for(const dir of ['.okproof','src','test']) mkdirSync(join(root,dir));
  writeFileSync(join(root,'.okproof','77.md'),'## #77 Tokens\n- [ ] {#join} Join tokens with a separator.\n');
  writeFileSync(join(root,'src','join.mjs'), 'export const joinTokens=(a,b)=>a+b;\n');
  writeFileSync(join(root,'test','tokens.test.mjs'), `import {test} from 'node:test'; import assert from 'node:assert/strict'; import {joinTokens} from '../src/join.mjs'; test('joins tokens [okproof:77.join]',{skip:process.env.OKPROOF_SIDE==='reverted' && process.env.QA_MODE==='skip'},()=>assert.equal(joinTokens('blue','red'),'blue:red'));`);
  git('add','.okproof','src','test'); git('commit','-qm','base');
  writeFileSync(join(root,'src','join.mjs'),source); git('add','src');git('commit','-qm','head');
  // A real native skipped case, then an intentionally unavailable report on the reverted side.
  for(const mode of ['skip','missing','truncated','declared-mismatch','abort','identity-shift']) {
    // Portable Node wrapper preserves the native runner exit and report bytes.
    const wrapper=join(root,'capture.cjs');
    writeFileSync(wrapper, `const fs=require('node:fs');const {spawnSync}=require('node:child_process');const mode=${JSON.stringify(mode)};if(mode==='missing'&&process.env.OKPROOF_SIDE==='reverted')process.exit(1);const r=spawnSync(process.execPath,['--test','--test-reporter=junit','test/tokens.test.mjs'],{encoding:'utf8',env:{...process.env,QA_MODE:mode}});let xml=r.stdout;if(process.env.OKPROOF_SIDE==='reverted'){if(mode==='truncated')xml=xml.slice(0,xml.lastIndexOf('</testcase>'));if(mode==='declared-mismatch')xml=xml.replace('<testsuites>','<testsuites tests="99">');if(mode==='abort')xml=xml.replace('<testsuites','<testsuites aborted="true"');if(mode==='identity-shift')xml=xml.replace(/(file|classname)="[^"]+"/,'$1="different.test.mjs"');}fs.writeFileSync('results.xml',xml);process.exit(r.status??2);`);
    const r=spawnSync(process.execPath,[cli,'revert-check','--base','HEAD~1','--test',`node "${wrapper.replace(/\\/g,'/')}"`,'--results','results.xml','--issue','77','--allow-uncovered'],{cwd:root,env,encoding:'utf8'});
    assert.equal(r.status,1,mode+': '+r.stdout+r.stderr);
    const result=JSON.parse(readFileSync(join(root,'.okproof','revert-77.json'),'utf8'));
    assert.equal(result.criteria[0].status,'inconclusive'); assert.equal(result.criteria[0].allowed,false);
    assert.deepEqual(result.runs[0].flipped,[]);assert.deepEqual(result.runs[0].unobserved,['77.join']);assert.equal(result.runs[0].resultsMissing,['missing','truncated','declared-mismatch','abort'].includes(mode));
  }
});


test('revert-check accepts BOM CTRF and still treats incompleteness as inconclusive', { skip: !gitAvailable() }, (t) => {
  const root = mkdtempSync(join(tmpdir(), 'okproof-revert-bom-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const git = (...args: string[]) => { const r = spawnSync('git', ['-c', 'commit.gpgsign=false', ...args], { cwd: root, env, encoding: 'utf8' }); assert.equal(r.status, 0, r.stderr); };
  git('init', '-q');
  for (const dir of ['.okproof', 'src', 'test']) mkdirSync(join(root, dir));
  writeFileSync(join(root, '.okproof', '77.md'), '## #77 Tokens\n- [ ] {#join} Join tokens with a separator.\n');
  writeFileSync(join(root, 'src', 'join.mjs'), 'export const joinTokens=(a,b)=>a+b;\n');
  const name = 'joins tokens [okproof:77.join]';
  writeFileSync(join(root, 'test', 'tokens.test.mjs'), "import {test} from 'node:test'; import assert from 'node:assert/strict'; import {joinTokens} from '../src/join.mjs'; test(" + JSON.stringify(name) + ",()=>assert.equal(joinTokens('blue','red'),'blue:red'));");
  // Fixture reporter uses the native Node runner's real test events, with one known test.
  // The incomplete/aborted variants alter only metadata on the reverted side.
  for (const mode of ['plain', 'bom', 'incomplete', 'aborted']) {
    writeFileSync(join(root, 'test', 'reporter-' + mode + '.mjs'), `export default async function* (source) {
      const tests = [];
      for await (const event of source) {
        if ((event.type === 'test:pass' || event.type === 'test:fail') && event.data.name === ${JSON.stringify(name)}) {
          tests.push({ name: event.data.name, status: event.type === 'test:pass' ? 'passed' : 'failed', filePath: 'test/tokens.test.mjs' });
        }
      }
      const reverted = process.env.OKPROOF_SIDE === 'reverted';
      const mode = ${JSON.stringify(mode)};
      yield (mode === 'plain' ? '' : String.fromCharCode(0xfeff)) + JSON.stringify({ results: { tests, summary: { tests: reverted && mode === 'incomplete' ? tests.length + 1 : tests.length }, extra: { aborted: reverted && mode === 'aborted' } } });
    }`);
  }
  git('add', '.okproof', 'src', 'test'); git('commit', '-qm', 'base');
  writeFileSync(join(root, 'src', 'join.mjs'), source); git('add', 'src'); git('commit', '-qm', 'head');
  for (const mode of ['plain', 'bom', 'incomplete', 'aborted']) {
    const result = spawnSync(process.execPath, [cli, 'revert-check', '--base', 'HEAD~1', '--test', `node --test --test-reporter=./test/reporter-${mode}.mjs test/tokens.test.mjs > results.json`, '--results', 'results.json', '--issue', '77'], { cwd: root, env, encoding: 'utf8' });
    const complete = mode === 'plain' || mode === 'bom';
    assert.equal(result.status, complete ? 0 : 1, mode + ': ' + result.stdout + result.stderr);
    const receipt = JSON.parse(readFileSync(join(root, '.okproof', 'revert-77.json'), 'utf8'));
    assert.equal(receipt.criteria[0].status, complete ? 'covered' : 'inconclusive');
    assert.deepEqual(receipt.runs[0].flipped, complete ? ['77.join'] : []);
    assert.deepEqual(receipt.runs[0].unobserved, complete ? [] : ['77.join']);
    assert.equal(receipt.runs[0].resultsMissing, !complete);
  }
});
