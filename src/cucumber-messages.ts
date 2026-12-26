// Explicit, bounded Cucumber Messages NDJSON reader (protocol 28.1.x).
// Case/pickle/attempt/step relationships are observed, never reconstructed
// from display labels; only complete reported executions become outcomes.
import { createHash } from 'node:crypto';
import { MAX_RESULTS_BYTES, oneLine } from './junit.js';
import type { TestOutcome } from './ledger.js';
import { withMarkerTags } from './pytest-marker.js';
import { MAX_RETRY_HISTORY, type RetryAttempt, type RetryAttemptStatus } from './retry-history.js';
import type { ResultsMeta } from './results-meta.js';

export const CUCUMBER_MESSAGES_FORMAT = 'cucumber-messages' as const;
const MAX_LINE = 2 * 1024 * 1024;
const MAX_MESSAGES = 200_000;
const MAX_CASES = 50_000;
const MAX_STEPS = 4096;
const MAX_TAGS = 128;
const MAX_ID = 256;
const NON_EVIDENCE = new Set(['attachment','externalAttachment','gherkinDocument','parameterType','source','suggestion']);
const STEP_RESULTS = new Set(['PASSED','FAILED','SKIPPED','PENDING','UNDEFINED','AMBIGUOUS','UNKNOWN']);

type Rec = Record<string, unknown>;
function fail(message: string): never { throw new Error('Cucumber Messages: ' + message); }
function rec(value: unknown, what: string): Rec {
  if (!value || typeof value !== 'object' || Array.isArray(value)) fail(what + ' must be an object.');
  return value as Rec;
}
function arr(value: unknown, what: string, max = MAX_STEPS): unknown[] {
  if (!Array.isArray(value) || value.length > max) fail('missing or oversized ' + what + ' array.');
  return value;
}
function str(value: unknown, what: string, max = 4096): string {
  if (typeof value !== 'string' || value === '' || value.length > max) fail('missing or oversized ' + what + '.');
  return value;
}
function id(value: unknown, what: string): string {
  const text = str(value, what, MAX_ID);
  if (/[\u0000-\u0020\u007f]/.test(text)) fail('invalid ' + what + '.');
  return text;
}
function number(value: unknown, what: string, max = Number.MAX_SAFE_INTEGER): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0 || value > max) fail('invalid ' + what + '.');
  return value;
}
function stamp(value: unknown, what: string): void {
  const v = rec(value, what);
  number(v.seconds, what + ' seconds'); number(v.nanos, what + ' nanos', 999_999_999);
}
function put<T>(map: Map<string,T>, key: string, value: T, what: string): void {
  if (map.has(key)) fail('duplicate ' + what + ' identity.');
  map.set(key, value);
}
function get<T>(map: Map<string,T>, key: string, what: string): T {
  const found = map.get(key); if (found === undefined) fail('unknown ' + what + ' identity.'); return found;
}
function result(value: unknown): string {
  const v = rec(value, 'test step result');
  const status = str(v.status, 'step status', 32);
  if (!STEP_RESULTS.has(status)) fail('unsupported step result status.');
  stamp(v.duration, 'step duration');
  if (status === 'UNKNOWN') fail('unknown step completion; run evidence is incomplete.');
  if (status === 'PASSED' && v.exception !== undefined) fail('a passed step carries an exception.');
  return status;
}
function rawStatus(statuses: string[]): RetryAttemptStatus {
  if (statuses.some(s => s === 'FAILED' || s === 'UNDEFINED' || s === 'AMBIGUOUS')) return 'failed';
  if (statuses.includes('UNKNOWN')) return 'interrupted';
  if (statuses.some(s => s !== 'PASSED')) return 'skipped';
  return 'passed';
}
interface Pickle { id: string; title: string; uri: string; steps: Set<string> }
interface Step { id: string; pickleStepId?: string; hookId?: string; definitions?: number }
interface Case { id: string; pickle: Pickle; steps: Step[]; runId?: string; attempts: Attempt[] }
interface Attempt { case: Case; ordinal: number; statuses: string[]; open?: Step; finished?: boolean; willRetry?: boolean }
interface RunHook { finished: boolean }

