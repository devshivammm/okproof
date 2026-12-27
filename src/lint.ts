// Static weak-test lint. A tag is a claim; an assertion is evidence.
//
// Scans test source for tests whose title carries [okproof:<id>] and reports the
// ones whose body contains no assertion. Heuristic and runner-neutral: no
// parser, just a bracket/string/comment-aware scanner (JS, TS, Go) and an
// indentation block reader (Python). Every pass over the text is linear.
import { errorMessage } from './errors.js';
import { constants } from 'node:fs';
import { access, open, readdir, stat, lstat, realpath } from 'node:fs/promises';
import { join, resolve, relative, sep, isAbsolute } from 'node:path';
import { claimedCriteria, parseProof, readProofFileSafe, readRegularFileCapped } from './proof.js';
import { staleSourceTags, staleTagMessage, type StaleTag } from './taghash.js';
import { EXPECTED_FAILURE, type TestOutcome } from './ledger.js';
import { bodyWords, criterionKeywords, detectLang, missingKeywords, splitWords, stripTags, topWords } from './relevance.js';
import { judge, type WeakDetail } from './weak-signals.js';
import { pytestMarkersAsTags } from './pytest-marker.js';
import { OTHER_TEST_NAME, analyzeOther, otherLangOf } from './lint-langs.js';

export interface LintOptions {
  /** Project root: where test files are searched and where ".okproof" lives. Default ".". */
  dir?: string;
  /** Limit the scan: a directory, a file, or a simple glob such as "e2e/**\/*.spec.ts". */
  tests?: string;
  /** Folder holding proof files. Default "<dir>/.okproof". */
  proofDir?: string;
  /** Make "possibly unrelated" findings fail the run (result.ok false). Default false: advisory. */
  strictRelevance?: boolean;
  /** A test claiming more criteria than this is flagged (an error with strictRelevance). Default 3. */
  maxClaims?: number;
  /** Restrict source discovery to this root with no symlink/special-file probe. */
  confinedScan?: boolean;
  /** 'suite': the runner's suite or class names count as tag sites (--tag-scope suite), so suite-level tags are not warned about. */
  tagScope?: 'test' | 'suite';
}

/** Default for LintOptions.maxClaims. */
export const DEFAULT_MAX_CLAIMS = 3;

export interface LintFinding {
  file: string;
  line: number;
  ids: string[];
  /** The line holding the tag, trimmed. */
  title: string;
  /** Why a test is weak: no assertion at all, or only trivial ones such as expect(true).toBe(true). */
  reason?: 'none' | 'trivial';
  /** For a trivial test, the specific kind (dead code, swallowed failure, constant comparison ...). */
  detail?: WeakDetail;
  /** The test's own title without its tags (the function name for Python). Used to match a runner's outcome. */
  name?: string;
}

export interface RelevanceFinding {
  file: string;
  line: number;
  id: string;
  /** The test's own title, without the tag. */
  test: string;
  criterion: string;
  /** Key words of the criterion the test body never mentions. */
  missing: string[];
}

export interface OverclaimFinding {
  file: string;
  line: number;
  ids: string[];
  test: string;
  max: number;
}

export interface AnnotatedFinding {
  file: string;
  line: number;
  ids: string[];
  /** The test's own title, without the tag. */
  test: string;
  annotation: Annotation;
}

export interface LintResult {
  weak: LintFinding[];
  /**
   * Tagged tests carrying test.fail()/test.fixme()/test.skip() (conditional or not). JUnit reports an expected failure
   * as a pass, so such a test cannot prove its criterion from JUnit; read results with the okproof Playwright reporter.
   */
  annotated: AnnotatedFinding[];
  /** Tagged tests in which lint found at least one real, non-trivial assertion. */
  asserting: LintFinding[];
  /** Tests claiming more criteria than maxClaims. Advisory unless strictRelevance. */
  overclaims: OverclaimFinding[];
  /** Tagged tests whose body shares no key word with the criterion they claim. Advisory unless strictRelevance. */
  unrelated: RelevanceFinding[];
  /** Tags naming a criterion that no proof file lists. One finding per tag. */
  dangling: LintFinding[];
  /** Tags on a describe/suite/class with no tagged test inside it: runners report leaf test titles, so these claim nothing. Advisory. */
  suiteTagged: LintFinding[];
  /** Criterion ids no tagged test claims. */
  untested: { id: string; text: string }[];
  /** Hashed tags ([okproof:1.2#a1b2]) whose criterion text has changed since (see taghash.ts). */
  staleTags: StaleTag[];
  filesScanned: number;
  notes: string[];
  lines: string[];
  /** True when there is no weak test and no dangling tag (and, with strictRelevance, no unrelated test). */
  ok: boolean;
}

export const MAX_FILE_BYTES = 1_000_000;
export const MAX_FILES = 5000;
const MAX_ENTRIES = 200_000;
const MAX_TAGS_PER_FILE = 5000;
/** A test body is scanned for at most this many characters. */
const MAX_BODY_CHARS = 50_000;
/** Longest Python line examined; the rest of a longer line is ignored so no line is unbounded. */
const MAX_PY_LINE_CHARS = 20_000;
const PREFIX_WINDOW = 300;
const MAX_LITS = 2000;
const MAX_LIT_CHARS = 2000;
const MAX_PY_BLOCK_LINES = 2000;

const SKIP_DIRS = new Set(['node_modules', 'dist', '.git']);
const SOURCE_EXT = new Set(['ts', 'tsx', 'js', 'jsx', 'mjs', 'cjs', 'mts', 'cts', 'py', 'go', 'java', 'kt', 'cs', 'rb', 'php', 'rs']);
/** Languages whose tests are methods in classes, with braces for bodies. */
const CLIKE_EXT = new Set(['java', 'kt', 'cs']);
/** JavaScript and TypeScript extensions of a file under a `__tests__` folder (Jest treats every file there as a test). */
const DUNDER_TESTS_EXT = new Set(['js', 'jsx', 'mjs', 'cjs', 'ts', 'tsx', 'mts', 'cts']);

/** True for a script file anywhere under a `__tests__/` folder. Plain string checks: a pattern with an open-ended run before the extension backtracks on a crafted path. */
export function inDunderTests(rel: string): boolean {
  if (!(rel.startsWith('__tests__/') || rel.includes('/__tests__/'))) return false;
  const dot = rel.lastIndexOf('.');
  return dot > rel.lastIndexOf('/') && DUNDER_TESTS_EXT.has(rel.slice(dot + 1));
}

const TEST_NAME = /(?:\.(?:test|spec|e2e|cy)\.[a-z]{2,3}|(?:^|\/)test_[^/]*\.py|_test\.(?:py|go)|(?:Tests?|Spec|IT)\.(?:java|kt|cs)|(?:^|\/)Test[^/]*\.(?:java|kt|cs))$/;

// ---------------------------------------------------------------------------
// Scanners

