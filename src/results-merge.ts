// Several results files in one run: Playwright shards, Cypress per-spec files,
// Jest projects, monorepo packages. `--results` takes repeated values and globs
// (no regular expression is ever built from the pattern: lint's globMatch does
// the matching), every file is read with the size cap, and the outcomes are
// merged with one dedupe rule that can only make a verdict worse, never better.
import { alternateCiClaim, type CiIdentityClaim } from './ci.js';
import { toPosix } from './git-util.js';
import { ambiguousAllureIdentity, singleReportAllureIdentity } from './mapping.js';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { lstat, readdir, stat } from 'node:fs/promises';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';
import { parseCTRF } from './ctrf.js';
import { commonRetryHistory } from './retry-history.js';
import { parseGoJson, GO_JSON_FORMAT } from './go-json.js';
import { parseJUnitOtr, JUNIT_OTR_FORMAT } from './junit-otr.js';
import { parseRobotJson, ROBOT_JSON_FORMAT } from './robot-json.js';
import { parseTestngOtr, TESTNG_OTR_FORMAT } from './testng-otr.js';
import { parseNunit, NUNIT_FORMAT, hasNunitRoot } from './nunit-native.js';
import { parseCucumberMessages, CUCUMBER_MESSAGES_FORMAT, looksLikeCucumberMessages } from './cucumber-messages.js';
import { RESULT_FORMATS, convertExtraFormat } from './formats.js';
import { inspectResults, type ResultsMeta } from './results-meta.js';
import { MAX_RESULTS_BYTES, parseJUnit, hasOpenTestReportingRoot, testngReportKind, type TestNGReportKind } from './junit.js';
import { MAX_TESTS_PER_ENTRY, type TestOutcome } from './ledger.js';
import { MAX_GLOB_CHARS, globMatch } from './lint.js';
import { readResultsFileWithSize } from './results-file.js';
import { shardWarnings, type ShardObservation } from './result-shards.js';
import { MAX_STREAM_BYTES, streamResultsIfLarge } from './results-stream.js';

export const sha256Hex = (text: string): string => createHash('sha256').update(text).digest('hex');

/** Parses a results file; the format is guessed from the extension and first character unless given. */
export function parseResults(text: string, file: string, format?: string): TestOutcome[] {
  if (format === GO_JSON_FORMAT) return parseGoJson(text).outcomes;
  if (format === ROBOT_JSON_FORMAT) return parseRobotJson(text).outcomes;
  if (format === JUNIT_OTR_FORMAT) return parseJUnitOtr(text).outcomes;
  if (format === TESTNG_OTR_FORMAT) return parseTestngOtr(text).outcomes;
  if (format === NUNIT_FORMAT) return parseNunit(text).outcomes;
  if (format === CUCUMBER_MESSAGES_FORMAT) return parseCucumberMessages(text).outcomes;
  if (hasNunitRoot(text)) throw new Error('NUnit native XML requires explicit --format nunit.');
  if (looksLikeCucumberMessages(text)) throw new Error('Cucumber Messages requires explicit --format cucumber-messages.');
  if (hasOpenTestReportingRoot(text)) throw new Error('Open Test Reporting requires explicit --format testng-otr; generic OTR is not supported. JUnit Platform reports use --format junit-otr.');
  if (format !== undefined && !(RESULT_FORMATS as readonly string[]).includes(format)) throw new Error(`Unknown --format "${format}". Use junit, ctrf, trx, tap, cucumber, jest, allure or playwright-json; explicit experimental testng-otr or junit-otr, nunit, cucumber-messages, go-json or robot-json are also supported.`);
  const extra = convertExtraFormat(text, file, format);
  if (extra) return parseCTRF(extra).map((outcome, i) => {
    // Only the native Allure adapter provides this field. Ordinary CTRF input does not.
    const identity = extra.results.tests[i]?.allureHistoryDigest;
    return identity === undefined ? outcome : { ...outcome, allureHistoryDigest: identity };
  });
  const kind = format ?? (file.toLowerCase().endsWith('.json') || text.trimStart().startsWith('{') ? 'ctrf' : 'junit');
  return kind === 'ctrf' ? parseCTRF(text) : parseJUnit(text);
}

export const MAX_RESULT_FILES = 1000;
/** Preserve the existing aggregate limit for buffered files. Streaming has a separate whole-run limit. */
export const MAX_TOTAL_RESULT_BYTES = 200 * 1024 * 1024;

