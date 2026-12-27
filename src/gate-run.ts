import { RESULT_FORMATS } from './formats.js';
// `okproof gate`: the command behind the merge gate. It gates each proof folder on
// its own ledgers (never mixing two folders' ledgers), prints one result, and can
// publish the same result as a GitHub check run.
import { alternateCiClaim } from './ci.js';
import { buildSarif } from './sarif.js';
import { positionalIdWarnings } from './stable-ids.js';
import { errorMessage } from './errors.js';
import { printCliError, type CliErrorCode } from './cli-error.js';
import { readdir } from 'node:fs/promises';
import { safeWriteFile } from './safe-write.js';
import { join, relative, resolve, sep } from 'node:path';
import { buildCheckOutput, proofLocations, publishCheck, repoPath, type CheckGroup, type RelevancePolicyFinding } from './checks.js';
import { runUrl, type RunEnv } from './comment.js';
import { danglingTags, danglingWarnings, knownCriterionIds } from './dangling.js';
import type { EvidenceLevel } from './evidence.js';
import { evaluateGate, parseIssueList, readReplays, type ReplayResults } from './gate.js';
import { holdoutProblemsFor } from './holdout.js';
import { parseLedgerText, type Ledger } from './ledger.js';
import { loadResults, type LoadedResults } from './results-merge.js';
import { reportedTagsWarning, trackedResultWarnings } from './results-provenance.js';
import type { TagScope } from './tag-scope.js';
import { applyTagScope } from './tag-scope.js';
import type { LintResult } from './lint.js';

export function strictRelevanceFindings(lint: LintResult): RelevancePolicyFinding[] {
  return [
    ...lint.unrelated.map(u => ({ id: u.id, file: u.file, line: u.line, rule: 'strict-relevance-unrelated' as const, message: `Criterion ${u.id} is possibly unrelated to a tagged test (--strict-relevance). See lint diagnostics for the mismatched keywords.` })),
    ...lint.overclaims.flatMap(o => [...new Set(o.ids)].map(id => ({ id, file: o.file, line: o.line, rule: 'strict-relevance-overclaim' as const, message: `Criterion ${id}: a tagged test is over-claiming (${o.ids.length} criteria, maximum ${o.max}); split the test or adjust --max-claims (--strict-relevance).` }))),
  ];
}

import { ledgersFromResults, parseGateArgs, proofNameProblems, requiredIssueProblems, unboundLedgerWarnings, type GateArgs, type LintRequest } from './trust.js';
import { claimedCriteria, parseProof, readJsonFileSafe, readProofFileSafe } from './proof.js';
import { proofDirRelative, resolveCriteriaBaseInfo } from './criteria-diff.js';
import { changedFiles, isTestFile, repoRoot } from './worktree.js';
import { gitBlobs } from './git-util.js';
import { checkOverride, githubDeps, overridePolicyOn } from './override-check.js';
import { pullRequestNumber } from './github.js';
import { CRITERIA_OVERRIDE_LABEL } from './criteria-diff.js';
import { TEST_CHANGE_OVERRIDE_LABEL } from './tamper.js';
import { committedLedgerProblem, gatePolicy, requireBaseProblem } from './gate-policy.js';
import { mappedClaimLines, mappedClaimProblems, mappedClaimsGained, requireNewTestsOn, retaggedLines, retaggedProblems, retaggedTests } from './retagged.js';
import { phantomProblems, phantomResults, readTestsList, type TestsList } from './tests-list.js';
import { wideClaimLines, wideClaims, WIDE_CLAIM_NOTE_ABOVE } from './wide-claims.js';

export const GATE_JSON_VERSION = 1;

export interface RunGateOptions {
  format?: string;
  strictAssertions?: boolean;
  lint?: LintRequest;
  minLevel?: EvidenceLevel;
  proofMatchesBase?: boolean;
  tagScope?: TagScope;
  allowQuarantined?: boolean;
  /** Print one JSON document on stdout and nothing else (other lines go to stderr). */
  json?: boolean;
  /** Publish a GitHub check run (the Action sets it; outside GitHub Actions it does nothing). */
  checks?: boolean;
}

