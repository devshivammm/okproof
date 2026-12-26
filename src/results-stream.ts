// Results files larger than the in-memory cap (MAX_RESULTS_BYTES, 50 MB) read without loading the whole file (issue #42).
//
//   JUnit XML  a chunked tokenizer reads the file in pieces and keeps only the structure the readers use:
//              testsuite / testcase tags, the failure / error / skipped / flaky markers and properties. Text,
//              CDATA, comments and everything else (the bulk of a huge file is system-out) is dropped as it is
//              read. The reduced document goes through the ordinary parseJUnit and inspectJUnit, so the outcomes
//              are exactly the ones the whole file would give. Memory is the size of that structure, not of the file.
//   CTRF JSON  a streaming scan finds results.tests and hands each test entry, one at a time, to parseCTRF; only
//              results.summary / extra / environment and the top-level extra are kept for the completeness check.
//   Other      TRX, TAP, Cucumber, Jest, Allure and Playwright JSON are converted from a whole document and are not streamed:
//              above the cap they keep the "larger than 50 MB" error.
//
// One pass also hashes the raw bytes (the ledger records that digest) and counts testcases. A file above
// MAX_STREAM_BYTES is still refused.
import { createHash } from 'node:crypto';
import { StringDecoder } from 'node:string_decoder';
import { MAX_RESULTS_BYTES, TESTNG_PROLOGUE_CHARS, parseJUnit, readTag, skipDeclaration, isOpenTestReportingRootTag, testngReportKind, type TestNGReportKind } from './junit.js';
import { parseCTRF } from './ctrf.js';
import { sniffExtraFormat } from './formats.js';
import type { TestOutcome } from './ledger.js';
import { openResultsFile, type CheckResultBytes } from './results-file.js';
import { inspectCtrf, inspectJUnit, type ResultsMeta } from './results-meta.js';

/** Largest file read as a stream. */
export const MAX_STREAM_BYTES = 2 * 1024 * 1024 * 1024;
/** Most test entries taken from one streamed file. */
export const MAX_STREAM_TESTS = 2_000_000;
const DEFAULT_CHUNK = 1024 * 1024;
/** An unfinished tag, longer than this when the buffer ends, is treated as malformed. */
const MAX_TAG_CARRY = 1024 * 1024;
const MAX_DECL = 4 * 1024 * 1024;
const MAX_TEST_ENTRY = 16 * 1024 * 1024;
const MAX_PART_ENTRY = 8 * 1024 * 1024;

export interface StreamedResults {
  outcomes: TestOutcome[];
  meta: ResultsMeta;
  /** sha256 of the file's bytes. */
  sha256: string;
  /** Size of the file. */
  bytes: number;
  /** The file has Playwright's attachment markers (JUnit only). */
  playwrightJUnit: boolean;
  /** TestNG producer/root advisory from the bounded raw XML prologue, if recognized. */
  testngReport?: TestNGReportKind;
}

// ----------------------------------------------------------------------------- JUnit

const KEEP_RAW = new Set(['testcase', 'testsuite', 'testsuites', 'property']);
const KEEP_NAME = new Set(['skipped', 'failure', 'error', 'flakyfailure', 'flakyerror', 'rerunfailure', 'rerunerror']);
const CLOSE_KEEP = new Set(['testcase', 'testsuite', 'testsuites']);

const isSpace = (c: number): boolean => c === 32 || c === 9 || c === 10 || c === 13;
const isNameEnd = (c: number): boolean => isSpace(c) || c === 62 || c === 47 || c === 61 || c === 60 || Number.isNaN(c);

/**
 * Why readTag gave up at `i`: 'more' when the buffer ended inside the tag (the next chunk may finish it), 'bad'
 * when the text there is not a tag whatever follows. Mirrors the exits of readTag.
 */
