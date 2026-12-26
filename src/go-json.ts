// Explicit reader for one native go test -json stdout stream.
// TestEvent.Package is not BuildEvent.ImportPath; only FailedBuild connects them.
import { MAX_RESULTS_BYTES } from './junit.js';
import type { TestOutcome } from './ledger.js';
import type { ResultsMeta } from './results-meta.js';

export const GO_JSON_FORMAT = 'go-json' as const;

type State = 'running' | 'paused' | 'passed' | 'failed' | 'skipped';
interface PackageState {
  closed: boolean;
  open: number;
  failures: number;
  tests: Map<string, State>;
}

const fail = (reason: string): never => { throw new Error('Go JSON: ' + reason); };
const identity = (value: unknown): value is string => typeof value === 'string' &&
  value.length > 0 && value.trim().length > 0 && !/[\u0000\r\n]/.test(value);
const compare = (a: string, b: string): number => a < b ? -1 : a > b ? 1 : 0;

/** Fail closed before returning any evidence when a captured lifecycle is incomplete. */
export function parseGoJson(text: string): { outcomes: TestOutcome[]; meta: ResultsMeta } {
  if (Buffer.byteLength(text, 'utf8') > MAX_RESULTS_BYTES) fail('report exceeds the buffered results limit.');
  const packages = new Map<string, PackageState>();
  let line = 0;
  let start = text.charCodeAt(0) === 0xfeff ? 1 : 0;
  const invalid = (reason: string): never => fail(`line ${line}: ${reason}`);
  while (start < text.length) {
    const next = text.indexOf('\n', start);
    const end = next < 0 ? text.length : next;
    const source = text.slice(start, end).trim();
    start = end + 1;
    line++;
    if (source.length === 0) continue;
    let value: unknown;
    try { value = JSON.parse(source); } catch { invalid('malformed JSON event.'); }
    if (value === null || typeof value !== 'object' || Array.isArray(value)) invalid('expected a JSON event object.');
    const event = value as Record<string, unknown>;
    const action = event.Action;
    // Build events use a distinct identity space. Never turn them into test rows.
    if (action === 'build-fail' || action === 'build-output') {
      if (!identity(event.ImportPath) || event.Test !== undefined || event.Package !== undefined) invalid('invalid build event identity.');
      if (action === 'build-fail') invalid('explicit build failure.');
      continue;
    }
    if (!identity(event.Package) || (event.Test !== undefined && event.Test !== '' && !identity(event.Test))) invalid('invalid package or test identity.');
    const pkg = event.Package as string;
    const name = event.Test === '' || event.Test === undefined ? undefined : event.Test as string;
    if (event.FailedBuild !== undefined && event.FailedBuild !== '') {
      if (!identity(event.FailedBuild) || action !== 'fail' || name !== undefined) invalid('invalid FailedBuild event.');
      invalid('package reports a build failure.');
    }
    if (action === 'start') {
      if (name !== undefined || packages.has(pkg)) invalid('duplicate or invalid package start.');
      packages.set(pkg, { closed: false, open: 0, failures: 0, tests: new Map() });
      continue;
    }
    const p = packages.get(pkg);
    if (!p || p.closed) return invalid('event outside an open package lifecycle.');
    if (action === 'output') continue; // Output is not an assertion or a terminal event.
    if (action === 'attr') {
      const state = name === undefined ? undefined : p.tests.get(name);
      if ((state !== 'running' && state !== 'paused') ||
          (event.Key !== undefined && typeof event.Key !== 'string') ||
          (event.Value !== undefined && typeof event.Value !== 'string')) invalid('invalid test attribute event.');
      continue; // Attributes are informational, never claims or assertions.
    }

    if (name === undefined) {
      if (action !== 'pass' && action !== 'fail' && action !== 'skip') invalid('unsupported package action.');
      if (p.open !== 0) invalid('package ended with an open test lifecycle.');
      if (action === 'fail' && p.failures === 0) invalid('package failure without an attributable named test failure.');
      if (action !== 'fail' && p.failures !== 0) invalid('contradictory package status.');
      if (action === 'skip' && p.tests.size !== 0) invalid('package skip contradicts observed tests.');
      p.closed = true;
      continue;
    }
    const prior = p.tests.get(name);
    if (action === 'run') {
      if (prior !== undefined) invalid('repeated test identity (including -count/-cpu repeats) is unsupported.');
      p.tests.set(name, 'running');
      p.open++;
    } else if (action === 'pause') {
      if (prior !== 'running') invalid('pause outside a running test lifecycle.');
      p.tests.set(name, 'paused');
    } else if (action === 'cont') {
      if (prior !== 'paused') invalid('continue outside a paused test lifecycle.');
      p.tests.set(name, 'running');
    } else if (action === 'pass' || action === 'fail' || action === 'skip') {
      if (prior !== 'running') invalid('terminal event outside a running test lifecycle (or duplicate terminal).');
      p.tests.set(name, action === 'pass' ? 'passed' : action === 'fail' ? 'failed' : 'skipped');
      p.open--;
      if (action === 'fail') p.failures++;
    } else invalid('unsupported test action.');
  }
  if (packages.size === 0) fail('no package lifecycle in the report.');
  const outcomes: TestOutcome[] = [];
  for (const [classname, p] of packages) {
    if (!p.closed || p.open !== 0) fail('report ended with an open package or test lifecycle.');
    for (const [title, status] of p.tests) outcomes.push({ classname, title, status });
  }
  outcomes.sort((a,b) => compare(a.classname!, b.classname!) || compare(a.title,b.title));
  return { outcomes, meta: { format: GO_JSON_FORMAT, testcases: outcomes.length, truncated: [] } };
}
