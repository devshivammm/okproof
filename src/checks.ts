// GitHub Check Run output: one check run named `okproof` with a summary table and
// annotations on the test (or proof file) line of every criterion that is not met.
//
// It is published from the end of `okproof gate`, from the same problem list that
// decides the exit code, so the check can never disagree with the gate step. A
// token that cannot write checks (a fork's read-only token, a job without
// `checks: write`) is not an error: the ledger is already in the job summary, and
// the result says so in one line.
import { errorMessage } from './errors.js';
import { readFile } from 'node:fs/promises';
import { join, relative, resolve } from 'node:path';
import { REPO_PATTERN, renderReport, truncateAtRow, type RunEnv } from './comment.js';
import { apiBase, type GitHubEnv } from './github.js';
import { resilientFetch } from './http.js';
import { assertNever, entryVerdictLabel, testngOtrMappingAmbiguity, type Ledger, type LedgerEntry } from './ledger.js';

export const CHECK_NAME = 'okproof';
/** GitHub accepts at most 50 annotations per request. */
export const ANNOTATIONS_PER_REQUEST = 50;
/** Pages of existing annotations read when a re-run updates its check run (500 annotations). */
const MAX_ANNOTATION_PAGES = 10;
/** More annotations than this are summarised, not sent. */
export const MAX_ANNOTATIONS = 200;
const MAX_SUMMARY_CHARS = 60_000;

export interface CheckLocation {
  file: string;
  line: number;
}

/** Strict relevance is a gate policy, not a new evidence verdict. */
export interface RelevancePolicyFinding extends CheckLocation {
  id: string;
  rule: 'strict-relevance-unrelated' | 'strict-relevance-overclaim';
  message: string;
}

export interface CheckGroup {
  dir: string;
  ledgers: Ledger[];
  /** Where a tagged test was found, by criterion id (from lint). */
  locations?: Map<string, CheckLocation>;
  /** Tags that name a criterion no proof file lists (from lint). */
  dangling?: { id: string; file: string; line: number }[];
  /** Line of each criterion in its proof file, by criterion id: where an annotation lands when no test is known. */
  proofLines?: Map<string, CheckLocation>;
  /** Blocking relevance/overclaim diagnostics located at the tagged test. */
  relevanceProblems?: RelevancePolicyFinding[];
}

export interface Annotation {
  path: string;
  start_line: number;
  end_line: number;
  annotation_level: 'failure' | 'warning' | 'notice';
  title: string;
  message: string;
}

export interface CheckOutput {
  conclusion: 'success' | 'failure';
  title: string;
  summary: string;
  annotations: Annotation[];
  /** Annotations beyond MAX_ANNOTATIONS that were left out. */
  omitted: number;
}

