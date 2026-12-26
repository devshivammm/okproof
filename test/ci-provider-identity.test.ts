import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, writeFile, rm } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { cleanEnv } from './helpers/clean-env.js';
import { runIdentity } from '../src/results-merge.js';
import { parseLedgerText } from '../src/ledger.js';
import { parseProof } from '../src/proof.js';
import { criteriaHash } from '../src/verify/ledger.js';
import { recordedIdentity } from '../src/build-identity.js';

const sha = 'a'.repeat(40);
const uuid = '12345678-1234-1234-1234-123456789abc';
const providers: [string, Record<string,string>][] = [
 ['gitlab-ci', { GITLAB_CI: 'true', CI_SERVER_HOST: 'git.example.com', CI_PROJECT_ID: '45', CI_PROJECT_PATH: 'group/project', CI_PIPELINE_ID: '67', CI_JOB_ID: '89', CI_COMMIT_SHA: sha }],
 ['azure-pipelines', { TF_BUILD: 'True', SYSTEM_COLLECTIONID: uuid, BUILD_REPOSITORY_ID: uuid, BUILD_REPOSITORY_PROVIDER: 'TfsGit', BUILD_BUILDID: '67', SYSTEM_JOBID: uuid, SYSTEM_JOBATTEMPT: '2', BUILD_SOURCEVERSION: sha }],
 ['circleci', { CIRCLECI: 'true', CIRCLE_PROJECT_ID: uuid, CIRCLE_PIPELINE_ID: uuid, CIRCLE_WORKFLOW_ID: uuid, CIRCLE_WORKFLOW_JOB_ID: uuid, CIRCLE_SHA1: sha }],
 ['bitbucket-pipelines', { BITBUCKET_PIPELINE_UUID: '{'+uuid+'}', BITBUCKET_STEP_UUID: '{'+uuid+'}', BITBUCKET_REPO_UUID: '{'+uuid+'}', BITBUCKET_BUILD_NUMBER: '67', BITBUCKET_STEP_RUN_NUMBER: '2', BITBUCKET_COMMIT: sha }],
];
const cli = fileURLToPath(new URL('../src/cli.js', import.meta.url));

for (const [provider, vars] of providers) {
 test(provider+' records exact claimed identity, not tested-build authority', async () => {
   const env = { ...vars, OKPROOF_CI_PROVIDER: provider };
   const run = runIdentity(env);
   const ci = run.ci!;
   assert.equal(ci.provider, provider);
   assert.equal(ci.state, 'ready');
   assert.equal(ci.source, 'environment');
   assert.equal(ci.commit, sha);
   assert.ok(ci.runId && ci.repository && ci.jobId);
   assert.equal(run.commit, undefined);
   assert.deepEqual(recordedIdentity(undefined, env), { source: 'none' });
   const root = await mkdtemp(join(tmpdir(),'okproof-ci-identity-'));
   try {
     await mkdir(join(root,'.okproof'));
     await writeFile(join(root,'.okproof','9.md'),'## #9 Demo\n- [ ] A user can sign in with a password\n');
     await writeFile(join(root,'results.xml'),'<testsuite name="suite"><properties><property name="okproof.commit" value="'+sha+'"/></properties><testcase name="sign in [okproof:9.1]" classname="c" assertions="1"/></testsuite>');
     const runCli = (...args: string[]) => spawnSync(process.execPath,[cli,...args],{cwd:root,encoding:'utf8',env:cleanEnv(env)});
     const ingest = runCli('ingest','--results','results.xml');
     assert.equal(ingest.status,0,ingest.stderr+ingest.stdout);
     const ledger = JSON.parse(await readFile(join(root,'.okproof','ledger-9.json'),'utf8'));
     assert.deepEqual(ledger.run.ci,ci);
     assert.equal(parseLedgerText(JSON.stringify(ledger)).ok,true);
     assert.equal(parseLedgerText(JSON.stringify({...ledger,run:{...ledger.run,ci:{...ci,source:'attested'}}})).ok,false);
     assert.equal(parseLedgerText(JSON.stringify({...ledger,run:{...ledger.run,ci:{...ci,provider:{toString:null}}}})).ok,false);
     const gate = runCli('gate','--results','results.xml','--expect-commit',sha,'--json');
     assert.equal(gate.status,0,gate.stderr+gate.stdout);
     assert.deepEqual(JSON.parse(gate.stdout).ciIdentity,ci);
     const wrong = runCli('gate','--results','results.xml','--expect-commit','b'.repeat(40),'--json');
     assert.equal(wrong.status,1,wrong.stderr+wrong.stdout);
     // A same-run-looking receipt with correct proof hash cannot earn E3 from provider claims.
     const proof = parseProof('## #9 Demo\n- [ ] {E3} A user can sign in with a password\n');
     await writeFile(join(root,'.okproof','9.md'),'## #9 Demo\n- [ ] {E3} A user can sign in with a password\n');
     await writeFile(join(root,'.okproof','diff-9.json'),JSON.stringify({ criteriaHash:criteriaHash(proof), produced:{ runId:ci.runId, runAttempt:ci.runAttempt ?? '1', repository:ci.repository, sha }, criteria:[{id:'9.1',status:'proven-by-change'}] }));
     const attempted = runCli('gate','--results','results.xml','--json');
     assert.equal(attempted.status,1,attempted.stderr+attempted.stdout);
     assert.equal(JSON.parse(attempted.stdout).dirs[0].ledgers[0].criteria[0].level,2);
     // Results without an embedded commit must not borrow the provider claim.
     await writeFile(join(root,'results.xml'),'<testsuite name="suite"><testcase name="sign in [okproof:9.1]" classname="c" assertions="1"/></testsuite>');
     const unknown = runCli('gate','--results','results.xml','--expect-commit',sha,'--json');
     assert.equal(JSON.parse(unknown.stdout).dirs[0].ledgers[0].criteria[0].verdict,'wrong-build');
     const doctor = runCli('doctor','--no-network','--json');
     assert.match(JSON.parse(doctor.stdout).checks.find((c:any)=>c.id==='ci-identity').message,/environment claim/i);
   } finally { await rm(root,{recursive:true,force:true}); }
 });
 test(provider+' unselected identity is not accepted and does not fall back to git', () => {
   const run=runIdentity(vars);
   assert.equal(run.ci!.state,'opt-in-required');
   assert.equal(run.commit,undefined);
 });
}
test('generic CI and spoofed fields alone do not become ready', () => {
 assert.equal(runIdentity({CI:'true'}).ci,undefined);
 assert.equal(runIdentity({OKPROOF_CI_PROVIDER:'gitlab-ci',CI_COMMIT_SHA:sha}).ci!.state,'incomplete');
 assert.equal(runIdentity({...providers[0]![1],CIRCLECI:'true',OKPROOF_CI_PROVIDER:'gitlab-ci'}).ci!.state,'ambiguous');
});
test('Bitbucket PR and merge queue trigger commits are not checked-out commit claims', () => {
 const env={...providers[3]![1], OKPROOF_CI_PROVIDER:'bitbucket-pipelines'};
 for (const extra of [{BITBUCKET_PR_ID:'1'},{BITBUCKET_MERGE_QUEUE_PR_IDS:'1,2'}]) {
 const run=runIdentity({...env,...extra});
 assert.equal(run.ci!.state,'incomplete');
 assert.equal(run.ci!.commit,undefined);
 assert.equal(run.ci!.triggerCommit,sha);
 }
});