function tagFailure(xml: string, i: number): 'more' | 'bad' {
  const n = xml.length;
  let j = i + 1;
  if (xml.charCodeAt(j) === 47) j++;
  const nameStart = j;
  while (j < n && !isNameEnd(xml.charCodeAt(j))) j++;
  if (j >= n) return 'more';
  if (j === nameStart) return 'bad';
  for (;;) {
    while (j < n && isSpace(xml.charCodeAt(j))) j++;
    if (j >= n) return 'more';
    const c = xml.charCodeAt(j);
    if (c === 60) return 'bad';
    if (c === 62) return 'bad'; // readTag would have succeeded
    if (c === 47) {
      if (j + 1 >= n) return 'more';
      if (xml.charCodeAt(j + 1) === 62) return 'bad';
      j++;
      continue;
    }
    const aStart = j;
    while (j < n && !isNameEnd(xml.charCodeAt(j))) j++;
    if (j === aStart) {
      j++;
      continue;
    }
    while (j < n && isSpace(xml.charCodeAt(j))) j++;
    if (j >= n) return 'more';
    if (xml.charCodeAt(j) !== 61) continue;
    j++;
    while (j < n && isSpace(xml.charCodeAt(j))) j++;
    if (j >= n) return 'more';
    const q = xml.charCodeAt(j);
    if (q !== 34 && q !== 39) return 'bad';
    const close = xml.indexOf(q === 34 ? '"' : "'", j + 1);
    if (close === -1) return 'more';
    j = close + 1;
  }
}

/** Feeds JUnit text in pieces; `text()` is the reduced document. */
export class JUnitReducer {
  private readonly out: string[] = [];
  private outChars = 0;
  private carry = '';
  private firstElementSeen = false;
  private skipUntil: string | undefined;
  private readonly limit: number;

  constructor(limit: number = MAX_RESULTS_BYTES) {
    this.limit = limit;
  }

  private emit(s: string): void {
    this.outChars += s.length;
    if (this.outChars > this.limit) {
      throw new Error(`JUnit results hold more than ${Math.round(this.limit / (1024 * 1024))} MB of test entries even without system-out and other text; refusing to read them. Split the report.`);
    }
    // A slice of the chunk keeps the whole chunk alive in V8: copy the few characters kept.
    this.out.push(Buffer.from(s, 'utf8').toString('utf8'));
  }

  feed(chunk: string, final: boolean): void {
    let s = this.carry + chunk;
    this.carry = '';
    let i = 0;
    const n = s.length;
    if (this.skipUntil !== undefined) {
      const term = this.skipUntil;
      const e = s.indexOf(term);
      if (e === -1) {
        if (final) return;
        this.carry = term.length > 1 ? s.slice(Math.max(0, n - (term.length - 1))) : '';
        return;
      }
      this.skipUntil = undefined;
      i = e + term.length;
    }
    while (i < n) {
      const lt = s.indexOf('<', i);
      if (lt === -1) break;
      if (!final && n - lt < 9) {
        // Too short to tell "<!--", "<![CDATA[" or a tag from the start of one: wait for more text.
        this.carry = s.slice(lt);
        return;
      }
      let term: string | undefined;
      let from = 0;
      if (s.startsWith('<!--', lt)) {
        term = '-->';
        from = lt + 4;
      } else if (s.startsWith('<![CDATA[', lt)) {
        term = ']]>';
        from = lt + 9;
      } else if (s.startsWith('<?', lt)) {
        term = '?>';
        from = lt + 2;
      }
      if (term !== undefined) {
        const e = s.indexOf(term, from);
        if (e === -1) {
          if (!final) {
            this.skipUntil = term;
            this.carry = s.slice(Math.max(0, n - (term.length - 1)));
          }
          return;
        }
        i = e + term.length;
        continue;
      }
      if (s.startsWith('<!', lt)) {
        const e = skipDeclaration(s, lt);
        if (e >= n && !final) {
          if (n - lt > MAX_DECL) throw new Error('A declaration in the results file is larger than 4 MB; refusing to read it.');
          this.carry = s.slice(lt);
          return;
        }
        i = e;
        continue;
      }
      const r = readTag(s, lt);
      if (!r) {
        if (!final && tagFailure(s, lt) === 'more' && n - lt < MAX_TAG_CARRY) {
          this.carry = s.slice(lt);
          return;
        }
        i = lt + 1;
        continue;
      }
      i = r.next;
      const { tag } = r;
      if (!tag.closing && !this.firstElementSeen) {
        this.firstElementSeen = true;
        if (/^<test-run(?=[\s/>])/.test(s.slice(lt,r.next))) throw new Error('NUnit native XML requires explicit --format nunit.');
        if (isOpenTestReportingRootTag(s.slice(lt,r.next),tag)) throw new Error('Open Test Reporting requires explicit --format testng-otr; generic OTR is not supported. JUnit Platform reports use --format junit-otr.');
      }
      if (tag.closing) {
        if (CLOSE_KEEP.has(tag.name)) this.emit(`</${tag.name}>`);
      } else if (KEEP_RAW.has(tag.name)) this.emit(s.slice(lt, r.next));
      else if (KEEP_NAME.has(tag.name)) this.emit(`<${tag.name}/>`);
    }
    // Text after the last tag is dropped. A final feed leaves nothing behind.
    s = '';
  }

