// okproof suggest: for each criterion no test claims, rank the existing, untagged
// tests whose names share the most key words with it. Advisory only: it prints
// candidate tags and never edits a test. English-only stemming (see relevance.ts).
import { resolve } from 'node:path';
import { claimedCriteria } from './proof.js';
import { bodyWords, criterionKeywords, detectLang, missingKeywords, stripTags } from './relevance.js';
import { discoverTestFiles, lintTests, readCapped } from './lint.js';
import type { TestOutcome } from './ledger.js';
import { loadResults, splitResultsSpec } from './results-merge.js';

export interface Candidate {
  title: string;
  /** Where the test is, when it was found in source. */
  file?: string;
  line?: number;
  /** Share of the criterion's key words the test's name mentions (0 to 1). */
  score: number;
  shared: string[];
  /** The tag to add to the test's title. */
  tag: string;
}

export interface Suggestion {
  id: string;
  text: string;
  candidates: Candidate[];
}

export interface TestName {
  title: string;
  file?: string;
  line?: number;
  words: Set<string>;
}

const MAX_CANDIDATES_SCANNED = 20_000;

// Match only a complete, lexically resolved file path and the exact reported
// title. Never infer a file from a basename or a test from its title alone.
function candidateKey(t: TestName, cwd: string): string | undefined {
  return t.file === undefined || t.file.trim() === '' ? undefined : JSON.stringify([resolve(cwd, t.file), t.title]);
}

function uniqueCandidateIndices(tests: TestName[], cwd: string): Map<string, number | undefined> {
  const indices = new Map<string, number | undefined>();
  tests.forEach((t, i) => {
    const key = candidateKey(t, cwd);
    if (key !== undefined) indices.set(key, indices.has(key) ? undefined : i);
  });
  return indices;
}

export function testName(title: string, file?: string, line?: number): TestName {
  return { title, ...(file !== undefined ? { file } : {}), ...(line !== undefined ? { line } : {}), words: bodyWords('', [title]) };
}

/** Candidate tests for each criterion, best first. A candidate must share at least one key word, and a criterion with no key word gets none. */
export function rankSuggestions(criteria: { id: string; text: string }[], tests: TestName[], max = 3): Suggestion[] {
  const scanned = tests.slice(0, MAX_CANDIDATES_SCANNED);
  return criteria.map((c) => {
    const keys = criterionKeywords(c.text);
    const ranked: Candidate[] = [];
    if (keys.length > 0) {
      for (const t of scanned) {
        const missing = missingKeywords(keys, t.words, detectLang(c.text));
        const shared = keys.filter((k) => !missing.includes(k));
        if (shared.length === 0) continue;
        ranked.push({ title: t.title, ...(t.file !== undefined ? { file: t.file } : {}), ...(t.line !== undefined ? { line: t.line } : {}), score: Math.round((shared.length / keys.length) * 100) / 100, shared, tag: `[okproof:${c.id}]` });
      }
    }
    ranked.sort((x, y) => y.shared.length - x.shared.length || y.score - x.score || (x.title < y.title ? -1 : x.title > y.title ? 1 : 0));
    return { id: c.id, text: c.text, candidates: ranked.slice(0, max) };
  });
}

const JS_CALLS = ['test(', 'it(', 'test.only(', 'it.only(', 'test.skip(', 'it.skip(', 'test.fixme(', 'it.todo('];

/** First quoted string in `s` (single, double or backtick), or undefined. No regular expression. */
function firstLiteral(s: string): string | undefined {
  for (let i = 0; i < s.length; i++) {
    const q = s[i]!;
    if (q === '"' || q === "'" || q === '`') {
      const end = s.indexOf(q, i + 1);
      return end === -1 ? undefined : s.slice(i + 1, end);
    }
  }
  return undefined;
}

const identBefore = (s: string, paren: number): string => {
  let e = paren;
  while (e > 0 && s[e - 1] === ' ') e--;
  let b = e;
  while (b > 0 && /[\w$]/.test(s[b - 1]!)) b--;
  return s.slice(b, e);
};

/** Test names declared in one source file: JS/TS test( and it(, Python def test_, Go func Test, Java/Kotlin/C# methods after a test attribute. Line scan, linear. */
export function scanTestNames(src: string, file: string): TestName[] {
  const out: TestName[] = [];
  const lines = src.split('\n');
  let attrAt = -10;
  for (let i = 0; i < lines.length && out.length < 5000; i++) {
    const t = lines[i]!.trim();
    if (t === '' || stripTags(t) === '') continue;
    if (JS_CALLS.some((c) => t.startsWith(c))) {
      const lit = firstLiteral(t.slice(t.indexOf('(')));
      if (lit) out.push(testName(lit, file, i + 1));
    } else if (t.startsWith('def test') || t.startsWith('async def test')) {
      const name = identBefore(t, t.indexOf('('));
      if (name !== '') out.push(testName(name, file, i + 1));
    } else if (t.startsWith('func Test')) {
      const name = identBefore(t, t.indexOf('('));
      if (name !== '') out.push(testName(name, file, i + 1));
    } else if (t.startsWith('@Test') || t.startsWith('[Fact') || t.startsWith('[Test') || t.startsWith('[Theory')) {
      attrAt = i;
    } else if (i - attrAt <= 3 && t.includes('(') && !t.startsWith('@') && !t.startsWith('[')) {
      const name = t.includes('`') ? t.slice(t.indexOf('`') + 1, t.lastIndexOf('`')) : identBefore(t, t.indexOf('('));
      if (name !== '') out.push(testName(name, file, i + 1));
      attrAt = -10;
    }
  }
  return out;
}

