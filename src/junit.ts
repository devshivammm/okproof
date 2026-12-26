// Reads JUnit XML, which almost every test runner can write (Playwright,
// Jest, Vitest, pytest, JUnit, Cypress, Go, ...), into test outcomes.
//
// A small dependency-free, single-pass XML tokenizer: it understands quoted
// attribute values (with ">" and "/" inside), comments, CDATA, processing
// instructions, DOCTYPE, entities, namespaces and self-closing tags. Every
// character is visited once, so the cost is linear in the input; an unclosed
// <testcase> is finished by the next one (or the end of the document).
import type { TestOutcome } from './ledger.js';
import { junitFailureDiagnostic } from './failure-diagnostic.js';
import { markerIds, withMarkerTags } from './pytest-marker.js';

/** Largest results document accepted (characters for a string, bytes for a file). */
export const MAX_RESULTS_BYTES = 50 * 1024 * 1024;

const FLAKY_TAGS = new Set(['flakyfailure', 'flakyerror', 'rerunfailure', 'rerunerror']);
const ASSERTION_PROPS = new Set(['assertions', 'okproof.assertions']);
const RERUN_PROPS = new Set(['rerun', 'reruns', 'rerun_count']);

const isSpace = (c: number): boolean => c === 32 || c === 9 || c === 10 || c === 13;
const isNameEnd = (c: number): boolean => isSpace(c) || c === 62 /* > */ || c === 47 /* / */ || c === 61 /* = */ || c === 60 /* < */ || Number.isNaN(c);

/** Decodes the five predefined entities and numeric references in one pass. Anything else stays as written. */
export function decodeEntities(s: string): string {
  let at = s.indexOf('&');
  if (at === -1) return s;
  const parts: string[] = [];
  let pos = 0;
  while (at !== -1) {
    // Probe a bounded number of characters past the '&' so the cost stays linear: 10 for a named entity or a short
    // numeric reference, 40 when it is numeric (XML allows any number of leading zeros, as in &#0000000065;).
    let semi = -1;
    const reach = s.charCodeAt(at + 1) === 35 /* # */ ? 40 : 10;
    for (let j = at + 1, end = Math.min(at + reach, s.length - 1); j <= end; j++) {
      if (s.charCodeAt(j) === 59) { semi = j; break; }
    }
    let rep: string | undefined;
    if (semi !== -1) {
      const name = s.slice(at + 1, semi);
      switch (name) {
        case 'lt': rep = '<'; break;
        case 'gt': rep = '>'; break;
        case 'amp': rep = '&'; break;
        case 'quot': rep = '"'; break;
        case 'apos': rep = "'"; break;
        default:
          if (name.startsWith('#')) {
            const hex = name[1] === 'x' || name[1] === 'X';
            const digits = name.slice(hex ? 2 : 1);
            if (digits !== '' && (hex ? /^[0-9a-fA-F]+$/ : /^[0-9]+$/).test(digits)) {
              const cp = parseInt(digits, hex ? 16 : 10);
              if (cp > 0 && cp <= 0x10ffff && !(cp >= 0xd800 && cp <= 0xdfff)) rep = String.fromCodePoint(cp);
            }
          }
      }
    }
    if (rep === undefined) {
      at = s.indexOf('&', at + 1);
      continue;
    }
    parts.push(s.slice(pos, at), rep);
    pos = semi + 1;
    at = s.indexOf('&', pos);
  }
  parts.push(s.slice(pos));
  return parts.join('');
}

export interface Tag {
  /** Local name, lowercased (namespace prefix removed). */
  name: string;
  attrs: Record<string, string>;
  closing: boolean;
  selfClosing: boolean;
}

/**
 * Reads the tag that starts at `xml[i] === "<"`. Returns the tag and the index
 * after it, or undefined when the text there is not a well-formed tag (the
 * caller then treats the "<" as text).
 */