interface ResultInputLimits {
  bufferedFileBytes: number;
  bufferedRunBytes: number;
  runBytes: number;
}

const DEFAULT_INPUT_LIMITS: ResultInputLimits = {
  bufferedFileBytes: MAX_RESULTS_BYTES,
  bufferedRunBytes: MAX_TOTAL_RESULT_BYTES,
  runBytes: MAX_STREAM_BYTES,
};

function byteLimit(bytes: number): string {
  const mib = 1024 * 1024;
  if (bytes >= 1024 * mib && bytes % (1024 * mib) === 0) return `${bytes / (1024 * mib)} GiB`;
  if (bytes >= mib && bytes % mib === 0) return `${bytes / mib} MiB`;
  return `${bytes} bytes`;
}
const MAX_WALK_ENTRIES = 200_000;

export interface ResultsFileRecord {
  /** Relative to the working directory, forward slashes. */
  path: string;
  sha256: string;
}

/**
 * Which run built a ledger. Two field sets name the same facts and both are always written, so readers of either
 * shape keep working: id/sha/timestamp and run_id/commit/at.
 */
export interface RunIdentity {
  /** Optional non-GitHub provider metadata; never an attestation or a tested-build claim. */
  ci?: CiIdentityClaim;
  /** GITHUB_RUN_ID (with GITHUB_RUN_ATTEMPT when present), when running in CI. */
  id?: string;
  /** The commit the ledger was built on: GITHUB_SHA, else `git rev-parse HEAD`. */
  sha?: string;
  /** When the ledger was built, ISO 8601. */
  timestamp: string;
  /** Same as sha. */
  commit?: string;
  /** GITHUB_RUN_ID alone, without the attempt. */
  run_id?: string;
  /** Same as timestamp. */
  at: string;
  /** The workflow file that ran (owner/repo/.github/workflows/x.yml, from GITHUB_WORKFLOW_REF). `attestation verify` pins the signer to it. */
  workflow?: string;
  /** The git ref the run was on (GITHUB_REF). `attestation verify` pins the source ref to it. */
  ref?: string;
}

export interface LoadedResults {
  outcomes: TestOutcome[];
  files: ResultsFileRecord[];
  /** Exact native absolute paths for local provenance checks only; not persisted in a ledger. */
  sourcePaths: string[];
  /** sha256 of the one file's text; for several files, of the sorted "path:sha256" lines. Stands in for results_sha256. */
  digest: string;
  /** What each file says about itself (build identity, truncation); a file that cannot be inspected is left out. */
  metas: ResultsMeta[];
  /** Things worth telling the user about the files themselves, one line each. */
  warnings: string[];
  /** Separate advisory inventory diagnostics; never feed these into criterion evaluation. */
  shardWarnings?: string[];
}

const hasGlob = (s: string): boolean => s.includes('*') || s.includes('?');
const slashes = toPosix;

/** Splits `--results` values: one per line, so a glob or path with spaces survives. Empty lines are dropped. */
export function splitResultsSpec(values: string[]): string[] {
  const out: string[] = [];
  for (const v of values) for (const line of v.split(/\r?\n/)) if (line.trim() !== '') out.push(line.trim());
  return out;
}

/** Automatic discovery must not start through a link planted inside the working
 * directory. Explicit result files and external roots selected by the caller
 * keep their existing semantics. This does not sandbox concurrent writers. */
async function assertDiscoveryPrefix(cwd: string, path: string): Promise<void> {
  const base = resolve(cwd);
  const rel = relative(base, path);
  if (!rel || rel === '..' || rel.startsWith('..' + sep) || isAbsolute(rel)) return;
  let current = base;
  for (const part of rel.split(sep)) {
    current = join(current, part);
    const st = await lstat(current).catch(e => {
      if (['ENOENT', 'ENOTDIR'].includes((e as NodeJS.ErrnoException).code ?? '')) return undefined;
      throw e;
    });
    if (!st) return;
    if (st.isSymbolicLink()) throw new Error(`Cannot discover results through a symlink directory at ${JSON.stringify(current)}. Select the intended report files directly.`);
    if (!st.isDirectory()) return;
  }
}

