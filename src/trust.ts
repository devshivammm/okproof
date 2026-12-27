// Trust: what the merge gate may and may not believe.
//
// A ledger on disk is only a claim that some test run produced it. Anyone who
// can commit can write a ledger by hand, so the gate can rebuild ledgers in
// memory from this job's test results (`okproof gate --results`) and ignore
// whatever is committed. This file also holds the checks that stop a proof file
// from being renamed or swapped for a different issue's.
import { readdir } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { parseIssueList, parseRequiredIssueList, proofNameProblems, requiredIssueProblems } from './gate.js';
import { buildLedger, parseLedgerText, type Ledger, type TestOutcome } from './ledger.js';
import { proofDirs, requireScalarValue } from './args.js';
import { MAX_RESULT_FILES, loadResults, parseResults, runIdentity, sha256Hex, splitResultsSpec, type LoadedResults, type RunIdentity } from './results-merge.js';
import type { LintResult } from './lint.js';
import { prepareOutcomes } from './prepare.js';
import type { TagScope } from './tag-scope.js';
import { parseProof, readJsonFileSafe, readProofFileSafe } from './proof.js';
import { applyVerifyFile, readVerifyFile } from './verify/ledger.js';
import { assessMetas, incompleteRunWarning } from './build-identity.js';
import { readAdversarialDetailed, type EvidenceLevel } from './evidence.js';

export type ResultsFormat = 'junit' | 'ctrf';

/** What `--lint [path]` asks for: test files to scan, and whether unrelated tests fail. */
export interface LintRequest {
  /** Path or glob limiting the scan. Absent: every test file under the working directory. */
  tests?: string;
  strictRelevance?: boolean;
  /** Flag a test claiming more criteria than this. Default 3. */
  maxClaims?: number;
  /** Confine the source scan to the repository root (explicit MCP opt-in). */
  confinedScan?: boolean;
}

export { parseResults, sha256Hex };

async function proofNames(dir: string): Promise<string[]> {
  try {
    return (await readdir(dir)).filter((n) => n.endsWith('.md') && !n.startsWith('ledger-')).sort();
  } catch {
    return [];
  }
}

/** Everything `ledgersFromResults` and `okproof ingest` share about how outcomes become evidence. */
export interface FromResultsOptions {
  format?: string;
  /** Working directory for relative proof folders, results, and the test source scan. */
  cwd?: string;
  strictAssertions?: boolean;
  lint?: LintRequest;
  /** Diagnostics are global unless they carry an exact affected criterion list. */
  report?: (line: string, criterionIds?: readonly string[]) => void;
  /** Optional dedicated reporter for result-file diagnostics. */
  reportResultsWarning?: (line: string) => void;
  /** Optional dedicated reporter for the existing incomplete-run warning. */
  reportIncomplete?: (line: string) => void;
  /** Opt-in gate receives only confirmed abort/truncation or explicit baseline deficit reasons. */
  onConfirmedIncomplete?: (reasons: string[]) => void;
  minLevel?: EvidenceLevel;
  /** Policy: E4 also needs a red-first record for every criterion not marked pre. */
  requireRedFirst?: boolean;
  /** Policy: count manual tester records (okproof manual add) for criteria with no tagged test. */
  acceptManual?: boolean;
  proofMatchesBase?: boolean;
  tagScope?: TagScope;
  allowQuarantined?: boolean;
  /** Strict policy: a count filled in by lint does not make a test count as asserting (default: OKPROOF_EXCLUDE_LINT_UPGRADED=1). */
  excludeLintUpgraded?: boolean;
  /** Results already read (several proof folders share one run). */
  loaded?: LoadedResults;
  /** Called with the lint run, so a caller can point at file:line. */
  onLint?: (lint: LintResult) => void;
  /** A gate that can turn a strict relevance failure into a blocking policy finding. Other callers still throw. */
  onStrictRelevanceFailure?: (lint: LintResult) => void;
  /** Called with the outcomes after tag scope, lint and quarantine. */
  onOutcomes?: (outcomes: TestOutcome[]) => void;
  run?: RunIdentity;
  /** Treat `results` as exact file paths: no splitting on newlines, no globs (the MCP tools confine the path first). */
  literal?: boolean;
}

