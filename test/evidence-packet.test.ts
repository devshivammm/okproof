import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createEvidencePacket } from '../src/evidence-packet.js';
const policy = {minLevel:2,strictAssertions:true,tagScope:'test',allowQuarantined:false,requireRedFirst:false,acceptManual:false,requireIssues:[],requireBase:false,refuseCommittedLedgers:true};
const entry=(id:string,verdict:string,text='SECRET café 工程')=>({id,text,verdict,tests:[]});
const ledger=(entries:unknown[])=>Buffer.from(JSON.stringify({schemaVersion:1,issue:'175',title:'secret title',entries,proven:false,run:{commit:'1'.repeat(40)},proof_sha256:'2'.repeat(64),results:[{path:'private/path',sha256:'3'.repeat(64)}]}));
const source=ledger([entry('175.1','met'),entry('175.2','untested'),entry('175.3','failed')]);
const render=(b=source,maxBytes=4096,prior?:unknown,p:unknown=policy)=>createEvidencePacket(b,p,maxBytes,prior);
test('packet is bounded, deterministic and priority ordered with recorded identity [okproof:175.1]',()=>{
 const text=render();const obj=JSON.parse(text);
 assert.equal(render(),text);
 assert.equal(Buffer.byteLength(text),text.length);
 assert.equal(obj.ledgerSha256,createHash('sha256').update(source).digest('hex'));
 assert.equal(obj.commit,'1'.repeat(40));assert.equal(obj.proofSha256,'2'.repeat(64));
 assert.equal(obj.advisory,true);
 assert.deepEqual(obj.entries.map((e:{id:string})=>e.id),['175.2','175.3','175.1']);
 assert.equal(obj.omissions.changedForBudget,0);
 assert.equal(obj.policyProvenance,'caller-supplied-not-ledger-verified');
 assert.ok(!/SECRET|secret title|private\/path/.test(text));
});
test('small byte budget keeps priority and declares omissions [okproof:175.2]',()=>{
 const large=ledger(Array.from({length:70},(_,i)=>entry(`175.${i+1}`,i===69?'failed':'met')));
 const full=render(large,64000);const cap=Math.floor(Buffer.byteLength(full)/2);
 const text=render(large,cap);const obj=JSON.parse(text);assert.ok(Buffer.byteLength(text)<=cap);
 assert.equal(obj.entries[0].id,'175.70');assert.ok(obj.omissions.changedForBudget>0);
 assert.equal(obj.entries.length+obj.omissions.changedForBudget,70);assert.throws(()=>render(large,16),/budget/i);
});
test('delta omits only unchanged entries and accounts for removed entries [okproof:175.3]',()=>{
 const prior=JSON.parse(render());
 const changed=ledger([entry('175.1','met'),entry('175.2','untested','changed'),entry('175.4','flaky')]);
 const obj=JSON.parse(render(changed,4096,prior));
 assert.deepEqual(obj.entries.map((e:{id:string})=>e.id),['175.2','175.4']);
 assert.equal(obj.omissions.unchangedAgainstPrior,1);assert.equal(obj.omissions.removedSincePrior,1);
 assert.equal(obj.baselineLedgerSha256,prior.ledgerSha256);
});
test('reject mismatched policy and partial or tampered prior [okproof:175.3]',()=>{
 const prior=JSON.parse(render());
 assert.throws(()=>render(source,4096,prior,{...policy,minLevel:3}),/prior/i);
 assert.throws(()=>render(source,4096,{...prior,omissions:{...prior.omissions,changedForBudget:1}}),/prior/i);
 assert.throws(()=>render(source,4096,{...prior,entries:[prior.entries[0],prior.entries[0]]}),/prior/i);
});
test('fails closed on invalid input and rejects duplicate criterion IDs [okproof:175.4]',()=>{
 assert.throws(()=>render(Buffer.from('{')),/ledger/i);
 assert.throws(()=>render(ledger([entry('175.1','untested'),entry('175.1','failed')])),/criterion/i);
 assert.throws(()=>render(source,4096,undefined,{...policy,secret:'DO NOT LEAK'}),/policy/i);
});
test('legacy identity is unknown, not derived [okproof:175.1]',()=>{
 const legacy=Buffer.from(JSON.stringify({issue:'175',title:'legacy',entries:[entry('175.1','untested')],proven:false}));
 const obj=JSON.parse(render(legacy));assert.equal(obj.commit,null);assert.equal(obj.proofSha256,null);
});

import { spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, readFileSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
const cli = fileURLToPath(new URL('../src/cli.js', import.meta.url));
const runExport = (...args: string[]) => spawnSync(process.execPath, [cli, 'export', ...args], { encoding: 'utf8' });

test('general export usage lists the separate evidence-packet contract [okproof:175.5]', () => {
 for (const args of [[], ['--format','csv']]) {
  const result=runExport(...args);assert.equal(result.status,2);assert.equal(result.stdout,'');
  assert.match(result.stderr,/Usage: okproof export --format csv\|xray\|stats\|metadata/);
  assert.match(result.stderr,/Usage: okproof export --format evidence-packet --max-bytes N --policy <policy\.json> \[--since <prior-packet\.json>\] <ledger\.json>/);
 }
});

test('CLI produces bounded packet and exact-byte digest without changing ledger [okproof:175.5]', t => {
 const dir=mkdtempSync(join(tmpdir(),'okproof-evidence-packet-'));
 t.after(()=>rmSync(dir,{recursive:true,force:true}));
 const l=join(dir,'ledger.json'), p=join(dir,'policy.json'), prior=join(dir,'packet.json');
 writeFileSync(l,source);writeFileSync(p,JSON.stringify(policy));
 const args=['--format','evidence-packet','--max-bytes','4096','--policy',p,l];
 const r=runExport(...args);assert.equal(r.status,0,r.stderr);assert.equal(r.stdout,render());
 assert.deepEqual(readFileSync(l),source);
 writeFileSync(prior,r.stdout);
 const d=runExport(...args,'--since',prior);assert.equal(d.status,0,d.stderr);
 assert.equal(JSON.parse(d.stdout).omissions.unchangedAgainstPrior,3);
 const legacy=runExport('--format','metadata',l);assert.equal(legacy.status,0,legacy.stderr);
 assert.ok(!legacy.stdout.includes('175.2'));
});
test('CLI rejects invalid combinations and inputs without output or input-path leaks [okproof:175.4]', t => {
 const dir=mkdtempSync(join(tmpdir(),'okproof-evidence-packet-'));
 t.after(()=>rmSync(dir,{recursive:true,force:true}));
 const l=join(dir,'ledger-private-canary.json'), p=join(dir,'policy-private-canary.json');
 writeFileSync(l,source);writeFileSync(p,JSON.stringify(policy));
 const base=['--format','evidence-packet','--max-bytes','4096','--policy',p,l];
 for(const args of [base.slice(0,-1),[...base,l],[...base,'--out',l],[...base,'--format','csv'],['--format','csv','--policy',p,l],['--format','evidence-packet','--max-bytes','1.1','--policy',p,l]]) {
  const r=runExport(...args);assert.equal(r.status,2,r.stderr);assert.equal(r.stdout,'');
  assert.doesNotMatch(r.stderr,/private-canary/);assert.deepEqual(readFileSync(l),source);
 }
 writeFileSync(p,'{ private-canary-secret');
 const bad=runExport(...base);assert.equal(bad.status,2);assert.equal(bad.stdout,'');assert.doesNotMatch(bad.stderr,/private-canary/);
});
test('packet input rejects symbolic links and malformed UTF-8 [okproof:175.4]', t => {
 const dir=mkdtempSync(join(tmpdir(),'okproof-evidence-packet-'));
 t.after(()=>rmSync(dir,{recursive:true,force:true}));
 const l=join(dir,'ledger.json'), p=join(dir,'policy.json'), link=join(dir,'link.json');
 writeFileSync(l,source);writeFileSync(p,JSON.stringify(policy));
 try {symlinkSync(l,link,'file');} catch (error) { if (process.platform==='win32' && (error as NodeJS.ErrnoException).code==='EPERM') {t.skip('Windows symlink privilege unavailable');return;} throw error;}
 const args=['--format','evidence-packet','--max-bytes','4096','--policy',p];
 const r=runExport(...args,link);assert.equal(r.status,2);assert.equal(r.stdout,'');
 writeFileSync(l,Buffer.concat([source,Buffer.from([0xff])]));
 const malformed=runExport(...args,l);assert.equal(malformed.status,2);assert.equal(malformed.stdout,'');
});

test('prior claimed digest cannot suppress a contradictory visible verdict [okproof:175.3]',()=>{
 const prior=JSON.parse(render());
 const row=prior.entries.find((e:{id:string})=>e.id==='175.3');
 Object.assign(row,{verdict:'met',reasonCode:'recorded-met',nextStepCode:'inspect-full-evidence'});
 const delta=JSON.parse(render(source,4096,prior));
 assert.deepEqual(delta.entries.map((e:{id:string;verdict:string})=>[e.id,e.verdict]),[['175.3','failed']]);
});
test('a prior packet with modified actual policy or false provenance is rejected [okproof:175.3]',()=>{
 const prior=JSON.parse(render());
 assert.throws(()=>render(source,4096,{...prior,policy:{...prior.policy,minLevel:3}}),/prior/i);
 assert.throws(()=>render(source,4096,{...prior,policyProvenance:'historical-verified'}),/prior/i);
});

import fsp, { rename, utimes, writeFile } from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import { evidencePacketFromFiles } from '../src/evidence-packet.js';

test('packet input opens the file before path inspection [okproof:175.4]', async t => {
 const dir=mkdtempSync(join(tmpdir(),'okproof-packet-open-first-'));
 t.after(()=>rmSync(dir,{recursive:true,force:true}));
 const l=join(dir,'ledger.json'), p=join(dir,'policy.json');
 writeFileSync(l,source);writeFileSync(p,JSON.stringify(policy));
 const originalOpen=fsp.open, originalLstat=fsp.lstat;
 let acquired=false, inspected=false;
 fsp.open=(async (...args:unknown[])=>{
   const handle=await Reflect.apply(originalOpen,fsp,args);
   if(args[0]===l) acquired=true;
   return handle;
 }) as typeof originalOpen;
 fsp.lstat=(async (...args:unknown[])=>{
   if(args[0]===l) {assert.ok(acquired,'path inspection must follow handle acquisition');inspected=true;}
   return Reflect.apply(originalLstat,fsp,args);
 }) as typeof originalLstat;
 syncBuiltinESMExports();
 try {assert.equal(await evidencePacketFromFiles(l,p,4096),render());assert.ok(acquired&&inspected);}
 finally {fsp.open=originalOpen;fsp.lstat=originalLstat;syncBuiltinESMExports();}
});

test('packet input rejects a real regular-file substitution after handle acquisition [okproof:175.4]', async t => {
 const dir=mkdtempSync(join(tmpdir(),'okproof-packet-identity-'));
 t.after(()=>rmSync(dir,{recursive:true,force:true}));
 const l=join(dir,'ledger.json'), p=join(dir,'policy.json'), replacement=join(dir,'replacement.json');
 writeFileSync(l,source);writeFileSync(p,JSON.stringify(policy));
 const substitute=ledger([entry('175.1','met'),entry('175.2','untested'),entry('175.9','failed')]);
 assert.equal(substitute.length,source.length);assert.notDeepEqual(substitute,source);writeFileSync(replacement,substitute);
 assert.equal(await evidencePacketFromFiles(l,p,4096),render());
 const original=fsp.open;
 let swapped=false;
 fsp.open=(async (...args:unknown[])=>{
   const handle=await Reflect.apply(original,fsp,args);
   if(!swapped && args[0]===l) {
     const stat=handle.stat.bind(handle);
     handle.stat=(async (...statArgs:unknown[])=>{
       if(!swapped) {swapped=true;await rename(l,join(dir,'original.json'));await rename(replacement,l);}
       return Reflect.apply(stat,handle,statArgs);
     }) as typeof handle.stat;
   }
   return handle;
 }) as typeof original;
 syncBuiltinESMExports();
 try {await assert.rejects(evidencePacketFromFiles(l,p,4096),/invalid input file/i);assert.equal(swapped,true);}
 finally {fsp.open=original;syncBuiltinESMExports();}
 assert.deepEqual(readFileSync(l),substitute);
 assert.equal(await evidencePacketFromFiles(l,p,4096),render(substitute));
});

test('packet input rejects in-place mutation during its bounded read [okproof:175.4]', async t => {
 const dir=mkdtempSync(join(tmpdir(),'okproof-packet-mutation-'));
 t.after(()=>rmSync(dir,{recursive:true,force:true}));
 const l=join(dir,'ledger.json'), p=join(dir,'policy.json');
 writeFileSync(l,source);writeFileSync(p,JSON.stringify(policy));
 const substitute=ledger([entry('175.1','met'),entry('175.2','untested'),entry('175.9','failed')]);
 assert.equal(substitute.length,source.length);assert.notDeepEqual(substitute,source);
 const original=fsp.open;
 let changed=false;
 fsp.open=(async (...args:unknown[])=>{
   const fh=await Reflect.apply(original,fsp,args);
   if(args[0]===l) {
     const read=fh.read.bind(fh);
     fh.read=(async (...readArgs:unknown[])=>{
       if(!changed) {changed=true;await writeFile(l,substitute);await utimes(l,1000000000,1000000000);}
       return Reflect.apply(read,fh,readArgs);
     }) as typeof fh.read;
   }
   return fh;
 }) as typeof original;
 syncBuiltinESMExports();
 try {await assert.rejects(evidencePacketFromFiles(l,p,4096),/invalid input file/i);assert.equal(changed,true);}
 finally {fsp.open=original;syncBuiltinESMExports();}
 assert.deepEqual(readFileSync(l),substitute);
});

test('Windows non-file path syntax is rejected before any filesystem operation [okproof:175.4]', async () => {
 // Exercise the platform-specific lexical guard on every runner. No device or
 // remote path is opened; the wrappers fail if any filesystem call is attempted.
 const originalOpen=fsp.open, originalLstat=fsp.lstat;
 const platform=Object.getOwnPropertyDescriptor(process,'platform')!;
 let calls=0;
 const unexpected=async()=>{calls++;throw new Error('unexpected filesystem access');};
 fsp.open=unexpected as unknown as typeof originalOpen;
 fsp.lstat=unexpected as unknown as typeof originalLstat;
 Object.defineProperty(process,'platform',{...platform,value:'win32'});
 syncBuiltinESMExports();
 try {
   for(const input of [String.raw`\\.\pipe\fixture`,String.raw`\\?\GLOBALROOT\fixture`,String.raw`\\example.invalid\pipe\fixture`,String.raw`C:\fixture\NUL.json`,String.raw`C:\fixture\ledger.json:stream`]) {
     await assert.rejects(evidencePacketFromFiles(input,'policy.json',4096),/invalid input file/i);
   }
   assert.equal(calls,0);
 } finally {
   fsp.open=originalOpen;fsp.lstat=originalLstat;
   Object.defineProperty(process,'platform',platform);syncBuiltinESMExports();
 }
});

test('packet inputs refuse directories and FIFOs without reading or hanging [okproof:175.4]', async t => {
 const dir=mkdtempSync(join(tmpdir(),'okproof-packet-nonregular-'));
 t.after(()=>rmSync(dir,{recursive:true,force:true}));
 const p=join(dir,'policy.json'), fifo=join(dir,'fifo.json');
 writeFileSync(p,JSON.stringify(policy));
 await assert.rejects(evidencePacketFromFiles(dir,p,4096),/invalid input file/i);
 await assert.rejects(evidencePacketFromFiles(join(dir,'missing.json'),p,4096),/invalid input file/i);
 if(process.platform==='win32') return;
 const make=spawnSync('mkfifo',[fifo],{encoding:'utf8'});
 if(make.error && (make.error as NodeJS.ErrnoException).code==='ENOENT') {t.diagnostic('mkfifo unavailable');return;}
 assert.equal(make.status,0,make.stderr);
 const r=spawnSync(process.execPath,[cli,'export','--format','evidence-packet','--max-bytes','4096','--policy',p,fifo],{encoding:'utf8',timeout:30000});
 assert.ifError(r.error);assert.equal(r.status,2);assert.equal(r.stdout,'');
});
