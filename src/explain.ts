import { RESULT_FORMATS } from './formats.js';
// okproof explain <id>: which tests claim a criterion, what each one did, and why
// the criterion is in the state it is in.
import { errorMessage } from './errors.js';
import { failureDetails, failureText } from './failure-diagnostic.js';
import { printCliError } from './cli-error.js';
import { readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { proofDirs, takeValues } from './args.js';
import type { EvidenceLevel } from './evidence.js';
import { formatLevel, weakAssertionGuidance } from './evidence.js';
import { UNMATCHED_ASSERTING_SOURCE } from './lint.js';
import { staleness } from './gate.js';
import { assertionOriginResolver, parseLedgerText, testngOtrMappingAmbiguity, verdictLabel, type Ledger, type LedgerEntry } from './ledger.js';
import { policyFromEnv } from './policy.js';
import { parseProof, readJsonFileSafe, readProofFileSafe, type Criterion, type ProofFile } from './proof.js';
import type { TagScope } from './tag-scope.js';
import { ledgersFromResults, type LintRequest } from './trust.js';

export const EXPLAIN_JSON_VERSION = 1;

/** Plain-language explanation of why the entry has its verdict. Pure. */
export function whyVerdict(entry: LedgerEntry | undefined, criterion: Pick<Criterion, 'id'>): string {
  if (!entry) return 'no ledger entry: ingest test results first (okproof ingest, or pass --results).';
  if (entry.tests.length === 0 && entry.manual) {
    const record = entry.manual.signed ? 'A signed manual record' : 'An unsigned manual record';
    if (entry.verdict === 'met' && entry.manual.result === 'pass') return `${record} reports a pass for this criterion.`;
    if (entry.verdict === 'failed' && entry.manual.result === 'fail') return `${record} reports a failure for this criterion.`;
    if (entry.verdict === 'insufficient' && entry.manual.result === 'pass') {
      const levels = entry.level !== undefined && entry.required !== undefined
        ? ` provides E${entry.level} evidence, but the criterion requires E${entry.required}.`
        : ' does not meet the required evidence level.';
      return `${record}${levels} ${entry.gaps?.[0] ?? ''}`.trim();
    }
  }
  const ambiguity = testngOtrMappingAmbiguity(entry);
  const ambiguitySuffix = ambiguity ? ` ${ambiguity}.` : '';
  const notPassed = entry.tests.filter((t) => t.status !== 'passed');
  switch (entry.verdict) {
    case 'met': {
      const passed = entry.tests.filter((t) => t.status === 'passed');
      const origin = assertionOriginResolver(entry);
      const recorded = passed.some((t) => origin(t) === 'unspecified' && t.assertions !== undefined && t.assertions > 0);
      const inferred = passed.some((t) => origin(t) === 'lint');
      const ambiguous = passed.some((t) => origin(t) === 'ambiguous');
      const unknown = passed.some((t) => origin(t) !== 'lint' && t.assertions === undefined);
      const statements = [
        String(passed.length) + ' claiming test' + (passed.length === 1 ? '' : 's') + ' passed cleanly.',
        recorded ? 'At least one passing test records a positive assertion count (source unspecified).'
          : ambiguous ? 'No positive assertion count can be attributed outside the ambiguous legacy association.'
          : 'No positive assertion count outside recorded source lint is present.',
        ...(inferred ? ['Source lint supplied static assertion evidence; the runner count is unknown.'] : []),
        ...(ambiguous ? ['A legacy source-lint title matches multiple passing tests; assertion provenance is ambiguous.'] : []),
        ...(unknown ? ['Some passing test assertion counts are unknown. Unknown counts do not establish that assertions ran; the compatibility policy may accept them.'] : []),
      ];
      if (entry.quarantined?.length) statements.push(String(entry.quarantined.length) + ' quarantined flaky test' + (entry.quarantined.length === 1 ? ' is' : 's are') + ' set aside and not counted.');
      return statements.join(' ');
    }
    case 'failed':
      return notPassed.length > 0
        ? `${notPassed.length} of ${entry.tests.length} claiming test${entry.tests.length === 1 ? '' : 's'} did not pass (${notPassed.map((t) => `${t.status}: ${t.title}`).join('; ')}). Every claiming test must pass.${ambiguitySuffix}`
        : 'a verifier refutation (confirmed by replay) fails this criterion even though its tests passed.';
    case 'flaky':
      return `its tests passed only after a retry (${notPassed.map((t) => t.title).join('; ')}). A flaky pass is not proof: fix the test, or quarantine it with an owner and an expiry and gate with --allow-quarantined.${ambiguitySuffix}`;
    case 'unproven':
      if (ambiguity) return `${ambiguity}.`;
      return `The claiming tests passed, but did not establish qualifying assertion evidence: ${weakAssertionGuidance(entry.tests, entry.weak).text}.`;
    case 'untested':
      return `no test title carries [okproof:${criterion.id}]. Tag a test, or run okproof suggest to find candidates.`;
    case 'insufficient':
      return `the tests would make it met, but the evidence is E${entry.level ?? 0} and the criterion requires E${entry.required ?? 0}. ${entry.gaps?.[0] ?? ''}`.trim();
    case 'wrong-build':
    case 'partial':
      return entry.reason ?? String(entry.verdict);
    default: {
      const unknownVerdict: never = entry.verdict;
      return String(unknownVerdict);
    }
  }
}

export interface Explained {
  schemaVersion: number;
  command: 'explain';
  id: string;
  issue: string;
  text: string;
  /** Where the entry came from: a ledger rebuilt from --results, the committed ledger file, or nowhere. */
  source: 'results' | 'committed-ledger' | 'none';
  verdict: string;
  level?: number;
  required?: number;
  why: string;
  tests: { title: string; status: string; assertions?: number; evidence?: string; failureDiagnostic?: ReturnType<typeof failureDetails>; quarantined?: { owner: string; expires: string } }[];
  gaps: string[];
  /** Advisory diagnostics from fresh result files, when present. */
  warnings?: string[];
}

export function explainEntry(proof: ProofFile, criterion: Criterion, entry: LedgerEntry | undefined, source: Explained['source']): Explained {
  // Reword a saved E1 gap from recorded evidence without changing its stored grade or ledger.
  const gaps = entry?.gaps ?? [];
  const displayedGaps = entry?.verdict === 'unproven' && entry.level === 1 && gaps.length > 0 && !testngOtrMappingAmbiguity(entry)
    ? [weakAssertionGuidance(entry.tests, entry.weak, true).text, ...gaps.slice(1)] : gaps;
  return {
    schemaVersion: EXPLAIN_JSON_VERSION,
    command: 'explain',
    id: criterion.id,
    issue: proof.issue,
    text: criterion.text,
    source,
    verdict: entry ? entry.verdict : 'unknown',
    ...(entry?.level !== undefined ? { level: entry.level } : {}),
    ...(entry?.required !== undefined ? { required: entry.required } : {}),
    why: whyVerdict(entry, criterion),
    tests: (entry?.tests ?? []).map((t) => ({ title: t.title, status: t.status, ...(t.assertions !== undefined ? { assertions: t.assertions } : {}), ...(t.evidence ? { evidence: t.evidence } : {}), ...(t.status === 'failed' ? { failureDiagnostic: failureDetails(t) } : {}), ...(t.quarantined ? { quarantined: t.quarantined } : {}) })),
    gaps: displayedGaps,
  };
}

export function renderExplained(x: Explained): string[] {
  const lines = [`${x.id}  ${x.text}`];
  const level = x.level !== undefined && x.required !== undefined ? `   evidence ${formatLevel(x.level, x.required)}` : '';
  const label = x.verdict === 'unproven' && x.why.startsWith('Ambiguous TestNG OTR title mapping')
    ? 'UNPROVEN (ambiguous mapping)'
    : x.verdict === 'unproven' && !weakAssertionGuidance(x.tests).recordedZeroOnly
    ? 'UNPROVEN (insufficient assertion evidence)'
    : x.verdict === 'unknown' ? 'unknown' : verdictLabel(x.verdict as LedgerEntry['verdict']);
  lines.push(`verdict: ${label}${level}   (from ${x.source === 'results' ? 'the results you passed' : x.source === 'committed-ledger' ? 'the committed ledger file, which may be stale or hand-written' : 'no ledger'})`);
  lines.push(`why: ${x.why}`);
  lines.push(`claiming tests: ${x.tests.length}`);
  for (const t of x.tests) lines.push(`  ${t.status.padEnd(8)} ${t.title}${t.assertions !== undefined ? `  [${t.assertions} assertion${t.assertions === 1 ? '' : 's'}]` : '  [assertions unknown]'}${t.quarantined ? `  [quarantined: owner ${t.quarantined.owner}, expires ${t.quarantined.expires}]` : ''}${t.evidence ? `  (${t.evidence})` : ''}`);
  for (const t of x.tests) if (t.failureDiagnostic) lines.push(`  ${failureText(t.failureDiagnostic)}: ${t.title}`);
  if (x.gaps.length > 0) lines.push('to reach a higher evidence level:', ...x.gaps.map((g) => `  - ${g}`));
  if (x.warnings?.length) lines.push('Warnings:', ...x.warnings.map(w => '  - ' + w));
  return lines;
}

export interface ExplainOptions {
  format?: string;
  cwd?: string;
  literal?: boolean;
  strictAssertions?: boolean;
  lint?: LintRequest;
  tagScope?: TagScope;
  allowQuarantined?: boolean;
  minLevel?: EvidenceLevel;
  json?: boolean;
}

/** What explaining one criterion produced: the lines to print, or the error to show. No console output. */
export interface StructuredExplanation extends Omit<Explained, 'tests' | 'warnings'> {
  tests: (Omit<Explained['tests'][number], 'failureDiagnostic'> & { assertionOrigin: 'lint' | 'ambiguous' | 'unspecified' })[];
  warnings: string[];
}
export type ExplainOutcome = { ok: true; lines: string[]; structured?: StructuredExplanation } | { ok: false; error: string; code: 'usage_error' | 'read_error' };

export interface ExplainRequest {
  id: string;
  /** Proof folders to search, as paths readable from the working directory. */
  dirs: string[];
  /** Results files or globs; empty means read the committed ledger. */
  results: string[];
  json?: boolean;
  includeStructured?: boolean;
  /** How to name the folders in the "no such criterion" error. Default: `dirs`. */
  shownDirs?: string[];
}

/** The engine behind `okproof explain` and the okproof_explain MCP tool. Never writes to the console. */
export async function explainCriterion(req: ExplainRequest, opts: ExplainOptions = {}): Promise<ExplainOutcome> {
  const { id, dirs, results } = req;
  for (const dir of dirs) {
    let names: string[] = [];
    try {
      names = (await readdir(dir)).filter((n) => n.endsWith('.md') && !n.startsWith('ledger-')).sort();
    } catch {
      continue;
    }
    for (const n of names) {
      let proof: ProofFile;
      try {
        const r = await readProofFileSafe(join(dir, n));
        if ('skipped' in r) continue;
        proof = parseProof(r.text);
      } catch {
        continue;
      }
      const criterion = proof.criteria.find((c) => c.id === id);
      if (!criterion) continue;
      let entry: LedgerEntry | undefined;
      let stale: string | undefined;
      let source: Explained['source'] = 'none';
      const warnings: string[] = [];
      const quiet: string[] = [];
      if (results.length > 0) {
        let ledgers: Ledger[];
        try {
          ledgers = await ledgersFromResults(dir, results, {
            format: opts.format, cwd: opts.cwd, literal: opts.literal, strictAssertions: opts.strictAssertions, lint: opts.lint, minLevel: opts.minLevel,
            tagScope: opts.tagScope, allowQuarantined: opts.allowQuarantined, acceptManual: policyFromEnv().acceptManual,
            report: (line, criterionIds) => {
              if (!criterionIds || criterionIds.includes(id)) quiet.push(line);
            },
            reportResultsWarning: (line) => { if (!warnings.includes(line)) warnings.push(line); },
          });
        } catch (e) {
          return { ok: false, code: 'read_error', error: `Could not read test results: ${errorMessage(e)}` };
        }
        entry = ledgers.find((l) => l.issue === proof.issue)?.entries.find((e) => e.id === id);
        source = 'results';
      } else {
        try {
          const r = await readJsonFileSafe(join(dir, `ledger-${proof.issue}.json`));
          if ('text' in r) {
            // A committed ledger that fails validation is treated as no ledger here; okproof gate reports why.
            const parsed = parseLedgerText(r.text);
            if (parsed.ok) {
              stale = staleness(proof, parsed.ledger);
              // Like the gate, withhold a known-stale ledger instead of attributing old evidence to current criteria.
              if (!stale) entry = parsed.ledger.entries.find((e) => e.id === id);
              source = stale || entry ? 'committed-ledger' : 'none';
            }
          }
        } catch {
          /* no ledger yet */
        }
      }
      // CLI has not historically echoed the whole lint scan. Include this
      // actionable advisory in its existing warnings field; MCP already
      // exposes every scoped lint diagnostic via quiet below.
      if (!req.includeStructured) {
        for (const line of quiet) {
          if (line.startsWith(UNMATCHED_ASSERTING_SOURCE) && !warnings.includes(line)) warnings.push(line);
        }
      }
      const x = explainEntry(proof, criterion, entry, source);
      if (warnings.length) x.warnings = warnings;
      if (stale) x.why = `The current criterion is not proven by this ledger. ${stale}`;
      const lines = req.json ? [JSON.stringify(x)] : renderExplained(x);
      if (!req.includeStructured) return { ok: true, lines };
      const origin = entry ? assertionOriginResolver(entry) : undefined;
      const structured: StructuredExplanation = {
        ...x,
        // Keep the negotiated MCP structure unchanged; native advisories remain in human lines and CLI JSON.
        tests: x.tests.map(({ failureDiagnostic: _diagnostic, ...t }, index) => ({ ...t, assertionOrigin: origin && entry?.tests[index] ? origin(entry.tests[index]!) : 'unspecified' })),
        warnings: [...new Set([...warnings, ...(opts.lint ? quiet.filter(line => line.startsWith('okproof lint:')) : [])])],
      };
      return { ok: true, lines, structured };
    }
  }
  return { ok: false, code: 'usage_error', error: `No criterion ${id} in ${(req.shownDirs ?? dirs).join(', ')}. okproof check lists the ids.` };
}

/** `okproof explain <id> [--dir d]... [--results r]... [--json]`. Returns the exit code. */
export async function runExplain(list: string[], opts: ExplainOptions = {}): Promise<number> {
  const json = opts.json === true || list.includes('--json');
  let results: string[];
  let dirs: string[];
  let id: string | undefined;
  try {
    const r = takeValues(list, 'results');
    const d = takeValues(r.rest, 'dir');
    const rest = d.rest.filter((a) => a !== '--json');
    const unknown = rest.find((a) => a.startsWith('--'));
    if (unknown) throw new Error(`Unknown option ${unknown} for okproof explain.`);
    id = rest[0];
    results = r.values;
    dirs = proofDirs(d.values, rest[1]);
    if (results.length > 0 && opts.format !== undefined && !(RESULT_FORMATS as readonly string[]).includes(opts.format)) {
      throw new Error(`Unknown --format "${opts.format}". Use ${RESULT_FORMATS.join(', ')}.`);
    }
    if (id === undefined) throw new Error('Name the criterion: okproof explain <issue>.<n> (for example okproof explain 142.3).');
  } catch (e) {
    return printCliError('explain', json, 'usage_error', errorMessage(e));
  }
  const out = await explainCriterion({ id, dirs, results, json }, opts);
  if (!out.ok) {
    return printCliError('explain', json, out.code, out.error);
  }
  for (const line of out.lines) console.log(line);
  return 0;
}
