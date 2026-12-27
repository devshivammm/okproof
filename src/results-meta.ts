// What a results file says about ITSELF, beyond its test outcomes: how many
// testcases it declares versus holds, whether it looks cut off, and which build
// it was recorded against. Nothing here changes how outcomes are parsed.
//
// "Silence is not proof": a results file with half its testcases missing makes
// every criterion it no longer covers look merely untested. Reading the summary
// counts and abort markers lets okproof say "this run looks incomplete" instead.
//
// JUnit is read with the same linear tokenizer as junit.ts; CTRF with JSON.parse.
import { errorMessage } from './errors.js';
import { readTag, skipDeclaration, MAX_RESULTS_BYTES, hasOpenTestReportingRoot } from './junit.js';
import { readResultsFile } from './results-file.js';
import { streamResultsIfLarge } from './results-stream.js';
import { convertExtraFormat } from './formats.js';
import type { ShardObservation } from './result-shards.js';
import { parseGoJson, GO_JSON_FORMAT } from './go-json.js';
import { parseJUnitOtr, JUNIT_OTR_FORMAT } from './junit-otr.js';
import { parseRobotJson, ROBOT_JSON_FORMAT } from './robot-json.js';
import { parseTestngOtr, TESTNG_OTR_FORMAT } from './testng-otr.js';
import { parseNunit, NUNIT_FORMAT, hasNunitRoot } from './nunit-native.js';
import { parseCucumberMessages, CUCUMBER_MESSAGES_FORMAT, looksLikeCucumberMessages } from './cucumber-messages.js';

export interface ResultsMeta {
  format: 'junit' | 'ctrf' | typeof TESTNG_OTR_FORMAT | typeof JUNIT_OTR_FORMAT | typeof NUNIT_FORMAT | typeof CUCUMBER_MESSAGES_FORMAT | typeof GO_JSON_FORMAT | typeof ROBOT_JSON_FORMAT;
  /** Testcases actually present. */
  testcases: number;
  /** What the file's own summary says (JUnit tests= on the outer suite(s), CTRF results.summary.tests). */
  declared?: number;
  /** Observed rows owned by the declared count scopes, when those scopes do not cover the whole report. */
  declaredScopeTestcases?: number;
  /** Plain-language reasons the file looks cut off: an abort marker, or XML that ends inside an open suite. */
  truncated: string[];
  /** Run/suite-scoped abort markers or structural truncation, not incidental metadata. */
  confirmedTruncated?: string[];
  /** Name of a testcase left open when the file ends: it may have been killed mid-run, so its pass is not trusted. */
  openCase?: string;
  /** Build identity carried by the file itself. */
  commit?: string;
  url?: string;
  /** Native Playwright JSON shard identity, only requested by the opt-in gate check. */
  shard?: ShardObservation;
}

const TRUTHY = new Set(['true', '1', 'yes']);
const ABORT_WORDS = new Set(['aborted', 'truncated', 'interrupted', 'partial', 'okproof.partial', 'okproof.aborted', 'okproof.truncated']);
const COMMIT_PROPS = new Set(['okproof.commit', 'okproof.sha']);
const URL_PROPS = new Set(['okproof.url', 'okproof.origin']);

const count = (v: string | undefined): number | undefined => (v !== undefined && /^\d{1,9}$/.test(v.trim()) ? Number(v.trim()) : undefined);

function noteTruncation(meta: ResultsMeta, reason: string, confirmed: boolean): void {
  meta.truncated.push(reason);
  if (confirmed) (meta.confirmedTruncated ??= []).push(reason);
}