  text(): string {
    return this.out.join('');
  }
}

// ----------------------------------------------------------------------------- CTRF

interface Frame {
  type: '{' | '[';
  key?: string;
  /** In an object: expecting a key, or a value. */
  state: 'key' | 'value';
}

// Only the top-level shape fields used by buffered detection are retained.
// No metadata values or additional test entries are buffered for this check.
const SHAPE_KEYS = new Set(['results', 'config', 'stats', 'suites', 'numTotalTests', 'testResults', 'uuid', 'historyId', 'status', 'name', 'fullName']);
class BufferedOnlyFormat extends Error {}

type CaptureMode = 'test' | 'summary' | 'extra' | 'rootextra' | 'environment';

/** Feeds CTRF JSON text in pieces; test entries are mapped one at a time. */
export class CtrfScanner {
  readonly outcomes: TestOutcome[] = [];
  testcases = 0;
  private readonly frames: Frame[] = [];
  private inStr = false;
  private esc = false;
  private keyBuf: string | undefined;
  private started = false;
  private seenTests = false;
  private cap: { mode: CaptureMode; depth: number; parts: string[]; size: number; from: number } | undefined;
  private readonly kept: { summary?: unknown; extra?: unknown; rootextra?: unknown; environment?: unknown } = {};

  private readonly shape: Record<string, unknown> | undefined;
  private deferredRootExtraError: string | undefined;

  // The optional lower capture ceiling permits bounded scanner tests; it never raises either production cap.
  constructor(detectBufferedOnly = false, private readonly maxCaptureChars = MAX_TEST_ENTRY) {
    if (detectBufferedOnly) this.shape = {};
  }

  private fail(msg: string): never {
    throw new Error(msg);
  }

  private parse(text: string): unknown {
    try {
      return JSON.parse(text);
    } catch (err) {
      return this.fail(`Not valid CTRF JSON: ${(err as Error).message}`);
    }
  }

  /** Only direct entries of the results.tests array, not metadata inside a test. */
  private directTestEntry(): boolean {
    return this.frames.length === 3 && this.frames[0]!.key === 'results' && this.frames[1]!.type === '{' &&
      this.frames[1]!.key === 'tests' && this.frames[2]!.type === '[';
  }

  private invalidTestEntry(): never {
    return this.fail(`Not a CTRF report: results.tests[${this.testcases}] is not a test object.`);
  }

