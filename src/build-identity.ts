// Did the tests run against the build under review?
//
// A green results file proves nothing about a pull request if it came from a
// different commit (a stale artifact, a cached job, the base branch). When the
// caller says which build it expects (--expect-commit / OKPROOF_EXPECT_COMMIT,
// optionally --expect-url / OKPROOF_EXPECT_URL), every criterion becomes
// `wrong-build` unless the results carry the same identity. Only active when an
// expectation is given.
//
// Where the recorded identity comes from, strongest first:
//   results   the results file says so: JUnit <property name="okproof.commit" value="...">,
//             CTRF extra.commit (or environment.commit)
//   env       the process environment at ingest time (GITHUB_SHA). This records where
//             okproof ran, not what the tests ran against, and is labelled as such.
//
// This module also folds a run assessment (build identity, completeness) into
// ledger entries: wrong-build for every criterion, partial for criteria with no evidence.
import { alternateCiClaim } from './ci.js';
import { assessCompleteness, confirmedIncompleteReasons, inspectResults, resolveBaseline, type Completeness, type ResultsMeta } from './results-meta.js';
import { readVerifyFile } from './verify/ledger.js';

export interface BuildExpectation {
  /** Any one of these commits is acceptable (the Action lists the merge commit and the PR head). Lowercase hex, at least 7 digits. */
  commits: string[];
  /** Origin the tested app must have (scheme://host[:port]). */
  url?: string;
}

export interface BuildIdentity {
  commit?: string;
  url?: string;
  source: 'results' | 'env' | 'none';
}

export interface BuildCheck {
  ok: boolean;
  recorded: BuildIdentity;
  expected: BuildExpectation;
  /** Why it failed, in plain words. Absent when ok. */
  reason?: string;
}

export interface RunAssessment {
  build?: BuildCheck;
  partial?: Completeness;
}

const isHex = (s: string): boolean => s.length >= 7 && s.length <= 64 && [...s].every((c) => (c >= '0' && c <= '9') || (c >= 'a' && c <= 'f'));

/** Parses "abc1234,def5678" (blank items ignored). Throws on anything that is not a commit id. */
export function parseCommits(list: string): string[] {
  const out: string[] = [];
  for (const part of list.split(',')) {
    const p = part.trim().toLowerCase();
    if (p === '') continue;
    if (!isHex(p)) throw new Error(`An expected commit must be 7 to 64 hex digits, got "${part.trim()}".`);
    if (!out.includes(p)) out.push(p);
  }
  return out;
}

/** scheme://host[:port] of a URL, lowercased, or undefined when it is not an http(s) URL. */
export function originOf(url: string): string | undefined {
  try {
    const u = new URL(url);
    return u.protocol === 'http:' || u.protocol === 'https:' ? u.origin.toLowerCase() : undefined;
  } catch {
    return undefined;
  }
}

/** The expectation set by flags or the Action (OKPROOF_EXPECT_COMMIT, OKPROOF_EXPECT_URL), or undefined when none. */
export function resolveExpectation(env: Record<string, string | undefined> = process.env): BuildExpectation | undefined {
  const rawCommit = (env.OKPROOF_EXPECT_COMMIT ?? '').trim();
  const commits = rawCommit.toLowerCase() === 'off' ? [] : parseCommits(rawCommit);
  const rawUrl = (env.OKPROOF_EXPECT_URL ?? '').trim();
  let url: string | undefined;
  if (rawUrl !== '') {
    url = originOf(rawUrl);
    if (!url) throw new Error(`--expect-url must be an http(s) URL, got "${rawUrl}".`);
  }
  if (commits.length === 0 && !url) return undefined;
  return { commits, ...(url ? { url } : {}) };
}

/** A recorded commit matches when it equals an expected one, or one is a prefix of the other (at least 7 digits each). */
export function commitMatches(expected: string[], recorded: string): boolean {
  const r = recorded.trim().toLowerCase();
  if (!isHex(r)) return false;
  return expected.some((e) => e === r || e.startsWith(r) || r.startsWith(e));
}

/** The identity a run carries: the results file's own, else the environment's GITHUB_SHA. */
export function recordedIdentity(meta: ResultsMeta | undefined, env: Record<string, string | undefined> = process.env): BuildIdentity {
  // A caller that verified the tested commit another way passes it as OKPROOF_RECORDED_COMMIT: the split-trust gate checks the
  // pull request head against GitHub's own record of the run it took the results from. It ranks below the results file's own
  // commit and above GITHUB_SHA, which on a workflow_run job is the default branch's commit, not the tested one.
  const given = (env.OKPROOF_RECORDED_COMMIT ?? '').trim().toLowerCase();
  const envSha = isHex(given) ? given : (alternateCiClaim(env) ? '' : (env.GITHUB_SHA ?? '').trim());
  const commit = meta?.commit ?? (envSha !== '' ? envSha : undefined);
  const source = meta?.commit ? 'results' : envSha !== '' ? 'env' : 'none';
  return { ...(commit ? { commit } : {}), ...(meta?.url ? { url: meta.url } : {}), source };
}

