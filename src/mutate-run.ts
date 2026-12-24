// `okproof revert-check --mutate`: applies the deterministic mutations of
// mutate.ts to the lines the change added or changed, inside a temporary
// worktree at HEAD, and re-runs the tests per mutant. A criterion whose tests
// let a mutant survive in a file it depends on is weakly-covered. Zero tokens:
// no model. The caller's tree is never touched; the worktree is always removed.
import { safeWriteFile } from './safe-write.js';
import { readFile, writeFile } from 'node:fs/promises';
import { join, relative, resolve } from 'node:path';
import { criteriaHash } from './verify/ledger.js';
import { producedStamp, type ProducedStamp } from './evidence.js';
import { sideRecord } from './differential.js';
import { applyMutant, langOf, mutantsFor, addedLineNumbers, selectMutants, type Mutant } from './mutate.js';
import { proofsIn, restoreFile, revertFile } from './revert.js';
import type { SideState } from './techniques.js';
import type { TestOutcome } from './ledger.js';
import { changedFiles, currentTestFiles, git, isSourceFile, lastLines, noSymlinkPath, overlay, realOrResolved, repoRoot, resolveRevisions, resultsRelative, runTests, withWorktree, type Change } from './worktree.js';

export interface MutateOptions {
  test: string;
  results: string;
  format?: string;
  base?: string;
  dir?: string;
  issue?: string;
  /** Accept criteria that have surviving mutants. */
  allowSurvivors?: boolean;
  /** Most mutants run. Default 20. */
  maxMutants?: number;
  /** Seconds each test run may take; a mutant that times out counts as killed. Default 600. */
  timeoutSec?: number;
  cwd?: string;
  log?: (line: string) => void;
}

/** strong: no survivor across baseline-passing tagged criteria in the estimated region; weakly-covered: some survived there. Neither establishes full criterion strength. */
export type MutateStatus = 'strong' | 'weakly-covered' | 'unreached' | 'failing' | 'untested';

export interface MutantRecord extends Mutant {
  /** killed: some passing criterion went red. survived: none did. invalid: the run wrote no results (likely a broken build), so it says nothing. */
  status: 'killed' | 'survived' | 'invalid';
  killedCriteria: string[];
}

export interface MutateCriterion {
  id: string;
  status: MutateStatus;
  allowed: boolean;
  killed: number;
  survived: number;
  /** Ids of the surviving mutants. */
  survivors: string[];
  /** Mutated files this criterion depends on (reverting or mutating them turns it red). */
  files: string[];
  reason?: string;
}

export interface MutateFile {
  version: 1;
  issue: string;
  baseRef: string;
  base: string;
  head: string;
  criteriaHash: string;
  produced?: ProducedStamp;
  allowSurvivors: boolean;
  maxMutants: number;
  /** Mutants that exist before the cap, and how many were run. */
  mutantsFound: number;
  mutants: MutantRecord[];
  criteria: MutateCriterion[];
}

export interface MutateResult {
  ok: boolean;
  files: string[];
  lines: string[];
  written: MutateFile[];
}