  private valueStart(c: string, at: number): void {
    const depth = this.frames.length;
    if (depth === 0) {
      if (c !== '{') this.fail('Not a CTRF report: expected an object with results.tests.');
      return;
    }
    const f0 = this.frames[0]!;
    if (this.shape && depth === 1 && f0.key && SHAPE_KEYS.has(f0.key)) {
      // Record only the type: buffered detection tests these shapes, not values.
      this.shape[f0.key] = c === '[' ? [] : c === '{' ? {} : c === '"' ? '' : null;
    } else if (this.shape && depth === 3 && f0.key === 'testResults' && this.frames[1]!.type === '[' && this.frames[2]!.type === '{' && this.frames[2]!.key === 'assertionResults' && c === '[') {
      this.shape.testResults = [{ assertionResults: [] }];
    }
    if (this.cap || this.deferredRootExtraError) return;
    let mode: CaptureMode | undefined;
    if (depth === 1 && f0.key === 'extra' && c === '{') mode = 'rootextra';
    else if (depth === 2 && f0.key === 'results' && this.frames[1]!.type === '{') {
      const k = this.frames[1]!.key;
      if (k === 'tests') {
        if (c !== '[') this.fail('Not a CTRF report: expected results.tests to be an array.');
        if (this.seenTests) this.fail('Not a CTRF report: results.tests appears twice.');
        this.seenTests = true;
      } else if (c === '{' && (k === 'summary' || k === 'extra' || k === 'environment')) mode = k;
    } else if (this.directTestEntry()) {
      if (c !== '{') this.invalidTestEntry();
      mode = 'test';
    }
    if (mode !== undefined) this.cap = { mode, depth, parts: [], size: 0, from: at };
  }

  private finishCapture(chunk: string, end: number): void {
    const cap = this.cap!;
    cap.parts.push(chunk.slice(cap.from, end));
    const doc = this.parse(cap.parts.join(''));
    this.cap = undefined;
    if (cap.mode === 'test') {
      if (++this.testcases > MAX_STREAM_TESTS) this.fail(`CTRF results hold more than ${MAX_STREAM_TESTS} tests; refusing to read them.`);
      for (const o of parseCTRF({ results: { tests: [doc] } })) this.outcomes.push(o);
    } else this.kept[cap.mode] = doc;
  }