/** Compares what was recorded with what was expected. Undefined when nothing was expected. */
export function checkBuild(expected: BuildExpectation | undefined, recorded: BuildIdentity): BuildCheck | undefined {
  if (!expected) return undefined;
  const base = { recorded, expected };
  if (expected.commits.length > 0) {
    if (!recorded.commit) {
      return { ...base, ok: false, reason: `the results do not say which commit they were produced from, and ${expected.commits[0]!.slice(0, 12)} was expected. Add <property name="okproof.commit" value="<sha>"/> (JUnit) or extra.commit (CTRF) to the report, or set GITHUB_SHA where okproof runs.` };
    }
    if (!commitMatches(expected.commits, recorded.commit)) {
      return { ...base, ok: false, reason: `these results come from commit ${recorded.commit.slice(0, 12)} (${recorded.source}), not ${expected.commits.map((c) => c.slice(0, 12)).join(' or ')}: the tests ran against a different build.` };
    }
  }
  if (expected.url && recorded.url) {
    const o = originOf(recorded.url);
    if (o !== expected.url) return { ...base, ok: false, reason: `these results were recorded against ${o ?? recorded.url}, not ${expected.url}: the tests ran against a different deployment.` };
  }
  return { ...base, ok: true };
}

/** Builds the run assessment for a results file: build identity (when an expectation exists) and completeness. */
export async function assessRun(text: string, file: string, format?: string, env: Record<string, string | undefined> = process.env): Promise<RunAssessment> {
  let meta: ResultsMeta | undefined;
  try {
    meta = inspectResults(text, file, format);
  } catch {
    meta = undefined; // parseResults reports an unreadable file
  }
  return assessMeta(meta, env);
}

export async function assessMeta(meta: ResultsMeta | undefined, env: Record<string, string | undefined> = process.env, onConfirmedIncomplete?: (reasons: string[]) => void): Promise<RunAssessment> {
  const out: RunAssessment = {};
  const build = checkBuild(resolveExpectation(env), recordedIdentity(meta, env));
  if (build) out.build = build;
  const format=meta?.format;
  const otr=format==='testng-otr'||format==='junit-otr';
  const native = otr ? format : (format==='nunit'||format==='cucumber-messages') ? format : undefined;
  const baseline = await resolveBaseline(env.OKPROOF_BASELINE, format === 'go-json' || format === 'robot-json' ? format : native);
  const partial = assessCompleteness(meta, baseline);
  onConfirmedIncomplete?.(confirmedIncompleteReasons(meta, baseline));
  if(otr && partial.partial) throw new Error((format==='junit-otr'?'JUnit Platform OTR':'TestNG OTR')+': incomplete experimental report. '+partial.reasons.join(' '));
  if(native && !otr && partial.partial) throw new Error(native + ': incomplete native report. ' + partial.reasons.join(' '));
  if (partial.partial) out.partial = partial;
  return out;
}

/**
 * Assessment for several results files (one run in shards): a failed build check in any file fails the run,
 * and completeness is judged on the merged counts.
 */
