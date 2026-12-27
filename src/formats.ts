// More results formats (issue #36): TRX (.NET / VSTest), TAP, Cucumber JSON, Jest JSON (`jest --json`) and Allure results
// (`allure-results/*-result.json`, one file per test).
// Each is read by converting it to a CTRF-shaped object, so the rest of okproof (parser, completeness check, ledger)
// sees one shape. Sizes are capped by the caller (readResultsFile); every scan here is a single linear pass.
import { readTag, skipDeclaration, MAX_RESULTS_BYTES } from './junit.js';
import { createHash } from 'node:crypto';
import type { ShardObservation } from './result-shards.js';

export const EXTRA_FORMATS = ['trx', 'tap', 'cucumber', 'jest', 'allure', 'playwright-json'] as const;
export type ExtraFormat = (typeof EXTRA_FORMATS)[number];
/** Public result input formats. TestNG OTR is an explicit reader, not a CTRF converter. */
export const RESULT_FORMATS = ['junit','ctrf',...EXTRA_FORMATS,'testng-otr','junit-otr','nunit','cucumber-messages','go-json','robot-json'] as const;

export interface CtrfLike {
  playwrightShard?: ShardObservation;
  results: { tests: Array<{ name: string; status: string; duration?: number; filePath?: string; suite?: string; flaky?: boolean; allureHistoryDigest?: string }>; summary?: { tests: number }; extra?: Record<string, unknown> };
}

const isObj = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === 'object' && !Array.isArray(v);

/** One Allure result file: a test with a uuid (or historyId), a name and a status string. Allure container files have no status. */
function isAllure(v: unknown): v is Record<string, unknown> {
  return isObj(v) && (typeof v.uuid === 'string' || typeof v.historyId === 'string') && typeof v.status === 'string' && (typeof v.name === 'string' || typeof v.fullName === 'string') && !('results' in v);
}

/** Which of the extra formats `text` is, or undefined for JUnit / CTRF (the caller's existing readers). */
export function sniffExtraFormat(text: string, file: string): ExtraFormat | undefined {
  const head = text.trimStart();
  const lower = file.toLowerCase();
  if (lower.endsWith('.trx') || (head.startsWith('<') && /<TestRun[\s>]/.test(head.slice(0, 4000)) && /vstest|testrun/i.test(head.slice(0, 4000)))) return 'trx';
  if (lower.endsWith('.tap') || /^TAP version \d+/.test(head)) return 'tap';
  if (head.startsWith('[') || head.startsWith('{')) {
    let doc: unknown;
    try {
      doc = JSON.parse(text);
    } catch {
      return undefined;
    }
    if (Array.isArray(doc) && doc.some((f) => isObj(f) && (Array.isArray(f.elements) || f.keyword === 'Feature'))) return 'cucumber';
    if (isAllure(doc) || (Array.isArray(doc) && doc.length > 0 && doc.every(isAllure))) return 'allure';
    if (isObj(doc) && Array.isArray(doc.suites) && !('results' in doc) && ('config' in doc || 'stats' in doc)) return 'playwright-json';
    if (isObj(doc) && Array.isArray(doc.testResults) && ('numTotalTests' in doc || doc.testResults.some((r) => isObj(r) && Array.isArray(r.assertionResults)))) return 'jest';
  }
  return undefined;
}

function guard(text: string, what: string): void {
  if (text.length > MAX_RESULTS_BYTES) throw new Error(`${what} results are larger than ${MAX_RESULTS_BYTES / (1024 * 1024)} MB; refusing to parse them.`);
}

// ----------------------------------------------------------------------------- TRX

const TRX_STATUS: Record<string, string> = { passed: 'passed', failed: 'failed', error: 'failed', timeout: 'failed', aborted: 'failed', notexecuted: 'skipped', inconclusive: 'skipped', notrunnable: 'skipped', disconnected: 'failed' };

function trxSeconds(d: string | undefined): number | undefined {
  const m = d === undefined ? null : /^(\d+):(\d+):(\d+(?:\.\d+)?)/.exec(d);
  return m ? Math.round((Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3])) * 1000) : undefined;
}

