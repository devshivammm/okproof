// Explicit JUnit Platform OTR 0.2.0 reader; not generic OTR or TestNG attempt evidence.
import { createHash } from 'node:crypto';
import { readOtrXml, type OtrElement as Element } from './otr-xml.js';
import { oneLine } from './junit.js';
import { claimedCriteria } from './proof.js';
import { MAX_TESTS_PER_ENTRY } from './result-limits.js';
import type { TestOutcome } from './ledger.js';
import type { ResultsMeta } from './results-meta.js';
export const JUNIT_OTR_FORMAT = 'junit-otr' as const;
const CORE='https://schemas.opentest4j.org/reporting/core/0.2.0';
const EVENTS='https://schemas.opentest4j.org/reporting/events/0.2.0';
const HIERARCHY='https://schemas.opentest4j.org/reporting/hierarchy/0.2.0';
const JUNIT='https://schemas.junit.org/open-test-reporting';
const JAVA='https://schemas.opentest4j.org/reporting/java/0.2.0';
const EXT='https://testng.org/otr/experimental/0.1.0';
// Bound report-wide expansion from repeated ancestry in addition to XML input and per-node limits.
const MAX_ANCESTRY_TAG_WORK=200_000, MAX_ANCESTRY_CHARS=8*1024*1024;
function fail(reason:string):never { throw new Error('JUnit Platform OTR: '+reason); }
const is=(e:Element|undefined,ns:string,name:string)=>e?.ns===ns && e.name===name;
function child(e:Element,ns:string,name:string,required=false):Element|undefined {
  const xs=e.children.filter(x=>is(x,ns,name));
  if(xs.length>1 || (required&&xs.length!==1)) fail('missing or repeated '+name+'.');
  return xs[0];
}
function attr(e:Element,k:string):string {const v=e.attrs.get(k);if(!v)fail('missing '+k+'.');return v;}
function value(e:Element):string {
  if(e.children.length || !e.text || e.text.length>4096 || /[\u0000-\u001f\u007f]/.test(e.text)) fail('invalid metadata value.');
  return e.text;
}
function eventId(s:string):string {if(!/^[1-9]\d{0,15}$/.test(s))fail('invalid event identity.');return s;}
function time(s:string):number {if(!/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?(?:Z|[+-]\d\d:\d\d)$/.test(s)||!Number.isFinite(Date.parse(s)))fail('invalid timestamp.');return Date.parse(s);}
function directOnly(e:Element,names:string[],ns=CORE):void {
  for(const c of e.children)if(c.ns!==ns || !names.includes(c.name))fail('unsupported child '+c.name+'.');
}
function reportStatus(e:Element):string {
  const result=child(e,CORE,'result',true)!;
  const raw=attr(result,'status');
  if(raw==='SUCCESSFUL'){
    // Native successful terminal results are empty. Any detail is unsupported
    // here, including a reason or Throwable implying non-success. Independent
    // reported attachments do not participate in this check or grant proof.
    if(result.children.length)fail('contradictory or unsupported SUCCESSFUL terminal result details.');
    return 'passed';
  }
  if(raw==='FAILED'||raw==='ERRORED')return 'failed';
  if(raw==='SKIPPED'||raw==='ABORTED')return 'skipped';
  return fail('unsupported result status.');
}
interface Node {kind:'TEST'|'CONTAINER'; title:string; uid:string; clazz?:string; tags:Set<string>; tagChars:number; ancestors:Set<string>; suite:string; start:number; last:number; open:number; ended:boolean; depth:number; parent?:Node}
function tagClaims(v:string):string[] {
  // Accept only a complete explicit requirement tag; never arbitrary text or embedded tag fragments.
  return /^(?:okproof:[\w-]+\.[a-z0-9-]+(?:#(?:[0-9a-f]{8}|[0-9a-f]{4}))?)$/.test(v)?[v]:[];
}
export function parseJUnitOtr(text:string):{outcomes:TestOutcome[];meta:ResultsMeta} {
  const root=readOtrXml(text,fail,e=>is(e,CORE,'tag')||is(e,JUNIT,'uniqueId')||is(e,JUNIT,'type'));
  const eventView=is(root,EVENTS,'events'), hierarchy=is(root,HIERARCHY,'execution');
  if(!eventView&&!hierarchy)fail('expected JUnit Platform OTR 0.2.0 event or hierarchy root.');
  // Evidence fields found in unrecognized positions cannot silently contradict a recognized result.
  function visit(e:Element,p?:Element):void {
    if(e.ns===EXT)fail('TestNG-specific extension is not JUnit Platform evidence.');
    const node=!!p&&(p.ns===EVENTS&&['started','finished','reported'].includes(p.name)||p.ns===HIERARCHY&&['root','child'].includes(p.name));
    if(e.ns===EVENTS && e!==root && (p!==root||!['started','finished','reported'].includes(e.name))) fail('misplaced event.');
    if(e.ns===HIERARCHY && e!==root && !(e.name==='root'&&p===root)&&!(e.name==='child'&&p?.ns===HIERARCHY&&['root','child'].includes(p.name)))fail('misplaced hierarchy node.');
    if(is(e,CORE,'metadata')&&!(node&&p?.name!=='finished'&&p?.name!=='reported'))fail('misplaced metadata.');
    if(is(e,CORE,'result')&&!(node&&p?.name!=='started'&&p?.name!=='reported'))fail('misplaced result.');
    if((is(e,JUNIT,'uniqueId')||is(e,JUNIT,'type')||is(e,CORE,'tags'))&&!is(p,CORE,'metadata'))fail('misplaced identity/type/tags.');
    if(is(e,CORE,'tag')&&!is(p,CORE,'tags'))fail('misplaced tag.');
    for(const c of e.children)visit(c,e);
  }
  visit(root);
  const uids=new Set<string>(), outcomes:TestOutcome[]=[];
  let ancestryTagWork=0, ancestryChars=0;
  function chargeAncestry(tags:number,chars:number):void {
    ancestryTagWork+=tags; ancestryChars+=chars;
    if(ancestryTagWork>MAX_ANCESTRY_TAG_WORK||ancestryChars>MAX_ANCESTRY_CHARS)fail('aggregate ancestry expansion exceeds safety bounds.');
  }
  function make(e:Element,start:number,parent?:Node):Node{
    if(parent&&(parent.kind!=='CONTAINER'||parent.ended||start<parent.start))fail('invalid parent lifecycle.');
    if((parent?.depth??0)>=64)fail('hierarchy exceeds depth limit.');
    const metadata=child(e,CORE,'metadata',true)!;
    const uid=value(child(metadata,JUNIT,'uniqueId',true)!);
    if(uid!==uid.trim()||uids.has(uid))fail('duplicate or malformed JUnit unique identity.');
    uids.add(uid);
    const kind=value(child(metadata,JUNIT,'type',true)!);
    if(kind!=='TEST'&&kind!=='CONTAINER')fail('unsupported JUnit descriptor type.');
    if(!parent&&kind!=='CONTAINER')fail('root must be a container.');
    const title=oneLine(attr(e,'name'));
    const ts=child(metadata,CORE,'tags');
    const tags=new Set<string>(); let tagChars=0;
    if(ts){directOnly(ts,['tag']);for(const tag of ts.children){for(const c of tagClaims(value(tag))){
      if(!tags.has(c)){tags.add(c);tagChars+=c.length+5;}
      if(tags.size>4096)fail('oversized ancestry metadata.');
    }}}
    // Calculate conservative costs from cached lengths/counts BEFORE allocating
    // an ancestor set or suite string. Even a small input cannot cause repeated
    // expansion across an unbounded number of descendants.
    const inheritedTags=parent?parent.ancestors.size+parent.tags.size:0;
    const inheritedChars=parent?parent.suite.length+parent.title.length+parent.tagChars+6:0;
    chargeAncestry(inheritedTags+tags.size,inheritedChars+tagChars+title.length);
    if(inheritedTags>4096||inheritedChars>16384)fail('oversized ancestry metadata.');
    const ancestors=new Set(parent?[...parent.ancestors,...parent.tags]:[]);
    const suite=parent?[parent.suite,parent.title,...[...parent.tags].map(x=>'['+x+']')].filter(Boolean).join(' > '):'';
    const src=child(e,CORE,'sources');
    const method=src&&child(src,JAVA,'methodSource');
    const clazz=method?.attrs.get('className');
    const n:Node={kind,title,uid,clazz,tags,tagChars,ancestors,suite,start,last:start,open:0,ended:false,depth:(parent?.depth??0)+1,parent};
    if(parent)parent.open++;
    return n;
  }
  function finish(n:Node,status:string,end:number):void{
    if(n.ended||n.open!==0||end<n.last)fail('incomplete or out-of-order lifecycle.');
    n.ended=true;
    if(n.parent){n.parent.open--;n.parent.last=Math.max(n.parent.last,end);}
    if(n.kind==='CONTAINER'){if(status!=='passed')fail('non-successful container leaves execution completeness unknown.');return;}
    if(outcomes.length>=MAX_TESTS_PER_ENTRY)fail('too many test outcomes.');
    const own=new Set(claimedCriteria(n.title));
    const tags=[...n.tags].filter(t=>!n.ancestors.has(t)&&!own.has(t.slice('okproof:'.length)));
    const title=[n.title,...tags.map(x=>'['+x+']')].join(' ');
    const nativeCaseDigest=createHash('sha256').update(JSON.stringify([JUNIT_OTR_FORMAT,n.uid])).digest('hex');
    outcomes.push({title,status,nativeCaseDigest,...(n.clazz?{classname:oneLine(n.clazz)}:{}),...(n.suite?{suite:n.suite}:{})});
  }
  if(eventView){
    const byId=new Map<string,Node>(); let infrastructure=false; let started=false;
    for(const e of root.children){
      if(is(e,CORE,'infrastructure')){if(infrastructure||started)fail('misplaced infrastructure.');infrastructure=true;continue;}
      if(e.ns!==EVENTS)fail('unsupported execution event.');
      started=true;
      const id=eventId(attr(e,'id')), at=time(attr(e,'time'));
      if(e.name==='started'){
        directOnly(e,['metadata','sources','attachments']);
        if(byId.has(id))fail('duplicate event identity.');
        const pid=e.attrs.get('parentId'), parent=pid===undefined?undefined:byId.get(eventId(pid));
        if(pid!==undefined&&!parent)fail('missing event parent.');
        byId.set(id,make(e,at,parent));
      }else{
        const n=byId.get(id); if(!n||n.ended||at<n.last)fail('unknown, closed or out-of-order event identity.');
        if(e.name==='reported'){directOnly(e,['attachments']);child(e,CORE,'attachments',true);n.last=at;}
        else if(e.name==='finished'){directOnly(e,['result','attachments']);child(e,CORE,'attachments');finish(n,reportStatus(e),at);}
        else fail('unsupported event.');
      }
    }
    if([...byId.values()].some(n=>!n.ended))fail('unfinished execution event.');
  }else{
    let infrastructure=false,started=false;
    function walk(e:Element,parent?:Node):void{
      for(const c of e.children)if(!(c.ns===CORE&&['metadata','sources','result','attachments'].includes(c.name))&&!is(c,HIERARCHY,'child'))fail('unsupported hierarchy child.');
      const start=time(attr(e,'start'));
      const duration=attr(e,'duration');
      if(!/^PT(?:\d+H)?(?:\d+M)?(?:\d+(?:\.\d+)?S)?$/.test(duration)||duration==='PT')fail('invalid duration.');
      const m=/^PT(?:(\d+)H)?(?:(\d+)M)?(?:(\d+(?:\.\d+)?)S)?$/.exec(duration)!;
      const elapsed=(Number(m[1]??0)*3600+Number(m[2]??0)*60+Number(m[3]??0))*1000;
      if(!Number.isFinite(elapsed)||elapsed>Number.MAX_SAFE_INTEGER)fail('invalid duration.');
      const n=make(e,start,parent);
      for(const c of e.children)if(is(c,HIERARCHY,'child'))walk(c,n);
      child(e,CORE,'attachments');
      // Date.parse rounds sub-millisecond timestamps down; permit only that rounding.
      if(start+elapsed+1<n.last)fail('child ends after its container duration.');
      finish(n,reportStatus(e),Math.max(start+elapsed,n.last));
    }
    for(const e of root.children){
      if(is(e,CORE,'infrastructure')){if(infrastructure||started)fail('misplaced infrastructure.');infrastructure=true;continue;}
      if(!is(e,HIERARCHY,'root'))fail('unsupported hierarchy root child.');
      started=true;walk(e);
    }
  }
  if(!outcomes.length)fail('report contains no test outcomes.');
  return {outcomes,meta:{format:JUNIT_OTR_FORMAT,testcases:outcomes.length,truncated:[]}};
}
