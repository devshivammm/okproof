// Shared reader contract for observed-outcome revert receipts. Older files cannot
// distinguish a tagged failure from a missing/aborted test; they require a fresh run.
const record = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === 'object' && !Array.isArray(v);
const strings = (v: unknown): v is string[] => Array.isArray(v) && v.every((s) => typeof s === 'string');
const rerun = 'revert receipt lacks observed-evidence provenance; re-run okproof revert-check.';

export function revertReceiptProblem(value: unknown, expectedIds: readonly string[]): string | undefined {
  if (!record(value) || value.version !== 2 || typeof value.allowUncovered !== 'boolean' || !strings(value.changedSourceFiles) || !Array.isArray(value.runs) || !Array.isArray(value.criteria)) return rerun;
  const runs = value.runs;
  const expected = new Set(expectedIds);
  const roster = new Set<string>();
  const changedFiles = new Set(value.changedSourceFiles);
  if (changedFiles.size !== value.changedSourceFiles.length) return rerun;
  for (const run of runs) {
    if (!record(run) || typeof run.label !== 'string' || !strings(run.files) || typeof run.resultsMissing !== 'boolean' || !strings(run.flipped) || !strings(run.unobserved) || !strings(run.observedPassing)) return rerun;
    const ids = [...run.flipped, ...run.unobserved, ...run.observedPassing];
    if (new Set(ids).size !== ids.length || (run.resultsMissing && (run.flipped.length > 0 || run.observedPassing.length > 0))) return rerun;
  }
  if (new Set(runs.map((run) => run.label)).size !== runs.length || (value.changedSourceFiles.length === 0 && runs.length !== 0)) return rerun;
  let hasBaselinePassing = false;
  for (const criterion of value.criteria) {
    if (!record(criterion) || typeof criterion.id !== 'string' || typeof criterion.allowed !== 'boolean' || !strings(criterion.coveredBy) || !['covered', 'uncovered', 'inconclusive', 'failing', 'untested'].includes(String(criterion.status))) return rerun;
    if (!expected.has(criterion.id) || roster.has(criterion.id)) return rerun;
    roster.add(criterion.id);
    if (criterion.allowed !== (criterion.status === 'uncovered' && value.allowUncovered)) return rerun;
    if (['covered', 'uncovered', 'inconclusive'].includes(String(criterion.status))) hasBaselinePassing = true;
    const id = criterion.id;
    const has = (run: Record<string, unknown>, key: string) => strings(run[key]) && (run[key] as string[]).includes(id);
    const flipped = runs.filter((run) => has(run, 'flipped'));
    if (criterion.status === 'covered') {
      if (criterion.coveredBy.length === 0 || !criterion.coveredBy.every((label) => flipped.some((run) => run.label === label))) return rerun;
    } else {
      if (criterion.coveredBy.length !== 0 || flipped.length !== 0) return rerun;
      if (criterion.status === 'uncovered' && value.changedSourceFiles.length > 0 && (runs.length === 0 || !runs.every((run) => has(run, 'observedPassing')))) return rerun;
      if (criterion.status === 'inconclusive' && !runs.some((run) => has(run, 'unobserved'))) return rerun;
      if ((criterion.status === 'failing' || criterion.status === 'untested') && runs.some((run) => has(run, 'observedPassing') || has(run, 'unobserved'))) return rerun;
    }
  }
  if (roster.size !== expected.size) return rerun;
  // Runs are shared across proof files. When a criterion passed at HEAD, enforce the exact
  // union of recorded changed-source files, allowing paths repeated across combined runs.
  if (hasBaselinePassing) {
    const testedFiles = new Set<string>(runs.flatMap((run) => run.files as string[]));
    if (testedFiles.size !== changedFiles.size || [...changedFiles].some((file) => !testedFiles.has(file))) return rerun;
  }
  return undefined;
}

/** Call only after binding and receipt validation. */
export function revertCoveredIds(value: unknown, expectedIds: readonly string[]): string[] {
  if (revertReceiptProblem(value, expectedIds) || !record(value)) return [];
  return (value.criteria as Record<string, unknown>[]).filter((c) => c.status === 'covered').map((c) => c.id as string);
}