export async function runMutate(opts: MutateOptions): Promise<MutateResult> {
  const cwd = opts.cwd ?? process.cwd();
  const log = opts.log ?? (() => undefined);
  const lines: string[] = [];
  const say = (l: string): void => {
    lines.push(l);
    log(l);
  };
  const root = repoRoot(cwd);
  const dirAbs = resolve(cwd, opts.dir ?? '.okproof');
  const proofDirRel = relative(realOrResolved(root), realOrResolved(dirAbs)).replace(/\\/g, '/');
  if (proofDirRel.startsWith('..')) throw new Error(`The proof folder ${dirAbs} is outside the repository.`);
  const proofs = await proofsIn(dirAbs, opts.issue?.replace(/^#/, ''));
  const resultsRel = resultsRelative(root, cwd, opts.results);
  const rev = resolveRevisions(root, opts.base);
  const maxMutants = Math.max(1, Math.floor(opts.maxMutants ?? 20));
  const timeoutMs = Math.max(1, opts.timeoutSec ?? 600) * 1000;
  const tests = currentTestFiles(root, rev.baseSha);
  const sources = changedFiles(root, rev.baseSha, rev.headSha).filter((c) => c.status !== 'D' && isSourceFile(c.path));
  const supported = sources.filter((c) => langOf(c.path) !== undefined);
  say(`okproof revert-check --mutate: base ${rev.baseRef} (merge base ${rev.baseSha.slice(0, 12)}) vs HEAD ${rev.headSha.slice(0, 12)}; ${supported.length} mutable source file(s) of ${sources.length} changed`);
  for (const c of sources) if (langOf(c.path) === undefined) say(`  skip ${c.path}: only JavaScript/TypeScript and Python files are mutated`);

  // Candidate mutants from the added or changed lines of each file at HEAD.
  const found: Mutant[] = [];
  for (const c of supported) {
    const diff = git(['--literal-pathspecs', 'diff', '--no-ext-diff', '--no-textconv', '-U0', '--no-renames', rev.baseSha, rev.headSha, '--', c.path], root);
    const text = git(['show', `${rev.headSha}:${c.path}`], root);
    found.push(...mutantsFor(c.path, text, addedLineNumbers(diff), langOf(c.path)!));
  }
  const chosen = selectMutants(found, maxMutants);
  say(`${found.length} mutant(s) on added or changed lines${chosen.length < found.length ? `; running ${chosen.length} (--max-mutants ${maxMutants})` : ''}`);

  const stateOf = (outcomes: TestOutcome[]): Map<string, SideState> => {
    const m = new Map<string, SideState>();
    for (const proof of proofs) for (const c of proof.criteria) m.set(c.id, sideRecord(outcomes, c.id).state);
    return m;
  };
  const records: MutantRecord[] = [];
  const dependsOn = new Map<string, Set<string>>(); // criterion id -> files
  const note = (id: string, file: string): void => {
    const s = dependsOn.get(id) ?? new Set<string>();
    s.add(file);
    dependsOn.set(id, s);
  };

  const headState = await withWorktree(root, rev.headSha, async (tree) => {
    await overlay(root, tree, proofDirRel, tests);
    const baseline = await runTests(tree, opts.test, resultsRel, 'head', timeoutMs, opts.format);
    if (baseline.outcomes === undefined) {
      throw new Error(`Unmutated HEAD run ${baseline.problem}.${baseline.run.outputTail ? `\nLast output:\n${lastLines(baseline.run.outputTail)}` : ''}`);
    }
    const state = stateOf(baseline.outcomes);
    const passing = [...state.entries()].filter(([, s]) => s === 'pass').map(([id]) => id);
    if (passing.length === 0 || chosen.length === 0) return state;

    // Which passing criteria depend on each mutated file: reverting the file turns them red.
    const files = [...new Set(chosen.map((m) => m.file))];
    const byPath = new Map<string, Change>(supported.map((c) => [c.path, c]));
    for (const file of files) {
      const change = byPath.get(file)!;
      let r;
      try {
        await revertFile(tree, rev.baseSha, change);
        r = await runTests(tree, opts.test, resultsRel, 'reverted', timeoutMs, opts.format);
      } finally {
        await restoreFile(tree, rev.headSha, change).catch(() => undefined);
      }
      const now = r.outcomes === undefined ? undefined : stateOf(r.outcomes);
      const flipped = passing.filter((id) => now === undefined || now.get(id) !== 'pass');
      for (const id of flipped) note(id, file);
      say(`  depends on ${file}: ${flipped.length === 0 ? 'no criterion' : flipped.join(', ')}`);
    }

    for (const m of chosen) {
      const path = join(tree, m.file);
      // a symlink committed in the pull request would make the read and the write below land outside the worktree
      if (!(await noSymlinkPath(tree, m.file))) {
        say(`  skipped ${m.file}: it is, or sits under, a symbolic link`);
        continue;
      }
      const original = await readFile(path, 'utf8');
      let r;
      try {
        await writeFile(path, applyMutant(original, m));
        r = await runTests(tree, opts.test, resultsRel, 'mutant', timeoutMs, opts.format);
      } finally {
        await writeFile(path, original).catch(() => undefined);
      }
      let status: MutantRecord['status'];
      let killedCriteria: string[];
      if (r.run.timedOut) {
        // A mutant that hangs the tests is caught, as in any mutation tool.
        status = 'killed';
        killedCriteria = passing;
      } else if (r.outcomes === undefined) {
        status = 'invalid';
        killedCriteria = [];
      } else {
        const now = stateOf(r.outcomes);
        killedCriteria = passing.filter((id) => now.get(id) !== 'pass');
        status = killedCriteria.length > 0 ? 'killed' : 'survived';
      }
      for (const id of killedCriteria) note(id, m.file);
      records.push({ ...m, status, killedCriteria });
      say(`  ${status.padEnd(8)} ${m.file}:${m.line} [${m.op}] ${m.original.trim()}  =>  ${m.mutated.trim()}`);
    }
    return state;
  });

  const written: MutateFile[] = [];
  const outFiles: string[] = [];
  let ok = true;
  for (const proof of proofs) {
    const criteria: MutateCriterion[] = proof.criteria.map((c) => {
      const s = headState.get(c.id);
      if (s !== 'pass') return { id: c.id, status: s === 'fail' ? 'failing' : 'untested', allowed: false, killed: 0, survived: 0, survivors: [], files: [] };
      const files = [...(dependsOn.get(c.id) ?? [])].sort();
      // Covered lines are not known, so the region a criterion covers in a file is the line span of the mutants
      // its tests killed there; a criterion that kills nothing in a file it depends on covers all of it.
      const relevant = records.filter((m) => {
        if (m.status === 'invalid' || !files.includes(m.file)) return false;
        const mine = records.filter((o) => o.file === m.file && o.killedCriteria.includes(c.id)).map((o) => o.line);
        return mine.length === 0 || (m.line >= Math.min(...mine) && m.line <= Math.max(...mine));
      });
      const killed = relevant.filter((m) => m.killedCriteria.includes(c.id)).length;
      if (relevant.length === 0) {
        return { id: c.id, status: 'unreached', allowed: false, killed: 0, survived: 0, survivors: [], files, reason: found.length === 0 ? 'no mutable added or changed lines' : 'its tests do not depend on a mutated file (see revert-check)' };
      }
      // Only a mutant that no criterion's tests caught counts against this one.
      const weak = relevant.filter((m) => m.status === 'survived');
      return {
        id: c.id,
        status: weak.length > 0 ? 'weakly-covered' : 'strong',
        allowed: weak.length > 0 && opts.allowSurvivors === true,
        killed,
        survived: weak.length,
        survivors: weak.map((m) => m.id),
        files,
        ...(weak.length > 0 ? { reason: `${weak.length} of ${relevant.length} mutants of ${files.join(', ')} left its tests green` } : {}),
      };
    });
    const file: MutateFile = {
      version: 1,
      issue: proof.issue,
      baseRef: rev.baseRef,
      base: rev.baseSha,
      head: rev.headSha,
      criteriaHash: criteriaHash(proof),
      produced: producedStamp(),
      allowSurvivors: opts.allowSurvivors === true,
      maxMutants,
      mutantsFound: found.length,
      mutants: records,
      criteria,
    };
    const path = join(dirAbs, `mutate-${proof.issue}.json`);
    await safeWriteFile(path, JSON.stringify(file, null, 2) + '\n');
    written.push(file);
    outFiles.push(path);
    say(`#${proof.issue} ${proof.title}`);
    say('  Mutation labels use baseline-passing tagged criteria in the selected suite and an estimated region, not a measure of full criterion strength. Untagged failures alone are not independently credited as kills.');
    for (const c of criteria) {
      const assessed = c.status === 'strong' || c.status === 'weakly-covered';
      const label = c.status === 'strong' ? 'strong (suite-relative estimate)' : c.status;
      const counts = assessed ? `criterion-attributed kills ${c.killed}, suite survivors in estimated region ${c.survived}` : 'mutation coverage not assessed';
      say(`  ${c.id}  ${label}${c.allowed ? ' (allowed)' : ''}  ${counts}${c.reason ? `  - ${c.reason}` : ''}`);
      if (c.status === 'weakly-covered' && !c.allowed) ok = false;
    }
  }
  return { ok, files: outFiles, lines, written };
}
