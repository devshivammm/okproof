// Explicit, offline, advisory diagnostics. Matching receipt fields/hashes establishes
// local consistency, not authenticity or an acceptance verdict.
import { createHash } from 'node:crypto';
import { constants, openSync, closeSync, fstatSync, readSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { parseCTRF } from './ctrf.js';

const MAX_RECEIPT = 2 * 1024 * 1024;
const MAX_EXPECTED = 4096;
type Obj = Record<string, unknown>;
type Identity = { repo: string; run: string; attempt: number; head: string; job: string };
type Step = { number: number; status: string; conclusion: string | null; started_at: string | null };
const statuses = ['queued', 'in_progress', 'completed', 'waiting', 'pending', 'requested'];
const conclusions = ['action_required', 'cancelled', 'failure', 'neutral', 'skipped', 'stale', 'success', 'timed_out', 'startup_failure'];

function object(value: unknown): Obj {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Expected a JSON object.');
  return value as Obj;
}
function str(value: unknown, pattern: RegExp, max = 200): string {
  if (typeof value !== 'string' || value.length > max || pattern.exec(value)?.[0].length !== value.length) throw new Error('Invalid string in diagnostic receipt.');
  return value;
}
function integer(value: unknown, min: number): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < min) throw new Error('Invalid integer in diagnostic receipt.');
  return value;
}
function oneOf(value: unknown, choices: string[]): string {
  if (typeof value !== 'string' || !choices.includes(value)) throw new Error('Invalid provider state in diagnostic receipt.');
  return value;
}
function nullableConclusion(value: unknown): string | null {
  return value === null ? null : oneOf(value, conclusions);
}
const id = (value: unknown): string => str(value, /^(?:0|[1-9][0-9]*)$/, 24);
const positiveId = (value: unknown): string => str(value, /^[1-9][0-9]*$/, 24);
const head = (value: unknown): string => str(value, /^[0-9a-f]{40}$/);
const url = (value: unknown): string => str(value, /^https:\/\/[a-zA-Z0-9.\-]+\/[\x21-\x7e]+$/, 1000);
function identity(value: unknown): Identity {
  const o = object(value);
  return { repo: str(o.repo, /^[A-Za-z0-9_-]+\/[A-Za-z0-9_.-]+$/), run: positiveId(o.run), attempt: integer(o.attempt, 1), head: head(o.head), job: positiveId(o.job) };
}
function same(a: Identity, b: Identity): boolean {
  return a.repo === b.repo && a.run === b.run && a.attempt === b.attempt && a.head === b.head && a.job === b.job;
}
function schema(o: Obj): void {
  if (o.schemaVersion !== 1) throw new Error('Expected diagnostic schemaVersion 1.');
}
function json(text: string): unknown {
  const value: unknown = JSON.parse(text);
  // JSON.parse silently accepts duplicate keys. Conflicting identity or digest
  // spellings are unsafe to interpret; reject even escaped duplicate keys.
  const scope: Array<Set<string> | null> = [];
  const tokens = /"(?:[^"\\]|\\.)*"|\{|\}|\[|\]|:/gs;
  for (const token of text.matchAll(tokens)) {
    const t = token[0];
    if (t === '{') scope.push(new Set());
    else if (t === '[') scope.push(null);
    else if (t === '}' || t === ']') scope.pop();
    else if (t.startsWith('"') && /^\s*:/.test(text.slice(token.index! + t.length))) {
      const keys = scope[scope.length - 1];
      const key = JSON.parse(t) as string;
      if (!keys || keys.has(key)) throw new Error('Duplicate or invalid JSON object key.');
      keys.add(key);
    }
  }
  return value;
}
function readBounded(path: string, max: number): unknown {
  const fd = openSync(path, constants.O_RDONLY | constants.O_NONBLOCK);
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile() || stat.size > max) throw new Error('Diagnostic input must be a bounded regular file.');
    const data = Buffer.alloc(max + 1);
    let size = 0;
    while (size < data.length) {
      const count = readSync(fd, data, size, data.length - size, null);
      if (!count) break;
      size += count;
    }
    if (size > max) throw new Error('Diagnostic input exceeds size limit.');
    return json(new TextDecoder('utf-8', { fatal: true }).decode(data.subarray(0, size)));
  } finally { closeSync(fd); }
}
function timestamp(value: unknown): string | null {
  if (value === null) return null;
  const time = str(value, /^\d{4}-\d{2}-\d{2}T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d+)?(?:Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)$/, 50);
  if (!Number.isFinite(Date.parse(time))) throw new Error('Invalid provider timestamp.');
  const year = Number(time.slice(0, 4)), month = Number(time.slice(5, 7)), day = Number(time.slice(8, 10));
  const leap = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
  if (day < 1 || day > ([31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][month - 1] ?? 0)) throw new Error('Invalid provider date.');
  return time;
}
function step(value: unknown): Step {
  const s = object(value);
  return { number: integer(s.number, 1), status: oneOf(s.status, statuses), conclusion: nullableConclusion(s.conclusion), started_at: timestamp(s.started_at) };
}
function job(value: unknown) {
  const j = object(value);
  if (j.steps !== undefined && !Array.isArray(j.steps)) throw new Error('Invalid job steps array.');
  return {
    id: positiveId(j.id), run_id: positiveId(j.run_id), run_attempt: j.run_attempt === undefined ? null : integer(j.run_attempt, 1),
    head_sha: head(j.head_sha), url: url(j.url), run_url: url(j.run_url),
    status: oneOf(j.status, statuses), conclusion: nullableConclusion(j.conclusion),
    runner_id: j.runner_id === undefined || j.runner_id === null ? null : id(j.runner_id),
    steps: j.steps === undefined ? null : j.steps.map(step),
    check_run_url: j.check_run_url === undefined ? null : url(j.check_run_url),
  };
}
function report(value: unknown) {
  const r = object(value);
  const artifact = r.artifact === undefined || r.artifact === null ? null : object(r.artifact);
  const run = artifact && artifact.workflow_run !== undefined && artifact.workflow_run !== null ? object(artifact.workflow_run) : null;
  return { identity: identity(r.identity), step: integer(r.step, 1), artifactId: positiveId(r.artifactId), source: url(r.source),
    artifact: artifact && run ? { id: positiveId(artifact.id), url: url(artifact.url), run: positiveId(run.id), head: head(run.head_sha),
      attempt: run.run_attempt === undefined ? null : integer(run.run_attempt, 1),
      job: run.job_id === undefined ? null : positiveId(run.job_id),
    } : null,
    format: str(r.format, /^[a-z0-9-]+$/), sha256: str(r.sha256, /^[0-9a-f]{64}$/),
    content: str(r.content, /^[\s\S]*$/, MAX_RECEIPT) };
}
function annotation(value: unknown) {
  const a = object(value);
  return { identity: identity(a.identity), source: url(a.source), message: str(a.message, /^[^\u0000-\u001f\u007f]+$/, 1000) };
}
function failedCtrf(content: string): number | null {
  // Require a coherent native CTRF summary and actual parser-produced failed
  // rows. A bare test error or self-declared failure count is insufficient.
  try {
    const root = object(json(content));
    const results = object(root.results);
    const summary = object(results.summary);
    const rows = results.tests;
    if (!Array.isArray(rows)) return null;
    const states = ['passed', 'failed', 'skipped', 'pending', 'other'];
    const counts = Object.fromEntries(states.map(s => [s, 0])) as Record<string, number>;
    for (const value of rows) {
      const t = object(value);
      if (typeof t.name !== 'string' || !t.name.trim()) return null;
      const status = oneOf(t.status, states);
      counts[status] = counts[status]! + 1;
    }
    if (summary.tests !== rows.length || states.some(s => summary[s] !== counts[s])) return null;
    return parseCTRF(root).filter(t => t.status === 'failed').length;
  } catch { return null; }
}
export function diagnose(expectedInput: unknown, receiptInput: unknown) {
  const e = object(expectedInput); schema(e);
  const expected = identity(e.identity);
  const receipt = object(receiptInput); schema(receipt);
  const identityClaim = identity(receipt.identity);
  const providerJob = receipt.job === null || receipt.job === undefined ? null : job(receipt.job);
  const evidence = receipt.report === undefined || receipt.report === null ? null : report(receipt.report);
  const suppliedAnnotation = receipt.annotation === undefined || receipt.annotation === null ? null : annotation(receipt.annotation);
  const base = 'https://api.github.com/repos/' + expected.repo;
  const bound = providerJob && same(expected, identityClaim) &&
    providerJob.id === expected.job && providerJob.run_id === expected.run &&
    providerJob.run_attempt === expected.attempt && providerJob.head_sha === expected.head &&
    providerJob.url === base + '/actions/jobs/' + expected.job &&
    providerJob.run_url === base + '/actions/runs/' + expected.run;
  const observed = bound ? { status: providerJob.status, conclusion: providerJob.conclusion, source: providerJob.url } : null;
  // Present a matching provider annotation as an observation, not an inferred
  // cause. Source linkage is locally checked; we did not authenticate GitHub.
  const sourceLinkedAnnotation = bound && suppliedAnnotation && same(expected, suppliedAnnotation.identity) &&
    providerJob.check_run_url && /^\d+$/.test(providerJob.check_run_url.slice((base + '/check-runs/').length)) &&
    providerJob.check_run_url.startsWith(base + '/check-runs/') &&
    suppliedAnnotation.source === providerJob.check_run_url + '/annotations' ? { message: suppliedAnnotation.message, source: suppliedAnnotation.source } : null;
  const result = (classification: string, reason: string, nativeReportObservation: { source: string; sha256: string; claimedStep: number; failedCases: number; attributionVerified: false } | null = null) => ({
    schemaVersion: 1, advisory: true, authenticityVerified: false, identity: expected, classification, reason, observed, cause: 'unknown',
    suppliedAnnotation: sourceLinkedAnnotation, nativeReportObservation,
  });
  if (!providerJob) return result('unknown', 'missing-job-receipt');
  if (!bound) return result('unknown', 'mismatched-job-receipt');
  const {status, conclusion, steps, runner_id} = providerJob;
  if (status === 'queued' && conclusion === null && (runner_id === null || runner_id === '0') && !steps?.some(s => s.started_at !== null || s.status === 'completed' || s.status === 'in_progress' || s.conclusion !== null)) return result('queued', 'provider-queued');
  if (status === 'completed' && conclusion === 'cancelled' && runner_id === '0' && steps?.length === 0 && !evidence) return result('canceled-before-execution', 'unassigned-no-steps');
  if (status === 'completed' && conclusion === 'failure') {
    if (evidence && same(expected, evidence.identity) && evidence.format === 'ctrf' &&
        evidence.source === base + '/actions/artifacts/' + evidence.artifactId &&
        evidence.artifact?.id === evidence.artifactId && evidence.artifact.url === evidence.source &&
        evidence.artifact.run === expected.run && evidence.artifact.head === expected.head &&
        (evidence.artifact.attempt === null || evidence.artifact.attempt === expected.attempt) &&
        (evidence.artifact.job === null || evidence.artifact.job === expected.job) &&
        createHash('sha256').update(evidence.content, 'utf8').digest('hex') === evidence.sha256 &&
        runner_id !== null && runner_id !== '0' &&
        steps?.filter(s => s.number === evidence.step).length === 1 &&
        steps.some(s => s.number === evidence.step && s.started_at !== null && s.status === 'completed' && s.conclusion === 'failure')) {
      const failedCases = failedCtrf(evidence.content);
      // Artifact metadata carries a run/head, not necessarily the producing job,
      // attempt or step. A caller manifest is not independent source binding.
      // Even a coherent failed report therefore cannot attribute a test failure
      // to this job. Return the weaker observation without a verified label.
      if (failedCases !== null && failedCases > 0) return result('unknown', 'supplied-ctrf-failure-not-job-attributed', {
        source: evidence.source, claimedStep: evidence.step, sha256: evidence.sha256, failedCases, attributionVerified: false,
      });
    }
    return result('unknown', 'failed-job-no-bound-test-failure');
  }
  if (status === 'completed' && conclusion === 'success') return result('completed-success', 'provider-success');
  return result('unknown', 'no-conclusive-job-evidence');
}
export function runCiDiagnose(args: string[]): number {
  try {
    const { values, tokens } = parseArgs({ args, allowPositionals: false, tokens: true, options: { expected: { type: 'string' }, receipt: { type: 'string' }, json: { type: 'boolean' } } });
    const seen = new Set<string>();
    for (const token of tokens) if (token.kind === 'option') {
      if (seen.has(token.name)) throw new Error('Duplicate diagnostic option.');
      seen.add(token.name);
    }
    if (!values.expected?.trim() || !values.receipt?.trim()) throw new Error('--expected and --receipt are required.');
    const result = diagnose(readBounded(values.expected, MAX_EXPECTED), readBounded(values.receipt, MAX_RECEIPT));
    if (values.json) console.log(JSON.stringify(result));
    else console.log(`CI diagnostic (advisory, not proof): ${result.classification} — ${result.reason}. Cause: unknown. No authenticity verification.\n${JSON.stringify(result)}`);
    return 0;
  } catch {
    // Receipt contents, paths, and parser fragments can contain private data.
    console.error('Invalid or unreadable CI diagnostic input. Expected bounded schemaVersion 1 JSON files.');
    return 2;
  }
}
