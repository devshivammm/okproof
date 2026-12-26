import { decodeEntities, MAX_RESULTS_BYTES } from './junit.js';
export interface OtrElement { ns: string; name: string; qname: string; attrs: Map<string,string>; children: OtrElement[]; namespaces: Map<string,string>; text?: string }
const MAX_ELEMENTS = 50_000, MAX_DEPTH = 64, MAX_ATTRIBUTE = 4096, MAX_ID = 256;
const QNAME = /[A-Za-z_][A-Za-z0-9_.-]*(?::[A-Za-z_][A-Za-z0-9_.-]*)?/y;
const SPACE = /[\t\r\n ]/;
function decode(value: string, fail: (reason:string)=>never): string {
  if (value.length > MAX_ATTRIBUTE || /[<\u0000]/.test(value) ||
      /&(?!amp;|lt;|gt;|apos;|quot;|#\d{1,7};|#x[0-9a-fA-F]{1,6};)/.test(value)) fail('malformed or oversized XML attribute.');
  return decodeEntities(value);
}

// Bounded structural XML subset: namespace-aware, no DTD, only a single closed
// document; comments, CDATA and arbitrary text cannot create element metadata.
export function readOtrXml(text: string, fail: (reason:string)=>never, capture?: (element: OtrElement)=>boolean): OtrElement {
  if (text.length > MAX_RESULTS_BYTES) fail('report exceeds the buffered size limit.');
  text = text.replace(/^\uFEFF/, '');
  let index = 0, count = 0;
  const stack: OtrElement[] = [];
  let root: OtrElement | undefined;
  const ws = () => { while (index < text.length && SPACE.test(text[index]!)) index++; };
  const qname = () => {
    QNAME.lastIndex = index;
    const m = QNAME.exec(text);
    if (!m) fail('malformed XML qualified name.');
    index = QNAME.lastIndex;
    if (m[0].length > MAX_ID) fail('XML qualified name exceeds the bound.');
    return m[0];
  };
  const append = (value:string, literal=false) => {
    const e=stack.at(-1);
    if (!e || !capture?.(e)) return;
    e.text=(e.text ?? "")+(literal?value:decode(value,fail));
    if(e.text.length>MAX_ATTRIBUTE) fail("oversized XML metadata text.");
  };
  while (index < text.length) {
    if (text[index] !== '<') {
      const end = text.indexOf('<', index);
      const next = end < 0 ? text.length : end;
      if (stack.length === 0 && text.slice(index, next).trim() !== '') fail('text outside the XML root.');
      append(text.slice(index,next));
      index = next; continue;
    }
    if (text.startsWith('<!--', index) || text.startsWith('<![CDATA[', index) || text.startsWith('<?', index)) {
      const comment = text.startsWith('<!--', index), cdata = text.startsWith('<![CDATA[', index);
      if (cdata && stack.length === 0) fail('CDATA outside the XML root.');
      if (!comment && !cdata && (root !== undefined || !/^<\?xml(?:[\t\r\n ]|\?>)/.test(text.slice(index, index+16)))) fail('unsupported processing instruction.');
      const endText = comment ? '-->' : cdata ? ']]>' : '?>';
      const end = text.indexOf(endText, index + (comment ? 4 : cdata ? 9 : 2));
      if (end < 0) fail('unfinished XML markup.');
      if(cdata) append(text.slice(index+9,end),true);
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
      const value = decode(text.slice(index, end), fail);
      index = end + 1; attrs.set(key, value);
      if (key === 'xmlns') ns.set('', value);
      else if (key.startsWith('xmlns:')) ns.set(key.slice(6), value);
    }
    if (ns.size>32) fail('too many XML namespace bindings.');
    const colon = q.indexOf(':');
    const pref = colon < 0 ? '' : q.slice(0, colon);
    const name = colon < 0 ? q : q.slice(colon+1);
    if (pref && !ns.has(pref)) fail('unbound XML namespace.');
    const node: OtrElement = { qname:q, ns:ns.get(pref) ?? '', name, attrs, children:[], namespaces:ns };
    const parent=stack.at(-1);
    if (parent) parent.children.push(node);
    else {
      if (root) fail('multiple XML roots.');
      root=node;
    }
    if (!self) stack.push(node);
  }
  if (!root || stack.length) fail('incomplete XML document.');
  return root;
}
