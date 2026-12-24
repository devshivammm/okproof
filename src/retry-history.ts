// Advisory observed retry history, never an input to evidence grading.
export const MAX_RETRY_HISTORY = 32;
const ATTEMPT_STATUSES = ['passed', 'failed', 'timed-out', 'skipped', 'interrupted'] as const;
export type RetryAttemptStatus = typeof ATTEMPT_STATUSES[number];
export interface RetryAttempt { retry: number; status: RetryAttemptStatus }

/** A complete, bounded sequence of actual attempt ordinals; absent/malformed history stays unknown. */
export function readRetryHistory(value: unknown): RetryAttempt[] | undefined {
  if (!Array.isArray(value) || value.length === 0 || value.length > MAX_RETRY_HISTORY) return undefined;
  const history: RetryAttempt[] = [];
  for (const [retry, item] of value.entries()) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) return undefined;
    const row = item as Record<string, unknown>;
    if (Object.keys(row).length !== 2 || row.retry !== retry || !ATTEMPT_STATUSES.includes(row.status as RetryAttemptStatus)) return undefined;
    history.push({ retry, status: row.status as RetryAttemptStatus });
  }
  return history;
}

/** Keep metadata only when its final raw attempt describes the supplied normalized outcome. */
export function retryHistoryForStatus(value: unknown, status: unknown): RetryAttempt[] | undefined {
  const history = readRetryHistory(value);
  if (!history) return undefined;
  const last = history[history.length - 1]!;
  if (last.status === 'passed') {
    // Expected-failure is a separate policy marker; the actual runner still returned a pass.
    return status === 'expected-failure' || status === (last.retry === 0 ? 'passed' : 'flaky') ? history : undefined;
  }
  // CTRF normalizes timeout/interruption to failed, while a direct reporter ledger retains the raw status.
  return status === last.status || (status === 'failed' && (last.status === 'timed-out' || last.status === 'interrupted')) ? history : undefined;
}

/** Identical histories can describe one representative test. Never join separate or disagreeing runs. */
export function commonRetryHistory(a: unknown, b: unknown): RetryAttempt[] | undefined {
  const left = readRetryHistory(a);
  const right = readRetryHistory(b);
  if (!left || !right || left.length !== right.length || left.some((v, i) => v.status !== right[i]!.status)) return undefined;
  return left;
}