/**
 * Builds every ledger from the proof files and the results files (one path, a
 * list, or globs), in memory. Nothing is read from, or written to, a committed ledger.
 */
export async function ledgersFromResults(dir: string, results: string | string[], opts: FromResultsOptions = {}): Promise<Ledger[]> {
  const proofDir = opts.cwd === undefined ? dir : resolve(opts.cwd, dir);
  const loaded = opts.loaded ?? (await loadResults(opts.literal ? (Array.isArray(results) ? results : [results]) : splitResultsSpec(Array.isArray(results) ? results : [results]), { format: opts.format, cwd: opts.cwd, literal: opts.literal }));
  for (const w of loaded.warnings ?? []) (opts.reportResultsWarning ?? opts.report)?.(w);
  const prepared = await prepareOutcomes(loaded.outcomes, { dir: proofDir, cwd: opts.cwd, tagScope: opts.tagScope, lint: opts.lint, allowQuarantined: opts.allowQuarantined, report: opts.report });
  if (prepared.lint) opts.onLint?.(prepared.lint);
  if (!prepared.lintOk) {
    if (prepared.lint && opts.onStrictRelevanceFailure) opts.onStrictRelevanceFailure(prepared.lint);
    else throw new Error('okproof lint: a tagged test is possibly unrelated to its criterion, or claims too many criteria (--strict-relevance).');
  }
  const outcomes = prepared.outcomes;
  opts.onOutcomes?.(outcomes);
  const results_sha256 = loaded.digest;
  const run = opts.run ?? runIdentity();
  const assessed = await assessMetas(loaded.metas, process.env, opts.onConfirmedIncomplete);
  const incomplete = incompleteRunWarning(assessed);
  // Callers without a reporter (matrix, review, MCP) must still see it: stderr, never stdout (the MCP protocol channel).
  if (incomplete) (opts.reportIncomplete ?? opts.report ?? ((m: string) => void process.stderr.write(`${m}\n`)))(incomplete);
  const ledgers: Ledger[] = [];
  for (const name of await proofNames(proofDir)) {
    const read = await readProofFileSafe(join(proofDir, name));
    if ('skipped' in read) continue; // a symlink or oversize proof file: evaluateGate reports it
    const source = read.text;
    let proof;
    try {
      proof = parseProof(source);
    } catch {
      continue; // evaluateGate reports the unparseable file
    }
    // Adversarial evidence (verify-, diff-, revert-*.json) counts only when this job produced it; say why a file was not used.
    const adv = await readAdversarialDetailed(proofDir, proof, { acceptManual: opts.acceptManual });
    for (const note of adv.ignored) opts.report?.(`okproof: ${note}`);
    // Built here from a results file read in this job, so this is the one place E4 can be attested.
    const built = buildLedger(proof, outcomes, {
      strictAssertions: opts.strictAssertions,
      minLevel: opts.minLevel,
      requireRedFirst: opts.requireRedFirst,
      adversarial: adv.evidence,
      ci: { resultsBound: true, proofMatchesBase: opts.proofMatchesBase === true },
      run: assessed,
      excludeLintUpgraded: opts.excludeLintUpgraded === true || process.env.OKPROOF_EXCLUDE_LINT_UPGRADED === '1',
    });
    let ledger: Ledger = { ...built, results_sha256, proof_sha256: sha256Hex(source), results: loaded.files, run };
    // A confirmed verifier refutation can only make a criterion fail, never pass.
    const verified = await readVerifyFile(proofDir, ledger.issue);
    if (verified) ledger = applyVerifyFile(ledger, verified);
    ledgers.push(ledger);
  }
  return ledgers;
}

export { proofNameProblems, parseIssueList, requiredIssueProblems };