/**
 * Characters after which a "/" starts a regex literal rather than a division.
 * Also: the start of a line, and the keyword `return`. After an identifier, a
 * number, ")" or "]" a "/" is a division.
 */
const REGEX_PREV = '(,=:[!&|?{};';
/** A regex literal longer than this is not scanned: bounds the work of a "/" that never closes. */
const MAX_REGEX_CHARS = 1000;

const isIdentChar = (c: string | undefined): boolean => c !== undefined && /[\w$]/.test(c);

/** True when the text just before `i` is the keyword `return` (a "/" after it starts a regex). */
function afterReturn(src: string, i: number): boolean {
  let k = i - 1;
  const stop = Math.max(0, i - 64);
  while (k >= stop && (src[k] === ' ' || src[k] === '\t' || src[k] === '\n' || src[k] === '\r')) k--;
  return k >= 5 && src.slice(k - 5, k + 1) === 'return' && !isIdentChar(src[k - 6]);
}

/** Text of a regex literal for the relevance check: escapes such as \b, \d, \w become spaces, so "\bhello\b" yields "hello". */
function regexText(body: string): string {
  return body.replace(/\\[a-zA-Z]/g, ' ');
}

interface Scan {
  /** The scanned text with strings, comments and regex literals blanked. */
  code: string;
  /** Contents of the string and template literals met on the way (capped). */
  lits: string[];
  /** Absolute index where the scan stopped. */
  end: number;
}

/**
 * Walk JS/TS/Go source from `from`, tracking (), {}, [] depth outside strings,
 * template literals, comments and regex literals. Stops when depth falls below
 * the depth it had at `tagIdx` (the close of the test call), at EOF, or after
 * MAX_BODY_CHARS.
 */
export function scanBraces(src: string, from: number, tagIdx: number): Scan {
  const n = src.length;
  const limit = Math.min(n, from + MAX_BODY_CHARS);
  const parts: string[] = [];
  const lits: string[] = [];
  const lit = (a: number, b: number): void => {
    if (lits.length < MAX_LITS) lits.push(src.slice(a, Math.min(b, a + MAX_LIT_CHARS)));
  };
  let codeStart = from;
  let depth = 0;
  let floor: number | undefined;
  let last = '';
  let lineStart = true;
  let i = from;
  const blank = (to: number): void => {
    parts.push(src.slice(codeStart, i), ' ');
    i = to;
    codeStart = to;
  };
  while (i < limit) {
    if (floor === undefined && i >= tagIdx) floor = depth;
    const c = src[i]!;
    const next = src[i + 1];
    if (c === '/' && next === '/') {
      const nl = src.indexOf('\n', i);
      blank(nl === -1 ? n : nl);
    } else if (c === '/' && next === '*') {
      const close = src.indexOf('*/', i + 2);
      blank(close === -1 ? n : close + 2);
    } else if (c === '/' && (lineStart || last === '' || REGEX_PREV.includes(last) || (isIdentChar(last) && afterReturn(src, i)))) {
      let j = i + 1;
      let inClass = false;
      let closed = false;
      const cap = Math.min(n, i + MAX_REGEX_CHARS);
      while (j < cap && src[j] !== '\n') {
        const d = src[j]!;
        if (d === '\\') j += 2;
        else {
          if (d === '[') inClass = true;
          else if (d === ']') inClass = false;
          else if (d === '/' && !inClass) {
            closed = true;
            break;
          }
          j++;
        }
      }
      if (closed) {
        // A regex literal is text the test mentions, like a string.
        if (lits.length < MAX_LITS) lits.push(regexText(src.slice(i + 1, Math.min(j, i + 1 + MAX_LIT_CHARS))));
        blank(j + 1);
        last = 'a';
      } else {
        last = c;
        i++;
      }
      lineStart = false;
    } else if (c === '"' || c === "'") {
      let j = i + 1;
      while (j < n && src[j] !== c && src[j] !== '\n') j += src[j] === '\\' ? 2 : 1;
      lit(i + 1, Math.min(j, n));
      blank(Math.min(n, src[j] === '\n' ? j : j + 1));
      last = 'a';
      lineStart = false;
    } else if (c === '`') {
      let j = i + 1;
      while (j < n && src[j] !== '`') j += src[j] === '\\' ? 2 : 1;
      lit(i + 1, Math.min(j, n));
      blank(Math.min(n, j + 1));
      last = 'a';
      lineStart = false;
    } else {
      if (c === '(' || c === '{' || c === '[') depth++;
      else if (c === ')' || c === '}' || c === ']') {
        depth--;
        if (floor !== undefined && depth < floor) {
          i++;
          break;
        }
      }
      if (c === '\n') lineStart = true;
      else if (c !== ' ' && c !== '\t' && c !== '\r') {
        last = c;
        lineStart = false;
      }
      i++;
    }
  }
  const end = Math.min(i, n);
  parts.push(src.slice(codeStart, end));
  return { code: parts.join(''), lits, end };
}

/** Blank Python strings (including triple-quoted) and # comments. */
export function stripPython(src: string, lits?: string[]): string {
  const lit = (a: number, b: number): void => {
    if (lits && lits.length < MAX_LITS) lits.push(src.slice(a, Math.min(b, a + MAX_LIT_CHARS)));
  };
  const n = src.length;
  const parts: string[] = [];
  let codeStart = 0;
  let i = 0;
  const blank = (to: number): void => {
    parts.push(src.slice(codeStart, i), ' ');
    i = to;
    codeStart = to;
  };
  while (i < n) {
    const c = src[i]!;
    if (c === '#') {
      const nl = src.indexOf('\n', i);
      blank(nl === -1 ? n : nl);
    } else if (c === '"' || c === "'") {
      if (src[i + 1] === c && src[i + 2] === c) {
        const close = src.indexOf(c.repeat(3), i + 3);
        lit(i + 3, close === -1 ? n : close);
        blank(close === -1 ? n : close + 3);
      } else {
        let j = i + 1;
        while (j < n && src[j] !== c && src[j] !== '\n') j += src[j] === '\\' ? 2 : 1;
        lit(i + 1, Math.min(j, n));
        blank(Math.min(n, src[j] === '\n' ? j : j + 1));
      }
    } else i++;
  }
  parts.push(src.slice(codeStart));
  return parts.join('');
}

const indentOf = (line: string): number => {
  let k = 0;
  while (k < line.length && (line[k] === ' ' || line[k] === '\t')) k++;
  return k;
};
const DEF = /^\s*(?:async\s+)?def\s/;

// ---------------------------------------------------------------------------
// Per-file analysis

interface FoundTest {
  line: number;
  title: string;
  ids: string[];
  weak: boolean;
  trivial: boolean;
  detail?: WeakDetail;
  /** The test's title or function name, without the tag. */
  name: string;
  /** Words (and stems) of the body, for the relevance check. */
  words: Set<string>;
  /** The tag is on a describe/suite/class, not on a leaf test. */
  suite?: boolean;
  /** Tags found inside the body of a suite-level tag. */
  inner?: number;
  /** A Playwright test.fail()/test.fixme()/test.skip() annotation on (or inside) the test. */
  annotation?: Annotation;
}

