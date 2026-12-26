// `okproof ingest`: results files (one, several, or globs) in, one ledger per proof
// file out, for one or more proof folders, and one combined report.
import { errorMessage } from './errors.js';
import { takeValues } from './args.js';
import { proofDirs } from './args.js';
import { runUrl, renderReport, type ReportGroup, type RunEnv } from './comment.js';
import { danglingTags, danglingWarnings, knownCriterionIds } from './dangling.js';
import type { EvidenceLevel } from './evidence.js';
import { assessMetas, incompleteRunWarning } from './build-identity.js';
import { finalize } from './finalize.js';
import { evaluateGate, requiredIssueProblems } from './gate.js';
import { presentIssues, strictRelevanceFindings } from './gate-run.js';
import { buildReview, renderReviewMarkdown } from './review.js';
import { reviewerDetails } from './comment.js';
import { publishToGitHub, type GitHubEnv } from './github.js';
import type { Ledger } from './ledger.js';
import { prepareOutcomes } from './prepare.js';
import { loadResults, runIdentity, splitResultsSpec } from './results-merge.js';
import type { TagScope } from './tag-scope.js';
import type { LintRequest } from './trust.js';

export interface IngestOptions {
  format?: string;
  strictAssertions?: boolean;
  lint?: LintRequest;
  minLevel?: EvidenceLevel;
  proofMatchesBase?: boolean;
  tagScope?: TagScope;
  allowQuarantined?: boolean;
  /** Issues the pull request links; each needs a proof file in one of the folders or the verdict is "not proven" (same as okproof gate). */
  requireIssues?: string[];
  /** Skip the pull request comment (the job summary is still written). The Action sets it when `comment` is false. */
  noComment?: boolean;
  /** Add the reviewer table to the PR comment as a collapsed section. `base` is the commit the pull request merges into. */
  reviewerTable?: { base?: string };
  env?: NodeJS.ProcessEnv;
  fetchImpl?: typeof fetch;
}

export interface IngestArgs {
  results: string[];
  dirs: string[];
}

/**
 * `ingest <results> [dir]` (the original form: the results value may be a glob, and may hold several lines)
 * or `ingest --results <file|glob> [--results ...] [--dir <folder> ...]`.
 */
export function parseIngestArgs(list: string[]): IngestArgs {
  const r = takeValues(list, 'results');
  const d = takeValues(r.rest, 'dir');
  const pos = d.rest.filter((a) => !a.startsWith('--'));
  const unknown = d.rest.find((a) => a.startsWith('--'));
  if (unknown) throw new Error(`Unknown option ${unknown} for okproof ingest.`);
  const results = [...r.values];
  let dirPositional: string | undefined;
  if (results.length === 0) {
    if (pos[0] === undefined) throw new Error('Name the JUnit XML or CTRF JSON file to read (or --results <file|glob>).');
    results.push(pos[0]);
    dirPositional = pos[1];
    if (pos.length > 2) throw new Error(`Unexpected argument "${pos[2]}". If your shell expanded a results glob into several files, quote the glob: --results 'results/*.xml'.`);
  } else {
    dirPositional = pos[0];
    if (pos.length > 1) throw new Error(`Unexpected argument "${pos[1]}". Give each proof folder with --dir.`);
  }
  return { results: splitResultsSpec(results), dirs: proofDirs(d.values, dirPositional) };
}

/** Returns the exit code. */
export async function runIngest(list: string[], opts: IngestOptions = {}): Promise<number> {
  let a: IngestArgs;
  try {
    a = parseIngestArgs(list);
  } catch (e) {
    console.error(errorMessage(e));
    return 2;
  }
  const env = opts.env ?? process.env;
  const loaded = await loadResults(a.results, { format: opts.format });
  const run = runIdentity(env);
  const assessed = await assessMetas(loaded.metas);
  const incomplete = incompleteRunWarning(assessed);
  if (incomplete) console.log(incomplete);
  const groups: ReportGroup[] = [];
  const gateProblems: string[] = [];
  let gateOk = true;
  let lintFailed = false;
  let firstOutcomes;
  for (const dir of a.dirs) {
    const prepared = await prepareOutcomes(loaded.outcomes, { dir, tagScope: opts.tagScope, lint: opts.lint, allowQuarantined: opts.allowQuarantined, report: (l) => console.log(l) });
    firstOutcomes ??= prepared.outcomes;
    lintFailed ||= !prepared.lintOk;
    if (!prepared.lintOk && prepared.lint) {
      const problems = strictRelevanceFindings(prepared.lint).map(f => f.message);
      gateProblems.push(...(a.dirs.length > 1 ? problems.map(p => `[${dir}] ${p}`) : problems));
    }
    const { ledgers, lines } = await finalize(prepared.outcomes, {
      dir,
      github: false,
      strictAssertions: opts.strictAssertions,
      resultsSha256: loaded.digest,
      minLevel: opts.minLevel,
      proofMatchesBase: opts.proofMatchesBase,
      run: assessed,
      ledgerExtra: { results: loaded.files, run },
    });
    for (const line of lines) console.log(a.dirs.length > 1 ? `[${dir}] ${line}` : line);
    groups.push({ dir, ledgers });
    const gate = await evaluateGate(dir, { ledgers, minLevel: opts.minLevel, checkNames: true });
    gateOk &&= gate.ok;
    gateProblems.push(...(a.dirs.length > 1 ? gate.problems.map((p) => `[${dir}] ${p}`) : gate.problems));
  }
  const required = opts.requireIssues ?? [];
  if (required.length > 0) {
    const present = await presentIssues(a.dirs);
    const missing = await requiredIssueProblems(a.dirs[0]!, required.filter((n) => !present.has(n)));
    if (missing.length > 0) gateOk = false;
    gateProblems.push(...missing);
  }
  if (firstOutcomes) for (const w of danglingWarnings(danglingTags(firstOutcomes, await knownCriterionIds(a.dirs)))) console.log(w);

  const all: Ledger[] = groups.flatMap((g) => g.ledgers);
  if (all.length > 0) {
    const gate = { ok: gateOk && !lintFailed, problems: gateProblems };
    const body = renderReport(groups, gate, { runUrl: runUrl(env as RunEnv) });
    let commentExtra: string | undefined;
    if (opts.reviewerTable && opts.noComment !== true) {
      try {
        const review = await buildReview({ dirs: a.dirs, results: a.results, base: opts.reviewerTable.base, format: opts.format, minLevel: opts.minLevel, proofMatchesBase: opts.proofMatchesBase, tagScope: opts.tagScope, allowQuarantined: opts.allowQuarantined, strictAssertions: opts.strictAssertions });
        commentExtra = reviewerDetails(renderReviewMarkdown(review));
      } catch {
        /* the table helps a reviewer; the verdict does not depend on it */
      }
    }
    const published = await publishToGitHub(all, env as GitHubEnv, opts.fetchImpl, gate, { body, comment: opts.noComment !== true, ...(commentExtra ? { commentExtra } : {}) });
    if (published.comment !== 'skipped') console.log(`okproof: pull request comment ${published.comment}`);
    else if (published.reason !== 'not running in GitHub Actions' && published.reason !== 'comment is off') console.log(`okproof: no PR comment (${published.reason})`);
  }
  if (lintFailed) console.log('okproof: strict relevance policy failed; saved ledger entries alone do not establish a successful gate.');
  return lintFailed ? 1 : 0;
}
