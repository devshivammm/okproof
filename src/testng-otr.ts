// Experimental consumer for TestNG OTR extension 0.1.0, not a generic OTR reader.
// The producer's run-scoped node/attempt identities, not display text or order,
// establish its reported history. No external entities, schemas or attachments
// are loaded. The input is buffered and bounded by the existing results limits.
import { createHash } from 'node:crypto';
import { decodeEntities, MAX_RESULTS_BYTES, oneLine } from './junit.js';
import type { TestOutcome } from './ledger.js';
import { MAX_TESTS_PER_ENTRY } from './ledger.js';
import { MAX_RETRY_HISTORY, retryHistoryForStatus, type RetryAttempt } from './retry-history.js';
import type { ResultsMeta } from './results-meta.js';

export const TESTNG_OTR_FORMAT = 'testng-otr' as const;
const CORE = 'https://schemas.opentest4j.org/reporting/core/0.2.0';
const EVENTS = 'https://schemas.opentest4j.org/reporting/events/0.2.0';
const HIERARCHY = 'https://schemas.opentest4j.org/reporting/hierarchy/0.2.0';
const EXT = 'https://testng.org/otr/experimental/0.1.0';
const JAVA = 'https://schemas.opentest4j.org/reporting/java/0.2.0';
const MAX_ELEMENTS = 50_000;
const MAX_DEPTH = 64;
const MAX_ATTRIBUTE = 4096;
const MAX_ID = 256;

function fail(reason: string): never { throw new Error('TestNG OTR: ' + reason); }
interface Element { ns: string; name: string; qname: string; attrs: Map<string, string>; children: Element[]; namespaces: Map<string,string> }
const children = (e: Element, ns: string, name: string) => e.children.filter(c => c.ns === ns && c.name === name);
function child(e: Element, ns: string, name: string, required = false): Element | undefined {
  const found = children(e, ns, name);
  if (found.length > 1 || (required && found.length !== 1)) fail('missing or repeated ' + name + ' element.');
  return found[0];
}
const get = (e: Element, key: string) => e.attrs.get(key);
function required(e: Element, key: string): string {
  const v = get(e, key);
  if (v === undefined || v === '') fail('missing ' + key + ' attribute.');
  return v;
}
function identity(value: string): string {
  if (!value || value.length > MAX_ID || /[\u0000-\u0020\u007f]/.test(value)) fail('invalid bounded identity.');
  return value;
}
function timestamp(value: string): number {
  if (!/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?(?:Z|[+-]\d\d:\d\d)$/.test(value)) fail('invalid timestamp.');
  const n = Date.parse(value);
  if (!Number.isFinite(n)) fail('invalid timestamp.');
  return n;
}
function bool(value: string | undefined): boolean {
  if (value === 'true' || value === '1') return true;
  if (value === 'false' || value === '0') return false;
  return fail('invalid boolean metadata.');
}
function ordinal(value: string | undefined): number {
  if (!value || !/^[1-9]\d{0,2}$/.test(value)) fail('invalid attempt ordinal.');
  const n = Number(value);
  if (n > MAX_RETRY_HISTORY) fail('attempt history exceeds the supported bound.');
  return n;
}

