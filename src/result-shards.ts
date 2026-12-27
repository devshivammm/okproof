// Consumer-declared inventory of one group. Report metadata is observational,
// not authentication that reports came from the same run, build, or attempt.
export type ShardIdentity = { current: number; total: number };
export type ShardObservation = ShardIdentity | 'invalid' | undefined;

export function shardWarnings(
  reports: ReadonlyArray<{ path: string; shard: ShardObservation }>,
  expected: number,
): string[] {
  const observed = new Set<number>();
  const duplicates = new Set<number>();
  const warnings: string[] = [];
  const warn = (reason: string): void => {
    warnings.push(`warning: the test results look incomplete: expected shard inventory ${reason}.`);
  };
  for (const { path, shard } of reports) {
    if (shard === undefined) warn(`has no supported shard identity in ${JSON.stringify(path)}`);
    else if (shard === 'invalid') warn(`has malformed or out-of-range shard metadata in ${JSON.stringify(path)}`);
    else if (shard.total !== expected) warn(`expects total ${expected}, but ${JSON.stringify(path)} declares ${shard.current}/${shard.total}`);
    else if (observed.has(shard.current)) duplicates.add(shard.current);
    else observed.add(shard.current);
  }
  const sorted = [...duplicates].sort((a, b) => a - b);
  if (sorted.length) warn(`has duplicate indices: ${sorted.join(', ')}`);
  const missing = Array.from({ length: expected }, (_, i) => i + 1).filter((index) => !observed.has(index));
  if (missing.length) warn(`is missing indices: ${missing.join(', ')}`);
  return warnings;
}
