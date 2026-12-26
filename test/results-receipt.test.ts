import { test } from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync, randomBytes } from 'node:crypto';
import { mkdtemp, writeFile, readFile, symlink, rm, truncate } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const cli = fileURLToPath(new URL('../src/cli.js', import.meta.url));
const commit = 'a'.repeat(40);
const nonce = randomBytes(24).toString('base64url');
test('receipt CLI authenticates exact bytes only with independently expected key, commit and nonce', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'okproof-receipt-'));
  try {
    const keys = generateKeyPairSync('ed25519');
    const other = generateKeyPairSync('ed25519');
    const file = join(dir,'report.xml'), key = join(dir,'private.pem'), pub = join(dir,'public.pem'), wrong = join(dir,'other.pem'), receipt = join(dir,'receipt.json');
    await writeFile(file, Buffer.from([0xef,0xbb,0xbf,60,120,47,62]));
    await writeFile(key, keys.privateKey.export({type:'pkcs8',format:'pem'}), {mode:0o600});
    await writeFile(pub, keys.publicKey.export({type:'spki',format:'pem'}));
    await writeFile(wrong, other.publicKey.export({type:'spki',format:'pem'}));
    const run = (...args:string[]) => spawnSync(process.execPath,[cli,'results-receipt',...args],{encoding:'utf8'});
    const sign = (out = receipt, input = file) => run('sign',input,'--key',key,'--commit',commit,'--nonce',nonce,'--out',out);
    const verify = (input=file, keyPath=pub, sha=commit, challenge=nonce, proof=receipt) => run('verify',input,'--key',keyPath,'--commit',sha,'--nonce',challenge,'--receipt',proof);
    const signed = sign(); assert.equal(signed.status,0,signed.stderr);
    assert.equal(verify().status,0);
    assert.notEqual(sign().status,0,'existing receipt must never be overwritten');
    assert.notEqual(verify(file,wrong).status,0);
    assert.notEqual(verify(file,pub,'b'.repeat(40)).status,0);
    assert.notEqual(verify(file,pub,randomBytes(24).toString('base64url')).status,0);
    assert.notEqual(verify(file,pub,commit,nonce,join(dir,'missing')).status,0);
    await writeFile(file,'<x/>');
    assert.notEqual(verify().status,0,'BOM removal changes signed bytes');
    const linked = join(dir,'linked.xml');
    try {
      await symlink(file,linked,'file');
      assert.notEqual(sign(join(dir,'should-not-exist'),linked).status,0);
    } catch (e) { if (!['EPERM','EACCES'].includes((e as NodeJS.ErrnoException).code ?? '')) throw e; }
    await truncate(file,51*1024*1024);
    assert.notEqual(sign(join(dir,'too-big')).status,0);
    await writeFile(file,Buffer.from([0xef,0xbb,0xbf,60,120,47,62]));
    assert.equal(verify().status,0);
    const original = await readFile(receipt,'utf8');
    const encoded = JSON.parse(original);
    await writeFile(receipt,JSON.stringify({...encoded,unexpected:true})+'\n');
    assert.notEqual(verify().status,0);
    encoded.signature = 'A'.repeat(86);
    await writeFile(receipt,JSON.stringify(encoded)+'\n');
    assert.notEqual(verify().status,0);
  } finally { await rm(dir,{recursive:true,force:true}); }
});

test('Playwright reporter opt-in signs its fresh CTRF and fails visibly on stale output or invalid key', async () => {
  const { default: Reporter } = await import('../src/playwright.js');
  const dir = await mkdtemp(join(tmpdir(),'okproof-receipt-pw-'));
  try {
    const keys = generateKeyPairSync('ed25519');
    const key = join(dir,'key.pem'), pub = join(dir,'pub.pem'), resultsFile = join(dir,'results.json'), out = join(dir,'receipt.json');
    await writeFile(key,keys.privateKey.export({type:'pkcs8',format:'pem'}),{mode:0o600});
    await writeFile(pub,keys.publicKey.export({type:'spki',format:'pem'}));
    const run = async (output:string, receiptPath:string, privatePath:string) => {
      const r = new Reporter({dir,github:false,resultsFile:output,receipt:{key:privatePath,commit,nonce,out:receiptPath}} as never);
      r.onBegin({});
      r.onTestEnd({title:'neutral check',titlePath:()=>['','test','neutral check'],id:'test'}, {status:'passed',retry:0,duration:10,attachments:[],steps:[{category:'expect'}]});
      return r.onEnd();
    };
    await run(resultsFile,out,key);
    const v = spawnSync(process.execPath,[cli,'results-receipt','verify',resultsFile,'--key',pub,'--commit',commit,'--nonce',nonce,'--receipt',out],{encoding:'utf8'});
    assert.equal(v.status,0,v.stderr);
    const before = await readFile(out);
    assert.deepEqual(await run(resultsFile,out,key),{status:'failed'});
    assert.deepEqual(await readFile(out),before);
    const missing = join(dir,'missing-receipt');
    assert.deepEqual(await run(join(dir,'invalid-key-result'),missing,join(dir,'missing-key')),{status:'failed'});
    await assert.rejects(readFile(missing),{code:'ENOENT'});
  } finally { await rm(dir,{recursive:true,force:true}); }
});