export function readTag(xml: string, i: number): { tag: Tag; next: number } | undefined {
  const n = xml.length;
  let j = i + 1;
  const closing = xml.charCodeAt(j) === 47;
  if (closing) j++;
  const nameStart = j;
  while (j < n && !isNameEnd(xml.charCodeAt(j))) j++;
  if (j === nameStart) return undefined;
  const full = xml.slice(nameStart, j);
  const colon = full.lastIndexOf(':');
  const name = (colon === -1 ? full : full.slice(colon + 1)).toLowerCase();
  const attrs: Record<string, string> = {};
  for (;;) {
    while (j < n && isSpace(xml.charCodeAt(j))) j++;
    if (j >= n) return undefined;
    const c = xml.charCodeAt(j);
    // A "<" outside quotes is not well-formed: give up here so a run of broken tags costs one pass in total.
    if (c === 60) return undefined;
    if (c === 62) return { tag: { name, attrs, closing, selfClosing: false }, next: j + 1 };
    if (c === 47) {
      if (xml.charCodeAt(j + 1) === 62) return { tag: { name, attrs, closing, selfClosing: true }, next: j + 2 };
      j++;
      continue;
    }
    const aStart = j;
    while (j < n && !isNameEnd(xml.charCodeAt(j))) j++;
    if (j === aStart) {
      j++; // stray character such as "=": skip it
      continue;
    }
    const aName = xml.slice(aStart, j);
    while (j < n && isSpace(xml.charCodeAt(j))) j++;
    if (xml.charCodeAt(j) !== 61) continue; // attribute with no value
    j++;
    while (j < n && isSpace(xml.charCodeAt(j))) j++;
    const q = xml.charCodeAt(j);
    if (q !== 34 && q !== 39) return undefined;
    const close = xml.indexOf(q === 34 ? '"' : "'", j + 1);
    if (close === -1) return undefined;
    if (!(aName in attrs)) attrs[aName] = decodeEntities(xml.slice(j + 1, close));
    j = close + 1;
  }
}

/** Index after a DOCTYPE or other "<!..." declaration, honouring quotes and an internal [subset]. */
export function skipDeclaration(xml: string, i: number): number {
  const n = xml.length;
  let depth = 0;
  let quote = 0;
  for (let j = i + 2; j < n; j++) {
    const c = xml.charCodeAt(j);
    if (quote) {
      if (c === quote) quote = 0;
    } else if (c === 34 || c === 39) quote = c;
    else if (c === 91) depth++;
    else if (c === 93) depth--;
    else if (c === 62 && depth <= 0) return j + 1;
  }
  return n;
}


// Refusal guard only, never evidence: identify a real OTR first element and its
// namespace rather than treating arbitrary report text or a filename as OTR.
export function isOpenTestReportingRootTag(raw: string, tag: Tag): boolean {
  if(tag.closing) return false;
  const m=/^<(?:(\w[\w.-]*):)?(events|execution)(?=[\s/>])/.exec(raw);
  if(!m) return false;
  const ns=tag.attrs[m[1]===undefined?'xmlns':'xmlns:'+m[1]];
  const family=m[2]==='events'?'events':'hierarchy';
  return typeof ns==='string' && new RegExp('^https://schemas\\.opentest4j\\.org/reporting/'+family+'/\\d+\\.\\d+\\.\\d+$').test(ns);
}

export function hasOpenTestReportingRoot(text: string): boolean {
  let i=text.charCodeAt(0)===0xfeff?1:0;
  while(i<text.length){
    while(isSpace(text.charCodeAt(i)))i++;
    if(text.startsWith('<!--',i)||text.startsWith('<?',i)){
      const comment=text.startsWith('<!--',i);
      const token=comment?'-->':'?>';
      const end=text.indexOf(token,i+(comment?4:2));
      if(end<0)return false;
      i=end+token.length; continue;
    }
    if(text.startsWith('<!',i)){i=skipDeclaration(text,i);continue;}
    if(text.charCodeAt(i)!==60)return false;
    const r=readTag(text,i);
    return r!==undefined && isOpenTestReportingRootTag(text.slice(i,r.next),r.tag);
  }
  return false;
}

export const TESTNG_PROLOGUE_CHARS = 16 * 1024;
export type TestNGReportKind = 'native' | 'junit';

/** Recognizes only TestNG's native root or its exact legacy exporter prologue marker. Advisory, not evidence. */
export function testngReportKind(text: string): TestNGReportKind | undefined {
  const prefix = text.slice(0, TESTNG_PROLOGUE_CHARS);
  let i = prefix.charCodeAt(0) === 0xfeff ? 1 : 0;
  let reporter = false;
  while (i < prefix.length) {
    while (isSpace(prefix.charCodeAt(i))) i++;
    if (prefix.startsWith('<!--', i)) {
      const end = prefix.indexOf('-->', i + 4);
      if (end === -1) return undefined;
      reporter ||= prefix.slice(i, end + 3) === '<!-- Generated by org.testng.reporters.JUnitReportReporter -->';
      i = end + 3;
      continue;
    }
    if (prefix.startsWith('<?', i)) {
      const end = prefix.indexOf('?>', i + 2);
      if (end === -1) return undefined;
      i = end + 2;
      continue;
    }
    if (/^<!DOCTYPE[\t\r\n ]/.test(prefix.slice(i))) {
      i = skipDeclaration(prefix, i);
      continue;
    }
    const name = /^<(testng-results|testsuites|testsuite)(?=[\t\r\n />])/.exec(prefix.slice(i))?.[1];
    if (!name || !readTag(prefix, i)) return undefined;
    return name === 'testng-results' ? 'native' : reporter ? 'junit' : undefined;
  }
  return undefined;
}