const QNAME = /[A-Za-z_][A-Za-z0-9_.-]*(?::[A-Za-z_][A-Za-z0-9_.-]*)?/y;
const SPACE = /[\t\r\n ]/;
function decode(value: string): string {
  if (value.length > MAX_ATTRIBUTE || /[<\u0000]/.test(value) ||
      /&(?!amp;|lt;|gt;|apos;|quot;|#\d{1,7};|#x[0-9a-fA-F]{1,6};)/.test(value)) fail('malformed or oversized XML attribute.');
  return decodeEntities(value);
}

// Bounded structural XML subset: namespace-aware, no DTD, only a single closed
// document; comments, CDATA and arbitrary text cannot create element metadata.
function xmlTree(text: string): Element {
  if (text.length > MAX_RESULTS_BYTES) fail('report exceeds the buffered size limit.');
  text = text.replace(/^\uFEFF/, '');
  let index = 0, count = 0;
  const stack: Element[] = [];
  let root: Element | undefined;
  const ws = () => { while (index < text.length && SPACE.test(text[index]!)) index++; };
  const qname = () => {
    QNAME.lastIndex = index;
    const m = QNAME.exec(text);
    if (!m) fail('malformed XML qualified name.');
    index = QNAME.lastIndex;
    if (m[0].length > MAX_ID) fail('XML qualified name exceeds the bound.');
    return m[0];
  };
  while (index < text.length) {
    if (text[index] !== '<') {
      const end = text.indexOf('<', index);
      const next = end < 0 ? text.length : end;
      if (stack.length === 0 && text.slice(index, next).trim() !== '') fail('text outside the XML root.');
      index = next; continue;
    }
    if (text.startsWith('<!--', index) || text.startsWith('<![CDATA[', index) || text.startsWith('<?', index)) {
      const comment = text.startsWith('<!--', index), cdata = text.startsWith('<![CDATA[', index);
      if (cdata && stack.length === 0) fail('CDATA outside the XML root.');
      if (!comment && !cdata && (root !== undefined || !/^<\?xml(?:[\t\r\n ]|\?>)/.test(text.slice(index, index+16)))) fail('unsupported processing instruction.');
      const endText = comment ? '-->' : cdata ? ']]>' : '?>';
      const end = text.indexOf(endText, index + (comment ? 4 : cdata ? 9 : 2));
      if (end < 0) fail('unfinished XML markup.');
      index = end + endText.length; continue;
    }
    if (text.startsWith('<!', index)) fail('DTD and XML declarations other than the XML prologue are unsupported.');
    index++;
    if (text[index] === '/') {
      index++;
      const q = qname(); ws();
      if (text[index++] !== '>' || stack.pop()?.qname !== q) fail('unmatched closing element.');
      continue;
    }
    const q = qname();
    if (++count > MAX_ELEMENTS || stack.length >= MAX_DEPTH) fail('XML structure exceeds safety bounds.');
    const ns = new Map(stack.at(-1)?.namespaces ?? []);
    const attrs = new Map<string,string>();
    let self = false;
    for (;;) {
      const beforeSpace=index; ws();
      if (text[index] === '>') { index++; break; }
      if (text.startsWith('/>', index)) { index += 2; self = true; break; }
      if (index===beforeSpace) fail('XML attributes must be separated by whitespace.');
      if (attrs.size >= 64) fail('too many XML attributes.');
      const key = qname(); ws();
      if (attrs.has(key) || text[index++] !== '=') fail('malformed or duplicate XML attribute.');
      ws();
      const quote = text[index++];
      if (quote !== '"' && quote !== "'") fail('unquoted XML attribute.');
      const end = text.indexOf(quote, index);
      if (end < 0 || end - index > MAX_ATTRIBUTE) fail('unfinished or oversized XML attribute.');
      const value = decode(text.slice(index, end));
      index = end + 1; attrs.set(key, value);
      if (key === 'xmlns') ns.set('', value);
      else if (key.startsWith('xmlns:')) ns.set(key.slice(6), value);
    }
    if (ns.size>32) fail('too many XML namespace bindings.');
    const colon = q.indexOf(':');
    const pref = colon < 0 ? '' : q.slice(0, colon);
    const name = colon < 0 ? q : q.slice(colon+1);
    if (pref && !ns.has(pref)) fail('unbound XML namespace.');
    const node: Element = { qname:q, ns:ns.get(pref) ?? '', name, attrs, children:[], namespaces:ns };
    const parent=stack.at(-1);
    if (parent) parent.children.push(node);
    else {
      if (root) fail('multiple XML roots.');
      root=node;
    }
    if (!self) stack.push(node);
  }
  if (!root || stack.length) fail('incomplete XML document.');
  // Recognized evidence fields must occur only in their documented structural
  // position. A second hidden attempt/outcome cannot be silently discarded.
  const visit=(e:Element,parent?:Element)=>{
    const is=(ns:string,name:string)=>parent?.ns===ns && parent.name===name;
    if(e.ns===EXT){
      if(e.name==='run' && !is(CORE,'infrastructure')) fail('misplaced run identity.');
      if(e.name==='node' && !is(CORE,'metadata')) fail('misplaced node identity.');
      if((e.name==='attempt'||e.name==='outcome'||e.name==='configurations') && !is(CORE,'attachments')) fail('misplaced attempt, outcome or configuration evidence.');
    }
    if(e.ns===EVENTS && e!==root && !(parent===root && ['started','reported','finished'].includes(e.name))) fail('misplaced event element.');
    if(e.ns===HIERARCHY && e!==root && !(e.name==='root' && parent===root) && !(e.name==='child' && parent?.ns===HIERARCHY && ['root','child'].includes(parent.name))) fail('misplaced hierarchy element.');
    for(const c of e.children)visit(c,e);
  };
  visit(root);
  return root;
}

interface LogicalNode {
  id: string; parentId?: string; kind: string; title: string; classname?: string;
  attempts: Element[]; outcome?: Element; result?: string; finished: boolean; childrenOpen: number; configFailed?: number; lastEventTime?: number;
}
const KINDS = new Set(['SUITE','TEST','CLASS','INVOCATION','CONFIGURATION']);
const finalStatus = new Map([['SUCCESS','SUCCESSFUL'],['FAILURE','FAILED'],['SKIP','SKIPPED'],['SUCCESS_PERCENTAGE_FAILURE','FAILED']]);
function logicalNode(e: Element, id: string, parentId?: string): LogicalNode {
  const meta = child(e, CORE, 'metadata', true)!;
  const ext = child(meta, EXT, 'node', true)!;
  if (identity(required(ext,'id')) !== id || get(ext,'parentId') !== parentId) fail('node identity disagrees with the event or hierarchy.');
  const kind = required(ext,'kind');
  if (!KINDS.has(kind)) fail('unsupported node kind.');
  const source=child(e, CORE, 'sources');
  const method=source && child(source,JAVA,'methodSource');
  return {id,parentId,kind,title:oneLine(required(e,'name')),classname:method && get(method,'className'),attempts:[],finished:false,childrenOpen:0};
}
function collect(e: Element, node: LogicalNode, finish: boolean, start=false): void {
  const attachments=child(e,CORE,'attachments');
  if(attachments){
    const attempts=children(attachments,EXT,'attempt');
    if (attempts.length && (start || node.kind!=='INVOCATION')) fail('attempt evidence outside an invocation result event.');
    node.attempts.push(...attempts);
    if(node.attempts.length>MAX_RETRY_HISTORY) fail('attempt history exceeds the supported bound.');
    const outcome=child(attachments,EXT,'outcome');
    if(outcome){if(!finish || node.kind!=='INVOCATION' || node.outcome) fail('outcome outside final event or duplicated.'); node.outcome=outcome;}
    const configurations=child(attachments,EXT,'configurations');
    if(configurations){
      if(!finish || node.configFailed!==undefined) fail('configuration counters outside final event or duplicated.');
      const n=required(configurations,'failed');
      if(!/^\d{1,9}$/.test(n)) fail('invalid configuration failure counter.');
      node.configFailed=Number(n);
    }
  }
  const result=child(e,CORE,'result');
  if(result){
    if(!finish) fail('result outside final event.');
    node.result=required(result,'status');
    if(!['SUCCESSFUL','SKIPPED','ABORTED','FAILED','ERRORED'].includes(node.result)) fail('unsupported standard result.');
    if(node.kind!=='INVOCATION' && node.kind!=='CONFIGURATION') fail('experimental TestNG containers must not have a final test status.');
  }
}
function nodesOf(root: Element): LogicalNode[] {
  const nodes = new Map<string,LogicalNode>();
  const add = (node: LogicalNode) => {
    if(nodes.has(node.id)) fail('duplicate node identity.');
    if(node.parentId!==undefined){
      const p=nodes.get(node.parentId);
      if(!p || p.finished || p.kind==='INVOCATION' || p.kind==='CONFIGURATION') fail('invalid or closed parent.');
      const expected=node.kind==='TEST'?'SUITE':node.kind==='CLASS'?'TEST':node.kind==='INVOCATION'?'CLASS':undefined;
      if(node.kind==='CONFIGURATION' ? !['SUITE','TEST','CLASS'].includes(p.kind) : p.kind!==expected) fail('unexpected node-kind hierarchy.');
      p.childrenOpen++;
    } else if(node.kind!=='SUITE') fail('root node must be a suite.');
    nodes.set(node.id,node);
  };
  const finish=(node:LogicalNode)=>{
    if(node.finished || node.childrenOpen) fail('duplicate completion or open child.');
    node.finished=true;
    if(node.parentId!==undefined) nodes.get(node.parentId)!.childrenOpen--;
  };
  if(root.ns===EVENTS && root.name==='events'){
    for(const event of root.children){
      if(event.ns===CORE && event.name==='infrastructure') continue;
      if(event.ns!==EVENTS) fail('unsupported event namespace.');
      const id=identity(required(event,'id')); const time=timestamp(required(event,'time'));
      if(event.name==='started'){
        const raw=get(event,'parentId'), parentId=raw===undefined?undefined:identity(raw);
        const node=logicalNode(event,id,parentId); node.lastEventTime=time; add(node); collect(event,node,false,true);
      }else if(event.name==='reported' || event.name==='finished'){
        const node=nodes.get(id);
        if(!node || node.finished) fail('event has no open node.');
        if(node.lastEventTime!==undefined && time<node.lastEventTime) fail('events for one node are not in causal time order.');
        node.lastEventTime=time; collect(event,node,event.name==='finished');
        if(event.name==='finished') finish(node);
      }else fail('unsupported event kind.');
    }
  }else if(root.ns===HIERARCHY && root.name==='execution'){
    const walk=(e:Element,parentId?:string)=>{
      const ext=child(child(e,CORE,'metadata',true)!,EXT,'node',true)!;
      const node=logicalNode(e,identity(required(ext,'id')),parentId);
      timestamp(required(e,'start'));
      add(node); collect(e,node,true);
      for(const c of e.children){
        if(c.ns===HIERARCHY && c.name==='child') walk(c,node.id);
        else if(c.ns!==CORE || !['metadata','sources','attachments','result'].includes(c.name)) fail('unsupported direct hierarchy child.');
      }
      finish(node);
    };
    for(const r of root.children){
      if(r.ns===CORE && r.name==='infrastructure') continue;
      if(r.ns!==HIERARCHY || r.name!=='root') fail('unsupported hierarchy root.');
      walk(r);
    }
  }else fail('unsupported root namespace; choose the documented TestNG experimental extension.');
  if([...nodes.values()].some(n=>!n.finished)) fail('unclosed invocation or container.');
  const failures=new Map<string,number>();
  for(const n of nodes.values()){
    if(n.kind!=='CONFIGURATION' || n.result!=='ERRORED') continue;
    let id=n.parentId;
    while(id!==undefined){failures.set(id,(failures.get(id)??0)+1); id=nodes.get(id)?.parentId;}
  }
  for(const n of nodes.values())if((n.configFailed??0)>(failures.get(n.id)??0)) fail('configuration failure counter exceeds recorded failed configurations.');
  return [...nodes.values()];
}

export function parseTestngOtr(text: string): {outcomes:TestOutcome[];meta:ResultsMeta} {
  const root=xmlTree(text);
  const run=identity(required(child(child(root,CORE,'infrastructure',true)!,EXT,'run',true)!,'id'));
  const nodes=nodesOf(root);
  const outcomes:TestOutcome[]=[];
  const resultIds=new Set<string>(), partial=new Set<string>();
  for(const n of nodes){
    if(n.kind==='CONFIGURATION'){
      if(n.result!=='ERRORED') fail('configuration node is missing its required ERRORED result.');
      partial.add('TestNG OTR reports a failed configuration method.');
      continue;
    }
    if(n.kind!=='INVOCATION') continue;
    if(outcomes.length>=MAX_TESTS_PER_ENTRY) fail('too many invocation records for one experimental report.');
    const o=n.outcome;
    if(!o) fail('invocation outcome extension is missing.');
    const history=required(o,'history');
    const supplied=get(o,'status');
    if(supplied!==undefined && (!finalStatus.has(supplied) || finalStatus.get(supplied)!==n.result)) fail('extension and standard final outcomes disagree.');
    if(supplied===undefined && n.result!==undefined && n.result!=='ABORTED') fail('missing extension final outcome.');
    const byOrdinal=new Map<number,{status:RetryAttempt['status'];retried:boolean}>();
    for(const a of n.attempts){
      const rid=identity(required(a,'resultId'));
      if(resultIds.has(rid)) fail('duplicate attempt identity.');
      resultIds.add(rid);
      if(timestamp(required(a,'end'))<timestamp(required(a,'start'))) fail('attempt ends before it starts.');
      const raw=required(a,'status');
      const status=raw==='SUCCESS'?'passed':raw==='FAILURE'||raw==='SUCCESS_PERCENTAGE_FAILURE'?'failed':raw==='SKIP'?'skipped':fail('unsupported attempt outcome.');
      const retried=bool(get(a,'retried'));
      if(history==='COMPLETE'){
        const i=ordinal(get(a,'number'));
        if(byOrdinal.has(i)) fail('duplicate attempt ordinal.');
        byOrdinal.set(i,{status,retried});
      }
    }
    const base={title:n.title,...(n.classname?{classname:oneLine(n.classname)}:{})};
    if(history==='UNAVAILABLE'){
      if(get(o,'attempts')!==undefined || get(o,'recovered')!==undefined) fail('unavailable history claims a complete attempt count or recovery.');
      partial.add('TestNG OTR marks one or more invocation histories unavailable.');
      const status=n.result==='SKIPPED'?'skipped':n.result==='FAILED'||n.result==='ERRORED'?'failed':'other';
      outcomes.push({...base,status,evidence:'TestNG OTR: attempt history unavailable'});
      continue;
    }
    if(history!=='COMPLETE') fail('unsupported history metadata.');
    const num=ordinal(get(o,'attempts'));
    const recovered=bool(get(o,'recovered'));
    if(num!==byOrdinal.size || !supplied) fail('complete history has missing attempts or final outcome.');
    const retryHistory:RetryAttempt[]=[];
    for(let i=1;i<=num;i++){
      const a=byOrdinal.get(i);
      if(!a || a.retried!==(i<num) || (i<num && a.status!=='failed')) fail('non-contiguous or inconsistent attempt sequence.');
      retryHistory.push({retry:i-1,status:a.status});
    }
    const last=retryHistory.at(-1)!.status;
    const status=last==='passed'?(num===1?'passed':'flaky'):last;
    const expected=supplied==='SUCCESS'?'passed':supplied==='SKIP'?'skipped':'failed';
    if(last!==expected || recovered!==(status==='flaky') || !retryHistoryForStatus(retryHistory,status)) fail('attempt sequence and final outcome disagree.');
    const otrInvocationDigest=createHash('sha256').update(JSON.stringify([run,n.id])).digest('hex');
    outcomes.push({...base,status,retryHistory,otrInvocationDigest,evidence:'TestNG OTR: complete observed attempt history'});
  }
  return {outcomes,meta:{format:TESTNG_OTR_FORMAT,testcases:outcomes.length,truncated:[...partial]}};
}
