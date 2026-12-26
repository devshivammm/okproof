import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, symlink, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { trackedResultWarnings } from '../src/results-provenance.js';

test('tracked result advisory rebases a working-directory alias but does not follow an untracked report leaf to an indexed file', async t => {
  const dir=await mkdtemp(join(tmpdir(),'okproof-tracked-alias-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const root=join(dir,'physical-repo'), alias=join(dir,'repo-alias');
  await mkdir(join(root,'result'),{recursive:true});
  const selected=join(root,'result','a[1].xml');
  await writeFile(selected,'<testsuite/>');
  const git=(...args:string[])=> {
    const r=spawnSync('git',args,{cwd:root,encoding:'utf8'});
    assert.equal(r.status,0,r.stderr);
  };
  git('init','-q'); git('add','--','result/a[1].xml');
  assert.equal(trackedResultWarnings([selected],root).length,1);
  try { await symlink(root,alias,process.platform==='win32'?'junction':'dir'); }
  catch(e) { if(['EPERM','EACCES'].includes((e as NodeJS.ErrnoException).code??''))return t.skip('directory alias unavailable'); throw e; }
  const aliased=join(alias,'result','a[1].xml');
  const warnings=trackedResultWarnings([aliased],alias);
  assert.equal(warnings.length,1,'Git returns a physical root while the report retains the working-directory alias');
  assert.ok(warnings[0]!.includes('result/a[1].xml'));
  const ordinary=join(alias,'result','untracked.xml');
  await writeFile(ordinary,'<testsuite/>');
  assert.deepEqual(trackedResultWarnings([ordinary],alias),[]);
  if(process.platform!=='win32') {
    const backslash=join(alias,'result\\a[1].xml');
    await writeFile(backslash,'<testsuite/>');
    assert.deepEqual(trackedResultWarnings([backslash],alias),[],'literal POSIX backslash is not a separator');
    git('add','--','result\\a[1].xml');
    assert.equal(trackedResultWarnings([backslash],alias).length,1);
  }

  const link=join(alias,'result','linked.xml');
  try { await symlink(selected,link,'file'); }
  catch(e) { if(['EPERM','EACCES'].includes((e as NodeJS.ErrnoException).code??'')){t.diagnostic('leaf symlink unavailable');return;} throw e; }
  assert.deepEqual(trackedResultWarnings([link],alias),[],'selected untracked symlink must not inherit target index membership');
});