/** A repository-relative path with forward slashes, or undefined for anything that could point outside the repository. */
export function repoPath(p: string): string | undefined {
  const norm = p.split('\\').join('/').replace(/^\.\//, '');
  if (norm === '' || norm.startsWith('/') || norm.includes(':') || norm.split('/').some((s) => s === '..' || s === '')) return undefined;
  return norm;
}

/** Where each criterion of `proofFile` sits in it (1-based line). Reads checkbox lines in order, the same way the proof parser numbers them. */
export async function proofLocations(dir: string, ledger: Ledger, cwd: string = process.cwd()): Promise<Map<string, CheckLocation>> {
  const out = new Map<string, CheckLocation>();
  let text: string;
  try {
    text = await readFile(join(dir, `${ledger.issue}.md`), 'utf8');
  } catch {
    return out;
  }
  const file = repoPath(relative(cwd, resolve(dir, `${ledger.issue}.md`)));
  if (!file) return out;
  const items: number[] = [];
  text.split('\n').forEach((line, i) => {
    const t = line.trimStart();
    if ((t.startsWith('- [') || t.startsWith('* [')) && t.length > 5 && t[4] === ']' && ' xX'.includes(t[3]!)) items.push(i + 1);
  });
  ledger.entries.forEach((e, i) => {
    const line = items[i];
    if (line !== undefined) out.set(e.id, { file, line });
  });
  return out;
}

const clip = (s: string, n: number): string => (s.length <= n ? s : `${s.slice(0, n - 3)}...`);
const oneLine = (s: string): string => [...s].map((c) => (c < ' ' ? ' ' : c)).join('');

function entryMessage(e: LedgerEntry): string {
  const bad = e.tests.filter((t) => t.status !== 'passed').map((t) => `${oneLine(t.title)} (${t.status})`);
  const ambiguity = testngOtrMappingAmbiguity(e);
  const detail = ambiguity ? `\n${ambiguity}` : '';
  switch (e.verdict) {
    case 'failed':
      return `${oneLine(e.text)}\nFailing: ${bad.join('; ') || 'a verifier refutation'}${detail}`;
    case 'flaky':
      return `${oneLine(e.text)}\nPassed only on a retry: ${bad.join('; ')}. A flaky pass is not proof.${detail}`;
    case 'unproven':
      if (ambiguity) return `${oneLine(e.text)}\n${ambiguity}`;
      return `${oneLine(e.text)}\nThe tagged tests passed but asserted nothing: ${(e.weak ?? e.tests.map((t) => t.title)).map(oneLine).join('; ')}`;
    case 'wrong-build':
    case 'partial':
      return `${oneLine(e.text)}\n${oneLine(e.reason ?? e.verdict)}`;
    case 'insufficient':
      return `${oneLine(e.text)}\nEvidence E${e.level ?? 0} of the E${e.required ?? 0} the criterion requires. ${e.gaps?.[0] ?? ''}`.trim();
    case 'met':
    case 'untested':
      return `${oneLine(e.text)}\nNo test claims this criterion. Tag a test with [okproof:${e.id}].`;
    default:
      return assertNever(e.verdict);
  }
}

/** The check run's conclusion, title, summary and annotations. Pure. */
export function buildCheckOutput(groups: CheckGroup[], gate: { ok: boolean; problems: string[] }, opts: { runUrl?: string; advisories?: readonly string[] } = {}): CheckOutput {
  const annotations: Annotation[] = [];
  let omitted = 0;
  const add = (a: Annotation | undefined): void => {
    if (!a) return;
    if (annotations.length >= MAX_ANNOTATIONS) omitted++;
    else annotations.push(a);
  };
  for (const g of groups) {
    for (const l of g.ledgers) {
      for (const e of l.entries) {
        if (e.verdict === 'met') continue;
        const at = g.locations?.get(e.id) ?? g.proofLines?.get(e.id);
        const path = at ? repoPath(at.file) : undefined;
        if (!at || !path) continue;
        add({
          path,
          start_line: Math.max(1, at.line),
          end_line: Math.max(1, at.line),
          annotation_level: 'failure',
          title: clip(`#${l.issue} ${e.id}: ${entryVerdictLabel(e)}`, 255),
          message: clip(entryMessage(e), 60_000),
        });
      }
    }
    for (const f of g.relevanceProblems ?? []) {
      const path = repoPath(f.file);
      if (!path) continue;
      add({ path, start_line: Math.max(1, f.line), end_line: Math.max(1, f.line), annotation_level: 'failure', title: clip(`${f.id}: strict relevance`, 255), message: clip(oneLine(f.message), 60_000) });
    }
    for (const d of g.dangling ?? []) {
      const path = repoPath(d.file);
      if (!path) continue;
      add({ path, start_line: Math.max(1, d.line), end_line: Math.max(1, d.line), annotation_level: 'warning', title: clip(`Dangling tag [okproof:${d.id}]`, 255), message: `No proof file lists criterion ${d.id}. Fix the tag, or add the criterion.` });
    }
  }
  const all = groups.flatMap((g) => g.ledgers.flatMap((l) => l.entries));
  const met = all.filter((e) => e.verdict === 'met').length;
  const title = gate.ok ? `Every criterion proven (${met} of ${all.length})` : `Not proven: ${met} of ${all.length} criteria met`;
  const body = renderReport(groups.map((g) => ({ dir: g.dir, ledgers: g.ledgers })), gate, { runUrl: opts.runUrl, advisories: opts.advisories }).split('\n').slice(1).join('\n');
  const summary = truncateAtRow(body, MAX_SUMMARY_CHARS, 'the job summary') + (omitted > 0 ? `\n_${omitted} more annotation${omitted === 1 ? '' : 's'} not shown._\n` : '');
  return { conclusion: gate.ok ? 'success' : 'failure', title, summary, annotations, omitted };
}

type CheckEnv = GitHubEnv & RunEnv & { GITHUB_SHA?: string };

export interface CheckResult {
  status: 'created' | 'updated' | 'skipped';
  reason?: string;
  annotations?: number;
}

const skipped = (reason: string): CheckResult => ({ status: 'skipped', reason });

/** Statuses that mean "this token may not write checks": reported as a fallback, never as a failure. */
const NO_ACCESS = new Set([401, 403, 404]);

/**
 * Creates (or, when a previous okproof check run of this job has no annotations
 * to duplicate, updates) the `okproof` check run on the pull request head commit.
 * Never throws: every failure is a `skipped` result with a one-line reason.
 */
export async function publishCheck(
  output: CheckOutput,
  env: CheckEnv = process.env as CheckEnv,
  rawFetch: typeof fetch = fetch,
  detailsUrl?: string,
): Promise<CheckResult> {
  const fetchImpl = resilientFetch(rawFetch, env as NodeJS.ProcessEnv);
  if (env.GITHUB_ACTIONS !== 'true') return skipped('not running in GitHub Actions');
  const token = env.GITHUB_TOKEN || env.GH_TOKEN;
  if (!token) return skipped('no GITHUB_TOKEN');
  const repo = env.GITHUB_REPOSITORY ?? '';
  if (!REPO_PATTERN.test(repo)) return skipped('invalid or missing GITHUB_REPOSITORY');
  const api = apiBase(env.GITHUB_API_URL);
  if (!api) return skipped('GITHUB_API_URL must be an https URL');

  // The head commit of the pull request, not GITHUB_SHA (the merge commit on pull_request events).
  let sha = env.GITHUB_SHA ?? '';
  if (env.GITHUB_EVENT_PATH) {
    try {
      const event = JSON.parse(await readFile(env.GITHUB_EVENT_PATH, 'utf8')) as { pull_request?: { head?: { sha?: unknown; repo?: { full_name?: unknown } }; base?: { repo?: { full_name?: unknown } } } };
      const pr = event.pull_request;
      if (pr) {
        const headRepo = pr.head?.repo?.full_name;
        if (typeof headRepo === 'string' && headRepo.toLowerCase() !== repo.toLowerCase()) return skipped('pull request from a fork: its token is read-only');
        if (typeof pr.head?.sha === 'string') sha = pr.head.sha;
      }
    } catch {
      /* fall back to GITHUB_SHA */
    }
  }
  if (!/^[0-9a-f]{40}$/i.test(sha)) return skipped('no valid commit sha for the check run');

  const headers = {
    authorization: `Bearer ${token}`,
    accept: 'application/vnd.github+json',
    'content-type': 'application/json',
    'x-github-api-version': '2022-11-28',
  };
  const denied = (status: number): CheckResult => skipped(NO_ACCESS.has(status) ? `the token cannot write checks (${status}); add "checks: write" to the job permissions` : `the Checks API answered ${status}`);
  const out = (annotations: Annotation[]) => ({ title: output.title, summary: output.summary, annotations });
  try {
    // A re-run on the same commit updates this app's earlier check run instead of adding a second one.
    let reuse: number | undefined;
    const list = await fetchImpl(`${api}/repos/${repo}/commits/${sha}/check-runs?check_name=${CHECK_NAME}&per_page=100`, { headers });
    if (!list.ok) return denied(list.status);
    const listed = ((await list.json()) as { check_runs?: Array<{ id?: unknown; name?: unknown; app?: { slug?: unknown }; output?: { annotations_count?: unknown } }> }).check_runs ?? [];
    const mine = listed.find((c) => c.name === CHECK_NAME && c.app?.slug === 'github-actions' && Number.isSafeInteger(c.id) && (c.id as number) > 0);
    if (mine) reuse = mine.id as number;
    // Annotations can only be appended, so send the ones the run does not already show.
    let fresh = output.annotations;
    if (reuse !== undefined && typeof mine?.output?.annotations_count === 'number' && mine.output.annotations_count > 0) {
      const seen = new Set<string>();
      for (let page = 1; page <= MAX_ANNOTATION_PAGES; page++) {
        const got = await fetchImpl(`${api}/repos/${repo}/check-runs/${reuse}/annotations?per_page=50&page=${page}`, { headers });
        if (!got.ok) return denied(got.status);
        const items = (await got.json()) as Array<{ path?: unknown; start_line?: unknown; end_line?: unknown; message?: unknown }>;
        for (const a of Array.isArray(items) ? items : []) seen.add(`${String(a.path)}:${String(a.start_line)}:${String(a.end_line)}:${String(a.message)}`);
        if (!Array.isArray(items) || items.length < 50) break;
      }
      fresh = output.annotations.filter((a) => !seen.has(`${a.path}:${a.start_line}:${a.end_line}:${a.message}`));
    }
    const first = fresh.slice(0, ANNOTATIONS_PER_REQUEST);
    const rest = fresh.slice(ANNOTATIONS_PER_REQUEST);

    const base = { name: CHECK_NAME, status: 'completed', conclusion: output.conclusion, completed_at: new Date().toISOString(), ...(detailsUrl ? { details_url: detailsUrl } : {}), output: out(first) };
    const res =
      reuse !== undefined
        ? await fetchImpl(`${api}/repos/${repo}/check-runs/${reuse}`, { method: 'PATCH', headers, body: JSON.stringify(base) })
        : await fetchImpl(`${api}/repos/${repo}/check-runs`, { method: 'POST', headers, body: JSON.stringify({ ...base, head_sha: sha }) });
    if (!res.ok) return denied(res.status);
    const id = reuse ?? ((await res.json()) as { id?: unknown }).id;
    if (rest.length > 0 && Number.isSafeInteger(id) && (id as number) > 0) {
      for (let i = 0; i < rest.length; i += ANNOTATIONS_PER_REQUEST) {
        const more = await fetchImpl(`${api}/repos/${repo}/check-runs/${id as number}`, { method: 'PATCH', headers, body: JSON.stringify({ output: out(rest.slice(i, i + ANNOTATIONS_PER_REQUEST)) }) });
        if (!more.ok) return { status: reuse !== undefined ? 'updated' : 'created', reason: `only the first ${ANNOTATIONS_PER_REQUEST + i} annotations were sent (${more.status})`, annotations: ANNOTATIONS_PER_REQUEST + i };
      }
    }
    return { status: reuse !== undefined ? 'updated' : 'created', annotations: fresh.length };
  } catch (e) {
    return skipped(`GitHub request failed (${errorMessage(e)})`);
  }
}