interface Open {
  attrs: Record<string, string>;
  suite?: string;
  suiteFile?: string;
  skipped: boolean;
  failed: boolean;
  failureMarker?: string | null;
  flaky: boolean;
  /** From <property name="assertions" value="N"/> inside the testcase, when the attribute is absent. */
  assertions?: number;
  /** Criteria claimed by a pytest marker the run reported as a property (pytest-marker.ts). */
  claims?: string[];
}

/** A title is shown at the start of output lines; a line break in it could begin a `::command::` line in a CI log. */
export const oneLine = (s: string): string => s.replace(/[\r\n\u0085\u2028\u2029]+/g, ' ');

function outcomeOf(t: Open): TestOutcome {
  const { attrs } = t;
  const status = t.failed ? 'failed' : t.skipped ? 'skipped' : t.flaky ? 'flaky' : 'passed';
  const failureDiagnostic = t.failed ? junitFailureDiagnostic(t.failureMarker ?? undefined) : undefined;
  const seconds = attrs.time ? Number(attrs.time) : undefined;
  const where = attrs.classname ? ` (${attrs.classname})` : '';
  // PHPUnit and some pytest plugins write assertions="N"; absent means unknown.
  const counted = attrs.assertions !== undefined && /^\d{1,9}$/.test(attrs.assertions.trim()) ? Number(attrs.assertions) : t.assertions;
  return {
    title: withMarkerTags(oneLine(attrs.name ?? ''), t.claims ?? []),
    ...(attrs.file ? { file: oneLine(attrs.file) } : {}),
    status,
    ...(failureDiagnostic ? { failureDiagnostic } : {}),
    evidence: oneLine(`${status}${seconds !== undefined && !Number.isNaN(seconds) ? ` in ${seconds.toFixed(1)}s` : ''}${where}`),
    ...(counted !== undefined ? { assertions: counted } : {}),
    ...(attrs.classname ? { classname: oneLine(attrs.classname) } : {}),
    ...(attrs.file || t.suiteFile ? { file: oneLine(attrs.file || t.suiteFile || '') } : {}),
    ...(t.suite ? { suite: oneLine(t.suite) } : {}),
  };
}

