// The "Decision" header at the top of a ledger / PR comment: counts, the single
// reason the change is blocked (in plain words), and what still needs a live
// check after deploy.
//
// "Still needs a live check" heuristic (documented in the README): a criterion
// that is `met` but whose evidence level is below E3. E1/E2 describe passing tagged tests or manual evidence; okproof verify never drove the running app for it, so a deploy
// could still break it. It is labelled "unit-level" when no claiming test
// points at a trace, screenshot or video (nothing shows a browser was involved),
// and "test-only" otherwise. A criterion at E3 or E4 is not listed.
import type { Ledger, LedgerEntry } from './ledger.js';
import { testngOtrMappingAmbiguity } from './mapping-ambiguity.js';
import { weakAssertionGuidance } from './evidence.js';

const ORDER = ['met', 'failed', 'wrong-build', 'flaky', 'partial', 'insufficient', 'unproven', 'untested'] as const;

const ARTIFACT_HINTS = ['trace', '.zip', '.png', '.jpg', '.webm', '.mp4', 'screenshot', 'video'];
const hasArtifact = (e: LedgerEntry): boolean => e.tests.some((t) => ARTIFACT_HINTS.some((h) => (t.evidence ?? '').toLowerCase().includes(h)));

/** Criteria that are met on tests alone and would still need a look at the deployed app. */
export function needsLiveCheck(ledger: Ledger): Array<{ id: string; why: string }> {
  return ledger.entries
    .filter((e) => e.verdict === 'met' && (e.level ?? 0) < 3)
    .map((e) => ({ id: e.id, why: `E${e.level ?? 0}, ${e.tests.length === 0 && e.manual ? 'manual record' : hasArtifact(e) ? 'test-only' : 'unit-level'}` }));
}

/** The single most important reason this ledger is not a pass, or undefined when it is one. */
export function blockingReason(ledger: Ledger): string | undefined {
  const by = (v: string): LedgerEntry[] => ledger.entries.filter((e) => e.verdict === v);
  const wrong = by('wrong-build');
  if (wrong.length > 0) return `the tests ran against a different build: ${wrong[0]!.reason ?? 'the build identity does not match'}`;
  const failed = by('failed');
  if (failed.length > 0) return `criterion ${failed[0]!.id} failed${failed.length > 1 ? ` (and ${failed.length - 1} more)` : ''}.`;
  const flaky = by('flaky');
  if (flaky.length > 0) return `criterion ${flaky[0]!.id} passed only on a retry${flaky.length > 1 ? ` (and ${flaky.length - 1} more)` : ''}; a flaky pass is not proof.`;
  const partial = by('partial');
  if (partial.length > 0) return `the test run looks incomplete (${(ledger.incomplete ?? ['results are missing']).join('; ')}), so ${partial.length} criteri${partial.length === 1 ? 'on has' : 'a have'} no evidence.`;
  const short = by('insufficient');
  if (short.length > 0) return `criterion ${short[0]!.id} passes its tests but needs stronger evidence (E${short[0]!.required ?? 0}, has E${short[0]!.level ?? 0}).`;
  const weak = by('unproven');
  if (weak.length > 0) {
    const entry = weak[0]!;
    const ambiguity = testngOtrMappingAmbiguity(entry);
    if (ambiguity) return `criterion ${entry.id}: ${ambiguity}.`;
    const advice = weakAssertionGuidance(entry.tests, entry.weak);
    return advice.recordedZeroOnly
      ? `criterion ${entry.id} has tests with zero recorded qualifying assertions.`
      : `criterion ${entry.id} lacks qualifying assertion evidence.`;
  }
  const none = by('untested');
  if (none.length > 0) return `criterion ${none[0]!.id} has no test.`;
  return undefined;
}

export function renderDecision(ledger: Ledger): string[] {
  if (ledger.entries.length === 0) return [];
  const counts = ORDER.map((v) => [v, ledger.entries.filter((e) => e.verdict === v).length] as const).filter(([, n]) => n > 0);
  const blocked = blockingReason(ledger);
  const lines = [`**Decision: ${blocked ? 'NOT DONE' : 'DONE'}.** ${counts.map(([v, n]) => `${n} ${v}`).join(' · ')}`];
  if (blocked) lines.push(`Blocked because ${blocked}`);
  const live = needsLiveCheck(ledger);
  if (live.length > 0) lines.push(`Still needs a live check after deploy: ${live.map((l) => `${l.id} (${l.why})`).join(', ')}.`);
  lines.push('');
  return lines;
}
