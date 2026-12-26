import { test } from 'node:test';
import assert from 'node:assert/strict';
import fsp, { mkdtemp, rename, rm, symlink, writeFile, readFile } from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import { generateKeyPairSync } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readResultsFile } from '../src/results-file.js';
import { signResultsReceipt } from '../src/results-receipt.js';

test('result preflight is bound to the opened file identity without dropping explicit regular symlink support', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'okproof-file-identity-'));
  t.after(() => rm(dir,{recursive:true,force:true}));
  const path = join(dir,'report.xml'), replacement = join(dir,'replacement.xml');
  await writeFile(path,'<testsuite/>'); await writeFile(replacement,'<testsuite name="substitute"/>');
  assert.equal(await readResultsFile(path),'<testsuite/>');
  const original = fsp.open;
  let swapped = false;
  fsp.open = (async (...args: unknown[]) => {
    if (!swapped && args[0] === path) {
      swapped=true; await rename(path,join(dir,'original.xml')); await rename(replacement,path);
    }
    return Reflect.apply(original,fsp,args);
  }) as typeof original;
  syncBuiltinESMExports();
  try {
    await assert.rejects(readResultsFile(path),/changed while it was being opened/i);
    assert.equal(swapped,true);
  } finally { fsp.open=original; syncBuiltinESMExports(); }
  assert.equal(await readResultsFile(path),'<testsuite name="substitute"/>');
  const link=join(dir,'explicit.xml');
  try { await symlink(path,link,'file'); }
  catch(e) { if (['EPERM','EACCES'].includes((e as NodeJS.ErrnoException).code??'')) { t.diagnostic('symlink creation unavailable'); return; } throw e; }
  assert.equal(await readResultsFile(link),'<testsuite name="substitute"/>');
});

test('existing receipt reader independently rejects a replaced leaf before publishing a signature', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'okproof-receipt-identity-'));
  t.after(() => rm(dir,{recursive:true,force:true}));
  const path=join(dir,'report.xml'), replacement=join(dir,'replacement.xml'), key=join(dir,'key.pem'), out=join(dir,'receipt.json');
  await writeFile(path,'<testsuite/>'); await writeFile(replacement,'<testsuite name="substitute"/>');
  await writeFile(key,generateKeyPairSync('ed25519').privateKey.export({type:'pkcs8',format:'pem'}),{mode:0o600});
  const original=fsp.open;
  let swapped=false;
  fsp.open=(async (...args: unknown[]) => {
    if(!swapped && args[0]===path) {
      swapped=true; await rename(path,join(dir,'original.xml')); await rename(replacement,path);
    }
    return Reflect.apply(original,fsp,args);
  }) as typeof original;
  syncBuiltinESMExports();
  try {
    await assert.rejects(signResultsReceipt(path,{key,commit:'a'.repeat(40),nonce:'A'.repeat(24),out}),/Invalid receipt input file/);
    assert.equal(swapped,true);
    await assert.rejects(readFile(out),{code:'ENOENT'});
  } finally { fsp.open=original; syncBuiltinESMExports(); }
});