  feed(chunk: string, final: boolean): void {
    const n = chunk.length;
    if (this.cap) this.cap.from = 0;
    for (let i = 0; i < n; i++) {
      const c = chunk[i]!;
      if (this.inStr) {
        if (this.esc) {
          this.esc = false;
          if (this.keyBuf !== undefined) this.keyBuf += `\\${c}`;
        } else if (c === '\\') this.esc = true;
        else if (c === '"') {
          this.inStr = false;
          if (this.keyBuf !== undefined) {
            const top = this.frames[this.frames.length - 1]!;
            top.key = this.keyBuf.includes('\\') ? (this.tryKey(this.keyBuf) ?? '') : this.keyBuf;
            if (this.shape && this.frames.length === 1 && top.key && SHAPE_KEYS.has(top.key)) this.shape[top.key] = null;
            this.keyBuf = undefined;
          }
        } else if (this.keyBuf !== undefined) {
          if (this.keyBuf.length < 200) this.keyBuf += c;
        }
        continue;
      }
      switch (c) {
        case ' ':
        case '\t':
        case '\n':
        case '\r':
        case '﻿':
          break;
        case '"': {
          const top = this.frames[this.frames.length - 1];
          if (top && top.type === '{' && top.state === 'key') this.keyBuf = '';
          else {
            if (!this.started) this.fail('Not a CTRF report: expected an object with results.tests.');
            this.valueStart(c, i);
          }
          this.inStr = true;
          break;
        }
        case '{':
        case '[':
          this.valueStart(c, i);
          this.started = true;
          this.frames.push({ type: c, state: c === '{' ? 'key' : 'value' });
          break;
        case '}':
        case ']': {
          if (this.frames.length === 0) this.fail('Not valid CTRF JSON: unexpected closing bracket.');
          this.frames.pop();
          if (this.cap && this.frames.length === this.cap.depth) this.finishCapture(chunk, i + 1);
          break;
        }
        case ':': {
          const top = this.frames[this.frames.length - 1];
          if (top && top.type === '{') top.state = 'value';
          break;
        }
        case ',': {
          const top = this.frames[this.frames.length - 1];
          if (top && top.type === '{') top.state = 'key';
          break;
        }
        default:
          // A scalar is never captured. Direct test entries must be objects, as in the buffered reader.
          if (!this.started) this.fail('Not a CTRF report: expected an object with results.tests.');
          if (!this.cap && !this.deferredRootExtraError && this.directTestEntry()) this.invalidTestEntry();
          break;
      }
    }
    if (this.cap) {
      this.cap.parts.push(chunk.slice(this.cap.from));
      this.cap.size += n - this.cap.from;
      this.cap.from = 0;
      const max = Math.min(this.maxCaptureChars, this.cap.mode === 'test' ? MAX_TEST_ENTRY : MAX_PART_ENTRY);
      if (this.cap.size > max) {
        const message = `A ${this.cap.mode === 'test' ? 'test entry' : 'summary section'} in the CTRF results is larger than ${Math.round(max / (1024 * 1024))} MB; refusing to read it.`;
        if (this.shape && this.cap.mode === 'rootextra') {
          // Top-level extra can belong to a buffered-only report. Retain only
          // the error and finish structural detection, discarding all captures.
          this.deferredRootExtraError = message;
          this.cap = undefined;
        } else this.fail(message);
      }
    }
    if (final) {
      if (this.inStr || this.frames.length > 0 || this.cap) this.fail('Not valid CTRF JSON: unexpected end of input.');
      // The prefix may have ended before format-defining fields. The bounded
      // projection lets the same detector recognize them without reading the
      // full document into memory. Explicit CTRF never enters this branch.
      if (this.shape && sniffExtraFormat(JSON.stringify(this.shape), 'report.json')) throw new BufferedOnlyFormat();
      if (this.deferredRootExtraError) this.fail(this.deferredRootExtraError);
      if (!this.seenTests) this.fail('Not a CTRF report: expected results.tests to be an array.');
    }
  }

  private tryKey(raw: string): string | undefined {
    try {
      return JSON.parse(`"${raw}"`) as string;
    } catch {
      return undefined;
    }
  }

  /** What the completeness check reads: the same fields inspectCtrf reads from a whole document. */
  meta(): ResultsMeta {
    const doc = { results: { tests: [], summary: this.kept.summary, extra: this.kept.extra, environment: this.kept.environment }, extra: this.kept.rootextra };
    const meta = inspectCtrf(JSON.stringify(doc));
    meta.testcases = this.testcases;
    return meta;
  }
}

// ----------------------------------------------------------------------------- driver

/** Which reader a file above the cap gets: 'junit', 'ctrf', or undefined when the format cannot be streamed. */
export function streamKind(file: string, head: string, format?: string): 'junit' | 'ctrf' | undefined {
  if (format !== undefined) return format === 'junit' || format === 'ctrf' ? format : undefined;
  const lower = file.toLowerCase();
  if (lower.endsWith('.trx') || lower.endsWith('.tap')) return undefined;
  const t = head.replace(/^﻿/, '').trimStart();
  if (/^TAP version \d+/.test(t)) return undefined;
  if (t.startsWith('[')) return undefined; // Cucumber JSON is an array of features
  if (t.startsWith('{')) return sniffExtraFormat(t.slice(0, 16384), file) ? undefined : 'ctrf';
  if (lower.endsWith('.json')) return 'ctrf';
  if (t.startsWith('<')) return /<TestRun[\s>]/.test(t.slice(0, 4000)) && /vstest|testrun/i.test(t.slice(0, 4000)) ? undefined : 'junit';
  return 'junit';
}