async function expandGlob(spec: string, cwd: string): Promise<string[]> {
  if (spec.length > MAX_GLOB_CHARS) throw new Error(`--results pattern is longer than ${MAX_GLOB_CHARS} characters.`);
  const norm = slashes(spec).replace(/^\.\//, '');
  const segs = norm.split('/');
  const firstGlob = segs.findIndex(hasGlob);
  const prefix = segs.slice(0, firstGlob).join('/');
  const root = isAbsolute(norm) || /^[A-Za-z]:/.test(norm) ? prefix : prefix === '' ? '.' : prefix;
  const baseAbs = resolve(cwd, root === '' ? '/' : root);
  await assertDiscoveryPrefix(cwd, baseAbs);
  const tail = segs.slice(firstGlob).join('/');
  const found: string[] = [];
  const stack = [baseAbs];
  let visited = 0;
  while (stack.length > 0) {
    const d = stack.pop()!;
    let entries;
    try {
      entries = await readdir(d, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const e of entries) {
      if (++visited > MAX_WALK_ENTRIES) throw new Error(`--results "${spec}" would scan more than ${MAX_WALK_ENTRIES} entries. Narrow the pattern.`);
      const full = join(d, e.name);
      if (e.isDirectory()) {
        if (e.name !== '.git' && e.name !== 'node_modules') stack.push(full);
      } else if (e.isFile()) {
        if (globMatch(tail, slashes(relative(baseAbs, full)))) found.push(full);
      }
    }
  }
  return found;
}

/**
 * Turns `--results` values into a sorted list of distinct files. A folder stands for the *-result.json files in it (Allure). A value with
 * `*` or `?` is a glob matched from its first non-glob directory; any other
 * value is a file that must exist. A glob that matches nothing is an error, so
 * a typo can never turn into "no results".
 */
export async function expandResults(specs: string[], cwd: string = process.cwd()): Promise<string[]> {
  const files = new Set<string>();
  for (const spec of specs) {
    if (hasGlob(spec)) {
      const hits = await expandGlob(spec, cwd);
      if (hits.length === 0) throw new Error(`No file matches --results "${spec}". Quote the glob so your shell does not expand it, and check the path.`);
      for (const h of hits) files.add(resolve(h));
    } else {
      const one = resolve(cwd, spec);
      // An Allure results folder: every *-result.json in it (not its subfolders) is one test.
      const target = await stat(one).catch(() => undefined);
      if (target?.isDirectory()) {
        await assertDiscoveryPrefix(cwd, one);
        const entries = await readdir(one, { withFileTypes: true });
        const results = entries.filter((e) => e.isFile() && e.name.endsWith('-result.json')).map((e) => join(one, e.name));
        if (results.length === 0) throw new Error(`--results "${spec}" is a folder with no *-result.json files (Allure results).`);
        for (const r of results) files.add(r);
      } else files.add(one);
    }
    if (files.size > MAX_RESULT_FILES) throw new Error(`--results matches more than ${MAX_RESULT_FILES} files.`);
  }
  return [...files].sort();
}

const RANK: Record<string, number> = { passed: 0, flaky: 1, skipped: 2, other: 3, 'timed-out': 3, failed: 4 };
const rank = (s: string): number => RANK[s] ?? 3;

const keyOf = (o: TestOutcome): string => [o.file ?? '', o.classname ?? '', o.suite ?? '', o.title].join('\u0000');

/** The weaker of two assertion counts; an unknown count is weaker than any known one. */
const weaker = (a: number | undefined, b: number | undefined): number | undefined => (a === undefined || b === undefined ? undefined : Math.min(a, b));

const nativeCase = (o: TestOutcome): boolean => typeof o.allureHistoryDigest === 'string' && /^[0-9a-f]{64}$/.test(o.allureHistoryDigest);

/**
 * Distinguish only wholly identified native groups without assertion data, flaky
 * observations or same-file ambiguity. Any uncertainty falls back for the entire
 * legacy key, before quarantine/lint can count an outcome as separate evidence.
 */
function reconcileNativeCases(parts: TestOutcome[][]): { distinct: Set<string>; collisions: Set<string> } {
  const distinct = new Set<string>();
  const collisions = new Set<string>();
  // Mapping can assign every observation to one criterion later. Never expand a
  // run above the existing saved-ledger reader's per-entry bound.
  if (parts.reduce((n, rows) => n + rows.length, 0) > MAX_TESTS_PER_ENTRY) return { distinct, collisions };
  const nativeKeys = new Map<string, string>();
  for (const rows of parts) {
    const reportIds = new Set<string>();
    for (const row of rows) {
      if (!nativeCase(row)) continue;
      const digest = row.allureHistoryDigest!;
      const key = keyOf(row);
      const previous = nativeKeys.get(digest);
      // The legacy merge can discard one side of an identity collision.
      if (reportIds.has(digest) || (previous !== undefined && previous !== key)) collisions.add(digest);
      reportIds.add(digest);
      nativeKeys.set(digest, key);
      distinct.add(key);
    }
  }
  if (distinct.size === 0) return { distinct, collisions };
  for (const rows of parts) {
    const inFile = new Set<string>();
    for (const o of rows) {
      const key = keyOf(o);
      if (!distinct.has(key)) continue;
      if (!nativeCase(o) || o.status === 'flaky' || o.assertions !== undefined || inFile.has(key)) distinct.delete(key);
      else inFile.add(key);
    }
  }
  return { distinct, collisions };
}

/**
 * Merges outcomes from several files. The same test (file + classname + suite +
 * name) reported by two different files is one outcome: the worst status wins
 * and the weakest assertion count wins, so a failure in one shard is never hidden
 * by a pass in another. Two identical outcomes inside one file are both kept.
 * Unambiguous native Allure histories can distinguish separate cases.
 */
export function mergeOutcomes(parts: TestOutcome[][]): TestOutcome[] {
  const { distinct, collisions } = reconcileNativeCases(parts);
  const oneBoundedReport = parts.length === 1 && parts[0]!.length <= MAX_TESTS_PER_ENTRY;
  const out: TestOutcome[] = [];
  const seen = new Map<string, { part: number; index: number }>();
  parts.forEach((outcomes, part) => {
    for (const row of outcomes) {
      const base = keyOf(row);
      const keepIdentity = distinct.has(base);
      // Tuple encoding keeps extended and legacy keys disjoint, even for arbitrary report titles.
      const key = distinct.size > 0 ? JSON.stringify([base, keepIdentity ? row.allureHistoryDigest : null]) : base;
      const o = !keepIdentity && row.allureHistoryDigest !== undefined ? { ...row } : row;
      if (o !== row) {
        if (oneBoundedReport && row.allureHistoryDigest) singleReportAllureIdentity.set(o, row.allureHistoryDigest);
        delete o.allureHistoryDigest;
      }
      const prior = seen.get(key);
      if (prior && prior.part !== part) {
        const cur = out[prior.index]!;
        const worse = rank(o.status) > rank(cur.status) ? o : cur;
        const merged: TestOutcome = { ...worse };
        if (cur.status === 'failed' && o.status === 'failed' &&
            (cur.failureDiagnostic?.source !== o.failureDiagnostic?.source ||
             cur.failureDiagnostic?.marker !== o.failureDiagnostic?.marker)) delete merged.failureDiagnostic;
        const a = weaker(cur.assertions, o.assertions);
        if (a === undefined) delete merged.assertions;
        else merged.assertions = a;
        const retryHistory = cur.status === o.status ? commonRetryHistory(cur.retryHistory, o.retryHistory) : undefined;
        if (retryHistory) merged.retryHistory = retryHistory;
        else delete merged.retryHistory;
        out[prior.index] = merged;
        continue;
      }
      out.push(o);
      if (!seen.has(key)) seen.set(key, { part, index: out.length - 1 });
    }
  });
  if (collisions.size) for (const row of out) {
    const digest = row.allureHistoryDigest ?? singleReportAllureIdentity.get(row);
    if (digest && collisions.has(digest)) ambiguousAllureIdentity.add(row);
  }
  return out;
}

/** Playwright's JUnit reporter writes [[ATTACHMENT|path]] markers into system-out, which other runners do not. */
function looksLikePlaywrightJUnit(text: string): boolean {
  return text.includes('[[ATTACHMENT|') && text.includes('<testsuite');
}

function testngWarning(report: TestNGReportKind | undefined, file: string): string | undefined {
  if (report === 'native') return `okproof: ${file} is native TestNG XML (testng-results), which is unsupported. Use TestNG's JUnit export instead and retain the runner exit status.`;
  if (report === 'junit') return `okproof: ${file} is TestNG's legacy JUnit export; it may omit criterion tags, logical case identities, assertion counts and retry history. A skipped row does not establish a retry.`;
  return undefined;
}

/** Reads, parses and merges every file the specs name. */
export async function loadResults(
  specs: string[],
  opts: { format?: string; cwd?: string; literal?: boolean; expectedShards?: number } = {},
  limits: ResultInputLimits = DEFAULT_INPUT_LIMITS,
): Promise<LoadedResults> {
  const cwd = opts.cwd ?? process.cwd();
  // literal: every spec is exactly one file path; no globbing (the caller already confined it).
  if (opts.format === GO_JSON_FORMAT && (specs.length !== 1 || hasGlob(specs[0]!))) throw new Error('Go JSON: give exactly one report file, not duplicates or globs.');
  if (opts.format === ROBOT_JSON_FORMAT && (specs.length !== 1 || hasGlob(specs[0]!))) throw new Error('Robot JSON: give exactly one report file, not duplicates or globs.');
  const paths = opts.literal || opts.format === GO_JSON_FORMAT || opts.format === ROBOT_JSON_FORMAT ? [...new Set(specs.map((s) => resolve(cwd, s)))].sort() : await expandResults(specs, cwd);
  if (paths.length === 0) throw new Error('No test results given.');
  if (opts.format === JUNIT_OTR_FORMAT && paths.length !== 1) throw new Error('JUnit Platform OTR accepts exactly one report file; do not merge event and hierarchy views.');
  if (opts.format === TESTNG_OTR_FORMAT && paths.length !== 1) throw new Error('TestNG OTR experimental mode accepts exactly one report file; do not merge event and hierarchy views.');
  if ((opts.format === NUNIT_FORMAT || opts.format === CUCUMBER_MESSAGES_FORMAT) && paths.length !== 1) throw new Error('Native NUnit/Cucumber Messages mode accepts exactly one report file.');
  const inventory: Array<{ path: string; shard: ShardObservation }> = [];
  const parts: TestOutcome[][] = [];
  const metas: ResultsMeta[] = [];
  const files: ResultsFileRecord[] = [];
  const warnings: string[] = [];
  let total = 0;
  let bufferedTotal = 0;
  for (const p of paths) {
    const rel = slashes(relative(cwd, p));
    const observation: (typeof inventory)[number] | undefined = opts.expectedShards === undefined ? undefined : { path: rel, shard: undefined };
    if (observation) inventory.push(observation);
    const checkRunBytes = (bytes: number): void => {
      if (total + bytes > limits.runBytes) {
        throw new Error(`Combined test results exceed the ${byteLimit(limits.runBytes)} limit while reading ${rel}. Split the run or drop noisy output (system-out).`);
      }
    };
    // Above the in-memory cap, JUnit and CTRF are read as a stream; other formats keep the per-file size error.
    const big = await streamResultsIfLarge(p, opts.format, limits.bufferedFileBytes, checkRunBytes);
    if (big) {
      total += big.bytes;
      if (big.playwrightJUnit) warnings.push(`okproof: ${rel} looks like Playwright's JUnit output, which shows a test that passed on retry as a plain pass, so a flaky test cannot be detected from it. Use the okproof reporter or CTRF for Playwright to get the flaky verdict.`);
      const warning = testngWarning(big.testngReport, rel);
      if (warning !== undefined) warnings.push(warning);
      warnings.push(`okproof: ${rel} is ${Math.round(big.bytes / (1024 * 1024))} MB; it was read as a stream.`);
      parts.push(big.outcomes);
      metas.push(big.meta);
      files.push({ path: rel, sha256: big.sha256 });
      continue;
    }
    const { text, bytes } = await readResultsFileWithSize(p, limits.bufferedFileBytes, (size) => {
      checkRunBytes(size);
      if (bufferedTotal + size > limits.bufferedRunBytes) {
        throw new Error(`Buffered test results exceed the ${byteLimit(limits.bufferedRunBytes)} limit while reading ${rel}. Split the run or drop noisy output (system-out).`);
      }
    });
    total += bytes;
    bufferedTotal += bytes;
    if (opts.format === GO_JSON_FORMAT || opts.format === ROBOT_JSON_FORMAT) {
      const parsed = opts.format === ROBOT_JSON_FORMAT ? parseRobotJson(text) : parseGoJson(text);
      parts.push(parsed.outcomes); metas.push(parsed.meta);
      if (opts.format === ROBOT_JSON_FORMAT) warnings.push('Robot JSON: assertions and retry history are unknown. Use strict assertions or a test-count baseline when required.');
      files.push({ path: rel, sha256: sha256Hex(text) });
      continue;
    }
    if (looksLikePlaywrightJUnit(text)) {
      warnings.push(`okproof: ${rel} looks like Playwright's JUnit output, which shows a test that passed on retry as a plain pass, so a flaky test cannot be detected from it. Use the okproof reporter or CTRF for Playwright to get the flaky verdict.`);
    }
    const warning = testngWarning(opts.format === undefined || opts.format === 'junit' ? testngReportKind(text) : undefined, rel);
    if (warning !== undefined) warnings.push(warning);
    if (opts.format === JUNIT_OTR_FORMAT || opts.format === TESTNG_OTR_FORMAT) {
      const parsed = opts.format === JUNIT_OTR_FORMAT ? parseJUnitOtr(text) : parseTestngOtr(text);
      if (parsed.meta.truncated.length) throw new Error((opts.format===JUNIT_OTR_FORMAT?'JUnit Platform OTR':'TestNG OTR')+': cannot gate incomplete report. ' + parsed.meta.truncated.join(' '));
      parts.push(parsed.outcomes); metas.push(parsed.meta);
      files.push({ path: rel, sha256: sha256Hex(text) });
      continue;
    }
    if (opts.format === NUNIT_FORMAT || opts.format === CUCUMBER_MESSAGES_FORMAT) {
      const parsed = opts.format === NUNIT_FORMAT ? parseNunit(text) : parseCucumberMessages(text);
      parts.push(parsed.outcomes); metas.push(parsed.meta);
      files.push({ path: rel, sha256: sha256Hex(text) });
      continue;
    }
    parts.push(parseResults(text, p, opts.format));
    try {
      const meta = inspectResults(text, p, opts.format, observation !== undefined);
      if (observation) observation.shard = meta.shard;
      metas.push(meta);
    } catch {
      /* parseResults already accepted the file; a failed inspection only means no build identity */
    }
    files.push({ path: rel, sha256: sha256Hex(text) });
  }
  const digest = files.length === 1 ? files[0]!.sha256 : sha256Hex(files.map((f) => `${f.path}:${f.sha256}`).join('\n'));
  // A single native array still needs identity reconciliation; preserve the legacy fast path otherwise.
  const outcomes = parts.length === 1 && !parts[0]!.some(row => row.allureHistoryDigest !== undefined) ? parts[0]! : mergeOutcomes(parts);
  return { outcomes, files, sourcePaths: paths, digest, metas, warnings, ...(opts.expectedShards === undefined ? {} : { shardWarnings: shardWarnings(inventory, opts.expectedShards) }) };
}

/** Where this run came from. Values are read from the environment as given; they are only ever recorded, never used to build a URL. */
export function runIdentity(env: NodeJS.ProcessEnv = process.env, now: Date = new Date()): RunIdentity {
  const ci = alternateCiClaim(env);
  if (ci) {
    const timestamp = now.toISOString();
    return { ci, timestamp, at: timestamp };
  }
  const clean = (v: string | undefined, re: RegExp): string | undefined => (v !== undefined && re.test(v) ? v : undefined);
  const runId = clean(env.GITHUB_RUN_ID, /^[0-9]{1,20}$/);
  const attempt = clean(env.GITHUB_RUN_ATTEMPT, /^[0-9]{1,5}$/);
  let sha = clean(env.GITHUB_SHA, /^[0-9a-f]{7,64}$/i);
  if (!sha) {
    try {
      const g = spawnSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8', timeout: 5000 });
      if (g.status === 0 && /^[0-9a-f]{7,64}$/i.test(g.stdout.trim())) sha = g.stdout.trim();
    } catch {
      /* no git */
    }
  }
  const timestamp = now.toISOString();
  const workflow = clean(env.GITHUB_WORKFLOW_REF?.split('@')[0], /^[A-Za-z0-9][A-Za-z0-9._/-]{0,200}$/);
  const ref = clean(env.GITHUB_REF, /^refs\/[A-Za-z0-9._/-]{1,200}$/);
  return {
    ...(runId ? { id: attempt ? `${runId}.${attempt}` : runId, run_id: runId } : {}),
    ...(sha ? { sha: sha.toLowerCase(), commit: sha.toLowerCase() } : {}),
    timestamp,
    at: timestamp,
    ...(workflow ? { workflow } : {}),
    ...(ref ? { ref } : {}),
  };
}

/** The commit a ledger says it was built on, from either field set. */
export function runCommit(run: { commit?: string; sha?: string } | undefined): string | undefined {
  return run?.commit ?? run?.sha;
}

/** When a ledger says it was built, from either field set. */
export function runTime(run: { at?: string; timestamp?: string } | undefined): string | undefined {
  return run?.at ?? run?.timestamp;
}