/** Why the committed ledgers cannot be trusted as evidence of a test run in this job. */
export async function unboundLedgerWarnings(dir: string): Promise<string[]> {
  const lines = [
    `warning: UNTRUSTED ledger: it is not bound to a test run in this job. The gate is trusting ${dir}/ledger-*.json as committed, and anyone who can commit can hand-write one. Pass --results <junit.xml|ctrf.json> to rebuild the ledgers from this job's own test results.`,
  ];
  let names: string[] = [];
  try {
    names = (await readdir(dir)).filter((n) => n.startsWith('ledger-') && n.endsWith('.json'));
  } catch {
    /* no folder */
  }
  for (const n of names.sort()) {
    try {
      const read = await readJsonFileSafe(join(dir, n));
      if ('skipped' in read) {
        lines.push(`warning: ${n} was not read: it ${read.skipped}.`);
        continue;
      }
      const parsed = parseLedgerText(read.text);
      if (!parsed.ok) continue; // evaluateGate fails the gate with the reasons
      if (!parsed.ledger.results_sha256) lines.push(`warning: ${n} records no results_sha256, so it was not written by okproof ingest.`);
    } catch {
      /* evaluateGate reports invalid JSON */
    }
  }
  return lines;
}

export interface GateArgs {
  /** Proof folders: every --dir, then the positional folder; default [".okproof"]. */
  dirs: string[];
  /** Results files or globs: every --results value. */
  results: string[];
  /** Advisory expected count for one group with explicit native shard identities. */
  expectedShards?: number;
  requireIssues: string[];
  allowEmpty: boolean;
  allowPreexisting: boolean;
  allowUncovered: boolean;
  allowSurvivors: boolean;
  requireVerify: boolean;
  /** Every criterion not marked pre needs a red-first record (okproof red-first). */
  requireRedFirst: boolean;
  /** Fail this gate on confirmed incompleteness, without changing criterion evidence. */
  requireCompleteRun?: boolean;
  /** Accept manual tester records for criteria with no tagged test (okproof manual add). */
  acceptManual: boolean;
  allowQuarantined: boolean;
  json: boolean;
  /** Replay results written by okproof verify --replay-only --json <file>. */
  replays?: string;
  requireReplays: boolean;
  /** Compare the proof folders with this base (a ref or a commit): a weakened criterion fails the gate. */
  base?: string;
  /** A reviewer approved the criteria changes. */
  allowCriteriaChange: boolean;
  /** A reviewer approved the test changes (deleted, skipped, snapshot rewritten). */
  allowTestChange: boolean;
  /** With --base: do not run the criteria comparison. */
  skipCriteriaCheck: boolean;
  /** With --base: do not run the test-tampering check. */
  skipTamperCheck: boolean;
  /** With --base: judge only the issues the pull request touches (gate-run.ts, changedIssues). */
  changedOnly?: boolean;
  /** With --base: a changed proof file that still has positional ids fails the gate instead of warning. */
  strictIds?: boolean;
  /** Write a SARIF 2.1.0 file with one result per unmet criterion. */
  sarif?: string;
  /** Fail (not warn) when there is no --base. */
  requireBase: boolean;
  /** An override (--allow-criteria-change, --allow-test-change) stands only when the labeler is a code owner. */
  overrideRequiresOwner: boolean;
  /** Strict policy: lint-upgraded assertion counts do not lift E1 to E2. */
  excludeLintUpgraded: boolean;
  /** Fail (not warn) when ledgers are read from git instead of rebuilt from --results. */
  refuseCommittedLedgers: boolean;
  /** With --base: fail when a test that existed at the base only gained a criterion tag. */
  requireNewTestsForNewClaims?: boolean;
  /** The suite's real test list (`npx playwright test --list` output): a tagged result not in it fails. */
  testsList?: string;
}

