import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
const root = fileURLToPath(new URL('../../', import.meta.url));
const audit = await import(pathToFileURL(join(root, 'scripts/pr-signature-audit.mjs')).href);
const repo = 'okproof/okproof';
const sha = (n: number) => n.toString(16).padStart(40, '0');
const base = 'f'.repeat(40);
const at = '2026-12-26T11:22:33Z';
const valid = { verified: true, reason: 'valid', verified_at: at, signature: 'PRIVATE_SIGNATURE', payload: 'PRIVATE_PAYLOAD' };
function meta(n: number, extra = {}) {
  return { number: 7, commits: n, head: { sha: sha(n) }, base: { sha: base, repo: { full_name: repo } }, user: { id: 42 }, ...extra };
}
function row(i: number, verification: unknown = valid, extra = {}) {
  return { sha: sha(i), parents: [{ sha: i === 1 ? base : sha(i - 1) }], author: { id: 42 }, committer: { id: 42 }, commit: { verification, message: 'PRIVATE_MESSAGE', author: { email: 'PRIVATE_EMAIL' } }, ...extra };
}
function api(n: number, rows: unknown[] = Array.from({length:n},(_,i)=>row(i+1)), first = meta(n), last = first) {
  let reads = 0;
  const calls: string[] = [];
  const fetchImpl = async (url: string, opts: RequestInit) => {
    calls.push(url);
    assert.equal(opts.redirect, 'error');
    const u = new URL(url);
    assert.equal(u.origin, 'https://api.github.com');
    assert.equal(u.pathname, u.search ? `/repos/${repo}/pulls/7/commits` : `/repos/${repo}/pulls/7`);
    const body = u.search ? rows.slice((Number(u.searchParams.get('page'))-1)*100,Number(u.searchParams.get('page'))*100) : ++reads === 1 ? first : last;
    return new Response(JSON.stringify(body), {status:200});
  };
  return { fetchImpl, calls };
}
const run = (n: number, fetchImpl: unknown) => audit.auditPr({repo, number:7, expectedHead:sha(n), fetchImpl});
test('a valid GitHub record is distinct from legal consent; summary never includes raw data', async () => {
  const r = await run(1, api(1).fetchImpl);
  assert.equal(r.complete,true);
  assert.equal(r.rows[0].state,'verified');
  assert.equal(r.rows[0].actorRelation,'both-pr-author');
  const summary = audit.formatSummary(r);
  assert.match(summary,/GitHub.*signature/i);
  assert.match(summary,/not.*(?:CLA|legal consent)/i);
  assert.doesNotMatch(summary,/PRIVATE_|@example|Bearer|payload/i);
});
test('unsigned, invalid, unknown identity and different committer are never upgraded', async () => {
  const rows = [row(1,{verified:false,reason:'unsigned',verified_at:null}),row(2,{verified:false,reason:'unknown_key',verified_at:null}),row(3,valid,{author:null}),row(4,valid,{committer:{id:99,type:'Bot'}}),row(5,{verified:true,reason:'invalid',verified_at:at}),row(6,null)];
  const r=await run(6,api(6,rows).fetchImpl);
  assert.equal(r.complete,true);
  assert.deepEqual(r.rows.map((x:{state:string})=>x.state),['unsigned','unverified','verified','verified','unavailable','unavailable']);
  assert.equal(r.rows[2].actorRelation,'unknown');
  assert.equal(r.rows[3].actorRelation,'author-only-pr-author');
});
test('pagination includes exact head and complete unique reachable commit list', async () => {
  const a=api(201); const r=await run(201,a.fetchImpl);
  assert.equal(r.complete,true); assert.equal(r.rows.length,201);
  assert.equal(a.calls.length,5);
  assert.ok(a.calls[3].includes('page=3'));
});
test('expected head mismatch, base movement, missing, duplicate, disconnected and capped commit lists cannot report complete',async()=>{
  const cases=[api(2,undefined,meta(2,{head:{sha:sha(99)}})),api(2,undefined,meta(2),meta(2,{base:{sha:sha(99),repo:{full_name:repo}}})),api(2,[row(1)]),api(2,[row(1),row(1)]),api(2,[row(1),row(3)]),api(2,[row(1),row(2,valid,{parents:[{sha:base}]})]),api(251)];
  for(const a of cases){const n=a===cases.at(-1)?251:2;const r=await run(n,a.fetchImpl);assert.equal(r.complete,false);assert.equal(r.rows,undefined);assert.doesNotMatch(audit.formatSummary(r),/PRIVATE_/);}
});
test('API failures and response substitution are unavailable, not unsigned or verified', async()=>{
  for(const fetchImpl of [async()=>new Response('privatebody',{status:403}),async()=>new Response('privatebody',{status:429}),async()=>new Response('privatebody',{status:302}),async()=>{throw new Error('PRIVATE_TOKEN')},async()=>new Response('not-json')]){
    const r=await run(1,fetchImpl);assert.equal(r.complete,false);assert.equal(r.rows,undefined);assert.doesNotMatch(audit.formatSummary(r),/PRIVATE_TOKEN|privatebody/);
  }
  const wrong=api(1,undefined,meta(1,{number:8}));assert.equal((await run(1,wrong.fetchImpl)).complete,false);
});
test('workflow is manual, main-only, read-only and never checks out PR head', async()=>{
  const y=await readFile(join(root,'.github/workflows/pr-signature-audit.yml'),'utf8');
  assert.match(y,/workflow_dispatch:/);assert.match(y,/github\.ref == 'refs\/heads\/main'/);assert.match(y,/contents: read/);assert.match(y,/pull-requests: read/);
  assert.match(y,/ref: \$\{\{ github\.sha \}\}/);assert.match(y,/persist-credentials: false/);assert.doesNotMatch(y,/pull_request_target|pull_request:|:\s*write\b|secrets\./);
});
test('exact final head and repository must agree, and main-only entry point refuses other refs', async()=>{
  const moved=api(1,undefined,meta(1),meta(1,{head:{sha:sha(2)}}));
  assert.equal((await run(1,moved.fetchImpl)).reason,'revision-moved');
  const wrong=api(1,undefined,meta(1,{base:{sha:base,repo:{full_name:'another/repo'}}}));
  assert.equal((await run(1,wrong.fetchImpl)).complete,false);
  assert.equal(await audit.main({GITHUB_REF:'refs/heads/topic',GITHUB_EVENT_NAME:'workflow_dispatch'}),2);
  assert.equal(await audit.main({GITHUB_REF:'refs/heads/main',GITHUB_EVENT_NAME:'pull_request'}),2);
});
test('credentials go only to fixed GitHub API and never appear in summary',async()=>{
  const a=api(1);const token='PRIVATE_TOKEN';
  const fetchImpl=async(url:string,opts:RequestInit)=>{
    assert.equal(new URL(url).origin,'https://api.github.com');
    assert.equal(new Headers(opts.headers).get('authorization'),'Bearer '+token);
    return a.fetchImpl(url,opts);
  };
  const r=await audit.auditPr({repo,number:7,expectedHead:sha(1),token,fetchImpl});
  assert.equal(r.complete,true);assert.doesNotMatch(audit.formatSummary(r),/PRIVATE_TOKEN|Bearer/);
});

test('invalid calendar verification timestamps cannot claim verified, and malformed commit SHA is refused', async()=>{
  const badTimestamp={...valid,verified_at:'2026-02-30T00:00:00Z'};
  const r=await run(1,api(1,[row(1,badTimestamp)]).fetchImpl);
  assert.equal(r.complete,true);
  assert.equal(r.rows[0].state,'unavailable');
  const badSha=api(1,[row(1,valid,{sha:sha(1)+'\n'})]);
  assert.equal((await run(1,badSha.fetchImpl)).complete,false);
});