/** Recognition only: explicit native format is required, never fall through to CTRF/JUnit. */
export function looksLikeCucumberMessages(text: string): boolean {
  const first = text.replace(/^\uFEFF/, '').trimStart().split(/\r?\n/, 1)[0] ?? '';
  if (first.length > 65536 || !first.startsWith('{')) return false;
  try {
    const obj = JSON.parse(first);
    return Object.keys(obj).length === 1 && typeof obj.meta?.protocolVersion === 'string' && typeof obj.meta?.implementation?.name === 'string';
  } catch { return false; }
}

export function parseCucumberMessages(text: string): { outcomes: TestOutcome[]; meta: ResultsMeta } {
  if (text.length > MAX_RESULTS_BYTES) fail('report exceeds the buffered size limit.');
  const pickles = new Map<string, Pickle>();
  const cases = new Map<string, Case>();
  const attempts = new Map<string, Attempt>();
  const hooks = new Map<string, string>();
  const definitions = new Map<string, true>();
  const runHooks = new Map<string, RunHook>();
  let protocol: string | undefined, runStarted = false, runFinished = false, runId: string | undefined, success = false, count = 0;
  const activeRun = () => { if (!runStarted || runFinished) fail('execution message outside the active test run.'); };
  for (const raw of text.replace(/^\uFEFF/, '').split(/\r?\n/)) {
    if (raw.trim() === '') continue;
    if (++count > MAX_MESSAGES || raw.length > MAX_LINE) fail('message count or line exceeds safety bounds.');
    let parsed: unknown;
    try { parsed = JSON.parse(raw); } catch { return fail('malformed NDJSON message.'); }
    const env = rec(parsed, 'message envelope');
    const keys = Object.keys(env);
    if (keys.length !== 1) fail('each envelope must carry exactly one message.');
    const key = keys[0]!, v = rec(env[key], key);
    if (runFinished && !NON_EVIDENCE.has(key)) fail('message after testRunFinished.');
    if (NON_EVIDENCE.has(key)) continue; // attachments and source text are never dereferenced or used as evidence
    switch (key) {
      case 'meta': {
        if (protocol !== undefined || runStarted) fail('duplicate or late protocol metadata.');
        protocol = str(v.protocolVersion, 'protocol version', 40);
        if (!/^28\.1\.\d+$/.test(protocol)) fail('unsupported protocol version; expected 28.1.x.');
        rec(v.implementation, 'producer implementation');
        break;
      }
      case 'parseError':
      case 'undefinedParameterType':
        fail('producer reports a parse/configuration error.');
      case 'testRunStarted': {
        if (protocol === undefined || runStarted) fail('missing metadata or duplicate test run.');
        runStarted = true;
        runId = v.id === undefined ? undefined : id(v.id, 'run');
        stamp(v.timestamp, 'run start');
        break;
      }
      case 'testRunFinished': {
        activeRun();
        if (v.testRunStartedId !== undefined && id(v.testRunStartedId, 'run reference') !== runId) fail('run finish identity mismatch.');
        if (typeof v.success !== 'boolean' || v.exception !== undefined) fail('run failed with an exception or has no completion verdict.');
        stamp(v.timestamp, 'run finish');
        success = v.success;
        runFinished = true;
        break;
      }
      case 'pickle': {
        if (pickles.size >= MAX_CASES) fail('too many pickle definitions.');
        const pickleId = id(v.id, 'pickle');
        const tags = new Set<string>();
        let title = oneLine(str(v.name, 'pickle name'));
        for (const rawTag of arr(v.tags, 'pickle tags', MAX_TAGS)) {
          const name = str(rec(rawTag, 'pickle tag').name, 'tag name', 1024);
          const match = /^@?okproof:([\w-]+\.[a-z0-9-]+)(#[0-9a-f]{4}|#[0-9a-f]{8})?$/.exec(name);
          if (match) tags.add(match[1]! + (match[2] ?? ''));
        }
        // Append exact tags with optional freshness hash, without claiming text from arbitrary pickles.
        for (const tagged of tags) {
          if (tagged.includes('#')) { const ref = '[okproof:' + tagged + ']'; if (!title.includes(ref)) title += ' ' + ref; }
          else title = withMarkerTags(title, [tagged]);
        }
        if (title.length > 10_000) fail('expanded pickle title exceeds the safety bound.');
        const steps = new Set<string>();
        for (const rawStep of arr(v.steps, 'pickle steps')) {
          const step = id(rec(rawStep, 'pickle step').id, 'pickle step');
          if (steps.has(step)) fail('duplicate pickle step identity.');
          steps.add(step);
        }
        put(pickles, pickleId, { id: pickleId, title, uri: oneLine(str(v.uri, 'pickle source URI')), steps }, 'pickle');
        break;
      }
      case 'hook': {
        const type = v.type === undefined ? '' : str(v.type, 'hook type', 40);
        put(hooks, id(v.id, 'hook'), type, 'hook');
        break;
      }
      case 'stepDefinition':
        put(definitions, id(v.id, 'step definition'), true, 'step definition');
        break;
      case 'testCase': {
        if (cases.size >= MAX_CASES) fail('too many executable case definitions.');
        const caseId = id(v.id, 'case');
        const pickle = get(pickles, id(v.pickleId, 'pickle reference'), 'pickle');
        const steps: Step[] = [];
        const seen = new Set<string>(), seenPickle = new Set<string>();
        for (const rawStep of arr(v.testSteps, 'executable case steps')) {
          const s = rec(rawStep, 'case step');
          const step: Step = { id: id(s.id, 'case step') };
          if (seen.has(step.id)) fail('duplicate executable step identity.');
          seen.add(step.id);
          if (s.pickleStepId !== undefined && s.hookId !== undefined) fail('case step mixes a pickle step and hook.');
          if (s.pickleStepId !== undefined) {
            step.pickleStepId = id(s.pickleStepId, 'pickle step reference');
            if (!pickle.steps.has(step.pickleStepId) || seenPickle.has(step.pickleStepId)) fail('unknown or duplicate pickle step relationship.');
            seenPickle.add(step.pickleStepId);
            // An absent list is unknown; a supplied zero/multiple list cannot describe a passing executed step.
            if (s.stepDefinitionIds !== undefined) {
              const matches = arr(s.stepDefinitionIds, 'step definitions');
              const unique = new Set<string>();
              for (const m of matches) { const ref = id(m, 'step definition reference'); get(definitions, ref, 'step definition'); unique.add(ref); }
              if (unique.size !== matches.length) fail('duplicate step definition relationship.');
              step.definitions = matches.length;
            }
          } else {
            step.hookId = id(s.hookId, 'hook reference');
            const type = get(hooks, step.hookId, 'hook');
            if (type === 'BEFORE_TEST_RUN' || type === 'AFTER_TEST_RUN') fail('run hook recorded as a case step.');
          }
          steps.push(step);
        }
        if (seenPickle.size !== pickle.steps.size || pickle.steps.size === 0) fail('executable case omits pickle steps or has no scenario steps.');
        const caseRun = v.testRunStartedId === undefined ? undefined : id(v.testRunStartedId, 'case run reference');
        put(cases, caseId, { id: caseId, pickle, steps, runId: caseRun, attempts: [] }, 'case');
        break;
      }
      case 'testCaseStarted': {
        activeRun();
        const c = get(cases, id(v.testCaseId, 'case reference'), 'case');
        if (c.runId !== undefined && c.runId !== runId) fail('case belongs to another run.');
        const ordinal = number(v.attempt, 'attempt ordinal', MAX_RETRY_HISTORY - 1);
        const previous = c.attempts.at(-1);
        if (ordinal !== c.attempts.length || (previous && (!previous.finished || !previous.willRetry))) fail('noncontiguous, overlapping or unexplained retry.');
        stamp(v.timestamp, 'case start');
        const attempt: Attempt = { case: c, ordinal, statuses: [] };
        put(attempts, id(v.id, 'attempt'), attempt, 'attempt');
        c.attempts.push(attempt);
        break;
      }
      case 'testStepStarted': {
        activeRun();
        const a = get(attempts, id(v.testCaseStartedId, 'attempt reference'), 'attempt');
        const s = a.case.steps[a.statuses.length];
        if (a.finished || a.open || !s || id(v.testStepId, 'step reference') !== s.id) fail('unexpected or duplicate step start.');
        stamp(v.timestamp, 'step start'); a.open = s;
        break;
      }
      case 'testStepFinished': {
        activeRun();
        const a = get(attempts, id(v.testCaseStartedId, 'attempt reference'), 'attempt');
        if (a.finished || !a.open || id(v.testStepId, 'step reference') !== a.open.id) fail('step finish has no matching open step.');
        stamp(v.timestamp, 'step finish');
        const status = result(v.testStepResult);
        if (status === 'PASSED' && a.open.pickleStepId !== undefined && a.open.definitions !== 1) fail('passed step has missing or ambiguous definition.');
        a.statuses.push(status); delete a.open;
        break;
      }
      case 'testCaseFinished': {
        activeRun();
        const a = get(attempts, id(v.testCaseStartedId, 'attempt reference'), 'attempt');
        if (a.finished || a.open || a.statuses.length !== a.case.steps.length || typeof v.willBeRetried !== 'boolean') fail('case finish lacks complete observed step results or retry decision.');
        stamp(v.timestamp, 'case finish');
        a.finished = true; a.willRetry = v.willBeRetried;
        break;
      }
      case 'testRunHookStarted': {
        activeRun();
        if (id(v.testRunStartedId, 'run hook run reference') !== runId) fail('run hook belongs to another run.');
        const hookType = get(hooks, id(v.hookId, 'run hook reference'), 'hook');
        if (hookType !== 'BEFORE_TEST_RUN' && hookType !== 'AFTER_TEST_RUN') fail('non-run hook recorded as run hook.');
        stamp(v.timestamp, 'run hook start');
        put(runHooks, id(v.id, 'run hook execution'), {finished:false}, 'run hook execution');
        break;
      }
      case 'testRunHookFinished': {
        activeRun();
        const hook = get(runHooks, id(v.testRunHookStartedId, 'run hook execution reference'), 'run hook execution');
        if (hook.finished || result(v.result) !== 'PASSED') fail('run hook failed, skipped or finished twice.');
        stamp(v.timestamp, 'run hook finish'); hook.finished = true;
        break;
      }
      default: fail('unsupported envelope kind.');
    }
  }
  if (!protocol || !runStarted || !runFinished || [...runHooks.values()].some(h=>!h.finished)) fail('incomplete test run or run hook stream.');
  const outcomes: TestOutcome[] = [];
  let explainedFailure = false, expanded = 0;
  for (const c of cases.values()) {
    const last = c.attempts.at(-1);
    if (!last || !last.finished || last.willRetry || c.attempts.some(a=>!a.finished)) fail('incomplete case execution or missing retry.');
    if (c.runId !== undefined && c.runId !== runId) fail('case belongs to another run.');
    const history: RetryAttempt[] = c.attempts.map(a=>({retry:a.ordinal,status:rawStatus(a.statuses)}));
    const final = history.at(-1)!.status;
    const status = final === 'passed' && history.length > 1 ? 'flaky' : final;
    explainedFailure ||= last.statuses.some(s => s !== 'PASSED' && s !== 'SKIPPED');
    expanded += c.pickle.title.length + c.pickle.uri.length + history.length * 80;
    if(expanded>MAX_RESULTS_BYTES) fail('expanded case evidence exceeds the safety bound.');
    outcomes.push({ title:c.pickle.title, file:c.pickle.uri, status, evidence:'Cucumber Messages: completed observed steps and hooks',
      nativeCaseDigest:createHash('sha256').update(JSON.stringify([CUCUMBER_MESSAGES_FORMAT,runId??null,c.id,c.pickle.id])).digest('hex'),
      retryHistory:history });
  }
  if ((success && explainedFailure) || (!success && !explainedFailure)) fail('run verdict disagrees with observed final case outcomes.');
  return {outcomes, meta:{format:CUCUMBER_MESSAGES_FORMAT,testcases:outcomes.length,truncated:[]}};
}
