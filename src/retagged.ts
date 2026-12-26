// Tags moved onto older tests. A test that was already green at the base and only gains an [okproof:<id>] tag in the
// pull request "proves" the new claim without having been written for it. With --base, okproof lists every test that
// gained a tag relative to the base, per criterion id; under the policy --require-new-tests-for-new-claims (or
// OKPROOF_REQUIRE_NEW_TESTS_FOR_NEW_CLAIMS=1) a test that existed at the base and changed only by gaining the tag fails.
import { gitBlobs } from './git-util.js';
import { analyzeFile, scanBraces } from './lint.js';
import { MAPPING_FILE, parseMapping, type MappingEntry } from './mapping.js';
import { changedFiles, isTestFile } from './worktree.js';

/** At most this many changed test files are read on each side. */
const MAX_FILES = 500;
/** A file larger than this is not read. */
const MAX_BYTES = 1_000_000;

export interface Retagged {
  file: string;
  /** The test's own title, without tags. */
  test: string;
  line: number;
  /** Criterion ids the test claims now and did not claim at the base. */
  gained: string[];
  /** True when the test's code is the same as at the base apart from tags (JavaScript/TypeScript; other languages count as unchanged). */
  onlyRetagged: boolean;
}

const TAGS = /\s*\[okproof:[^\]\r\n]{1,80}\]/g;
const escapeRe = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const isJs = (p: string): boolean => /\.(?:[cm]?[jt]sx?)$/.test(p);

/** Where `name` is declared in `src` as a test title or a function name, or -1. */
function declaredAt(src: string, name: string): number {
  if (name.trim() === '') return -1;
  const n = escapeRe(name.trim());
  const re = new RegExp(`(['"\`])\\s*${n}(?:\\s*\\[okproof:[^\\]\\r\\n]{1,80}\\])*\\s*\\1|\\b(?:def|func|fn|function|void)\\s+${n}\\s*\\(`);
  const m = re.exec(src);
  return m ? m.index : -1;
}

/** The test's source text with tags removed and whitespace collapsed (JavaScript/TypeScript only). */
function bodyAt(src: string, at: number): string {
  const lineStart = src.lastIndexOf('\n', at) + 1;
  const scan = scanBraces(src, lineStart, at);
  return src.slice(lineStart, scan.end).replace(TAGS, '').replace(/\s+/g, ' ').trim();
}

/** Compares one test file's base and head text. Pure: the unit tests call it directly. */
export function retaggedInFile(file: string, base: string, head: string): Retagged[] {
  const out: Retagged[] = [];
  const baseTests = new Map<string, ReturnType<typeof analyzeFile>['tests'][number]>();
  for (const b of analyzeFile(file, base).tests) if (!baseTests.has(b.name)) baseTests.set(b.name, b);
  for (const t of analyzeFile(file, head).tests) {
    if (t.suite) continue;
    const before = baseTests.get(t.name);
    const at = declaredAt(base, t.name);
    if (!before && at === -1) continue; // a new test: its claims are what it was written for
    const gained = t.ids.filter((id) => !(before?.ids ?? []).includes(id));
    if (gained.length === 0) continue;
    let onlyRetagged = true;
    if (isJs(file) && at !== -1) {
      const now = declaredAt(head, t.name);
      onlyRetagged = now !== -1 && bodyAt(base, at) === bodyAt(head, now);
    }
    out.push({ file, test: t.name, line: t.line, gained, onlyRetagged });
  }
  return out;
}

/** Tests in files changed between `baseSha` and HEAD that gained a criterion tag. */
export function retaggedTests(root: string, baseSha: string): { found: Retagged[]; notes: string[] } {
  const notes: string[] = [];
  const paths = changedFiles(root, baseSha, 'HEAD').filter((c) => c.status === 'M' && isTestFile(c.path)).map((c) => c.path);
  if (paths.length > MAX_FILES) notes.push(`retag check: read the first ${MAX_FILES} of ${paths.length} changed test files`);
  const found: Retagged[] = [];
  const read = paths.slice(0, MAX_FILES);
  const blobs = gitBlobs(root, read.flatMap((p) => [`${baseSha}:${p}`, `HEAD:${p}`]), MAX_BYTES);
  for (const p of read) {
    const base = blobs.get(`${baseSha}:${p}`);
    const head = blobs.get(`HEAD:${p}`);
    if (base === undefined || head === undefined) continue;
    found.push(...retaggedInFile(p, base, head));
  }
  return { found, notes };
}