export function trxToCtrf(xml: string): CtrfLike {
  guard(xml, 'TRX');
  const classOf = new Map<string, string>();
  const rows: Array<{ name: string; status: string; duration?: number; testId?: string }> = [];
  let unitId: string | undefined;
  let aborted = false;
  // VSTest can report an aborted run as Failed, with the abort stated in a run-level diagnostic.
  let depth = 0;
  let summaryDepth = -1;
  let infosDepth = -1;
  let errorDepth = -1;
  let i = 0;
  const n = xml.length;
  while (i < n) {
    const lt = xml.indexOf('<', i);
    if (lt === -1) break;
    if (xml.startsWith('<!--', lt)) {
      const e = xml.indexOf('-->', lt + 4);
      i = e === -1 ? n : e + 3;
      continue;
    }
    if (xml.startsWith('<![CDATA[', lt)) {
      const e = xml.indexOf(']]>', lt + 9);
      i = e === -1 ? n : e + 3;
      continue;
    }
    if (xml.startsWith('<?', lt)) {
      const e = xml.indexOf('?>', lt + 2);
      i = e === -1 ? n : e + 2;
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
    // TRX writes camelCase attributes (testName, className); read them case-insensitively.
    for (const k of Object.keys(tag.attrs)) if (k !== k.toLowerCase() && !(k.toLowerCase() in tag.attrs)) tag.attrs[k.toLowerCase()] = tag.attrs[k]!;
    if (tag.closing) {
      depth = Math.max(0, depth - 1);
      if (tag.name === 'unittest') unitId = undefined;
      if (depth === errorDepth) errorDepth = -1;
      if (depth === infosDepth) infosDepth = -1;
      if (depth === summaryDepth) summaryDepth = -1;
      continue;
    }
    if (tag.name === 'unittest') unitId = tag.attrs.id;
    else if (tag.name === 'testmethod' && unitId !== undefined && tag.attrs.classname) classOf.set(unitId, tag.attrs.classname);
    else if (tag.name === 'resultsummary') {
      const outcome = (tag.attrs.outcome ?? '').toLowerCase();
      if (outcome === 'aborted') aborted = true;
      if (outcome === 'failed' && !tag.selfClosing) summaryDepth = depth;
    } else if (tag.name === 'runinfos' && summaryDepth >= 0 && depth === summaryDepth + 1 && !tag.selfClosing) {
      infosDepth = depth;
    } else if (tag.name === 'runinfo' && infosDepth >= 0 && depth === infosDepth + 1 && !tag.selfClosing) {
      if ((tag.attrs.outcome ?? '').toLowerCase() === 'error') errorDepth = depth;
    } else if (tag.name === 'text' && errorDepth >= 0 && depth === errorDepth + 1 && !tag.selfClosing) {
      // Only the producer's plain diagnostic, not assertion text or console output.
      const end = xml.indexOf('<', i);
      const close = end === -1 ? undefined : readTag(xml, end)?.tag;
      if (close?.closing && close.name === 'text') {
        const message = xml.slice(i, end).trim();
        if (message === 'The active test run was aborted.' || message.startsWith('The active test run was aborted. Reason: ')) aborted = true;
      }
    } else if (tag.name === 'unittestresult' && tag.attrs.testname !== undefined) {
      const status = TRX_STATUS[(tag.attrs.outcome ?? '').toLowerCase()] ?? 'other';
      const duration = trxSeconds(tag.attrs.duration);
      rows.push({ name: tag.attrs.testname, status, ...(duration !== undefined ? { duration } : {}), ...(tag.attrs.testid ? { testId: tag.attrs.testid } : {}) });
    }
    if (!tag.selfClosing) depth++;
  }
  const tests = rows.map((r) => {
    const cls = r.testId ? classOf.get(r.testId) : undefined;
    return { name: r.name, status: r.status, ...(r.duration !== undefined ? { duration: r.duration } : {}), ...(cls ? { suite: cls } : {}) };
  });
  // A run VSTest reports as aborted may have lost results: the gate then says the run looks incomplete.
  return { results: { tests, summary: { tests: tests.length }, ...(aborted ? { extra: { aborted: true } } : {}) } };
}

// ----------------------------------------------------------------------------- TAP

type TapStatus = 'passed' | 'failed' | 'skipped';
interface TapRow {
  name: string;
  status: TapStatus;
  children?: TapFrame;
}
interface TapFrame {
  indent: number;
  rows: TapRow[];
  planned?: number;
  pending?: { name?: string; children?: TapFrame; unrecognized?: boolean };
  incomplete?: boolean;
}

// Buffered TAP subtests close with the result at their parent's indentation. Treat that
// result as a group summary, not a separately executed assertion. Only leaf tests are
// evidence; the parent names are retained as suite metadata for explicit suite tag scope.
export function tapToCtrf(text: string): CtrfLike {
  guard(text, 'TAP');
  const tests: CtrfLike['results']['tests'] = [];
  const tap14 = /^TAP version 14(?:\r?\n|$)/.test(text.trimStart());
  const root: TapFrame = { indent: 0, rows: [] };
  const stack = [root];
  let bailed = false;
  let yamlIndent: number | undefined;
  let yamlRow: TapRow | undefined;
  let lastResult: { row: TapRow; indent: number } | undefined;
  const finishChild = () => {
    const child = stack.pop()!;
    const parent = stack[stack.length - 1]!;
    if (!parent.pending || parent.pending.children) {
      parent.incomplete = true;
      return;
    }
    if (child.pending) child.incomplete = true;
    parent.pending.children = child;
  };
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trimStart().trimEnd();
    const indent = raw.length - raw.trimStart().length;
    // YAML diagnostics can contain text that looks like a test, plan, or subtest.
    // Never treat them as executable test results.
    if (yamlIndent !== undefined) {
      if (indent === yamlIndent && line === '...') {
        yamlIndent = undefined;
        yamlRow = undefined;
      } else if (indent === yamlIndent && yamlRow && !yamlRow.children && /^type:\s*(?:'suite'|"suite"|suite)\s*$/.test(line)) {
        // Native node:test also emits an OK summary for an empty describe, with no
        // nested plan at all. The producer's suite diagnostic can only withhold
        // evidence, never promote diagnostic text to an executed test.
        yamlRow.children = { indent: yamlIndent, rows: [], planned: 0 };
      }
      continue;
    }
    if (line === '---' && indent > 0) {
      yamlIndent = indent;
      yamlRow = lastResult && indent > lastResult.indent ? lastResult.row : undefined;
      continue;
    }
    if (line === '') continue;
    const plan = /^1\.\.(\d+)/.exec(line);
    const header = /^# Subtest(?::\s*(.*))?$/.exec(line);
    const result = /^(not ok|ok)\b\s*(\d+)?\s*-?\s*(.*)$/.exec(line);
    const bail = /^Bail out!/i.test(line);
    if (!plan && !header && !result && !bail) continue;
    while (stack.length > 1 && indent < stack[stack.length - 1]!.indent) finishChild();
    let frame = stack[stack.length - 1]!;
    if (indent > frame.indent) {
      // TAP14 explicitly permits bare subtests at four-space multiples, including
      // a deeper bare subtest as the first line. Older TAP needs a subtest header.
      const bare = tap14 && (indent - frame.indent) % 4 === 0 && /^ +$/.test(raw.slice(0, indent));
      const levels = bare ? (indent - frame.indent) / 4 : 1;
      if ((!bare && (tap14 || frame.pending?.name === undefined)) || frame.pending?.children || frame.pending?.unrecognized || stack.length + levels > 64 || indent > 256) {
        frame.pending = { ...frame.pending, unrecognized: true };
        bailed = true;
        continue;
      }
      for (let i = 0; i < levels; i++) {
        frame.pending ??= {};
        const child: TapFrame = { indent: bare ? frame.indent + 4 : indent, rows: [] };
        stack.push(child);
        frame = child;
      }
    }
    if (bail) {
      bailed = true;
      frame.incomplete = true;
      continue;
    }
    if (header) {
      if (frame.pending?.children || frame.pending?.unrecognized) frame.incomplete = true;
      frame.pending = { name: (header[1] ?? '').trim() };
      continue;
    }
    if (plan) {
      frame.planned = Number(plan[1]);
      continue;
    }
    if (!result) continue;
    let desc = result[3] ?? '';
    // SKIP/TODO directives are not part of the reported title or an executed assertion.
    // TAP::Parser recognizes words starting with SKIP, including SKIPPED.
    const dm = /(?:^|\s)#\s*((?:skip\w*|todo)\b.*)$/i.exec(desc);
    if (dm) desc = desc.slice(0, dm.index);
    const name = desc.trim() || `test ${result[2] ?? frame.rows.length + 1}`;
    let status: TapStatus = dm !== null ? 'skipped' : result[1] === 'ok' ? 'passed' : 'failed';
    const pending = frame.pending;
    if (pending?.unrecognized || (pending?.children && pending.name !== undefined && pending.name !== desc.trim())) {
      status = status === 'failed' ? 'failed' : 'skipped';
      frame.incomplete = true;
    }
    const row: TapRow = { name, status, ...(pending?.children ? { children: pending.children } : {}) };
    frame.rows.push(row);
    lastResult = { row, indent };
    delete frame.pending;
  }
  if (yamlIndent !== undefined || stack.length > 1 || root.pending?.children || root.pending?.unrecognized) bailed = true;

  let expandedLength = 0;
  const emit = (name: string, suite: string, status: TapStatus) => {
    expandedLength += suite.length + name.length;
    if (expandedLength > MAX_RESULTS_BYTES) throw new Error('TAP nested suite expansion exceeds the results size limit.');
    tests.push({ name, status, ...(suite !== '' ? { suite } : {}) });
  };
  const flatten = (frame: TapFrame, suite: string, forced?: TapStatus) => {
    // A nested block with no plan, missing rows or unclosed child cannot grant evidence.
    // Preserve root's historical missing-plan/plan discrepancy treatment (a run warning).
    const incomplete = frame !== root && (frame.incomplete || frame.planned === undefined || frame.planned !== frame.rows.length);
    if (incomplete) bailed = true;
    for (const row of frame.rows) {
      const status = row.status === 'failed' || forced === 'failed' ? 'failed' : row.status === 'skipped' || forced === 'skipped' || incomplete ? 'skipped' : 'passed';
      if (row.children) {
        // A failed group's children explain its result only if a child actually failed.
        // Otherwise an unexplained failure (e.g. a suite hook) cannot credit its leaves.
        const childFailure = row.children.rows.some((child) => child.status === 'failed');
        const childForced = forced === 'failed' || (status === 'failed' && !childFailure) ? 'failed' : status === 'skipped' ? 'skipped' : undefined;
        const childSuite = suite === '' ? row.name : suite + ' > ' + row.name;
        if (row.children.rows.length === 0) {
          // A nonpassing group marker preserves empty/failing suite information for
          // explicit suite tag scope without presenting the summary as a leaf test.
          emit('TAP group reported no leaf tests', childSuite, status === 'failed' ? 'failed' : 'skipped');
        } else flatten(row.children, childSuite, childForced);
      } else emit(row.name, suite, status);
    }
  };
  flatten(root, '');
  const countDifference = root.planned === undefined ? 0 : root.planned - root.rows.length;
  return { results: { tests, summary: { tests: Math.max(0, tests.length + countDifference) }, ...(bailed || root.incomplete ? { extra: { aborted: true } } : {}) } };
}

