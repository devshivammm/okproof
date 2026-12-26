import { failureDetails, failureText } from './failure-diagnostic.js';
// `okproof review`: one table a reviewer can read without running anything.
//
// For each criterion: its text (and the base text when the pull request changed it), the
// result, the evidence level against the level required, the tests that claim it (file and
// line when lint can find them) and whether each claiming test file changed in this pull
// request, and the flags a reviewer should look at. It reads files only; it never runs tests.
import { diffCriteria, describeChange, proofDirRelative, resolveCriteriaBaseInfo, type CriteriaChange } from './criteria-diff.js';
import { existingLocalRealpath, gitTimeoutMs } from './git-util.js';
import { formatLevel, type EvidenceLevel } from './evidence.js';
import type { TagScope } from './tag-scope.js';
import type { Ledger, LedgerEntry, TestOutcome } from './ledger.js';
import { matchTestName, type LintResult } from './lint.js';
import { loadResults, sha256Hex, splitResultsSpec } from './results-merge.js';
import { readProofFileSafe } from './proof.js';
import { parseMarker, proofDigest } from './provenance.js';
import { ledgersFromResults, type LintRequest } from './trust.js';
import { repoRoot } from './worktree.js';
import { retaggedTests, type Retagged } from './retagged.js';
import { spawnSync } from 'node:child_process';
import { realpathSync } from 'node:fs';
import { isAbsolute, join, relative, resolve, sep, win32 } from 'node:path';

export interface ReviewTest {
  title: string;
  status: string;
  assertions?: number;
  failureDiagnostic?: ReturnType<typeof failureDetails>;
  file?: string;
  line?: number;
  /** True when this test's file differs from the base in this pull request. Omitted when no comparison is available. */
  changed?: boolean;
}

export interface ReviewRow {
  issue: string;
  id: string;
  text: string;
  /** What the pull request did to this criterion, when it changed one. */
  change?: string;
  was?: string;
  verdict: string;
  level?: number;
  required?: number;
  tests: ReviewTest[];
  flags: string[];
}

export interface Review {
  schemaVersion: 1;
  base?: string;
  rows: ReviewRow[];
  /** Notes about comparison scope and results files (for example invisible retries in Playwright's JUnit output). */
  warnings: string[];
  /** Criteria changes with no row to attach to (removed criteria). */
  removed: CriteriaChange[];
  /** With a base: tests that existed at the base and gained a criterion tag in this pull request. */
  retagged?: Retagged[];
}

export interface ReviewOptions {
  dirs: string[];
  results: string[];
  /** The branch the pull request merges into. Without it the criteria-diff and "test changed" columns are blank. */
  base?: string;
  format?: string;
  /** Base directory for relative proof directories, results and test globs. Defaults to the caller's cwd. */
  cwd?: string;
  lint?: LintRequest;
  /** The floor the gate is run with (`--min-level`): levels, required levels and level changes are judged against it. Default E2. */
  minLevel?: EvidenceLevel;
  /** `.okproof/` matches the base branch (allows E4), exactly as for the gate. */
  proofMatchesBase?: boolean;
  tagScope?: TagScope;
  allowQuarantined?: boolean;
  strictAssertions?: boolean;
}

function gitPaths(root: string, args: string[]): Set<string> | undefined {
  const r = spawnSync('git', args, { cwd: root, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, timeout: gitTimeoutMs() });
  return r.status === 0 ? new Set(r.stdout.split('\0').filter(Boolean)) : undefined;
}