interface DirResult {
  dir: string;
  ok: boolean;
  problems: string[];
  notes: string[];
  ledgers?: Ledger[];
  relevanceFindings?: Omit<RelevancePolicyFinding, 'message'>[];
}

/** Ledgers a folder already holds on disk, for a gate run without --results. */
async function committedLedgers(dir: string): Promise<Ledger[]> {
  const out: Ledger[] = [];
  let names: string[] = [];
  try {
    names = (await readdir(dir)).filter((n) => n.startsWith('ledger-') && n.endsWith('.json')).sort();
  } catch {
    return out;
  }
  for (const n of names) {
    try {
      const r = await readJsonFileSafe(join(dir, n));
      // An invalid ledger is left out of this list; evaluateGate reads the same file and fails the gate with the reasons.
      if ('text' in r) {
        const parsed = parseLedgerText(r.text);
        if (parsed.ok) out.push(parsed.ledger);
      }
    } catch {
      /* evaluateGate reports it */
    }
  }
  return out;
}

/** Issues that appear in more than one folder: outcomes are merged across folders, so an id must mean one thing. */
async function duplicateIssues(dirs: string[]): Promise<string[]> {
  const where = new Map<string, string[]>();
  for (const dir of dirs) {
    let names: string[] = [];
    try {
      names = (await readdir(dir)).filter((n) => n.endsWith('.md') && !n.startsWith('ledger-'));
    } catch {
      continue;
    }
    for (const n of names) {
      try {
        const r = await readProofFileSafe(join(dir, n));
        if ('skipped' in r) continue;
        const issue = parseProof(r.text).issue;
        where.set(issue, [...(where.get(issue) ?? []), dir]);
      } catch {
        /* reported by the gate */
      }
    }
  }
  return [...where].filter(([, d]) => new Set(d).size > 1).map(([issue, d]) => `#${issue} has a proof file in more than one folder (${[...new Set(d)].join(', ')}). Each issue needs exactly one proof file.`);
}