test('invalid, missing and unrelated provider fields cannot gain identity readiness', () => {
 const [provider, vars] = providers[0]!;
 const env={...vars,OKPROOF_CI_PROVIDER:provider};
 for (const extra of [{CI_PIPELINE_ID:''},{CI_COMMIT_SHA:'abc1234'},{CI_SERVER_HOST:'https://credentials@host/path'},{CI_JOB_ID:'0'}]) {
   const ci=runIdentity({...env,...extra}).ci!;
   assert.equal(ci.state,'incomplete');
   assert.doesNotMatch(JSON.stringify(ci),/credentials/);
 }
 assert.equal(runIdentity({OKPROOF_CI_PROVIDER:'unknown-secret'}).ci!.provider,'unknown');
 assert.equal(runIdentity({...env,GITHUB_ACTIONS:'true'}).ci!.state,'ambiguous');
 assert.equal(runIdentity({...vars,GITHUB_ACTIONS:'true',GITHUB_RUN_ID:'123',GITHUB_SHA:sha}).id,'123');
});
test('GitLab and Azure PR source and merge revisions remain distinct', () => {
 const merge='b'.repeat(40);
 const gitlab=runIdentity({...providers[0]![1],OKPROOF_CI_PROVIDER:'gitlab-ci',CI_MERGE_REQUEST_EVENT_TYPE:'merged_result',CI_COMMIT_SHA:merge,CI_MERGE_REQUEST_SOURCE_BRANCH_SHA:sha}).ci!;
 const azure=runIdentity({...providers[1]![1],OKPROOF_CI_PROVIDER:'azure-pipelines',BUILD_REASON:'PullRequest',BUILD_SOURCEVERSION:merge,SYSTEM_PULLREQUEST_SOURCECOMMITID:sha}).ci!;
 for (const ci of [gitlab,azure]) {
  assert.equal(ci.state,'ready');
  assert.equal(ci.commit,merge);
  assert.equal(ci.triggerCommit,sha);
 }
});

test('Azure non-Git and undocumented provider tokens cannot supply commit claims', () => {
 const env={...providers[1]![1],OKPROOF_CI_PROVIDER:'azure-pipelines'};
 for (const provider of ['Svn','TfsVersionControl','Bitbucket','unrelated']) {
  const ci=runIdentity({...env,BUILD_REPOSITORY_PROVIDER:provider}).ci!;
  assert.equal(ci.state,'incomplete');
  assert.equal(ci.commit,undefined);
 }
});