export interface SuggestOptions {
  dirs: string[];
  /** Results files or globs: untagged test names in them are candidates, and a criterion any result claims is not suggested for. */
  results?: string[];
  /** Directory, file or glob of test sources to scan for candidates. Default: every test file under cwd. */
  tests?: string;
  cwd?: string;
  max?: number;
  format?: string;
}

export interface SuggestResult {
  suggestions: Suggestion[];
  notes: string[];
}

export async function suggestTests(o: SuggestOptions): Promise<SuggestResult> {
  const cwd = resolve(o.cwd ?? '.');
  const notes: string[] = [];
  const claimed = new Set<string>();
  const names: TestName[] = [];
  const coalescible = new Set<number>();
  if (o.results && o.results.length > 0) {
    const loaded = await loadResults(splitResultsSpec(o.results), { format: o.format, cwd });
    for (const out of loaded.outcomes as TestOutcome[]) {
      const ids = claimedCriteria(out.title);
      for (const id of ids) claimed.add(id);
      if (ids.length === 0 && out.title !== '') {
        // Leave observed retry cases separate. Existing report-to-report
        // merging is unchanged; this only replaces a source locator for
        // an unambiguous loaded candidate.
        if (out.status !== 'flaky' && (out.retryHistory?.length ?? 0) <= 1) coalescible.add(names.length);
        names.push(testName(out.title, out.file));
      }
    }
  }
  const { files, notes: scanNotes } = await discoverTestFiles(cwd, o.tests);
  notes.push(...scanNotes);
  const seen = new Set(names.map((n) => n.title));
  const sourceNames: TestName[] = [];
  for (const f of files) {
    let src: string | undefined;
    try {
      src = await readCapped(f);
    } catch {
      continue;
    }
    if (src === undefined) continue;
    const rel = f.startsWith(cwd) ? f.slice(cwd.length + 1).split('\\').join('/') : f;
    for (const t of scanTestNames(src, rel)) {
      if (t.title.includes('[okproof:')) continue;
      if (!seen.has(t.title) || t.file !== undefined) sourceNames.push(t);
    }
  }
  // Coalesce one native observation with one source locator before ranking
  // and taking the candidate limit. Keep native position/order, but prefer
  // source file and line. Ambiguous rows on either side remain separate.
  const nativeIndices = uniqueCandidateIndices(names, cwd);
  const sourceIndices = uniqueCandidateIndices(sourceNames, cwd);
  sourceNames.forEach((t, i) => {
    const key = candidateKey(t, cwd);
    const native = key === undefined ? undefined : nativeIndices.get(key);
    if (key !== undefined && native !== undefined && coalescible.has(native) && sourceIndices.get(key) === i) names[native] = t;
    else names.push(t);
  });
  const suggestions: Suggestion[] = [];
  for (const dir of o.dirs) {
    const lint = await lintTests({ dir: cwd, tests: o.tests, proofDir: resolve(cwd, dir) });
    const untested = lint.untested.filter((c) => !claimed.has(c.id));
    suggestions.push(...rankSuggestions(untested, names, o.max ?? 3));
  }
  if (suggestions.length === 0) notes.push('Every criterion already has a tagged test.');
  return { suggestions, notes };
}

/** Plain-text lines for the CLI and the MCP tool. */
export function renderSuggestions(r: SuggestResult): string[] {
  const lines: string[] = [];
  for (const s of r.suggestions) {
    lines.push(`${s.id}  ${s.text}`);
    if (s.candidates.length === 0) lines.push('  no existing test looks related. Write one and tag it with ' + `[okproof:${s.id}]`);
    for (const c of s.candidates) lines.push(`  ${c.file ? `${c.file}${c.line ? `:${c.line}` : ''}  ` : ''}"${c.title}" shares ${c.shared.join(', ')} (${Math.round(c.score * 100)}%). Add ${c.tag} to its title if it really covers this criterion.`);
  }
  for (const n of r.notes) lines.push(`note: ${n}`);
  lines.push('okproof suggest is advisory: it never edits a test, and a similar name is not proof. Read the test before tagging it.');
  return lines;
}

