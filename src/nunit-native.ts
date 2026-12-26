// Bounded explicit NUnit 3/4 native test-result XML reader, not JUnit
// or discovery XML. Structural case identity comes from the producer;
// suite summaries, diagnostics and parent assertions are not case evidence.
import { createHash } from 'node:crypto';
import { decodeEntities, MAX_RESULTS_BYTES, oneLine } from './junit.js';
import type { TestOutcome } from './ledger.js';
import { withMarkerTags } from './pytest-marker.js';
import type { ResultsMeta } from './results-meta.js';

export const NUNIT_FORMAT = 'nunit' as const;
const MAX_ELEMENTS = 100_000;
const MAX_DEPTH = 64;
const MAX_ATTR = 4096;
const MAX_ID = 256;
const NAME = /[A-Za-z_][A-Za-z0-9_.-]*/y;
const SPACE = /[\t\r\n ]/;
const STATES = new Set(['Runnable','Explicit','Skipped','Ignored','NotRunnable']);
const RESULTS = ['Passed','Failed','Inconclusive','Skipped'] as const;
type Result = typeof RESULTS[number];
type Counts = Record<Result,number>;
interface Element { name: string; attrs: Map<string,string>; children: Element[] }
const emptyCounts = (): Counts => ({Passed:0,Failed:0,Inconclusive:0,Skipped:0});
function fail(message: string): never { throw new Error('NUnit: ' + message); }
function required(e: Element, key: string): string {
  const v=e.attrs.get(key); if(v===undefined || v==='') fail('missing '+key+' attribute.'); return v;
}
function id(v:string):string {
  if(v.length>MAX_ID || /[\u0000-\u0020\u007f]/.test(v)) fail('invalid bounded case identity.');
  return v;
}
function count(v:string|undefined, what:string):number {
  if(v===undefined || !/^\d{1,9}$/.test(v)) fail('missing or invalid '+what+' count.');
  return Number(v);
}
function result(e:Element):Result {
  const v=required(e,'result');
  if(!(RESULTS as readonly string[]).includes(v)) fail('unsupported native result.');
  return v as Result;
}
function validEntities(text:string):void {
  if(/&(?!amp;|lt;|gt;|apos;|quot;|#\d{1,7};|#x[0-9a-fA-F]{1,6};)/.test(text)) fail('unsupported or malformed XML entity.');
  for(const m of text.matchAll(/&#(x[0-9a-fA-F]{1,6}|\d{1,7});/g)){
    const v=m[1]!, cp=Number.parseInt(v.startsWith('x')?v.slice(1):v,v.startsWith('x')?16:10);
    if(!(cp===9 || cp===10 || cp===13 || (cp>=0x20&&cp<=0xd7ff)||(cp>=0xe000&&cp<=0xfffd)||(cp>=0x10000&&cp<=0x10ffff))) fail('invalid XML character reference.');
  }
}
function attribute(text:string):string {
  if(text.length>MAX_ATTR || /[<\u0000]/.test(text)) fail('malformed or oversized XML attribute.');
  validEntities(text); return decodeEntities(text);
}
const structural = new Set(['test-run','test-suite','test-case','properties']);
/** Deliberately strict unqualified XML subset; no DTDs/entities, no external
 * resources, no recovery of broken structure into a passing testcase. */
function xmlTree(text:string):Element {
  if(text.length>MAX_RESULTS_BYTES) fail('report exceeds the buffered size limit.');
  text=text.replace(/^\uFEFF/,'');
  if(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(text)) fail('invalid raw XML control character.');
  let i=0, elements=0, prologue=false;
  let root:Element|undefined;
  const stack:Element[]=[];
  const ws=()=>{while(i<text.length&&SPACE.test(text[i]!))i++;};
  const name=()=>{NAME.lastIndex=i;const m=NAME.exec(text);if(!m || m[0].length>MAX_ID)fail('malformed XML name.');i=NAME.lastIndex;return m[0];};
  while(i<text.length){
    if(text[i]!=='<'){
      const end=text.indexOf('<',i), next=end<0?text.length:end;
      const segment=text.slice(i,next);
      if((stack.length===0 || structural.has(stack.at(-1)!.name))&&segment.trim()!=='') fail('unexpected XML structural text.');
      validEntities(segment);i=next;continue;
    }
    if(text.startsWith('<!--',i)){
      const end=text.indexOf('-->',i+4);
      if(end<0 || text.slice(i+4,end).includes('--')) fail('malformed XML comment.');
      i=end+3;continue;
    }
    if(text.startsWith('<![CDATA[',i)){
      if(!stack.length || structural.has(stack.at(-1)!.name))fail('CDATA outside diagnostic content.');
      const end=text.indexOf(']]>',i+9);if(end<0)fail('unfinished XML CDATA.');i=end+3;continue;
    }
    if(text.startsWith('<?',i)){
      if(prologue || root || !/^<\?xml(?:[\t\r\n ]|\?>)/.test(text.slice(i,i+16)))fail('unsupported XML processing instruction.');
      const end=text.indexOf('?>',i+2);if(end<0)fail('unfinished XML declaration.');
      prologue=true;i=end+2;continue;
    }
    if(text.startsWith('<!',i))fail('DTD and additional XML declarations are unsupported.');
    i++;
    if(text[i]==='/'){
      i++;const q=name();ws();
      if(text[i++]!=='>'||stack.pop()?.name!==q)fail('unmatched XML closing element.');
      continue;
    }
    const q=name();
    if(++elements>MAX_ELEMENTS || stack.length>=MAX_DEPTH)fail('XML structure exceeds safety bounds.');
    const attrs=new Map<string,string>();let self=false;
    for(;;){
      const pre=i;ws();
      if(text[i]==='>'){i++;break;}
      if(text.startsWith('/>',i)){i+=2;self=true;break;}
      if(pre===i||attrs.size>=64)fail('XML attributes are malformed or exceed safety bounds.');
      const a=name();ws();
      if(a==='xmlns'||attrs.has(a)||text[i++]!=='=')fail('namespace, missing or repeated XML attribute.');
      ws();const quote=text[i++];if(quote!=='"'&&quote!=="'")fail('unquoted XML attribute.');
      const end=text.indexOf(quote,i);if(end<0||end-i>MAX_ATTR)fail('unfinished or oversized XML attribute.');
      attrs.set(a,attribute(text.slice(i,end)));i=end+1;
    }
    const e:Element={name:q,attrs,children:[]};
    const parent=stack.at(-1);
    if(parent){
      if(q==='test-run'||(q==='test-suite'&&!['test-run','test-suite'].includes(parent.name))||(q==='test-case'&&parent.name!=='test-suite'))fail('misplaced native test result element.');
      parent.children.push(e);
    }else{
      if(root)fail('multiple XML roots.');
      root=e;
    }
    if(!self)stack.push(e);
  }
  if(!root || stack.length)fail('incomplete XML document.');
  if(root.name!=='test-run')fail('expected the native test-run root.');
  return root;
}

/** Format refusal only. A native test-run must never fall through to JUnit. */
export function hasNunitRoot(text:string):boolean {
  const head=text.replace(/^\uFEFF/,'');
  let i=0;
  while(i<head.length){
    while(SPACE.test(head[i]??''))i++;
    if(head.startsWith('<?',i)||head.startsWith('<!--',i)){
      const token=head.startsWith('<?',i)?'?>':'-->', end=head.indexOf(token,i+2);
      if(end<0)return false;i=end+token.length;continue;
    }
    return /^<test-run(?=[\t\r\n />])/.test(head.slice(i,i+12));
  }
  return false;
}
function claims(e:Element):string[] {
  const groups=e.children.filter(c=>c.name==='properties');
  if(groups.length>1)fail('repeated testcase property container.');
  const ids=new Set<string>();
  for(const p of groups[0]?.children??[]){
    if(p.name!=='property')continue;
    if(!['okproof','okproof.id','okproof.ids'].includes(p.attrs.get('name')??'')) continue;
    const values=required(p,'value').trim().split(/[\s,]+/);
    if(values.length>128||values.some(v=>!/^([\w-]+\.[a-z0-9-]+)$/.test(v)))fail('malformed explicit criterion property.');
    for(const v of values)ids.add(v);
  }
  return [...ids];
}
function checkCounts(e:Element, counts:Counts):void {
  const actual=RESULTS.reduce((n,r)=>n+counts[r],0);
  if(count(e.attrs.get('total'),'total')!==actual)fail('declared total does not match observed leaf cases.');
  for(const r of RESULTS)if(count(e.attrs.get(r.toLowerCase()),r)!==counts[r])fail('declared status count disagrees with observed leaf cases.');
  const expected=result(e);
  if(expected==='Passed'&&(counts.Failed>0||(e.attrs.get('label')??'')!==''||e.children.some(c=>c.name==='failure'||c.name==='reason')))fail('passing run/suite contradicts native execution detail.');
  if(expected==='Skipped'&&(counts.Passed>0||counts.Failed>0||counts.Inconclusive>0))fail('skipped run/suite contains passing cases.');
  // A parent-only failure (setup/teardown/assembly error) must not vanish
  // merely because some individual case reports appear successful.
  const site=e.attrs.get('site');
  if(expected==='Failed'&&(counts.Failed===0||(site!==undefined&&site!==''&&site!=='Child')))fail('run or suite has a failure not represented by its completed child results.');
  if(expected==='Inconclusive'&&counts.Inconclusive===0)fail('run or suite has an unrepresented inconclusive result.');
}
export function parseNunit(text:string):{outcomes:TestOutcome[];meta:ResultsMeta}{
  const root=xmlTree(text), runId=id(required(root,'id'));
  const outcomes:TestOutcome[]=[];
  const identities=new Set<string>();
  let expanded=0;
  const walk=(suite:Element, ancestors:string[]):Counts=>{
    const counts=emptyCounts();
    const methodIds=suite.attrs.get('type')==='ParameterizedMethod'?claims(suite):[];
    for(const e of suite.children){
      if(e.name==='test-suite'){
        const suiteName=oneLine(required(e,'name'));
        if(ancestors.reduce((n,v)=>n+v.length+3,0)+suiteName.length>10_000)fail('expanded suite path exceeds the safety bound.');
        const inner=walk(e,[...ancestors,suiteName]);
        for(const r of RESULTS)counts[r]+=inner[r];
      }else if(e.name==='test-case'){
        const caseId=id(required(e,'id'));
        if(identities.has(caseId))fail('duplicate testcase identity.');
        identities.add(caseId);
        const reported=result(e), runstate=required(e,'runstate');
        if(!STATES.has(runstate))fail('unsupported testcase runstate.');
        if(reported==='Passed'&&(!['Runnable','Explicit'].includes(runstate)||(e.attrs.get('label')??'')!==''||e.children.some(c=>c.name==='failure'||c.name==='reason')))fail('reported pass contradicts native testcase execution state.');
        const label=e.attrs.get('label')??'';
        const status=runstate==='NotRunnable'||label==='Invalid'?'not-runnable':reported==='Passed'?'passed':reported==='Failed'?'failed':reported==='Inconclusive'?'inconclusive':'skipped';
        // Native method-level properties are attached to ParameterizedMethod
        // rather than every row; inherit only for its explicitly related cases.
        if(methodIds.length && (e.attrs.get('methodname')!==suite.attrs.get('name') || (suite.attrs.get('classname')!==undefined && e.attrs.get('classname')!==suite.attrs.get('classname'))))fail('parameterized property on an unrelated testcase.');
        const title=withMarkerTags(oneLine(required(e,'name')),[...new Set([...claims(e),...methodIds])]);
        const classname=e.attrs.get('classname'), full=oneLine(required(e,'fullname'));
        const suiteName=ancestors.join(' > ');
        const evidence=oneLine('NUnit: '+reported+' ('+runstate+(label?', '+label:'')+'); '+full);
        expanded+=title.length+suiteName.length+evidence.length+(classname?.length??0);
        if(title.length>10_000||suiteName.length>10_000||evidence.length>10_000||expanded>MAX_RESULTS_BYTES)fail('expanded testcase evidence exceeds the safety bound.');
        const asserts=e.attrs.get('asserts');
        outcomes.push({title,status,evidence,...(classname?{classname:oneLine(classname)}:{}),...(suiteName?{suite:suiteName}:{}),
          ...(asserts!==undefined?{assertions:count(asserts,'case assertions')}:{}),
          nativeCaseDigest:createHash('sha256').update(JSON.stringify([NUNIT_FORMAT,runId,caseId])).digest('hex')});
        counts[reported]++;
      }
    }
    checkCounts(suite,counts);
    return counts;
  };
  const counts=walk(root,[]);
  // testcasecount is discovery metadata and can legitimately exceed selected
  // executed rows; only native total/status counts establish completeness.
  const declared=RESULTS.reduce((n,r)=>n+counts[r],0);
  return {outcomes,meta:{format:NUNIT_FORMAT,testcases:outcomes.length,declared,truncated:[]}};
}
