// Advisory GitHub commit-signature audit for one exact PR revision. No PR source execution.
// GitHub service verification and account association are not authorship or legal assent.
import { appendFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
const API = 'https://api.github.com';
const MAX_COMMITS = 250;
const MAX_BYTES = 8 * 1024 * 1024;
const SHA = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;
const REPO = /^[A-Za-z0-9][A-Za-z0-9-]{0,38}\/[A-Za-z0-9._-]{1,100}$/;
const REASONS = new Set(['expired_key','not_signing_key','gpgverify_error','gpgverify_unavailable','unsigned','unknown_signature_type','no_user','unverified_email','bad_email','unknown_key','malformed_signature','invalid','valid']);
class AuditError extends Error { constructor(reason) { super(reason); this.reason = reason; } }
const refuse = reason => { throw new AuditError(reason); };
const isSha = x => typeof x === 'string' && (x.length === 40 || x.length === 64) && SHA.test(x);
const id = x => Number.isSafeInteger(x) && x > 0 ? x : undefined;
const isStamp = x => {
  if (typeof x !== 'string' || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?Z$/.test(x) || !x.endsWith('Z')) return false;
  const stamp = Date.parse(x);
  return Number.isFinite(stamp) && new Date(stamp).toISOString().slice(0,19) === x.slice(0,19);
};
function input(repo, number, expectedHead) {
  return typeof repo === 'string' && REPO.test(repo) && !['.','..'].includes(repo.split('/')[1]) && Number.isSafeInteger(number) && number > 0 && number <= 999999999 && isSha(expectedHead);
}
async function json(url, token, fetchImpl) {
  let response;
  try {
    response = await fetchImpl(url, { method:'GET', redirect:'error', signal:AbortSignal.timeout(10_000), headers:{accept:'application/vnd.github+json','x-github-api-version':'2022-11-28',...(token ? {authorization:`Bearer ${token}`} : {})} });
  } catch { refuse('api-unavailable'); }
  if (!response || response.status !== 200 || !response.body) refuse('api-unavailable');
  const reader=response.body.getReader(); const chunks=[]; let bytes=0;
  try {
    for (;;) {
      const {done,value}=await reader.read();
      if(done) break;
      bytes+=value.byteLength;
      if(bytes>MAX_BYTES) { await reader.cancel(); refuse('response-too-large'); }
      chunks.push(Buffer.from(value));
    }
  } catch (e) { if(e instanceof AuditError) throw e; refuse('api-unavailable'); }
  finally { reader.releaseLock(); }
  try { return JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(Buffer.concat(chunks,bytes))); }
  catch { return refuse('invalid-response'); }
}
function metadata(value, repo, number) {
  if(!value || value.number!==number || typeof value.base?.repo?.full_name!=='string' || value.base.repo.full_name.toLowerCase()!==repo.toLowerCase() || !isSha(value.head?.sha) || !isSha(value.base?.sha) || !Number.isSafeInteger(value.commits) || value.commits<1 || id(value.user?.id)===undefined) refuse('invalid-pr-metadata');
  return { head:value.head.sha, base:value.base.sha, count:value.commits, author:id(value.user.id) };
}
function classify(commit, authorId) {
  const v=commit.commit?.verification;
  let state='unavailable', reason='missing-or-inconsistent-verification';
  if(v && REASONS.has(v.reason)) {
    if(v.verified===true && v.reason==='valid' && isStamp(v.verified_at)) {state='verified';reason='valid';}
    else if(v.verified===false && v.reason!=='valid') {
      reason=v.reason;
      state=v.reason==='unsigned'?'unsigned':v.reason==='gpgverify_error'||v.reason==='gpgverify_unavailable'?'unavailable':'unverified';
    }
  }
  const a=id(commit.author?.id), c=id(commit.committer?.id);
  const relation=a===undefined||c===undefined?'unknown':a===authorId?(c===authorId?'both-pr-author':'author-only-pr-author'):(c===authorId?'committer-only-pr-author':'neither-pr-author');
  return {sha:commit.sha,state,reason,actorRelation:relation};
}
// `complete` means the exact commit list was observed, not that every signature verified.
export async function auditPr({repo,number,expectedHead,token,fetchImpl=fetch}) {
  if(!input(repo,number,expectedHead)) return {complete:false,reason:'invalid-input'};
  const url=`${API}/repos/${repo}/pulls/${number}`;
  try {
    const before=metadata(await json(url,token,fetchImpl),repo,number);
    if(before.head!==expectedHead) refuse('head-moved');
    if(before.count>MAX_COMMITS) refuse('commit-limit');
    const commits=new Map();
    for(let page=1;page<=Math.ceil(before.count/100);page++) {
      const batch=await json(`${url}/commits?per_page=100&page=${page}`,token,fetchImpl);
      if(!Array.isArray(batch)||batch.length!==Math.min(100,before.count-(page-1)*100)) refuse('incomplete-commits');
      for(const item of batch) {
        if(!item||!isSha(item.sha)||commits.has(item.sha)||!Array.isArray(item.parents)||item.parents.length>256||item.parents.some(p=>!isSha(p?.sha))) refuse('invalid-commit-list');
        commits.set(item.sha,{parents:item.parents.map(p=>p.sha),row:classify(item,before.author)});
      }
    }
    if(commits.size!==before.count||!commits.has(before.head)) refuse('incomplete-commits');
    // A paginated response must be one ancestry reachable from the exact head.
    const reachable=new Set(), pending=[before.head];
    while(pending.length) {
      const next=pending.pop();
      if(reachable.has(next)||!commits.has(next)) continue;
      reachable.add(next);
      pending.push(...commits.get(next).parents);
    }
    if(reachable.size!==commits.size) refuse('disconnected-commits');
    const after=metadata(await json(url,token,fetchImpl),repo,number);
    if(after.head!==before.head||after.base!==before.base||after.count!==before.count||after.author!==before.author) refuse('revision-moved');
    return {complete:true,repo,number,head:before.head,base:before.base,rows:[...commits.values()].map(x=>x.row)};
  } catch(e) { return {complete:false,reason:e instanceof AuditError?e.reason:'api-unavailable'}; }
}
export function formatSummary(result) {
  const lines=['## Advisory GitHub commit signature audit','','This reports GitHub service verification for the exact revision, not DCO, CLA or legal consent, code review, proof grading, or verified author assent. Account relations compare GitHub account IDs, not the actual signer. A persistent verification record may survive key expiration or revocation.'];
  if(!result.complete) return [...lines,'',`Audit incomplete: ${result.reason}. No verification total is claimed.`,''].join('\n');
  const counts={verified:0,unsigned:0,unverified:0,unavailable:0};
  for(const row of result.rows) counts[row.state]++;
  lines.push('',`PR #${result.number}: head \`${result.head}\`, base \`${result.base}\`. Complete commit list: ${result.rows.length}.`, '',`GitHub signature verified: ${counts.verified}; unsigned: ${counts.unsigned}; unverified: ${counts.unverified}; unavailable: ${counts.unavailable}.`,'','| Commit | Service status | Reason | Account relation to PR author |','| --- | --- | --- | --- |');
  for(const row of result.rows) lines.push(`| [${row.sha.slice(0,12)}](https://github.com/${result.repo}/commit/${row.sha}) | ${row.state} | ${row.reason} | ${row.actorRelation} |`);
  return [...lines,'','No merge, required check or contributor agreement decision is made.',''].join('\n');
}
export async function main(env=process.env) {
  if(env.GITHUB_REF!=='refs/heads/main'||env.GITHUB_EVENT_NAME!=='workflow_dispatch') return 2;
  const number=/^[1-9]\d{0,8}$/.test(env.PR_NUMBER??'')?Number(env.PR_NUMBER):NaN;
  const result=await auditPr({repo:env.GITHUB_REPOSITORY,number,expectedHead:env.EXPECTED_HEAD,token:env.GITHUB_TOKEN});
  const summary=formatSummary(result);
  if(env.GITHUB_STEP_SUMMARY) appendFileSync(env.GITHUB_STEP_SUMMARY,summary);
  else process.stdout.write(summary);
  return result.complete?0:2;
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href) main().then(code=>{process.exitCode=code;},()=>{process.stderr.write('Signature audit unavailable.\n');process.exitCode=2;});