/** Playwright annotations that make a run's "pass" mean something other than "the test passed". */
export type Annotation = 'fail' | 'fixme' | 'skip';
const ANNOTATION_CALL = /(?<![\w$.])test\s*\.\s*(fail|fixme|skip)\s*\(/;

/** The first test.fail(/test.fixme(/test.skip( call in blanked test code (conditional or not), if any. */
export function annotationIn(code: string): Annotation | undefined {
  const m = ANNOTATION_CALL.exec(code);
  return m ? (m[1] as Annotation) : undefined;
}

const withAnnotation = (code: string): { annotation?: Annotation } => {
  const a = annotationIn(code);
  return a ? { annotation: a } : {};
};
interface FileFindings {
  tests: FoundTest[];
  tags: { id: string; hash?: string; line: number; title: string }[];
}

const TAG_AT = /\[okproof:([\w-]+\.[a-z0-9-]+)(?:#([0-9a-f]{8}|[0-9a-f]{4}))?\]/y;

function lineAt(src: string, idx: number, cache: { pos: number; line: number; nl: number }): number {
  // Tags arrive in ascending order; each newline is found once (amortised linear).
  if (cache.nl < 0) cache.nl = nextNewline(src, 0);
  while (cache.nl < idx) {
    cache.line++;
    cache.pos = cache.nl + 1;
    cache.nl = nextNewline(src, cache.pos);
  }
  return cache.line;
}

function nextNewline(src: string, from: number): number {
  const nl = src.indexOf('\n', from);
  return nl === -1 ? src.length : nl;
}

function lineText(src: string, idx: number): string {
  // Bounded windows: a pathological single line must not cost a full scan per tag.
  const from = Math.max(0, idx - 120);
  const before = src.slice(from, idx);
  const start = from + before.lastIndexOf('\n') + 1;
  const after = src.slice(idx, idx + 120);
  const nl = after.indexOf('\n');
  return src.slice(start, idx + (nl === -1 ? after.length : nl)).trim();
}


// ---------------------------------------------------------------------------
// Java, Kotlin and C#: the tag sits in an annotation or attribute ahead of the
// method (@DisplayName("... [okproof:1.1]")), so the body is the next brace block,
// not the call that encloses the tag. A declaration with no block body (abstract
// method, Kotlin or C# expression body, interface member) has nothing to judge.

interface CScan {
  code: string;
  lits: string[];
  end: number;
  /** Text between the tag and the opening brace (annotations, modifiers, the declaration). */
  header: string;
}

const MAX_HEADER_CHARS = 2000;

/** End of the string literal that starts at src[i] (a double quote); verbatim C# strings double their quotes. */
function cStringEnd(src: string, i: number): number {
  const n = src.length;
  if (src.startsWith('"""', i)) {
    const end = src.indexOf('"""', i + 3);
    return end === -1 ? n : end + 3;
  }
  const verbatim = src[i - 1] === '@';
  let j = i + 1;
  while (j < n) {
    const ch = src[j]!;
    if (verbatim) {
      if (ch === '"') {
        if (src[j + 1] === '"') j += 2;
        else return j + 1;
      } else j++;
    } else if (ch === '\\') j += 2;
    else if (ch === '"') return j + 1;
    else if (ch === '\n') return j;
    else j++;
  }
  return n;
}

/** End of the char literal that starts at src[i] (a single quote), or i + 1 when it is not one. */
function cCharEnd(src: string, i: number): number {
  const j = src[i + 1] === '\\' ? i + 3 : i + 2;
  return src[j] === "'" ? j + 1 : i + 1;
}

/** Index after the comment that starts at src[i], or -1 when src[i] does not start one. */
function cCommentEnd(src: string, i: number): number {
  if (src[i] !== '/') return -1;
  if (src[i + 1] === '/') {
    const nl = src.indexOf('\n', i);
    return nl === -1 ? src.length : nl;
  }
  if (src[i + 1] === '*') {
    const close = src.indexOf('*/', i + 2);
    return close === -1 ? src.length : close + 2;
  }
  return -1;
}

export function scanCLike(src: string, tagIdx: number): CScan | undefined {
  const n = src.length;
  let depth = 0;
  let bodyStart = -1;
  const headerLimit = Math.min(n, tagIdx + MAX_HEADER_CHARS);
  for (let i = tagIdx; i < headerLimit; ) {
    const c = src[i]!;
    const cm = cCommentEnd(src, i);
    if (cm !== -1) i = cm;
    else if (c === '"') i = cStringEnd(src, i);
    else if (c === "'") i = cCharEnd(src, i);
    else {
      if (c === '(' || c === '[') depth++;
      else if (c === ')' || c === ']') depth = Math.max(0, depth - 1);
      else if (depth === 0 && c === '{') {
        bodyStart = i;
        break;
      } else if (depth === 0 && (c === ';' || c === '=' || c === '}')) return undefined;
      i++;
    }
  }
  if (bodyStart === -1) return undefined;
  const limit = Math.min(n, bodyStart + MAX_BODY_CHARS);
  const parts: string[] = [];
  const lits: string[] = [];
  let codeStart = bodyStart;
  let braces = 0;
  let i = bodyStart;
  const blank = (to: number): void => {
    parts.push(src.slice(codeStart, i), ' ');
    i = to;
    codeStart = to;
  };
  while (i < limit) {
    const c = src[i]!;
    const cm = cCommentEnd(src, i);
    if (cm !== -1) blank(cm);
    else if (c === '"') {
      const end = cStringEnd(src, i);
      if (lits.length < MAX_LITS) lits.push(src.slice(i + 1, Math.min(end, i + 1 + MAX_LIT_CHARS)));
      blank(end);
    } else if (c === "'") blank(cCharEnd(src, i));
    else {
      i++;
      if (c === '{') braces++;
      else if (c === '}' && --braces === 0) break;
    }
  }
  const end = Math.min(i, n);
  parts.push(src.slice(codeStart, end));
  return { code: parts.join(''), lits, end, header: src.slice(tagIdx, bodyStart) };
}

/** The text of the string or backtick-quoted name on the tag's own line that contains the tag (the test's display name), or ''. */
function nameAround(src: string, idx: number): string {
  const nl = src.lastIndexOf('\n', idx - 1) + 1;
  for (const q of ['"', '`']) {
    const b = src.lastIndexOf(q, idx);
    if (b < nl) continue;
    const e = src.indexOf(q, idx);
    const eol = src.indexOf('\n', idx);
    if (e !== -1 && (eol === -1 || e < eol)) return src.slice(b + 1, e);
  }
  return '';
}

const hasWord = (text: string, word: string): boolean => text.split(/[^A-Za-z0-9_]+/).includes(word);

const SUITE_CALLS = ['describe(', 'describe.', 'suite(', 'context('];

/** Calls that start a test nested in another test: node:test `t.test(`, `t.it(`, Playwright `test.step(`. */
const NESTED_CALLS = ['.test(', '.it(', '.step(', 'test(', 'it('];

/** True when the tag sits in the title of a describe/suite/context call (JS and TS), or of one of `calls`. */
function suiteCallBefore(src: string, idx: number, calls: string[] = SUITE_CALLS, after = -1): boolean {
  const lineStart = src.lastIndexOf('\n', idx - 1) + 1;
  const prefix = src.slice(Math.max(lineStart, idx - PREFIX_WINDOW), idx);
  return calls.some((c) => {
    const at = prefix.lastIndexOf(c);
    // `after`: the call must start after this offset, so a second tag in the title of the test just seen is not a new call.
    // A tag earlier in the same call's title means this tag belongs to that call, not to one nested in it.
    return at !== -1 && idx - prefix.length + at > after && (at === 0 || !isIdentChar(prefix[at - 1]) || prefix[at - 1] === '.') && !prefix.includes('[okproof:', at);
  });
}

export function analyzeSource(src: string, python: boolean, clike = false): FileFindings {
  const out: FileFindings = { tests: [], tags: [] };
  const cache = { pos: 0, line: 1, nl: -1 };
  const pyLines = python ? src.split(/\r?\n/).map((l) => (l.length > MAX_PY_LINE_CHARS ? l.slice(0, MAX_PY_LINE_CHARS) : l)) : [];
  const pyTestAtDef = new Map<number, FoundTest>();
  let lastEnd = -1;
  let lastTest: FoundTest | undefined;
  let lastTestAt = -1;
  let subEnd = -1;
  let sub: FoundTest | undefined;
  let pos = 0;
  while (out.tags.length < MAX_TAGS_PER_FILE) {
    const idx = src.indexOf('[okproof:', pos);
    if (idx === -1) break;
    pos = idx + 7;
    TAG_AT.lastIndex = idx;
    const m = TAG_AT.exec(src);
    if (!m) continue;
    const id = m[1]!;
    const line = lineAt(src, idx, cache);
    out.tags.push({ id, ...(m[2] ? { hash: m[2] } : {}), line, title: lineText(src, idx) });

    if (python) {
      const defIdx = findPythonDef(pyLines, line - 1);
      if (defIdx === undefined) continue;
      const existing = pyTestAtDef.get(defIdx);
      if (existing) {
        if (!existing.ids.includes(id)) existing.ids.push(id);
        continue;
      }
      const lits: string[] = [];
      const code = stripPython(pythonBlock(pyLines, defIdx), lits);
      const t: FoundTest = {
        line,
        title: lineText(src, idx),
        ids: [id],
        ...judge(code, true),
        name: pyName(pyLines[defIdx]!),
        words: bodyWords(code, lits.filter((l) => !l.includes('[okproof:'))),
      };
      pyTestAtDef.set(defIdx, t);
      out.tests.push(t);
      continue;
    }

    // A subtest (t.test('... [okproof:1.2]')) inside a test is its own test with its own claims, not part of the parent's.
    if (!python && !clike && idx < subEnd && sub) {
      if (!sub.ids.includes(id)) sub.ids.push(id);
      continue;
    }
    if (!python && !clike && idx < lastEnd && lastTest && !lastTest.suite && suiteCallBefore(src, idx, NESTED_CALLS, lastTestAt)) {
      const window = src.slice(Math.max(0, idx - PREFIX_WINDOW), idx);
      const nlInWindow = window.lastIndexOf('\n');
      const from = idx - window.length + (nlInWindow === -1 ? 0 : nlInWindow + 1);
      const scan = scanBraces(src, from, idx);
      subEnd = scan.end;
      const own = scan.lits.find((l) => l.includes('[okproof:'));
      sub = { line, title: lineText(src, idx), ids: [id], ...judge(scan.code), ...withAnnotation(scan.code), name: own === undefined ? '' : stripTags(own), words: bodyWords(scan.code, scan.lits.filter((l) => !l.includes('[okproof:'))) };
      if (sub.name === '') sub.name = stripTags(sub.title);
      out.tests.push(sub);
      continue;
    }
    if (idx < lastEnd && lastTest) {
      if (!lastTest.ids.includes(id)) lastTest.ids.push(id);
      if (lastTest.suite) lastTest.inner = (lastTest.inner ?? 0) + 1;
      continue;
    }
    if (clike) {
      const cs = scanCLike(src, idx);
      if (!cs) {
        lastTest = undefined;
        continue; // no block body: nothing to judge
      }
      lastEnd = cs.end;
      const display = nameAround(src, idx);
      lastTestAt = idx;
      lastTest = {
        line,
        title: lineText(src, idx),
        ids: [id],
        ...judge(cs.code),
        name: display === '' ? '' : stripTags(display),
        words: bodyWords(cs.code, cs.lits.filter((l) => !l.includes('[okproof:'))),
        ...(hasWord(cs.header, 'class') || hasWord(cs.header, 'interface') || hasWord(cs.header, 'object') ? { suite: true } : {}),
      };
      if (lastTest.name === '') lastTest.name = stripTags(lastTest.title);
      out.tests.push(lastTest);
      continue;
    }
    const window = src.slice(Math.max(0, idx - PREFIX_WINDOW), idx);
    const nlInWindow = window.lastIndexOf('\n');
    const from = idx - window.length + (nlInWindow === -1 ? 0 : nlInWindow + 1);
    const scan = scanBraces(src, from, idx);
    lastEnd = scan.end;
    const own = scan.lits.find((l) => l.includes('[okproof:'));
    lastTestAt = idx;
    lastTest = {
      line,
      title: lineText(src, idx),
      ids: [id],
      ...judge(scan.code),
      ...withAnnotation(scan.code),
      name: own === undefined ? '' : stripTags(own),
      words: bodyWords(scan.code, scan.lits.filter((l) => !l.includes('[okproof:'))),
      ...(suiteCallBefore(src, idx) ? { suite: true } : {}),
    };
    if (lastTest.name === '') lastTest.name = stripTags(lastTest.title);
    out.tests.push(lastTest);
  }
  return out;
}

function pyName(defLine: string): string {
  const at = defLine.indexOf('def ');
  if (at === -1) return defLine.trim();
  let j = at + 4;
  while (defLine[j] === ' ') j++;
  let k = j;
  while (k < defLine.length && defLine[k] !== '(' && defLine[k] !== ':' && defLine[k] !== ' ') k++;
  return defLine.slice(j, k);
}

/** Index of the `def` line a tag on line `at` belongs to, if any. */
function findPythonDef(lines: string[], at: number): number | undefined {
  const here = lines[at] ?? '';
  if (DEF.test(here)) return at;
  const t = here.trimStart();
  if (t.startsWith('@') || t.startsWith('#')) {
    for (let k = at + 1; k < lines.length && k <= at + 10; k++) if (DEF.test(lines[k]!)) return k;
    return undefined;
  }
  const mine = indentOf(here);
  for (let k = at - 1; k >= 0 && k >= at - 200; k--) {
    const l = lines[k]!;
    if (DEF.test(l) && indentOf(l) < mine) return k;
  }
  return undefined;
}

function pythonBlock(lines: string[], defIdx: number): string {
  const base = indentOf(lines[defIdx]!);
  const out: string[] = [];
  for (let k = defIdx + 1; k < lines.length && out.length < MAX_PY_BLOCK_LINES; k++) {
    const l = lines[k]!;
    if (l.trim() !== '' && indentOf(l) <= base) break;
    out.push(l);
  }
  return out.join('\n');
}

// ---------------------------------------------------------------------------
// File discovery

/** Longest glob accepted for --tests. */
export const MAX_GLOB_CHARS = 512;

/** One path segment against one pattern segment: "*" any run, "?" one character. Two pointers, no regex: O(n*m) at worst. */
function segmentMatch(p: string, s: string): boolean {
  let pi = 0;
  let si = 0;
  let star = -1;
  let mark = 0;
  while (si < s.length) {
    if (pi < p.length && (p[pi] === '?' || p[pi] === s[si])) {
      pi++;
      si++;
    } else if (pi < p.length && p[pi] === '*') {
      star = pi++;
      mark = si;
    } else if (star !== -1) {
      pi = star + 1;
      si = ++mark;
    } else return false;
  }
  while (pi < p.length && p[pi] === '*') pi++;
  return pi === p.length;
}

/**
 * Match a "/"-separated relative path against a glob: "*" (not across "/"), "?",
 * a "**" segment (any number of directories, including none), literal text.
 * No regular expression is built from the pattern. Throws when the pattern is
 * longer than MAX_GLOB_CHARS. Work is bounded by segments(pattern) * segments(path).
 */
export function globMatch(glob: string, path: string): boolean {
  if (glob.length > MAX_GLOB_CHARS) throw new Error(`--tests pattern is longer than ${MAX_GLOB_CHARS} characters`);
  return matchGlobSegments(glob.split('/'), path.split('/'));
}

/** With descendants enabled, ask whether at least one more path segment could complete the match. */
function matchGlobSegments(ps: string[], ss: string[], descendants = false): boolean {
  // row[j]: pattern segments consumed so far match the first j path segments
  let row = new Array<boolean>(ss.length + 1).fill(false);
  row[0] = true;
  for (const [i, p] of ps.entries()) {
    const next = new Array<boolean>(ss.length + 1).fill(false);
    if (p === '**') {
      let any = false;
      for (let j = 0; j <= ss.length; j++) {
        any = any || row[j]!;
        next[j] = any;
      }
    } else {
      for (let j = 1; j <= ss.length; j++) next[j] = row[j - 1]! && segmentMatch(p, ss[j - 1]!);
    }
    row = next;
    if (descendants && row[ss.length] && (i < ps.length - 1 || p === '**')) return true;
  }
  return !descendants && row[ss.length]!;
}

/** Text of a regular file of at most MAX_FILE_BYTES; undefined for a symlink, a special file or one over the cap (counted on the bytes actually read). */
export async function readCapped(path: string): Promise<string | undefined> {
  const r = await readRegularFileCapped(path, MAX_FILE_BYTES);
  return 'text' in r ? r.text : undefined;
}

const insideRoot = (root: string, path: string): boolean => {
  const rel = relative(root, path);
  return rel !== '..' && !rel.startsWith('..' + sep) && !isAbsolute(rel);
};

/** Recheck the physical directory/file before discovery and capped reads.
 * This is a path-confinement check (not a claim of an atomic OS sandbox).
 * No file is opened just to discover whether it is a FIFO or symlink. */
async function confinedStat(root: string, physicalRoot: string, path: string) {
  if (!insideRoot(root, path)) throw new Error('Confined lint scan path is outside its repository.');
  const entry = await lstat(path);
  if (entry.isSymbolicLink() || !insideRoot(physicalRoot, await realpath(path))) {
    throw new Error('Confined lint scan refuses symlinks or paths outside its repository.');
  }
  return entry;
}

interface Walk {
  files: string[];
  truncated: boolean;
}

async function walk(
  base: string,
  root: string,
  filter: ((rel: string) => boolean) | undefined,
  validate: 'base' | 'all' | undefined,
  descendantsCanMatch?: (rel: string) => boolean,
  inspectDirectory?: (path: string) => Promise<void>,
): Promise<Walk> {
  const files: string[] = [];
  const stack = [base];
  let visited = 0;
  let truncated = false;
  while (stack.length > 0 && !truncated) {
    const d = stack.pop()!;
    if (inspectDirectory) await inspectDirectory(d);
    let entries;
    try {
      entries = await readdir(d, { withFileTypes: true });
    } catch (err) {
      if (validate === 'all' || (validate === 'base' && d === base)) {
        throw new Error(`Cannot read test search directory "${d}": ${errorMessage(err)}`);
      }
      continue;
    }
    entries.sort((a, b) => (a.name < b.name ? 1 : -1)); // popped in ascending order
    for (const e of entries) {
      if (++visited > MAX_ENTRIES) {
        truncated = true;
        break;
      }
      const full = join(d, e.name);
      if (e.isDirectory()) {
        if (!SKIP_DIRS.has(e.name) && (!descendantsCanMatch || descendantsCanMatch(relative(root, full).split(sep).join('/')))) {
          stack.push(full);
        }
      } else if (e.isFile()) {
        const rel = relative(root, full).split(sep).join('/');
        const ext = e.name.slice(e.name.lastIndexOf('.') + 1);
        if (!SOURCE_EXT.has(ext) || !(TEST_NAME.test(rel) || OTHER_TEST_NAME.test(rel) || inDunderTests(rel))) continue;
        if (filter && !filter(rel)) continue;
        if (files.length >= MAX_FILES) {
          truncated = true;
          break;
        }
        files.push(full);
      }
    }
  }
  files.sort();
  return { files, truncated };
}

async function loadCriteria(proofDir: string): Promise<{ id: string; text: string }[] | undefined> {
  let names: string[];
  try {
    names = await readdir(proofDir);
  } catch {
    return undefined;
  }
  const out: { id: string; text: string }[] = [];
  for (const n of names.filter((x) => x.endsWith('.md') && !x.startsWith('ledger-')).sort()) {
    try {
      const r = await readProofFileSafe(join(proofDir, n));
      if ('skipped' in r) continue;
      for (const c of parseProof(r.text).criteria) out.push({ id: c.id, text: c.text });
    } catch {
      // An unreadable proof file is reported by `okproof check`, not here.
    }
  }
  return out;
}

// ---------------------------------------------------------------------------

/** Test files under `root`: every test file, or the ones a directory, file or glob names. Notes say when the scan stopped early. */
export async function discoverTestFiles(
  root: string, tests?: string, validateInputs = false, confinedScan = false,
): Promise<{ files: string[]; notes: string[] }> {
  const notes: string[] = [];
  const physicalRoot = confinedScan ? await realpath(root) : undefined;
  let base = root;
  let filter: ((rel: string) => boolean) | undefined;
  let descendantsCanMatch: ((rel: string) => boolean) | undefined;
  let single: string | undefined;
  if (tests !== undefined && tests !== '') {
    const spec = tests.split(sep).join('/').replace(/^\.\//, '');
    if (/[*?]/.test(spec)) {
      const segs = spec.split('/');
      const firstGlob = segs.findIndex((s) => /[*?]/.test(s));
      base = resolve(root, segs.slice(0, firstGlob).join('/'));
      if (spec.length > MAX_GLOB_CHARS) throw new Error(`--tests pattern is longer than ${MAX_GLOB_CHARS} characters`);
      filter = (rel) => matchGlobSegments(segs, rel.split('/'));
      if (validateInputs) descendantsCanMatch = (rel) => matchGlobSegments(segs, rel.split('/'), true);
    } else {
      base = resolve(root, spec);
      if (physicalRoot !== undefined) {
        const target = await confinedStat(root, physicalRoot, base);
        if (target.isFile()) single = base;
        else if (!target.isDirectory()) throw new Error('Confined lint scan requires a regular file or directory.');
      } else if (validateInputs) {
        const target = await stat(base).catch((err: NodeJS.ErrnoException) => {
          if (err.code === 'ENOENT' || err.code === 'ENOTDIR') throw new Error(`No such test path: ${tests}`);
          throw new Error(`Cannot inspect test path "${tests}": ${errorMessage(err)}`);
        });
        if (target.isFile()) single = base;
        else if (!target.isDirectory()) throw new Error(`--tests must name a regular file, directory, or glob: "${tests}".`);
      } else {
        const fh = await open(base, 'r').catch(() => undefined);
        if (!fh) throw new Error(`No such test path: ${tests}`);
        try {
          if ((await fh.stat()).isFile()) single = base;
        } finally {
          await fh.close();
        }
      }
    }
  }

  let files: string[];
  if (single) files = [single];
  else {
    const inspect = physicalRoot !== undefined ? async (dir: string) => {
      if (!(await confinedStat(root, physicalRoot, dir)).isDirectory()) throw new Error('Confined lint scan requires a regular directory.');
    } : undefined;
    const w = await walk(base, root, filter, validateInputs ? (tests ? 'all' : 'base') : undefined, descendantsCanMatch, inspect);
    files = w.files;
    if (w.truncated) notes.push(`scan stopped early: more than ${MAX_FILES} test files or ${MAX_ENTRIES} entries`);
    else if (validateInputs && tests && files.length === 0) notes.push(`no test files matched --tests "${tests}"`);
  }
  return { files, notes };
}

/** The tagged tests and tags of one file's source, read the way lint reads them for its language. */
export function analyzeFile(path: string, src: string) {
  const other = otherLangOf(path);
  return other ? analyzeOther(src, other) : analyzeSource(path.endsWith('.py') ? pytestMarkersAsTags(src) : src, path.endsWith('.py'), CLIKE_EXT.has(path.slice(path.lastIndexOf('.') + 1)));
}

export async function lintTests(options: LintOptions = {}): Promise<LintResult> {
  return scanLintTests(options, false);
}

/** Input validation is for the standalone CLI, not a change to evidence or SDK scan policy. */
export async function lintCommandTests(options: LintOptions): Promise<LintResult> {
  const dir = options.dir ?? '.';
  const root = resolve(dir);
  const invalid = (err: unknown): never => {
    throw new Error(`Cannot read lint scan directory "${dir}": ${errorMessage(err)}`);
  };
  const target = await stat(root).catch(invalid);
  if (!target.isDirectory()) throw new Error(`Lint scan directory "${dir}" is not a directory.`);
  await access(root, constants.R_OK | constants.X_OK).catch(invalid);
  return scanLintTests({ ...options, dir: root }, true);
}

async function scanLintTests(options: LintOptions, validateInputs: boolean): Promise<LintResult> {
  const root = resolve(options.dir ?? '.');
  const { files, notes } = await discoverTestFiles(root, options.tests, validateInputs, options.confinedScan);
  const physicalRoot = options.confinedScan ? await realpath(root) : undefined;

  const criteria = await loadCriteria(options.proofDir ? resolve(root, options.proofDir) : join(root, '.okproof'));
  const textOf = new Map<string, string>();
  for (const c of criteria ?? []) if (!textOf.has(c.id)) textOf.set(c.id, c.text);
  const weak: LintFinding[] = [];
  const asserting: LintFinding[] = [];
  const overclaims: OverclaimFinding[] = [];
  const maxClaims = options.maxClaims ?? DEFAULT_MAX_CLAIMS;
  const unrelated: RelevanceFinding[] = [];
  const dangling: LintFinding[] = [];
  const suiteTagged: LintFinding[] = [];
  const annotated: AnnotatedFinding[] = [];
  const seenIds = new Set<string>();
  const pending: { file: string; tags: FileFindings['tags'] }[] = [];
  let scanned = 0;
  for (const f of files) {
    if (physicalRoot !== undefined && !(await confinedStat(root, physicalRoot, f)).isFile()) throw new Error('Confined lint scan requires a regular source file.');
    const rel = relative(root, f).split(sep).join('/');
    let src: string | undefined;
    try {
      src = await readCapped(f);
    } catch (err) {
      if (validateInputs && options.tests) throw new Error(`Cannot read test file "${rel}": ${errorMessage(err)}`);
      continue;
    }
    if (src === undefined) {
      notes.push(`skipped ${rel}: larger than ${MAX_FILE_BYTES} bytes, or not a regular file`);
      continue;
    }
    scanned++;
    const found = analyzeFile(f, src);
    for (const t of found.tests) {
      if (t.weak) weak.push({ file: rel, line: t.line, ids: t.ids, title: t.title, reason: t.trivial ? 'trivial' : 'none', name: t.name, ...(t.detail ? { detail: t.detail } : {}) });
      else asserting.push({ file: rel, line: t.line, ids: t.ids, title: t.title, name: t.name });
      if (t.suite && !t.inner && options.tagScope !== 'suite') suiteTagged.push({ file: rel, line: t.line, ids: t.ids, title: t.title });
      const ann = (t as { annotation?: Annotation }).annotation;
      if (ann) annotated.push({ file: rel, line: t.line, ids: t.ids, test: t.name, annotation: ann });
      if (t.ids.length > maxClaims) overclaims.push({ file: rel, line: t.line, ids: t.ids, test: t.name, max: maxClaims });
      // A test with no assertions is already reported weak; relevance is about the rest.
      if (t.weak && !t.trivial) continue;
      for (const id of t.ids) {
        const text = textOf.get(id);
        if (text === undefined) continue;
        const keys = criterionKeywords(text);
        if (keys.length === 0) continue; // nothing to compare: all stopwords
        // The test title counts too: it often holds the criterion's words while the body only calls helpers.
        const titleWords = new Set(splitWords(stripTags(t.title), [], 400));
        const words = titleWords.size === 0 ? t.words : new Set([...t.words, ...titleWords]);
        if (missingKeywords(keys, words, detectLang(text)).length === keys.length) {
          unrelated.push({ file: rel, line: t.line, id, test: t.name, criterion: text, missing: topWords(keys) });
        }
      }
    }
    for (const t of found.tags) seenIds.add(t.id);
    pending.push({ file: rel, tags: found.tags });
  }

  const untested: LintResult['untested'] = [];
  if (!criteria || criteria.length === 0) {
    notes.push('no proof files found: skipped the dangling-tag and untested-criterion checks');
  } else {
    const known = new Set(criteria.map((c) => c.id));
    for (const p of pending) {
      for (const t of p.tags) if (!known.has(t.id)) dangling.push({ file: p.file, line: t.line, ids: [t.id], title: t.title });
    }
    for (const c of criteria) if (!seenIds.has(c.id)) untested.push(c);
  }
  const staleTags = staleSourceTags(pending, textOf);

  const lines: string[] = [];
  for (const w of weak) {
    const why = w.reason === 'trivial' ? (w.detail ? `no assertion that can fail (${w.detail})` : 'only trivial assertions (such as expect(true).toBe(true)) in test body') : 'no assertion in test body';
    lines.push(`WEAK      ${w.file}:${w.line}  [okproof:${w.ids.join(', ')}] ${why}: ${w.title}`);
  }
  for (const u of unrelated) {
    const text = u.criterion.length > 100 ? `${u.criterion.slice(0, 97)}...` : u.criterion;
    lines.push(`UNRELATED ${u.file}:${u.line}  possibly unrelated: test '${u.test}' claims ${u.id} ('${text}') but never mentions ${u.missing.join(', ')}`);
  }
  for (const o of overclaims) lines.push(`OVERCLAIM ${o.file}:${o.line}  test '${o.test}' claims ${o.ids.length} criteria (${o.ids.join(', ')}); more than ${o.max} in one test is rarely real coverage. Split it, or raise --max-claims`);
  for (const a of annotated) lines.push(`EXPECTED  ${a.file}:${a.line}  [okproof:${a.ids.join(', ')}] test '${a.test}' is marked test.${a.annotation}(): a JUnit "pass" may be an expected failure, so it proves nothing there. Remove the annotation or read results with the okproof Playwright reporter`);
  for (const g of suiteTagged) lines.push(`SUITE-TAG ${g.file}:${g.line}  [okproof:${g.ids.join(', ')}] is on a describe/suite/class and no test inside it carries a tag. Runners report test titles, so this claims nothing: tag each test, or use --tag-scope suite if your runner reports suite names`);
  for (const d of dangling) lines.push(`DANGLING  ${d.file}:${d.line}  [okproof:${d.ids[0]}] no such criterion in any proof file`);
  for (const s of staleTags) lines.push(`STALE-TAG ${s.file}:${s.line}  ${staleTagMessage(s.id, `[okproof:${s.id}#${s.had}]`, s.had, s.now)}`);
  for (const u of untested) lines.push(`UNTESTED  ${u.id}  ${u.text}: no tagged test`);
  for (const n of notes) lines.push(`note: ${n}`);
  const strictRelevance = options.strictRelevance === true;
  const ok = weak.length === 0 && dangling.length === 0 && staleTags.length === 0 && (!strictRelevance || (unrelated.length === 0 && overclaims.length === 0));
  lines.push(
    `okproof lint: ${scanned} test file${scanned === 1 ? '' : 's'} scanned, ${weak.length} weak, ${unrelated.length} possibly unrelated${strictRelevance ? '' : ' (advisory)'}, ${overclaims.length} over-claiming${strictRelevance ? '' : ' (advisory)'}, ${dangling.length} dangling tag${dangling.length === 1 ? '' : 's'}, ${untested.length} untested criteri${untested.length === 1 ? 'on' : 'a'}`,
  );
  return { weak, annotated, asserting, overclaims, unrelated, dangling, suiteTagged, untested, staleTags, filesScanned: scanned, notes, lines, ok };
}

// ---------------------------------------------------------------------------
// Feeding lint into the ledger

const norm = (s: string): string => stripTags(s).toLowerCase();

const slashes = (p: string): string => p.replace(/\\/g, '/').replace(/^\.\//, '').toLowerCase();

/** True unless both sides name a file and they are different files (one path may be relative to a different root). */
function sameFile(found: string, outcomeFile: string | undefined): boolean {
  if (outcomeFile === undefined || outcomeFile === '') return true;
  const a = slashes(found);
  const b = slashes(outcomeFile);
  return a === b || a.endsWith(`/${b}`) || b.endsWith(`/${a}`);
}

/**
 * How a test the lint read (its own title, tags removed) matches a runner's outcome title.
 * 'exact': the same title. 'near': the runner added a describe prefix ("suite > name", "suite name") or a
 * parameter/subtest suffix ("name[1]", "name/sub"). Never a plain substring: a weak test called "login"
 * must not match the strong test "login works".
 */
export function matchTestName(name: string, title: string): 'exact' | 'near' | undefined {
  const n = norm(name).trim();
  const t = norm(title).trim();
  if (n === '') return 'near'; // a finding with no name matches by tag alone
  if (t === n) return 'exact';
  if (t.endsWith(n)) {
    const before = t.slice(0, t.length - n.length);
    if (/[\s>/:.|\u203a-]$/.test(before)) return 'near';
  }
  if (t.startsWith(n) && '[(/'.includes(t.charAt(n.length))) return 'near';
  return undefined;
}

/**
 * Mark the outcomes lint found weak as having asserted nothing (assertions = 0),
 * so their criterion becomes "unproven" instead of "met". Matched by the
 * [okproof:<id>] tag plus the test title: the outcome must claim one of the
 * finding's ids and its title (tags removed) must contain the finding's test
 * name, or the other way round. A runner's own assertion count is the authority:
 * a count above zero stands, except for a test lint calls trivial. Returns new
 * outcomes; the input is not changed.
 */
export function applyLintToOutcomes(
  outcomes: TestOutcome[],
  weak: LintFinding[],
  asserting: LintFinding[] = [],
): { outcomes: TestOutcome[]; marked: string[]; upgraded: string[] } {
  const marked: string[] = [];
  const upgraded: string[] = [];
  const result = outcomes.map((o) => {
    const ids = claimedCriteria(o.title);
    if (ids.length === 0) return o;
    // Identity is the full title (and the file, when both sides say): the tests lint read that this outcome could be.
    let near: { f: LintFinding; weak: boolean; kind: 'exact' | 'near' }[] = [];
    for (const [list, isWeak] of [[weak, true], [asserting, false]] as const) {
      for (const f of list) {
        if (!f.ids.some((id) => ids.includes(id)) || !sameFile(f.file, o.file)) continue;
        const kind = matchTestName(f.name ?? '', o.title);
        if (kind) near.push({ f, weak: isWeak, kind });
      }
    }
    // An exact title match beats any near one.
    if (near.some((c) => c.kind === 'exact')) near = near.filter((c) => c.kind === 'exact');
    const weakHit = near.find((c) => c.weak);
    const strongHit = near.find((c) => !c.weak);
    // One title that is both a weak test and a strong one (same title in two files, no file in the results): say nothing.
    if (weakHit && strongHit) return o;
    const hit = weakHit?.f;
    if (!hit) {
      // The runner did not say how many assertions ran, but lint read the test and found a real one:
      // that is evidence enough not to punish runners (node:test, vitest, jest) that report no counts.
      if (o.assertions === undefined && strongHit) {
        upgraded.push(o.title);
        return { ...o, assertions: 1, assertionsFrom: 'lint' as const };
      }
      return o;
    }
    if (o.assertions !== undefined && !(hit.reason === 'trivial' && o.assertions > 0)) return o;
    marked.push(o.title);
    return { ...o, assertions: 0 };
  });
  return { outcomes: result, marked, upgraded };
}

export interface LintOutcomesOptions {
  /** Project root to scan for test files. Default ".". */
  dir?: string;
  /** Limit the scan to a path or glob. Default: every test file under dir. */
  tests?: string;
  /** Folder holding proof files. */
  proofDir?: string;
  strictRelevance?: boolean;
  maxClaims?: number;
  confinedScan?: boolean;
  tagScope?: 'test' | 'suite';
}

export interface LintOutcomesResult {
  outcomes: TestOutcome[];
  /** Titles of outcomes marked weak by lint. */
  marked: string[];
  /** Titles whose unknown assertion count lint replaced with a positive one (it found a real assertion). */
  upgraded: string[];
  lint: LintResult;
  /** Human lines: one per marked test, plus advisory relevance warnings. */
  lines: string[];
  /** Exact affected criterion IDs for identity advisories; other scan diagnostics remain global. */
  identityWarningCriteria: ReadonlyMap<string, readonly string[]>;
  /** False only with strictRelevance and an unrelated test. */
  ok: boolean;
}

/** A diagnostic prefix for unmatched static assertion evidence (not a grading signal). */
export const UNMATCHED_ASSERTING_SOURCE = 'okproof lint: asserting source could not be associated with the reported test identity:';

/** Run lint and apply its weak findings to `outcomes`. Relevance stays advisory unless strictRelevance. */
export async function lintOutcomes(outcomes: TestOutcome[], options: LintOutcomesOptions = {}): Promise<LintOutcomesResult> {
  const lint = await lintTests({ dir: options.dir, tests: options.tests, proofDir: options.proofDir, strictRelevance: options.strictRelevance, maxClaims: options.maxClaims, confinedScan: options.confinedScan, tagScope: options.tagScope });
  const applied = applyLintToOutcomes(outcomes, lint.weak, lint.asserting);
  // Remember which criteria lint thinks a test is unrelated to: such a test cannot reach evidence level E2 for them.
  const marked = applied.outcomes.map((o) => {
    const ids = claimedCriteria(o.title);
    const to = ids.filter((id) => lint.unrelated.some((u) => u.id === id && sameFile(u.file, o.file) && matchTestName(u.test, o.title) !== undefined));
    return to.length > 0 ? { ...o, unrelatedTo: to } : o;
  });
  // A test.fail()/fixme()/skip() test's "pass" in JUnit may be an expected failure: withhold it, never credit it.
  const withheld: string[] = [];
  applied.outcomes = marked.map((o) => {
    if (o.status !== 'passed' && o.status !== 'flaky') return o;
    const ids = claimedCriteria(o.title);
    const a = lint.annotated.find((f) => f.ids.some((id) => ids.includes(id)) && sameFile(f.file, o.file) && matchTestName(f.test, o.title) !== undefined);
    if (!a) return o;
    withheld.push(o.title);
    return { ...o, status: EXPECTED_FAILURE, evidence: `marked test.${a.annotation}() in ${a.file}:${a.line}; a JUnit pass cannot tell an expected failure from a real pass` };
  });
  const lines: string[] = [];
  const identityWarningCriteria = new Map<string, readonly string[]>();
  for (const m of applied.marked) lines.push(`okproof lint: marked weak (no real assertion): ${m}`);
  for (const m of withheld) lines.push(`okproof lint: withheld (test.fail/fixme/skip annotation; use the okproof Playwright reporter for the real result): ${m}`);
  for (const m of applied.upgraded) lines.push(`okproof lint: real assertion found (runner reported no count): ${m}`);
  // A similar criterion tag is not a source/runtime identity match. Report
  // the discrepancy only for a passed outcome still missing assertion counts
  // after lint, and only when the selected source actually contains a tagged
  // asserting test. Never fill in a count or infer which test ran.
  for (const o of applied.outcomes) {
    if (o.status !== 'passed' || o.assertions !== undefined) continue;
    const ids = claimedCriteria(o.title);
    const asserting = lint.asserting.filter(f => f.ids.some(id => ids.includes(id)));
    if (!asserting.length || asserting.some(f => sameFile(f.file, o.file) && matchTestName(f.name ?? '', o.title) !== undefined)) continue;
    const affected = ids.filter(id => asserting.some(f => f.ids.includes(id)));
    const line = `${UNMATCHED_ASSERTING_SOURCE} ${o.title}; the scoped scan found real assertions for ${affected.join(', ')}, but its source title or file does not match this report. Assertion count remains unknown. Use an assertion-aware report or preserve the source test identity, then re-run.`;
    lines.push(line);
    identityWarningCriteria.set(line, affected);
  }
  for (const o of lint.overclaims) lines.push(`okproof lint: over-claiming: test '${o.test}' claims ${o.ids.length} criteria (${o.ids.join(', ')}), more than ${o.max}`);
  for (const u of lint.unrelated) lines.push(`okproof lint: possibly unrelated: test '${u.test}' claims ${u.id} but never mentions ${u.missing.join(', ')}`);
  const ok = options.strictRelevance !== true || (lint.unrelated.length === 0 && lint.overclaims.length === 0);
  return { outcomes: applied.outcomes, marked: applied.marked, upgraded: applied.upgraded, lint, lines, identityWarningCriteria, ok };
}