/** Reads `path` in chunks with the reader for `kind`. */
export async function streamResultsFile(path: string, kind: 'junit' | 'ctrf', chunkBytes: number = DEFAULT_CHUNK, checkBytes?: CheckResultBytes, detectBufferedOnly = false): Promise<StreamedResults> {
  const fh = await openResultsFile(path);
  try {
    const st = await fh.stat();
    if (!st.isFile()) throw new Error(`${path} is not a regular file.`);
    const checkSize = (bytes: number): void => {
      if (bytes > MAX_STREAM_BYTES) {
        throw new Error(`${path} is ${bytes} bytes, larger than the ${MAX_STREAM_BYTES / (1024 * 1024 * 1024)} GB limit for test results. Split the report or drop noisy output (system-out).`);
      }
      checkBytes?.(bytes);
    };
    checkSize(st.size);
    const hash = createHash('sha256');
    const decoder = new StringDecoder('utf8');
    const buf = Buffer.allocUnsafe(Math.max(1, chunkBytes));
    const junit = kind === 'junit' ? new JUnitReducer() : undefined;
    const ctrf = kind === 'ctrf' ? new CtrfScanner(detectBufferedOnly) : undefined;
    let marker = false;
    let overlap = '';
    let prologue = '';
    let total = 0;
    for (;;) {
      const { bytesRead } = await fh.read(buf, 0, buf.length, null);
      if (bytesRead === 0) break;
      total += bytesRead;
      checkSize(total);
      const piece = buf.subarray(0, bytesRead);
      hash.update(piece);
      const text = decoder.write(piece);
      if (junit) {
        if (prologue.length < TESTNG_PROLOGUE_CHARS) prologue += text.slice(0, TESTNG_PROLOGUE_CHARS - prologue.length);
        if (!marker) {
          const probe = overlap + text;
          marker = probe.includes('[[ATTACHMENT|');
          overlap = probe.slice(-13);
        }
        junit.feed(text, false);
      } else ctrf!.feed(text, false);
    }
    const rest = decoder.end();
    if (junit) {
      junit.feed(rest, true);
      const reduced = junit.text();
      const testngReport = testngReportKind(prologue + rest.slice(0, Math.max(0, TESTNG_PROLOGUE_CHARS - prologue.length)));
      return { outcomes: parseJUnit(reduced), meta: inspectJUnit(reduced), sha256: hash.digest('hex'), bytes: total, playwrightJUnit: marker && reduced.includes('<testsuite'), ...(testngReport === undefined ? {} : { testngReport }) };
    }
    ctrf!.feed(rest, true);
    return { outcomes: ctrf!.outcomes, meta: ctrf!.meta(), sha256: hash.digest('hex'), bytes: total, playwrightJUnit: false };
  } finally {
    await fh.close();
  }
}

/**
 * When `path` is larger than `cap` and its format can be streamed (JUnit XML, CTRF JSON): the streamed result.
 * Undefined for a file within the cap (the caller reads it whole) and for a format that cannot be streamed (the caller
 * keeps its "larger than the limit" error).
 */
export async function streamResultsIfLarge(path: string, format?: string, cap: number = MAX_RESULTS_BYTES, checkBytes?: CheckResultBytes): Promise<StreamedResults | undefined> {
  const fh = await openResultsFile(path);
  let head: string;
  try {
    const st = await fh.stat();
    if (!st.isFile() || st.size <= cap) return undefined;
    const b = Buffer.alloc(16384);
    const { bytesRead } = await fh.read(b, 0, b.length, 0);
    head = b.subarray(0, bytesRead).toString('utf8');
  } finally {
    await fh.close();
  }
  const kind = streamKind(path, head, format);
  if (kind === undefined) return undefined;
  try {
    return await streamResultsFile(path, kind, DEFAULT_CHUNK, checkBytes, format === undefined);
  } catch (e) {
    // A recognized buffered-only format receives the same size-limit error
    // from the ordinary reader as if it had been recognized in the prefix.
    if (e instanceof BufferedOnlyFormat) return undefined;
    throw e;
  }
}
