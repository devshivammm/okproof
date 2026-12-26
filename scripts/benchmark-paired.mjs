// Mechanics for the opt-in paired benchmark; no timing gate or statistical inference.
import { isDeepStrictEqual } from 'node:util';

export function assertMatchingBuildConfig(baseline, candidate) {
  if (!isDeepStrictEqual(baseline, candidate)) throw new Error('Paired build configurations differ.');
}

export const validPairs = (n) => Number.isInteger(n) && n >= 16 && n <= 24 && n % 2 === 0;

export function collectPairs(count, run) {
  if (!validPairs(count)) throw new Error('Expected an even number of pairs from 16 to 24.');
  return Array.from({ length: count }, (_, i) => {
    const order = i % 2 === 0 ? 'AB' : 'BA';
    const first = run(order[0]);
    const second = run(order[1]);
    return { order, baseline: order === 'AB' ? first : second, candidate: order === 'AB' ? second : first };
  });
}

export function summarizePairs(pairs, effectPercent, floors) {
  if (!validPairs(pairs.length) || pairs.some((p, i) => p.order !== (i % 2 === 0 ? 'AB' : 'BA'))) {
    throw new Error('Expected complete balanced AB/BA pairs.');
  }

  return Object.fromEntries(Object.entries(floors).map(([metric, floor]) => {
    const scores = { AB: [], BA: [] };
    for (const { order, baseline, candidate } of pairs) {
      const before = baseline?.[metric];
      const after = candidate?.[metric];
      const valid = (n) => metric === 'peakRssKiB' ? Number.isSafeInteger(n) && n > 0 : Number.isFinite(n) && n >= 0;
      if (!valid(before) || !valid(after)) throw new Error('Invalid paired measurement for ' + metric + '.');
      scores[order].push((after - before) / Math.max(before * (effectPercent / 100), floor));
    }
    const orderRanges = Object.fromEntries(Object.entries(scores).map(([order, xs]) =>
      [order, { min: Math.min(...xs), max: Math.max(...xs) }]));
    const sorted = [...scores.AB, ...scores.BA].sort((a, b) => a - b);
    const lower = sorted[0];
    const upper = sorted.at(-1);
    const medianScore = (sorted[sorted.length / 2 - 1] + sorted[sorted.length / 2]) / 2;
    const classification = lower >= 1 ? 'stable-regression'
      : upper <= -1 ? 'stable-improvement'
        : lower > -1 && upper < 1 ? 'no-material-effect' : 'inconclusive';
    return [metric, { classification, medianScore, observedRange: { min: lower, max: upper }, orderRanges }];
  }));
}