export function inspectJUnit(xml: string): ResultsMeta {
  const meta: ResultsMeta = { format: 'junit', testcases: 0, truncated: [] };
  if (xml.length > MAX_RESULTS_BYTES) throw new Error(`JUnit results are larger than ${MAX_RESULTS_BYTES / (1024 * 1024)} MB; refusing to parse them.`);
  let suiteDepth = 0;
  let innerSuites = 0; // open <testsuite> elements (not the <testsuites> wrapper)
  let caseOpen = false;
  let openName = "";
  let wrapperDeclared: number | undefined;
  let topLevelSum = 0;
  let topLevelCounted = true;
  let sawTopLevel = false;
  let unownedCases = 0; // direct rows outside a top-level testsuite have no suite-owned count
  const n = xml.length;
  let i = 0;
  while (i < n) {
    const lt = xml.indexOf('<', i);
    if (lt === -1) break;
    if (xml.startsWith('<!--', lt)) { const e = xml.indexOf('-->', lt + 4); i = e === -1 ? n : e + 3; continue; }
    if (xml.startsWith('<![CDATA[', lt)) { const e = xml.indexOf(']]>', lt + 9); i = e === -1 ? n : e + 3; continue; }
    if (xml.startsWith('<?', lt)) { const e = xml.indexOf('?>', lt + 2); i = e === -1 ? n : e + 2; continue; }
    if (xml.startsWith('<!', lt)) { i = skipDeclaration(xml, lt); continue; }
    const r = readTag(xml, lt);
    if (!r) { i = lt + 1; continue; }
    i = r.next;
    const { tag } = r;
    if (tag.closing) {
      if (tag.name === 'testsuite' || tag.name === 'testsuites') suiteDepth = Math.max(0, suiteDepth - 1);
      if (tag.name === 'testsuite') innerSuites = Math.max(0, innerSuites - 1);
      else if (tag.name === 'testcase') caseOpen = false;
      continue;
    }
    if (tag.name === 'testcase') {
      meta.testcases++;
      if (innerSuites === 0) unownedCases++;
      caseOpen = !tag.selfClosing;
      openName = tag.attrs.name ?? '';
      continue;
    }
    if (tag.name === 'testsuites' || tag.name === 'testsuite') {
      const declared = count(tag.attrs.tests);
      if (tag.name === 'testsuites' && suiteDepth === 0) wrapperDeclared = declared ?? wrapperDeclared;
      else if (tag.name === 'testsuite' && innerSuites === 0) {
        sawTopLevel = true;
        if (declared === undefined) topLevelCounted = false;
        else topLevelSum += declared;
      }
      for (const k of Object.keys(tag.attrs)) {
        if (ABORT_WORDS.has(k.toLowerCase()) && TRUTHY.has((tag.attrs[k] ?? '').trim().toLowerCase())) noteTruncation(meta, `the report marks a suite as ${k.toLowerCase()}`, !caseOpen);
      }
      if (!tag.selfClosing) {
        suiteDepth++;
        if (tag.name === 'testsuite') innerSuites++;
      }
      continue;
    }
    if (tag.name === 'property') {
      const name = (tag.attrs.name ?? '').trim().toLowerCase();
      const value = (tag.attrs.value ?? '').trim();
      if (COMMIT_PROPS.has(name) && value !== '' && meta.commit === undefined) meta.commit = value;
      else if (URL_PROPS.has(name) && value !== '' && meta.url === undefined) meta.url = value;
      else if (ABORT_WORDS.has(name) && TRUTHY.has(value.toLowerCase())) noteTruncation(meta, `the report has the property ${name}=${value}`, suiteDepth > 0 && !caseOpen);
    }
  }
  if (caseOpen) meta.openCase = openName;
  if (suiteDepth > 0 || caseOpen) noteTruncation(meta, 'the report ends inside an open <testsuite>, as if the run was killed while writing it', true);
  if (wrapperDeclared !== undefined) meta.declared = wrapperDeclared; // explicit root count owns every row
  else if (sawTopLevel && topLevelCounted) {
    meta.declared = topLevelSum;
    if (unownedCases > 0) meta.declaredScopeTestcases = meta.testcases - unownedCases;
  }
  meta.truncated = [...new Set(meta.truncated)];
  if (meta.confirmedTruncated) meta.confirmedTruncated = [...new Set(meta.confirmedTruncated)];
  return meta;
}

const str = (v: unknown): string | undefined => (typeof v === 'string' && v.trim() !== '' ? v.trim() : undefined);

export function inspectCtrf(text: string): ResultsMeta {
  if (text.length > MAX_RESULTS_BYTES) throw new Error(`CTRF results are larger than ${MAX_RESULTS_BYTES / (1024 * 1024)} MB; refusing to parse them.`);
  let doc: unknown;
  try { doc = JSON.parse(text.charCodeAt(0) === 0xfeff ? text.slice(1) : text); } catch (err) { throw new Error(`Not valid CTRF JSON: ${errorMessage(err)}`); }
  const results = (doc as { results?: Record<string, unknown> } | null)?.results ?? {};
  const tests = Array.isArray(results.tests) ? results.tests : [];
  const meta: ResultsMeta = { format: 'ctrf', testcases: tests.length, truncated: [] };
  const summary = results.summary as { tests?: unknown } | undefined;
  if (typeof summary?.tests === 'number' && Number.isInteger(summary.tests) && summary.tests >= 0) meta.declared = summary.tests;
  const extras = [results.extra, (doc as { extra?: unknown } | null)?.extra, results.environment];
  for (const [index, extra] of extras.entries()) {
    if (extra === null || typeof extra !== 'object') continue;
    const x = extra as Record<string, unknown>;
    meta.commit ??= str(x.commit) ?? str(x.commitSha) ?? str(x.sha);
    meta.url ??= str(x.url) ?? str(x.appUrl) ?? str(x.baseUrl);
    for (const k of ['aborted', 'truncated', 'interrupted', 'partial']) {
      if (x[k] === true || (typeof x[k] === 'string' && TRUTHY.has((x[k] as string).toLowerCase()))) noteTruncation(meta, `the report marks the run as ${k}`, index < 2);
    }
  }
  meta.truncated = [...new Set(meta.truncated)];
  if (meta.confirmedTruncated) meta.confirmedTruncated = [...new Set(meta.confirmedTruncated)];
  return meta;
}