/** One note line per gained claim. */
export function retaggedLines(found: Retagged[]): string[] {
  return found.map((r) => `okproof: ${r.file}:${r.line} test '${r.test}' existed at the base and gained ${r.gained.map((id) => `[okproof:${id}]`).join(', ')}${r.onlyRetagged ? ' with no other change' : ''}; check it was written to prove ${r.gained.length === 1 ? 'that criterion' : 'those criteria'}`);
}

/** Gate problems under --require-new-tests-for-new-claims: one per test that changed only by gaining a tag. */
export function retaggedProblems(found: Retagged[]): string[] {
  return found
    .filter((r) => r.onlyRetagged)
    .map((r) => `${r.gained.join(', ')}: claimed only by retagging ${r.file}:${r.line} '${r.test}', a test that existed at the base without that tag and did not otherwise change. The policy (--require-new-tests-for-new-claims or OKPROOF_REQUIRE_NEW_TESTS_FOR_NEW_CLAIMS=1) requires a new or changed test for a new claim.`);
}

/** A claim a proof folder's mapping.json makes at HEAD and did not make at the base. */
export interface MappedClaim {
  file: string;
  id: string;
  test: string;
}

/**
 * Claims added to `<dirRel>/mapping.json` since the base. A mapping entry attaches a criterion to a reported test, so
 * the test source never changes: the retag check above cannot see it, and nothing shows the test was written for it.
 */
export function mappedClaimsGained(root: string, baseSha: string, dirRel: string): MappedClaim[] {
  const prefix = dirRel.split('\\').join('/').replace(/^\.\//, '').replace(/\/$/, '');
  const path = prefix === '' || prefix === '.' ? MAPPING_FILE : `${prefix}/${MAPPING_FILE}`;
  const blobs = gitBlobs(root, [`HEAD:${path}`, `${baseSha}:${path}`], MAX_BYTES);
  const head = blobs.get(`HEAD:${path}`);
  if (head === undefined) return [];
  const base = blobs.get(`${baseSha}:${path}`);
  const key = (e: MappingEntry): string => JSON.stringify('title' in e
    ? [e.id, 'title', e.title, e.file ?? ''] : [e.id, e.runnerIdentity.kind, e.runnerIdentity.digest]);
  const before = new Set(base === undefined ? [] : parseMapping(base).entries.map(key));
  return parseMapping(head)
    .entries.filter((e) => !before.has(key(e)))
    // The title comes from a file the pull request controls: no control character or line break reaches printed output.
    .map((e) => ({ file: path, id: e.id, test: 'title' in e ? e.title.replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]+/g, ' ') : 'an Allure history identity' }));
}

/** One note line per claim gained through mapping.json. */
export function mappedClaimLines(found: MappedClaim[]): string[] {
  return found.map((m) => `okproof: ${m.file} newly maps [okproof:${m.id}] to the test '${m.test}'; check that test was written to prove that criterion`);
}

/** Gate problems under --require-new-tests-for-new-claims: a mapping entry cannot show its test is new, so it fails. */
export function mappedClaimProblems(found: MappedClaim[]): string[] {
  return found.map((m) => `${m.id}: claimed through a new ${m.file} entry for '${m.test}'. A mapping changes no test, so it cannot show a new or changed test proves the claim, which the policy (--require-new-tests-for-new-claims or OKPROOF_REQUIRE_NEW_TESTS_FOR_NEW_CLAIMS=1) requires. Tag the test in its source instead.`);
}

export function requireNewTestsOn(flag: boolean | undefined, env: NodeJS.ProcessEnv = process.env): boolean {
  return flag === true || env.OKPROOF_REQUIRE_NEW_TESTS_FOR_NEW_CLAIMS === '1';
}