// ----------------------------------------------------------------------------- Cucumber JSON

const CUKE_TAG = /^@?okproof:([\w-]+\.[a-z0-9-]+)(#[0-9a-f]{4,8})?$/;

export function cucumberToCtrf(text: string): CtrfLike {
  guard(text, 'Cucumber');
  let doc: unknown;
  try {
    doc = JSON.parse(text);
  } catch (e) {
    throw new Error(`Not valid Cucumber JSON: ${(e as Error).message}`);
  }
  if (!Array.isArray(doc)) throw new Error('Not Cucumber JSON: expected an array of features.');
  const tests: CtrfLike['results']['tests'] = [];
  for (const f of doc) {
    if (!isObj(f) || !Array.isArray(f.elements)) continue;
    const feature = typeof f.name === 'string' ? f.name : '';
    const uri = typeof f.uri === 'string' ? f.uri : undefined;
    for (const el of f.elements) {
      if (!isObj(el) || el.type === 'background' || typeof el.name !== 'string') continue;
      const tags = [...(Array.isArray(f.tags) ? f.tags : []), ...(Array.isArray(el.tags) ? el.tags : [])]
        .map((t) => (isObj(t) && typeof t.name === 'string' ? CUKE_TAG.exec(t.name) : null))
        .filter((m): m is RegExpExecArray => m !== null)
        .map((m) => `[okproof:${m[1]}${m[2] ?? ''}]`);
      const statusOf = (s: Record<string, unknown>): string => (isObj(s.result) && typeof s.result.status === 'string' ? s.result.status.toLowerCase() : 'undefined');
      const list = (v: unknown): Record<string, unknown>[] => (Array.isArray(v) ? v.filter(isObj) : []);
      const stepList = list(el.steps);
      const steps = stepList.map(statusOf);
      // Cucumber-JVM and Ruby write hooks beside the steps (scenario before/after, and per step before/after). A failed
      // hook fails the scenario, so a hook that did not pass keeps it from counting as passed.
      const hooks = [...list(el.before), ...list(el.after), ...stepList.flatMap((s) => [...list(s.before), ...list(s.after)])].map(statusOf);
      const status = steps.includes('failed') || hooks.includes('failed') ? 'failed' : steps.length > 0 && steps.every((s) => s === 'passed') && hooks.every((s) => s === 'passed') ? 'passed' : 'skipped';
      tests.push({ name: [el.name, ...tags].join(' '), status, ...(uri ? { filePath: uri } : {}), ...(feature ? { suite: feature } : {}) });
    }
  }
  return { results: { tests, summary: { tests: tests.length } } };
}

// ----------------------------------------------------------------------------- Jest JSON

const JEST_STATUS: Record<string, string> = { passed: 'passed', failed: 'failed', pending: 'skipped', skipped: 'skipped', todo: 'skipped', disabled: 'skipped' };

export function jestToCtrf(text: string): CtrfLike {
  guard(text, 'Jest');
  let doc: unknown;
  try {
    doc = JSON.parse(text);
  } catch (e) {
    throw new Error(`Not valid Jest JSON: ${(e as Error).message}`);
  }
  if (!isObj(doc) || !Array.isArray(doc.testResults)) throw new Error('Not Jest JSON: expected testResults to be an array.');
  const tests: CtrfLike['results']['tests'] = [];
  for (const file of doc.testResults) {
    if (!isObj(file) || !Array.isArray(file.assertionResults)) continue;
    const filePath = typeof file.name === 'string' ? file.name : undefined;
    for (const a of file.assertionResults) {
      if (!isObj(a)) continue;
      const name = typeof a.fullName === 'string' && a.fullName !== '' ? a.fullName : typeof a.title === 'string' ? a.title : '';
      const anc = Array.isArray(a.ancestorTitles) ? a.ancestorTitles.filter((s): s is string => typeof s === 'string').join(' > ') : '';
      const status = JEST_STATUS[String(a.status)] ?? 'other';
      // jest.retryTimes(): a pass that took more than one invocation passed only on retry.
      const flaky = status === 'passed' && typeof a.invocations === 'number' && a.invocations > 1;
      tests.push({
        name,
        status,
        ...(flaky ? { flaky: true } : {}),
        ...(typeof a.duration === 'number' ? { duration: a.duration } : {}),
        ...(filePath ? { filePath } : {}),
        ...(anc ? { suite: anc } : {}),
      });
    }
  }
  const declared = typeof doc.numTotalTests === 'number' && Number.isInteger(doc.numTotalTests) ? doc.numTotalTests : tests.length;
  // A test file that failed to run (a syntax error, a crash in setup) reports no tests at all: the run is incomplete.
  const crashed = (typeof doc.numRuntimeErrorTestSuites === 'number' && doc.numRuntimeErrorTestSuites > 0) || doc.testResults.some((f) => isObj(f) && f.testExecError !== undefined && f.testExecError !== null);
  return { results: { tests, summary: { tests: declared }, ...(crashed ? { extra: { aborted: true } } : {}) } };
}

// ----------------------------------------------------------------------------- Allure results

const ALLURE_STATUS: Record<string, string> = { passed: 'passed', failed: 'failed', broken: 'failed', skipped: 'skipped', unknown: 'other' };
const ALLURE_SUITE_LABELS = ['parentSuite', 'suite', 'subSuite'];
const ALLURE_TAG = /^@?okproof:([\w-]+\.[a-z0-9-]+)(#[0-9a-f]{4,8})?$/;

/**
 * One Allure result (the content of a `*-result.json` file) or an array of them. `broken` (an unexpected error in the
 * test) counts as failed. A label `tag` with the value `okproof:7.1` becomes `[okproof:7.1]` on the title, like a
 * Cucumber tag. `statusDetails.flaky: true` on a passed test makes it flaky. The suite is the parentSuite, suite and
 * subSuite labels (else the testClass label); the duration is stop minus start.
 */
export function allureToCtrf(text: string): CtrfLike {
  guard(text, 'Allure');
  let doc: unknown;
  try {
    doc = JSON.parse(text);
  } catch (e) {
    throw new Error(`Not valid Allure JSON: ${(e as Error).message}`);
  }
  const list = Array.isArray(doc) ? doc : [doc];
  const tests: CtrfLike['results']['tests'] = [];
  for (const r of list) {
    if (!isAllure(r)) throw new Error('Not an Allure result: expected an object with uuid, name and status (a *-result.json file).');
    const labels = (Array.isArray(r.labels) ? r.labels : []).filter(isObj).filter((l) => typeof l.name === 'string' && typeof l.value === 'string') as Array<{ name: string; value: string }>;
    const tags = labels
      .filter((l) => l.name === 'tag')
      .map((l) => ALLURE_TAG.exec(l.value))
      .filter((m): m is RegExpExecArray => m !== null)
      .map((m) => `[okproof:${m[1]}${m[2] ?? ''}]`);
    const name = typeof r.name === 'string' ? r.name : String(r.fullName);
    const suites = ALLURE_SUITE_LABELS.map((n) => labels.find((l) => l.name === n)?.value).filter((v): v is string => v !== undefined && v !== '');
    const suite = suites.length > 0 ? suites.join(' > ') : labels.find((l) => l.name === 'testClass')?.value;
    const status = ALLURE_STATUS[String(r.status).toLowerCase()] ?? 'other';
    const flaky = status === 'passed' && isObj(r.statusDetails) && r.statusDetails.flaky === true;
    const duration = typeof r.start === 'number' && typeof r.stop === 'number' && r.stop >= r.start ? r.stop - r.start : undefined;
    // Preserve only a bounded opaque native identity; never serialize the runner's raw parameters or historyId.
    const history = typeof r.historyId === 'string' && /^[A-Za-z0-9_-]{1,256}$/.test(r.historyId)
      ? createHash('sha256').update(r.historyId).digest('hex') : undefined;
    tests.push({
      name: [name, ...tags].join(' '),
      status,
      ...(history !== undefined ? { allureHistoryDigest: history } : {}),
      ...(duration !== undefined ? { duration } : {}),
      ...(suite ? { suite } : {}),
      ...(flaky ? { flaky: true } : {}),
    });
  }
  return { results: { tests, summary: { tests: tests.length } } };
}

/**
 * The converter for each extra format. Adding a format means adding it to EXTRA_FORMATS, a converter here (the type
 * makes a missing one a compile error), a rule in sniffExtraFormat when it can be recognised, and a fixture.
 */
export const RESULTS_ADAPTERS: Readonly<Record<ExtraFormat, (text: string) => CtrfLike>> = {
  trx: trxToCtrf,
  tap: tapToCtrf,
  cucumber: cucumberToCtrf,
  jest: jestToCtrf,
  allure: allureToCtrf,
  'playwright-json': playwrightJsonToCtrf,
};

/** Converts `text` to a CTRF-shaped object when it is one of the extra formats (named, or recognised); undefined otherwise. */
export function convertExtraFormat(text: string, file: string, format?: string, inspectShard = false): CtrfLike | undefined {
  const kind = (format !== undefined && (EXTRA_FORMATS as readonly string[]).includes(format) ? (format as ExtraFormat) : undefined) ?? (format === undefined ? sniffExtraFormat(text, file) : undefined);
  return kind === 'playwright-json' && inspectShard ? playwrightJsonToCtrf(text, true) :
    kind === undefined ? undefined : RESULTS_ADAPTERS[kind](text);
}

// ----------------------------------------------------------------------------- Playwright JSON (`--reporter=json`)

/** Status a converted test carries when Playwright expected it not to pass (test.fail(), test.fixme(), test.skip()). */
export const EXPECTED_NOT_PASSED = 'expected-failure';
const MAX_PW_DEPTH = 64;

/**
 * Playwright's JSON reporter. A test counts as passed only when its expectedStatus is "passed" and its last result
 * passed: a test.fail() that failed is "expected" to Playwright but proves nothing, so it is never credited. A pass
 * after a failed attempt (status "flaky", or a passing result with retry > 0) is flaky.
 */
export function playwrightJsonToCtrf(text: string, inspectShard = false): CtrfLike {
  guard(text, 'Playwright JSON');
  const doc: unknown = JSON.parse(text);
  if (!isObj(doc) || !Array.isArray(doc.suites)) throw new Error('Not a Playwright JSON report: expected a top-level suites array.');
  const tests: CtrfLike['results']['tests'] = [];
  const walk = (suite: unknown, path: string[], depth: number, parentFile?: string): void => {
    if (!isObj(suite) || depth > MAX_PW_DEPTH) return;
    const title = typeof suite.title === 'string' ? suite.title : '';
    const file = typeof suite.file === 'string' ? suite.file : parentFile;
    // The file-level suite's title is the file name: not part of the test's title path.
    const here = title !== '' && title !== file ? [...path, title] : path;
    for (const spec of Array.isArray(suite.specs) ? suite.specs : []) {
      if (!isObj(spec)) continue;
      const name = [...here, typeof spec.title === 'string' ? spec.title : ''].filter((t) => t !== '').join(' > ');
      const filePath = typeof spec.file === 'string' ? spec.file : file;
      for (const t of Array.isArray(spec.tests) ? spec.tests : []) {
        if (!isObj(t)) continue;
        const results = (Array.isArray(t.results) ? t.results : []).filter(isObj);
        const last = results[results.length - 1];
        const lastStatus = typeof last?.status === 'string' ? last.status : undefined;
        const expected = typeof t.expectedStatus === 'string' ? t.expectedStatus : 'passed';
        let status: string;
        let flaky = false;
        if (expected !== 'passed') status = lastStatus === 'skipped' || t.status === 'skipped' ? 'skipped' : EXPECTED_NOT_PASSED;
        else if (lastStatus === 'passed') {
          status = 'passed';
          flaky = t.status === 'flaky' || results.length > 1 || (typeof last?.retry === 'number' && last.retry > 0);
        } else if (lastStatus === 'skipped' || (lastStatus === undefined && t.status === 'skipped')) status = 'skipped';
        else status = 'failed';
        const duration = typeof last?.duration === 'number' ? last.duration : undefined;
        const suiteName = here.join(' > ');
        tests.push({
          name,
          status,
          ...(duration !== undefined ? { duration } : {}),
          ...(filePath ? { filePath } : {}),
          ...(suiteName ? { suite: suiteName } : {}),
          ...(flaky ? { flaky: true } : {}),
        });
      }
    }
    for (const child of Array.isArray(suite.suites) ? suite.suites : []) walk(child, here, depth + 1, file);
  };
  for (const s of doc.suites) walk(s, [], 0);
  const shard = inspectShard && isObj(doc.config) ? doc.config.shard : undefined;
  const playwrightShard: ShardObservation = shard == null ? undefined :
    isObj(shard) && typeof shard.current === 'number' && Number.isSafeInteger(shard.current) && shard.current > 0 &&
    typeof shard.total === 'number' && Number.isSafeInteger(shard.total) && shard.total >= shard.current
      ? { current: shard.current, total: shard.total } : 'invalid';
  return { results: { tests, summary: { tests: tests.length } }, ...(playwrightShard === undefined ? {} : { playwrightShard }) };
}
