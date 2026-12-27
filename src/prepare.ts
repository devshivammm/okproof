// The one place test outcomes are shaped before a ledger is built, shared by
// `okproof ingest` and `okproof gate --results` so both always see the same
// evidence: tag scope, lint findings, flaky quarantine.
import { applyMapping, readMapping } from './mapping.js';
import { lintOutcomes, type LintResult } from './lint.js';
import type { TestOutcome } from './ledger.js';
import { applyQuarantine, quarantineLines, readQuarantine } from './quarantine.js';
import { applyTagScope, type TagScope } from './tag-scope.js';
import { inheritParentTags, nestedTagLines } from './subtests.js';
import type { LintRequest } from './trust.js';
import { resolve } from 'node:path';

export interface PrepareOptions {
  /** The proof folder: its quarantine.json applies, and lint reads its criteria. */
  dir: string;
  /** Working directory for a relative proof folder, test discovery, and test globs. */
  cwd?: string;
  tagScope?: TagScope;
  lint?: LintRequest;
  /** Honour <dir>/quarantine.json for flaky tests. Default false. */
  allowQuarantined?: boolean;
  /** Diagnostics are global unless they carry an exact affected criterion list. */
  report?: (line: string, criterionIds?: readonly string[]) => void;
  now?: Date;
}

export interface Prepared {
  outcomes: TestOutcome[];
  /** The lint run, when lint was asked for. */
  lint?: LintResult;
  /** False when strict relevance lint found a possibly unrelated or over-claiming test. */
  lintOk: boolean;
}

export async function prepareOutcomes(raw: TestOutcome[], o: PrepareOptions): Promise<Prepared> {
  const proofDir = o.cwd === undefined ? o.dir : resolve(o.cwd, o.dir);
  const mapped = applyMapping(raw, await readMapping(proofDir));
  for (const line of mapped.lines) o.report?.(line);
  let outcomes = applyTagScope(mapped.outcomes, o.tagScope ?? 'test');
  // A tag on a parent test does not reach its subtests; say which ones, or hand the tag down with --tag-scope suite.
  for (const line of nestedTagLines(outcomes, o.tagScope ?? 'test')) o.report?.(line);
  if (o.tagScope === 'suite') outcomes = inheritParentTags(outcomes);
  let lint: LintResult | undefined;
  let lintOk = true;
  if (o.lint) {
    const l = await lintOutcomes(outcomes, { dir: o.cwd ?? '.', tests: o.lint.tests, proofDir, strictRelevance: o.lint.strictRelevance, maxClaims: o.lint.maxClaims, confinedScan: o.lint.confinedScan, tagScope: o.tagScope });
    outcomes = l.outcomes;
    lint = l.lint;
    lintOk = l.ok;
    for (const line of l.lines) o.report?.(line, l.identityWarningCriteria.get(line));
  }
  // The expiry check always runs (so an expired entry is reported); the entries only apply with the flag.
  const state = await readQuarantine(proofDir, o.now);
  const applied = o.allowQuarantined === true ? applyQuarantine(outcomes, state) : { outcomes, honoured: [] };
  if (state.active.length + state.expired.length + state.problems.length > 0) {
    const lines = quarantineLines(state, applied.honoured, o.allowQuarantined === true);
    if (o.allowQuarantined !== true && state.active.length > 0) lines.push(`okproof: ${state.active.length} quarantine entr${state.active.length === 1 ? 'y is' : 'ies are'} active but --allow-quarantined is not set, so flaky tests still block.`);
    for (const line of lines) o.report?.(line);
  }
  return { outcomes: applied.outcomes, ...(lint ? { lint } : {}), lintOk };
}