export async function assessMetas(metas: ResultsMeta[], env: Record<string, string | undefined> = process.env, onConfirmedIncomplete?: (reasons: string[]) => void): Promise<RunAssessment> {
  if (metas.length <= 1) return assessMeta(metas[0], env, onConfirmedIncomplete);
  const out: RunAssessment = {};
  const expected = resolveExpectation(env);
  if (expected) {
    const builds = metas.map((meta) => checkBuild(expected, recordedIdentity(meta, env)));
    const build = builds.find((check) => check && !check.ok) ?? builds[0];
    if (build) out.build = build;
  }
  const declared = metas.every((m) => m.declared !== undefined) ? metas.reduce((n, m) => n + (m.declared ?? 0), 0) : undefined;
  // Preserve the aggregate count policy, but compare each declaration with the
  // observed rows it actually owns, not unrelated direct testcases.
  const declaredScopeTestcases = declared !== undefined && metas.some((m) => m.declaredScopeTestcases !== undefined)
    ? metas.reduce((n, m) => n + (m.declaredScopeTestcases ?? m.testcases), 0) : undefined;
  const merged: ResultsMeta = {
    format: metas[0]!.format,
    testcases: metas.reduce((n, m) => n + m.testcases, 0),
    ...(declared !== undefined ? { declared } : {}),
    ...(declaredScopeTestcases !== undefined ? { declaredScopeTestcases } : {}),
    truncated: metas.flatMap((m) => m.truncated),
    confirmedTruncated: metas.flatMap((m) => m.confirmedTruncated ?? []),
    ...(metas.find((m) => m.openCase !== undefined)?.openCase !== undefined ? { openCase: metas.find((m) => m.openCase !== undefined)!.openCase } : {}),
  };
  const baseline = await resolveBaseline(env.OKPROOF_BASELINE);
  const partial = assessCompleteness(merged, baseline);
  onConfirmedIncomplete?.(confirmedIncompleteReasons(merged, baseline));
  // Do not let opposing count errors cancel each other when suite ownership
  // applies. Keep the existing aggregate and unknown-shard policies otherwise.
  if (declaredScopeTestcases !== undefined && declared === declaredScopeTestcases) {
    const mismatched = metas.filter(m => m.declared !== (m.declaredScopeTestcases ?? m.testcases)).length;
    if (mismatched > 0) {
      partial.partial = true;
      partial.reasons.push(`${mismatched} reports disagree with their own declared test counts despite matching merged totals`);
    }
  }
  if (partial.partial) out.partial = partial;
  return out;
}

/** Without a results file (the reporter path) there is only the environment to go on. */
export function assessEnvOnly(env: Record<string, string | undefined> = process.env): RunAssessment {
  const build = checkBuild(resolveExpectation(env), recordedIdentity(undefined, env));
  return build ? { build } : {};
}

interface EntryLike {
  verdict: string;
  reason?: string;
}

/**
 * The line to print when the run looks incomplete. An incomplete run only turns untested criteria into partial, so
 * without this line a cut-off report that lost a failing result would read as met with nothing said.
 */
export function incompleteRunWarning(run: RunAssessment | undefined): string | undefined {
  if (!run?.partial?.partial) return undefined;
  return `warning: the test results look incomplete: ${run.partial.reasons.join('; ')}. A failing result may be missing; re-run the tests before trusting a met criterion.`;
}

/**
 * Applies a run assessment to ledger entries in place: a failed build check turns every
 * criterion into wrong-build; an incomplete run turns criteria with no evidence into partial.
 */
export function applyRunAssessment<E extends EntryLike>(entries: E[], run: RunAssessment | undefined): E[] {
  if (!run) return entries;
  if (run.build && !run.build.ok) {
    for (const e of entries) {
      e.verdict = 'wrong-build';
      e.reason = run.build.reason;
    }
    return entries;
  }
  if (run.partial?.partial) {
    for (const e of entries) {
      if (e.verdict === 'untested') {
        e.verdict = 'partial';
        e.reason = `no test claimed this in a run that looks incomplete: ${run.partial.reasons.join('; ')}`;
      }
    }
  }
  return entries;
}

/** What the gate adds when it checks a committed ledger (or one rebuilt without --expect) against an expectation. */
export function ledgerBuildProblem(issue: string, ledger: { build?: BuildCheck | { recorded?: BuildIdentity } }, expected: BuildExpectation | undefined): string | undefined {
  if (!expected) return undefined;
  const recorded: BuildIdentity = (ledger.build as { recorded?: BuildIdentity } | undefined)?.recorded ?? { source: 'none' };
  const check = checkBuild(expected, recorded);
  return check && !check.ok ? `#${issue}: tested a different build: ${check.reason}` : undefined;
}

/** The verifier must have driven the deployment under review: its baseUrl origin has to match --expect-url. */
export async function verifyUrlProblem(dir: string, issue: string, expected: BuildExpectation | undefined): Promise<string | undefined> {
  if (!expected?.url) return undefined;
  let file;
  try {
    file = await readVerifyFile(dir, issue);
  } catch {
    return undefined; // the gate reports the bad file itself
  }
  if (!file?.baseUrl) return undefined;
  const o = originOf(file.baseUrl);
  // A localhost verifier run is normal in CI (it tests the build it just started); only a different public origin is suspicious.
  return o !== undefined && o !== expected.url && !isLoopback(o) ? `#${issue}: verify-${issue}.json was recorded against ${o}, not ${expected.url}: the verifier looked at a different deployment.` : undefined;
}

const isLoopback = (origin: string): boolean => {
  try {
    const h = new URL(origin).hostname;
    return h === 'localhost' || h === '127.0.0.1' || h === '[::1]';
  } catch {
    return false;
  }
};