const norm = (p: string): string => p.replace(/\\/g, '/').replace(/^\.\//, '');

function under(root: string, file: string): string | undefined {
  const name = relative(root, file);
  return name && name !== '..' && !name.startsWith(`..${sep}`) && !isAbsolute(name) ? norm(name) : undefined;
}

interface ReviewPaths {
  root: string;
  cwd: string;
  /** The caller's spelling of cwd, which may be a symlink (like macOS /var). */
  inputCwd: string;
  checkoutAlias?: string;
  tracked?: Set<string>;
  changed?: Set<string>;
}

/**
 * The JS resolver can keep an 8.3 spelling on Windows even when Git reports
 * a long path. Resolve the configured directories through the OS first.
 */
function physicalPath(dir: string): string {
  if (process.platform === 'win32') {
    try {
      return realpathSync.native(dir);
    } catch {
      // Some Windows filesystems do not support the native resolution.
    }
  }
  return realpathSync(dir);
}

/** Verify the root spelling implied by the caller's cwd, not arbitrary runner paths. */
function checkoutAlias(root: string, cwd: string, inputCwd: string): string | undefined {
  if (cwd === inputCwd) return undefined;
  const suffix = relative(root, cwd);
  const alias = resolve(inputCwd, ...suffix.split(sep).filter(Boolean).map(() => '..'));
  if (relative(root, alias) === '') return undefined;
  try {
    return relative(root, physicalPath(alias)) === '' ? alias : undefined;
  } catch {
    return undefined;
  }
}

interface SourceClaim {
  file: string;
  line: number;
  name: string;
}

/** Never match a runner's external file by suffix. Relative runner paths may be cwd- or repo-relative. */
function knownFile(file: string, paths: ReviewPaths, scopedClaims: SourceClaim[]): string | undefined {
  const { root, cwd, inputCwd, tracked } = paths;
  if (win32.isAbsolute(file) && !isAbsolute(file)) return undefined; // a foreign drive or UNC path
  const normalized = norm(file);
  let candidates: (string | undefined)[];
  if (isAbsolute(normalized)) {
    const throughCwd = under(inputCwd, normalized);
    const physical = existingLocalRealpath(normalized, root);
    candidates = [
      physical === undefined ? undefined : under(root, physical),
      under(root, normalized),
      paths.checkoutAlias ? under(paths.checkoutAlias, normalized) : undefined,
      throughCwd ? under(root, resolve(cwd, throughCwd)) : undefined,
    ];
  } else {
    candidates = [under(root, resolve(cwd, normalized)), under(root, resolve(root, normalized))];
  }
  const known = [...new Set(candidates.filter((p): p is string => p !== undefined && (tracked?.has(p) === true || scopedClaims.some((claim) => claim.file === p))))];
  return known.length === 1 ? known[0] : undefined;
}

function sourceLocation(title: string, claims: SourceClaim[], file: string | undefined): SourceClaim | undefined {
  let best: SourceClaim | undefined;
  let bestRank = 0;
  let ambiguous = false;
  for (const claim of claims) {
    if (file !== undefined && claim.file !== file) continue;
    if (!claim.name.trim()) continue; // a tag alone does not identify the source test
    const match = matchTestName(claim.name, title);
    const rank = match === 'exact' ? 2 : match === 'near' ? 1 : 0;
    if (rank === 0 || rank < bestRank) continue;
    if (!best || rank > bestRank) {
      best = claim;
      bestRank = rank;
      ambiguous = false;
    } else if (claim.file !== best.file || claim.line !== best.line) {
      ambiguous = true;
    }
  }
  return ambiguous ? undefined : best;
}

// Inspect the unauthenticated local marker only. The raw hash comparison
// checks consistency with the currently evaluated proof snapshot, not authenticity.
async function reviewSourceNote(dir: string, ledger: Ledger, folder?: number): Promise<string> {
  const label = `#${ledger.issue}${folder === undefined ? '' : ` (proof folder ${folder})`}`;
  let text: string | undefined;
  try {
    const read = await readProofFileSafe(join(dir, `${ledger.issue}.md`));
    if ('text' in read && ledger.proof_sha256 !== undefined && sha256Hex(read.text) === ledger.proof_sha256) text = read.text;
  } catch { /* marker unavailable; do not expose the read error or path */ }
  const marker = text === undefined ? undefined : parseMarker(text);
  const source = marker?.issueSha256 === undefined ? 'unknown' : `\`${marker.issueSha256}\``;
  const syncProof = marker?.proofSha256 === undefined ? 'unknown' : `\`${marker.proofSha256}\``;
  const local = text === undefined || marker?.proofSha256 === undefined ? 'unknown'
    : proofDigest(text) === marker.proofSha256 ? 'matches recorded sync proof digest' : 'differs from recorded sync proof digest';
  const record = text === undefined ? ' (record unavailable)' : marker === undefined ? ' (unrecorded)' : '';
  return `- ${label}${record}: recorded source digest: ${source}; recorded sync proof digest: ${syncProof}; local proof: ${local}; source record: unverified; live source not checked.`;
}

export async function buildReview(opts: ReviewOptions): Promise<Review> {
  return buildReviewInternal(opts);
}

/** CLI Markdown only: local marker advisories are not part of the Review JSON. */
export async function buildReviewMarkdown(opts: ReviewOptions): Promise<string> {
  const sourceNotes: string[] = [];
  const review = await buildReviewInternal(opts, sourceNotes);
  return renderReviewWithNotes(review, sourceNotes);
}

async function buildReviewInternal(opts: ReviewOptions, sourceNotes?: string[]): Promise<Review> {
  const inputCwd = resolve(opts.cwd ?? process.cwd());
  const root = physicalPath(repoRoot(inputCwd));
  const cwd = physicalPath(inputCwd);
  const baseInfo = opts.base === undefined ? undefined : resolveCriteriaBaseInfo(root, opts.base);
  const baseSha = baseInfo?.sha;
  const paths: ReviewPaths = {
    root,
    cwd,
    inputCwd,
    checkoutAlias: checkoutAlias(root, cwd, inputCwd),
    tracked: gitPaths(root, ['ls-tree', '-r', '--name-only', '-z', 'HEAD']),
    changed: baseSha ? gitPaths(root, ['diff', '--no-ext-diff', '--no-textconv', '--name-only', '-z', baseSha, 'HEAD', '--']) : undefined,
  };
  const rows: ReviewRow[] = [];
  const removed: CriteriaChange[] = [];
  const warnings: string[] = baseInfo?.note ? [baseInfo.note] : [];
  // Lint's glob matcher uses paths relative to its scan directory. An absolute literal path already works as-is.
  const lintSpec = opts.lint?.tests;
  const lintRequest: LintRequest = {
    ...opts.lint,
    ...(lintSpec && isAbsolute(lintSpec) && /[*?]/.test(lintSpec)
      ? { tests: under(inputCwd, lintSpec) ?? relative(cwd, lintSpec) }
      : {}),
  };
  // Read the results once: every proof folder shares the run, and the notes about the files belong to the review.
  const loaded = await loadResults(splitResultsSpec(opts.results), { format: opts.format, cwd });
  warnings.push(...loaded.warnings);
  for (const [folder, inputDir] of opts.dirs.entries()) {
    const dir = resolve(cwd, inputDir);
    let lint: LintResult | undefined;
    const ledgers: Ledger[] = await ledgersFromResults(dir, opts.results, { format: opts.format, cwd, lint: lintRequest, onLint: (l) => void (lint = l), loaded, minLevel: opts.minLevel, proofMatchesBase: opts.proofMatchesBase, tagScope: opts.tagScope, allowQuarantined: opts.allowQuarantined, strictAssertions: opts.strictAssertions });
    const changes = baseSha ? await diffCriteria(root, proofDirRelative(root, dir), baseSha, opts.minLevel ?? 2) : [];
    const where = new Map<string, SourceClaim[]>();
    for (const f of [...(lint?.weak ?? []), ...(lint?.asserting ?? [])]) {
      const file = under(root, resolve(cwd, f.file));
      if (!file || !f.name) continue;
      const claim = { file, line: f.line, name: f.name };
      for (const id of f.ids) {
        const own = where.get(id);
        if (own) own.push(claim);
        else where.set(id, [claim]);
      }
    }
    for (const ledger of ledgers) {
      if (sourceNotes) sourceNotes.push(await reviewSourceNote(dir, ledger, opts.dirs.length > 1 ? folder + 1 : undefined));
      for (const e of ledger.entries) rows.push(rowFor(ledger.issue, e, changes, where.get(e.id) ?? [], paths));
    }
    removed.push(...changes.filter((c) => c.kind === 'removed' || c.kind === 'file-removed'));
  }
  const retagged = baseSha ? retaggedTests(root, baseSha).found : undefined;
  return { schemaVersion: 1, ...(baseSha ? { base: baseSha } : {}), rows, warnings, removed, ...(retagged && retagged.length > 0 ? { retagged } : {}) };
}

function rowFor(issue: string, e: LedgerEntry, changes: CriteriaChange[], claims: SourceClaim[], paths: ReviewPaths): ReviewRow {
  const own = changes.filter((c) => c.issue === issue && c.id === e.id && c.kind !== 'added');
  const added = changes.some((c) => c.issue === issue && c.id === e.id && c.kind === 'added');
  const flags: string[] = [];
  if (e.weak && e.weak.length > 0) flags.push(`weak test: ${e.weak.join('; ')}`);
  if (e.reason) flags.push(e.reason);
  if (e.quarantined && e.quarantined.length > 0) flags.push(`quarantined: ${e.quarantined.map((q) => q.title).join('; ')}`);
  const tests: ReviewTest[] = e.tests.map((t: TestOutcome) => {
    const reported = t.file ? knownFile(t.file, paths, claims) : undefined;
    const loc = !t.file || reported ? sourceLocation(t.title, claims, reported) : undefined;
    const known = reported ?? loc?.file;
    const file = known ?? (t.file ? norm(t.file) : undefined);
    const changed = known && paths.tracked?.has(known) ? paths.changed?.has(known) : undefined;
    return {
      title: t.title,
      status: t.status,
      ...(t.status === 'failed' ? { failureDiagnostic: failureDetails(t) } : {}),
      ...(t.assertions !== undefined ? { assertions: t.assertions } : {}),
      ...(file ? { file } : {}),
      ...(loc ? { line: loc.line } : {}),
      ...(changed !== undefined ? { changed } : {}),
    };
  });
  const weakened = own.filter((c) => c.weakens);
  return {
    issue,
    id: e.id,
    text: e.text,
    ...(weakened.length > 0 ? { change: weakened.map(describeChange).join(' | '), ...(own.find((c) => c.kind === 'edited')?.was ? { was: own.find((c) => c.kind === 'edited')!.was } : {}) } : added ? { change: 'new criterion' } : {}),
    verdict: e.verdict,
    ...(e.level !== undefined ? { level: e.level } : {}),
    ...(e.required !== undefined ? { required: e.required } : {}),
    tests,
    flags,
  };
}

/** One markdown table cell: backslashes first (so the escape added for a pipe is not undone by a backslash already there), then pipes, then `<` (text from a pull request must not become HTML in the summary), then line breaks. */
export const cell = (s: string): string => s.replace(/\\/g, '\\\\').replace(/\|/g, '\\|').replace(/</g, '&lt;').replace(/\r?\n/g, ' ');

export function renderReviewMarkdown(r: Review): string {
  return renderReviewWithNotes(r, []);
}

function renderReviewWithNotes(r: Review, sourceNotes: string[]): string {
  const lines: string[] = ['### okproof · reviewer table', ''];
  for (const w of r.warnings) lines.push(`> ${cell(w.replace(/^okproof: /, ''))}`, '');
  if (sourceNotes.length > 0) lines.push('**Unverified local sync-marker records:**', 'The second proof read only checks consistency with the currently evaluated snapshot. Local proof status compares content with the recorded sync digest; neither authenticates the marker or source.', ...sourceNotes, '');
  if (r.rows.length === 0 && r.removed.length === 0) return lines.concat('No criteria to review.').join('\n');
  if (!r.base) lines.push('_No base given: the criteria-change and "test changed" columns are blank. Pass `--base <ref>`._', '');
  lines.push('| Criterion | Change | Result | Level | Claiming tests | Flags |', '| --- | --- | --- | --- | --- | --- |');
  for (const row of r.rows) {
    const text = row.was ? `${cell(row.text)}<br>_was:_ ${cell(row.was)}` : cell(row.text);
    const tests = row.tests.length === 0 ? 'none' : row.tests.map((t) => `${cell(t.title)} (${t.status}${t.failureDiagnostic ? `, ${failureText(t.failureDiagnostic)}` : ''}${t.file ? `, ${t.file}${t.line ? `:${t.line}` : ''}` : ''}${t.changed === undefined ? (r.base ? ', test file change unavailable' : '') : t.changed ? ', changed in this PR' : ', unchanged'})`).join('<br>');
    const level = row.level !== undefined && row.required !== undefined ? formatLevel(row.level, row.required) : row.level !== undefined ? `E${row.level}` : '';
    lines.push(`| \`${row.id}\` ${text} | ${row.change ? cell(row.change) : ''} | ${row.verdict} | ${level} | ${tests} | ${cell(row.flags.join('; '))} |`);
  }
  if (r.removed.length > 0) {
    lines.push('', '**Removed from the proof in this pull request:**');
    for (const c of r.removed) lines.push(`- ${describeChange(c)}`);
  }
  if (r.retagged && r.retagged.length > 0) {
    lines.push('', '**Existing tests that gained a criterion tag in this pull request** (they were there before the claim; check each was written to prove it):');
    for (const t of r.retagged) lines.push(`- ${t.gained.map((id) => `\`${id}\``).join(', ')}: ${cell(t.test)} (${t.file}:${t.line}${t.onlyRetagged ? ', only the tag changed' : ', test also changed'})`);
  }
  return lines.join('\n');
}