/** Same format guess as parseResults: an explicit format, else .json or a leading "{" means CTRF. */
export function inspectResults(text: string, file: string, format?: string, inspectShard = false): ResultsMeta {
  if (format === GO_JSON_FORMAT) return parseGoJson(text).meta;
  if (format === ROBOT_JSON_FORMAT) return parseRobotJson(text).meta;
  if (format === JUNIT_OTR_FORMAT) return parseJUnitOtr(text).meta;
  if (format === TESTNG_OTR_FORMAT) return parseTestngOtr(text).meta;
  if (format === NUNIT_FORMAT) return parseNunit(text).meta;
  if (format === CUCUMBER_MESSAGES_FORMAT) return parseCucumberMessages(text).meta;
  if (hasNunitRoot(text)) throw new Error('NUnit native XML requires explicit --format nunit.');
  if (looksLikeCucumberMessages(text)) throw new Error('Cucumber Messages requires explicit --format cucumber-messages.');
  if (hasOpenTestReportingRoot(text)) throw new Error('Open Test Reporting requires explicit --format testng-otr; generic OTR is not supported. JUnit Platform reports use --format junit-otr.');
  const extra = convertExtraFormat(text, file, format, inspectShard);
  if (extra) {
    const { playwrightShard, ...report } = extra;
    const meta = inspectCtrf(JSON.stringify(report));
    if (playwrightShard !== undefined) meta.shard = playwrightShard;
    return meta;
  }
  const kind = format ?? (file.toLowerCase().endsWith('.json') || text.trimStart().startsWith('{') ? 'ctrf' : 'junit');
  return kind === 'ctrf' ? inspectCtrf(text) : inspectJUnit(text);
}

export interface Completeness {
  partial: boolean;
  reasons: string[];
  /** Titles of tests whose result cannot be trusted because the report ends inside them. */
  interrupted?: string[];
}

/** Baseline: a whole number (the testcases a complete run has), or a path to an earlier results file. */
export async function resolveBaseline(value: string | undefined, format?: typeof TESTNG_OTR_FORMAT | typeof JUNIT_OTR_FORMAT | typeof NUNIT_FORMAT | typeof CUCUMBER_MESSAGES_FORMAT | typeof GO_JSON_FORMAT | typeof ROBOT_JSON_FORMAT): Promise<number | undefined> {
  if (value === undefined || value.trim() === '') return undefined;
  const v = value.trim();
  if (/^\d{1,9}$/.test(v)) return Number(v);
  const big = await streamResultsIfLarge(v, format);
  if (big) return big.meta.testcases;
  const text = await readResultsFile(v);
  const meta=inspectResults(text,v,format);
  if((format===TESTNG_OTR_FORMAT||format===JUNIT_OTR_FORMAT) && meta.truncated.length) throw new Error((format===JUNIT_OTR_FORMAT?'JUnit Platform OTR':'TestNG OTR')+': incomplete baseline report. '+meta.truncated.join(' '));
  return meta.testcases;
}

/** A caller-declared baseline is authoritative for this count comparison only. */
function baselineDeficit(meta: ResultsMeta, baseline: number | undefined): string | undefined {
  return baseline !== undefined && meta.testcases < baseline
    ? `${meta.testcases} testcases is fewer than the baseline of ${baseline}` : undefined;
}

/** Stronger signals than an ambiguous runner summary count, for the opt-in gate. */
export function confirmedIncompleteReasons(meta: ResultsMeta | undefined, baseline?: number): string[] {
  if (!meta) return [];
  const deficit = baselineDeficit(meta, baseline);
  return [...new Set([...(meta.confirmedTruncated ?? []), ...(deficit ? [deficit] : [])])];
}

/** Why a run looks incomplete. Conservative: only the signals below, each stated plainly. */
export function assessCompleteness(meta: ResultsMeta | undefined, baseline?: number): Completeness {
  const reasons: string[] = [];
  if (meta) {
    for (const t of meta.truncated) reasons.push(t);
    const counted = meta.declaredScopeTestcases ?? meta.testcases;
    if (meta.declared !== undefined && meta.declared !== counted) reasons.push(`the report summary says ${meta.declared} tests but holds ${counted} testcases${meta.declaredScopeTestcases !== undefined ? ' within the declared count scopes' : ''}`);
    const deficit = baselineDeficit(meta, baseline);
    if (deficit) reasons.push(deficit);
  }
  return { partial: reasons.length > 0, reasons, ...(meta?.openCase !== undefined ? { interrupted: [meta.openCase] } : {}) };
}