/** Parses the arguments after `okproof gate`. `--format` and `--lint` are handled by the caller. */
export function parseGateArgs(list: string[]): GateArgs {
  const out: GateArgs = { dirs: [], results: [], requireIssues: [], allowEmpty: false, allowPreexisting: false, allowUncovered: false, allowSurvivors: false, requireVerify: false, requireRedFirst: false, acceptManual: false, allowQuarantined: false, json: false, requireReplays: false, allowCriteriaChange: false, allowTestChange: false, skipCriteriaCheck: false, skipTamperCheck: false, requireBase: false, overrideRequiresOwner: false, excludeLintUpgraded: false, refuseCommittedLedgers: false };
  const dirFlags: string[] = [];
  let positional: string | undefined;
  const need = (flag: string, v: string | undefined): string => {
    if (v === undefined || v.startsWith('--')) throw new Error(`${flag} needs a value.`);
    return v;
  };
  for (let i = 0; i < list.length; i++) {
    const a = list[i]!;
    if (a === '--allow-empty') out.allowEmpty = true;
    else if (a === '--allow-preexisting') out.allowPreexisting = true;
    else if (a === '--allow-uncovered') out.allowUncovered = true;
    else if (a === '--allow-survivors') out.allowSurvivors = true;
    else if (a === '--require-verify') out.requireVerify = true;
    else if (a === '--require-red-first') out.requireRedFirst = true;
    else if (a === '--require-complete-run') out.requireCompleteRun = true;
    else if (a === '--accept-manual') out.acceptManual = true;
    else if (a === '--allow-quarantined') out.allowQuarantined = true;
    else if (a === '--json') out.json = true;
    else if (a === '--require-replays') out.requireReplays = true;
    else if (a === '--allow-criteria-change') out.allowCriteriaChange = true;
    else if (a === '--allow-test-change') out.allowTestChange = true;
    else if (a === '--skip-criteria-check') out.skipCriteriaCheck = true;
    else if (a === '--skip-tamper-check') out.skipTamperCheck = true;
    else if (a === '--changed-only') out.changedOnly = true;
    else if (a === '--strict-ids') out.strictIds = true;
    else if (a === '--sarif') out.sarif = need(a, list[++i]);
    else if (a.startsWith('--sarif=')) out.sarif = a.slice('--sarif='.length);
    else if (a === '--require-base') out.requireBase = true;
    else if (a === '--override-requires-code-owner') out.overrideRequiresOwner = true;
    else if (a === '--exclude-lint-upgraded') out.excludeLintUpgraded = true;
    else if (a === '--refuse-committed-ledgers') out.refuseCommittedLedgers = true;
    else if (a === '--require-new-tests-for-new-claims') out.requireNewTestsForNewClaims = true;
    else if (a === '--tests-list') out.testsList = need(a, list[++i]);
    else if (a.startsWith('--tests-list=')) out.testsList = a.slice('--tests-list='.length);
    else if (a === '--base') out.base = need(a, list[++i]);
    else if (a.startsWith('--base=')) out.base = a.slice('--base='.length);
    else if (a === '--replays') out.replays = need(a, list[++i]);
    else if (a.startsWith('--replays=')) out.replays = a.slice('--replays='.length);
    else if (a === '--expected-shards' || a.startsWith('--expected-shards=')) {
      if (out.expectedShards !== undefined) throw new Error('--expected-shards may be specified only once.');
      const value = a === '--expected-shards' ? requireScalarValue(a, list[++i], true) : a.slice('--expected-shards='.length);
      if (!/^[1-9]\d{0,3}$/.test(value) || Number(value) > MAX_RESULT_FILES) {
        throw new Error(`--expected-shards needs a whole number from 1 to ${MAX_RESULT_FILES}.`);
      }
      out.expectedShards = Number(value);
    }
    else if (a === '--results') out.results.push(requireScalarValue(a, list[++i], true));
    else if (a.startsWith('--results=')) out.results.push(requireScalarValue('--results', a.slice('--results='.length), false));
    else if (a === '--dir') dirFlags.push(requireScalarValue(a, list[++i], true));
    else if (a.startsWith('--dir=')) dirFlags.push(requireScalarValue('--dir', a.slice('--dir='.length), false));
    else if (a === '--require-issues') out.requireIssues.push(...parseRequiredIssueList(need(a, list[++i])));
    else if (a.startsWith('--require-issues=')) out.requireIssues.push(...parseRequiredIssueList(a.slice('--require-issues='.length)));
    else if (a.startsWith('--')) throw new Error(`Unknown option ${a} for okproof gate.`);
    else if (positional === undefined) positional = a;
    else throw new Error(`Unexpected argument "${a}". Give each proof folder with --dir, and quote a results glob.`);
  }
  out.dirs = proofDirs(dirFlags, positional);
  out.results = splitResultsSpec(out.results);
  if (out.expectedShards !== undefined && !out.results.length) throw new Error('--expected-shards needs --results.');
  return out;
}