export async function runGate(list: string[], opts: RunGateOptions): Promise<number> {
  const json = opts.json === true || list.includes('--json');
  const failure = (code: CliErrorCode, message: string): 2 => printCliError('gate', json, code, message);
  let a: GateArgs;
  try {
    a = parseGateArgs(list);
  } catch (e) {
    return failure('usage_error', errorMessage(e));
  }
  // In JSON mode stdout is exactly one document; everything else is stderr.
  const say = (line: string): void => (json ? console.error(line) : console.log(line));
  if (a.results.length > 0 && opts.format !== undefined && !(RESULT_FORMATS as readonly string[]).includes(opts.format)) {
    return failure('usage_error', `Unknown --format "${opts.format}". Use ${RESULT_FORMATS.join(', ')}.`);
  }
  if (opts.lint && a.results.length === 0) {
    return failure('usage_error', '--lint needs --results: lint marks tests from a test run, and there is no run to mark.');
  }
  if (opts.proofMatchesBase && a.results.length === 0) {
    return failure('usage_error', '--proof-matches-base needs --results: E4 is only attested for a ledger rebuilt from the test results of this job.');
  }
  const allowQuarantined = opts.allowQuarantined === true || a.allowQuarantined;
  const acceptManual = a.acceptManual || process.env.OKPROOF_ACCEPT_MANUAL === '1';
  const requireRedFirst = a.requireRedFirst || process.env.OKPROOF_REQUIRE_RED_FIRST === '1';
  const requireCompleteRun = a.requireCompleteRun === true || process.env.OKPROOF_REQUIRE_COMPLETE_RUN === '1';
  if (requireCompleteRun && a.results.length === 0) return failure('usage_error', '--require-complete-run needs --results: completeness is assessed from the reports of this run.');
  const multi = a.dirs.length > 1;
  const warnings: string[] = [];
  const provenanceWarnings: string[] = [];
  const missingSourceTags = new Set<string>();
  const incompleteWarnings = new Set<string>();
  const confirmedIncomplete = new Set<string>();
  const reportIncomplete = (line: string): void => {
    // One run can be shared by several proof folders. Preserve its existing warning once
    // in the human stream, and expose that same warning in the existing JSON field.
    if (incompleteWarnings.has(line)) return;
    incompleteWarnings.add(line);
    say(line);
    if (json) warnings.push(line);
  };
  const dupes = multi ? await duplicateIssues(a.dirs) : [];

  let loaded: LoadedResults | undefined;
  if (a.results.length > 0) {
    try {
      loaded = await loadResults(a.results, { format: opts.format, expectedShards: a.expectedShards });
      provenanceWarnings.push(...trackedResultWarnings(loaded.sourcePaths));
    } catch (e) {
      return failure('read_error', `Could not read test results from ${a.results.join(', ')}: ${errorMessage(e)}`);
    }
  }

  for (const warning of loaded?.shardWarnings ?? []) reportIncomplete(warning);

  const testsListFile = a.testsList ?? (process.env.OKPROOF_TESTS_LIST || undefined);
  let testsList: TestsList | undefined;
  if (testsListFile !== undefined) {
    if (!loaded) {
      return failure('usage_error', `--tests-list needs --results: it checks the tagged results against the suite's real test list.`);
    }
    try {
      testsList = await readTestsList(testsListFile);
    } catch (e) {
      return failure('read_error', errorMessage(e));
    }
  }

  let replays: ReplayResults | undefined;
  if (a.replays !== undefined) {
    try {
      replays = await readReplays(a.replays);
    } catch (e) {
      return failure('read_error', errorMessage(e));
    }
  }

  let criteriaRoot: string | undefined;
  let criteriaBase: string | undefined;
  if (a.base !== undefined) {
    try {
      criteriaRoot = repoRoot(process.cwd());
      const info = resolveCriteriaBaseInfo(criteriaRoot, a.base);
      criteriaBase = info.sha;
      if (info.note) {
        const warning = `okproof: ${info.note}`;
        console.error(warning);
        if (json) warnings.push(warning);
      }
    } catch (e) {
      return failure('read_error', `--base: ${errorMessage(e)}`);
    }
  }

  let onlyIssues: string[] | undefined;
  if (a.changedOnly) {
    if (!criteriaRoot || !criteriaBase) {
      return failure('usage_error', '--changed-only needs --base <ref>: the issues to judge are the ones the change touches.');
    }
    const touched = changedIssues(criteriaRoot, criteriaBase, a.dirs, [...a.requireIssues, ...parseIssueList(process.env.OKPROOF_REQUIRE_ISSUES ?? '')]);
    // Nothing touched: judge everything rather than nothing, so --changed-only can never turn a required check into a pass.
    if (touched.length > 0) {
      onlyIssues = touched;
      console.error(`okproof: --changed-only: judging ${touched.map((i) => `#${i}`).join(', ')} (proof files, tests or linked issues this change touches). Run the full gate on the default branch too.`);
    } else console.error('okproof: --changed-only: the change touches no proof file, tagged test or linked issue, so every issue is judged.');
  }

  const policy = gatePolicy(a);
  let allowCriteriaChange = a.allowCriteriaChange;
  let allowTestChange = a.allowTestChange;
  // An override label stands only when a code owner added it (policy), checked against CODEOWNERS at the base commit.
  if ((allowCriteriaChange || allowTestChange) && criteriaRoot && criteriaBase && overridePolicyOn(a.overrideRequiresOwner) && process.env.GITHUB_ACTIONS === 'true') {
    const pull = await pullRequestNumber(process.env);
    const repo = process.env.GITHUB_REPOSITORY;
    const deps = githubDeps(criteriaRoot, criteriaBase);
    for (const [on, label] of [[allowCriteriaChange, CRITERIA_OVERRIDE_LABEL], [allowTestChange, TEST_CHANGE_OVERRIDE_LABEL]] as const) {
      if (!on) continue;
      const v = repo && pull ? await checkOverride(deps, { label, repo, pull }) : { allowed: false, reason: `okproof could not tell which pull request the "${label}" label is on, so the override is refused.` };
      console.error(`okproof: ${v.reason}`);
      if (!v.allowed) {
        if (label === CRITERIA_OVERRIDE_LABEL) allowCriteriaChange = false;
        else allowTestChange = false;
      }
    }
  }
  const results: DirResult[] = [];
  const strictIds = a.strictIds === true || ['1', 'true'].includes(process.env.OKPROOF_STRICT_IDS ?? '');
  const groups: CheckGroup[] = [];
  const extraProblems: string[] = [...dupes];
  let preparedOutcomes: import('./ledger.js').TestOutcome[] | undefined;
  for (const dir of a.dirs) {
    let ledgers: Ledger[] | undefined;
    const group: CheckGroup = { dir, ledgers: [] };
    if (loaded) {
      try {
        ledgers = await ledgersFromResults(dir, a.results, {
          format: opts.format,
          strictAssertions: opts.strictAssertions,
          lint: opts.lint,
          minLevel: opts.minLevel,
          requireRedFirst,
          acceptManual,
          proofMatchesBase: opts.proofMatchesBase,
          tagScope: opts.tagScope,
          allowQuarantined,
          excludeLintUpgraded: a.excludeLintUpgraded,
          loaded,
          report: say,
          reportIncomplete,
          ...(requireCompleteRun ? { onConfirmedIncomplete: (reasons: string[]) => reasons.forEach(reason => confirmedIncomplete.add(reason)) } : {}),
          onLint: (l) => {
            for (const { id } of l.untested) missingSourceTags.add(id);
            group.locations = new Map();
            for (const f of [...l.weak, ...l.asserting]) for (const id of f.ids) if (!group.locations.has(id)) group.locations.set(id, { file: f.file, line: f.line });
            group.dangling = l.dangling.map((d) => ({ id: d.ids[0]!, file: d.file, line: d.line }));
          },
          onStrictRelevanceFailure: (lint) => {
            group.relevanceProblems = strictRelevanceFindings(lint);
          },
          onOutcomes: (o) => {
            preparedOutcomes ??= o;
          },
        });
      } catch (e) {
        return failure('read_error', `Could not read test results from ${a.results.join(', ')}: ${errorMessage(e)}`);
      }
    }
    const result = await evaluateGate(dir, { allowEmpty: a.allowEmpty, requireVerify: a.requireVerify, ledgers, allowPreexisting: a.allowPreexisting, allowUncovered: a.allowUncovered, allowSurvivors: a.allowSurvivors, requireRedFirst, acceptManual, minLevel: opts.minLevel, replays, requireReplays: a.requireReplays, ...(onlyIssues ? { issues: onlyIssues } : {}), ...(criteriaRoot && criteriaBase && !a.skipCriteriaCheck ? { criteria: { root: criteriaRoot, dirRel: proofDirRelative(criteriaRoot, dir), baseSha: criteriaBase, allow: allowCriteriaChange } } : {}), ...(criteriaRoot && criteriaBase && !a.skipTamperCheck && dir === a.dirs[0] ? { tamper: { root: criteriaRoot, baseSha: criteriaBase, allow: allowTestChange } } : {}) });
    if (criteriaRoot && criteriaBase) {
      const positional = await positionalIdWarnings(criteriaRoot, proofDirRelative(criteriaRoot, dir), criteriaBase, dir);
      if (strictIds) extraProblems.push(...positional);
      else warnings.push(...positional.map((w) => `warning: ${w}`));
    }
    const names = await proofNameProblems(dir);
    const relevanceProblems = (group.relevanceProblems ?? []).map((f) => f.message);
    results.push({ dir, ok: result.ok && names.length === 0 && relevanceProblems.length === 0, problems: [...result.problems, ...names, ...relevanceProblems], notes: result.notes, ...(ledgers ? { ledgers } : {}), ...(group.relevanceProblems?.length ? { relevanceFindings: group.relevanceProblems.map(({ id, rule, file, line }) => ({ id, rule, file, line })) } : {}) });
    group.ledgers = ledgers ?? (await committedLedgers(dir));
    groups.push(group);
    if (!loaded) {
      warnings.push(...(await unboundLedgerWarnings(dir)));
      if (policy.refuseCommittedLedgers) extraProblems.push(committedLedgerProblem(dir));
    }
    if (policy.requireBase && a.base === undefined && !a.skipCriteriaCheck && (await presentIssues([dir])).size > 0) extraProblems.push(requireBaseProblem(dir));
  }
  // A required issue is satisfied by a proof file in any of the folders.
  if (a.requireIssues.length > 0) {
    const present = await presentIssues(a.dirs);
    extraProblems.push(...(await requiredIssueProblems(a.dirs[0]!, a.requireIssues.filter((n) => !present.has(n)))));
  }

  // Holdout criteria (docs/holdout-criteria.md): a no-op unless <dir>/holdout.lock.json exists or OKPROOF_HOLDOUT_FILE is set.
  extraProblems.push(...(await holdoutProblemsFor(a.dirs[0]!, loaded ? (preparedOutcomes ?? loaded.outcomes) : undefined)));

  if (loaded) {
    const warning = reportedTagsWarning(loaded.outcomes, missingSourceTags);
    if (warning !== undefined) provenanceWarnings.push(warning);
    const outcomes = preparedOutcomes ?? applyTagScope(loaded.outcomes, opts.tagScope ?? 'test');
    warnings.push(...danglingWarnings(danglingTags(outcomes, await knownCriterionIds(a.dirs))));
    // Phantom results: a tagged result naming a test the suite does not have.
    if (testsList && testsListFile !== undefined) extraProblems.push(...phantomProblems(phantomResults(loaded.outcomes, testsList), testsListFile));
  }

  warnings.push(...provenanceWarnings);

  // Tags moved onto tests that already existed at the base: always listed, a failure under the policy.
  const extraNotes: string[] = [];
  if (criteriaRoot && criteriaBase) {
    const re = retaggedTests(criteriaRoot, criteriaBase);
    const mapped = a.dirs.flatMap((d) => mappedClaimsGained(criteriaRoot, criteriaBase, proofDirRelative(criteriaRoot, d)));
    extraNotes.push(...retaggedLines(re.found), ...mappedClaimLines(mapped), ...re.notes.map((n) => `okproof: ${n}`));
    if (requireNewTestsOn(a.requireNewTestsForNewClaims)) extraProblems.push(...retaggedProblems(re.found), ...mappedClaimProblems(mapped));
  } else if (requireNewTestsOn(a.requireNewTestsForNewClaims)) {
    extraProblems.push('--require-new-tests-for-new-claims needs --base: a retagged test is found by comparing the test files with the base branch.');
  }
  // One test claiming many criteria: always shown; it fails only under --max-claims (lint --strict-relevance).
  const wide = wideClaims(groups.flatMap((g) => g.ledgers));
  if (wide.length > 0) extraNotes.push(`okproof: tests claiming more than ${WIDE_CLAIM_NOTE_ABOVE} criteria (check each claim is real, or set --max-claims):`, ...wideClaimLines(wide).map((l) => `  ${l}`));

  // The Action may continue from ingest solely to publish fresh diagnostics.
  // A later clean recomputation cannot authorize a job where strict relevance
  // already failed. This is a failure-only input, never a source of evidence.
  if (process.env.OKPROOF_INGEST_STRICT_RELEVANCE_FAILED === 'true' && !groups.some(g => (g.relevanceProblems?.length ?? 0) > 0)) {
    extraProblems.push('okproof: strict relevance failed during ingest of this job; rerun the Action with consistent results and sources.');
  }
  if (confirmedIncomplete.size) extraProblems.push(`--require-complete-run: the run has confirmed incompleteness: ${[...confirmedIncomplete].join('; ')}`);
  const problems = [...results.flatMap((r) => (multi ? r.problems.map((p) => `[${r.dir}] ${p}`) : r.problems)), ...extraProblems];
  const ok = results.every((r) => r.ok) && extraProblems.length === 0;
  const notes = [...results.flatMap((r) => (multi ? r.notes.map((n) => `[${r.dir}] ${n}`) : r.notes)), ...extraNotes];

  let checkLine: string | undefined;
  if (opts.checks === true || a.sarif !== undefined) {
    const cwd = process.cwd();
    for (const g of groups) {
      g.proofLines = new Map();
      for (const l of g.ledgers) for (const [id, at] of await proofLocations(g.dir, l, cwd)) g.proofLines.set(id, at);
      // Lint paths are relative to the working directory already; anything that is not a repository path is dropped when annotating.
      for (const at of g.locations?.values() ?? []) at.file = repoPath(relative(cwd, resolve(cwd, at.file))) ?? at.file;
    }
    if (a.sarif !== undefined) {
      try {
        await safeWriteFile(a.sarif, JSON.stringify(buildSarif(groups), null, 2) + '\n');
      } catch (e) {
        console.error(`--sarif: could not write ${a.sarif}: ${(e as Error).message}`);
      }
    }
  }
  if (opts.checks === true) {
    const url = runUrl(process.env as RunEnv);
    const out = buildCheckOutput(groups, { ok, problems }, { runUrl: url, advisories: [...incompleteWarnings, ...provenanceWarnings] });
    const r = await publishCheck(out, undefined, undefined, url);
    checkLine = r.status === 'skipped' ? (r.reason === 'not running in GitHub Actions' ? undefined : `okproof: no check run (${r.reason}); the ledger is in the job summary.`) : `okproof: check run ${r.status} (${r.annotations ?? 0} annotation${r.annotations === 1 ? '' : 's'})`;
  }

  if (json) {
    const ciIdentity = alternateCiClaim();
    console.log(
      JSON.stringify({
        schemaVersion: GATE_JSON_VERSION,
        command: 'gate',
        ...(ciIdentity ? { ciIdentity } : {}),
        ok,
        problems,
        notes,
        warnings,
        dirs: results.map((r) => ({
          dir: r.dir,
          ok: r.ok,
          problems: r.problems,
          notes: r.notes,
          ...(r.relevanceFindings ? { relevanceFindings: r.relevanceFindings } : {}),
          ...(r.ledgers
            ? {
                ledgers: r.ledgers.map((l) => ({
                  issue: l.issue,
                  title: l.title,
                  proven: l.proven,
                  criteria: l.entries.map((e) => ({ id: e.id, text: e.text, verdict: e.verdict, ...(e.level !== undefined ? { level: e.level } : {}), ...(e.required !== undefined ? { required: e.required } : {}), tests: e.tests.length })),
                })),
              }
            : {}),
        })),
      }),
    );
    if (checkLine) console.error(checkLine);
    return ok ? 0 : 1;
  }
  for (const n of notes) console.log(n);
  for (const w of warnings) console.error(w);
  for (const p of problems) console.error(p);
  if (checkLine) console.log(checkLine);
  return ok ? 0 : 1;
}

/** Issue numbers that have a proof file named for them in any of the folders. */
export async function presentIssues(dirs: string[]): Promise<Set<string>> {
  const have = new Set<string>();
  for (const dir of dirs) {
    try {
      for (const n of await readdir(dir)) if (n.endsWith('.md') && !n.startsWith('ledger-')) have.add(n.slice(0, -'.md'.length));
    } catch {
      /* no folder */
    }
  }
  return have;
}

/**
 * The issues a change touches: proof files in the folders that changed (added, edited or deleted), issues claimed by tags
 * in the changed test files at the base and at HEAD (so deleting or untagging a test still counts), and the linked issues.
 * Returns [] (judge everything) when a changed test file cannot be read, so a narrowing is never a guess.
 */
export function changedIssues(root: string, baseSha: string, dirs: string[], linked: string[]): string[] {
  const out = new Set<string>(linked);
  const changes = changedFiles(root, baseSha, 'HEAD');
  const prefixes = dirs.map((d) => proofDirRelative(root, d).split(sep).join('/').replace(/^\.\//, '').replace(/\/$/, ''));
  for (const c of changes) {
    const slash = c.path.lastIndexOf('/');
    const folder = slash < 0 ? '' : c.path.slice(0, slash);
    const name = c.path.slice(slash + 1);
    if (prefixes.includes(folder) && name.endsWith('.md') && !name.startsWith('ledger-')) out.add(name.slice(0, -'.md'.length));
  }
  const specs = changes
    .filter((c) => isTestFile(c.path))
    .flatMap((c) => [...(c.status !== 'A' ? [`${baseSha}:${c.path}`] : []), ...(c.status !== 'D' ? [`HEAD:${c.path}`] : [])]);
  for (const text of gitBlobs(root, specs, 8 * 1024 * 1024).values()) {
    if (text === undefined) return [];
    for (const id of claimedCriteria(text)) out.add(id.slice(0, id.indexOf('.')));
  }
  return [...out].filter((i) => i !== '').sort();
}