export function parseJUnit(xml: string): TestOutcome[] {
  if (xml.length > MAX_RESULTS_BYTES) {
    throw new Error(`JUnit results are larger than ${MAX_RESULTS_BYTES / (1024 * 1024)} MB; refusing to parse them. Split the report or exclude noisy output (system-out).`);
  }
  const outcomes: TestOutcome[] = [];
  let open: Open | undefined;
  // Bounded nesting: a hostile run of unclosed <testsuite> tags must not make each testcase cost O(depth).
  const suites: { name: string; file: string }[] = [];
  let deeper = 0;
  const finish = (): void => {
    if (open) outcomes.push(outcomeOf(open));
    open = undefined;
  };
  const n = xml.length;
  let i = 0;
  while (i < n) {
    const lt = xml.indexOf('<', i);
    if (lt === -1) break;
    if (xml.startsWith('<!--', lt)) {
      const end = xml.indexOf('-->', lt + 4);
      i = end === -1 ? n : end + 3;
      continue;
    }
    if (xml.startsWith('<![CDATA[', lt)) {
      const end = xml.indexOf(']]>', lt + 9);
      i = end === -1 ? n : end + 3;
      continue;
    }
    if (xml.startsWith('<?', lt)) {
      const end = xml.indexOf('?>', lt + 2);
      i = end === -1 ? n : end + 2;
      continue;
    }
    if (xml.startsWith('<!', lt)) {
      i = skipDeclaration(xml, lt);
      continue;
    }
    const r = readTag(xml, lt);
    if (!r) {
      i = lt + 1;
      continue;
    }
    i = r.next;
    const { tag } = r;
    if (tag.closing) {
      if (tag.name === 'testcase' || tag.name === 'testsuite' || tag.name === 'testsuites') finish();
      if (tag.name === 'testsuite') {
        if (deeper > 0) deeper--;
        else suites.pop();
      }
      continue;
    }
    if (tag.name === 'testcase') {
      finish();
      const suite = suites.map((s) => s.name).filter((s) => s !== '').join(' > ');
      const suiteFile = [...suites].reverse().find((s) => s.file !== '')?.file;
      // CTest writes disabled testcases with status="disabled" and GoogleTest writes
      // suppressed testcases with status="notrun", both without a <skipped/> child.
      // An explicit skipped state is also nonexecution, even if the producer omits the child.
      const status = tag.attrs.status?.trim().toLowerCase();
      const t: Open = { attrs: tag.attrs, ...(suite ? { suite } : {}), ...(suiteFile ? { suiteFile } : {}), skipped: status === 'disabled' || status === 'notrun' || status === 'skipped', failed: false, flaky: false };
      if (tag.selfClosing) outcomes.push(outcomeOf(t));
      else open = t;
      continue;
    }
    if (tag.name === 'testsuite' || tag.name === 'testsuites') {
      finish(); // an unclosed testcase ends where the next suite begins
      if (tag.name === 'testsuite' && !tag.selfClosing) {
        if (suites.length < 16) suites.push({ name: tag.attrs.name ?? '', file: tag.attrs.file ?? '' });
        else deeper++;
      }
      continue;
    }
    if (!open) continue;
    if (tag.name === 'skipped') open.skipped = true;
    else if (tag.name === 'failure' || tag.name === 'error') {
      const marker = tag.name === 'failure' ? tag.attrs.type ?? null : null;
      open.failureMarker = open.failed && open.failureMarker !== marker ? null : marker;
      open.failed = true;
    }
    else if (FLAKY_TAGS.has(tag.name)) open.flaky = true;
    else if (tag.name === 'property') {
      const name = tag.attrs.name;
      if (name !== undefined && ASSERTION_PROPS.has(name.toLowerCase())) {
        const v = (tag.attrs.value ?? '').trim();
        if (/^[0-9]{1,9}$/.test(v)) open.assertions = Number(v);
      }
      const claimed = markerIds(name, tag.attrs.value);
      if (claimed.length > 0) open.claims = [...(open.claims ?? []), ...claimed];
      if (name !== undefined && RERUN_PROPS.has(name.toLowerCase())) {
        const value = (tag.attrs.value ?? '1').trim().toLowerCase();
        if (value !== '0' && value !== '' && value !== 'false') open.flaky = true;
      }
    }
  }
  finish();
  return collapseRetries(outcomes);
}

/**
 * Some runners write a retried test as several <testcase> entries with the same
 * identity (file, classname, suite, name). When, inside this one file, every
 * failure of such a group comes before a pass and at least one attempt passed,
 * the group is one 'flaky' outcome: it passed only on retry. A failure after a
 * pass keeps the group as written (failed closed), and so do groups with no
 * pass. Skipped attempts are left alone. Only duplicates inside this document
 * count; merging across files is results-merge's job.
 */
function collapseRetries(outcomes: TestOutcome[]): TestOutcome[] {
  const groups = new Map<string, number[]>();
  for (let i = 0; i < outcomes.length; i++) {
    const o = outcomes[i];
    const key = JSON.stringify([o.file ?? '', o.classname ?? '', o.suite ?? '', o.title]);
    const g = groups.get(key);
    if (g) g.push(i);
    else groups.set(key, [i]);
  }
  const drop = new Set<number>();
  const replace = new Map<number, TestOutcome>();
  for (const idx of groups.values()) {
    if (idx.length < 2) continue;
    const live = idx.filter((i) => outcomes[i].status !== 'skipped');
    let seenPass = false;
    let failedAfterPass = false;
    let failures = 0;
    for (const i of live) {
      if (outcomes[i].status === 'failed') {
        failures++;
        if (seenPass) failedAfterPass = true;
      } else if (outcomes[i].status === 'passed' || outcomes[i].status === 'flaky') seenPass = true;
    }
    if (failures === 0 || failedAfterPass || !seenPass) continue;
    if (live.some((i) => outcomes[i].status !== 'failed' && outcomes[i].status !== 'passed' && outcomes[i].status !== 'flaky')) continue;
    // Keep the last passing attempt: its assertion count and evidence are the proof.
    let keep = -1;
    for (const i of live) if (outcomes[i].status !== 'failed') keep = i;
    for (const i of live) if (i !== keep) drop.add(i);
    const k = outcomes[keep];
    replace.set(keep, { ...k, status: 'flaky', evidence: `flaky: passed on retry after ${failures} failed attempt${failures === 1 ? '' : 's'} (${k.evidence})` });
  }
  if (drop.size === 0 && replace.size === 0) return outcomes;
  return outcomes.flatMap((o, i) => (drop.has(i) ? [] : [replace.get(i) ?? o]));
}
