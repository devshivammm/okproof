import type { CiIdentityClaim } from './ci.js';
import { literalMarkdownReferences } from './markdown-references.js';
import { validFailureDiagnostic, type FailureDiagnostic } from './failure-diagnostic.js';
import { errorMessage } from './errors.js';
import { retryHistoryForStatus, type RetryAttempt } from './retry-history.js';
import { claimedCriteria, type ProofFile } from './proof.js';
import { applyRunAssessment, type BuildCheck, type RunAssessment } from './build-identity.js';
import { renderDecision } from './decision.js';
import { isPre } from './techniques.js';
import { DEFAULT_MIN_LEVEL, formatLevel, gradeEvidence, requiredLevel, type Adversarial, type CiContext, type EvidenceLevel } from './evidence.js';

/**
 * met       every claiming test passed and at least one made a real assertion
 * failed    a claiming test failed, was skipped, timed out, ...
 * flaky     the claiming tests passed only after a retry (or were reported flaky): not met, shown apart from failed
 * unproven  claiming tests passed, but none of them asserted anything
 * untested  no test claims it
 * insufficient  the tests would make it met, but its evidence level is below the level it requires
 * partial   no test claims it, in a run that looks incomplete (missing testcases, abort marker, summary mismatch)
 * wrong-build  the results were recorded against a different build than the one expected (--expect-commit)
 */
export type Verdict = 'met' | 'failed' | 'unproven' | 'untested' | 'insufficient' | 'flaky' | 'partial' | 'wrong-build';

/** Every verdict, derived from a Record so adding a Verdict without listing it here fails to compile. */
const VERDICT_KEYS: Record<Verdict, true> = { met: true, failed: true, unproven: true, untested: true, insufficient: true, flaky: true, partial: true, 'wrong-build': true };
export const VERDICTS: readonly Verdict[] = Object.keys(VERDICT_KEYS) as Verdict[];

/** The ledger format okproof writes. */
export const LEDGER_SCHEMA_VERSION = 1 as const;

/**
 * Status lint gives a passing JUnit outcome whose test carries test.fail()/test.fixme()/test.skip(): JUnit reports an
 * expected failure as a pass, so the result is withheld (never met) and the entry says why.
 */
export const EXPECTED_FAILURE = 'expected-failure';

export interface TestOutcome {
  title: string;
  /** Runner result status: passed | failed | flaky | timed-out | skipped | ... */
  status: string;
  /** Trace or video path backing the verdict. */
  evidence?: string;
  /** Advisory marker copied from a supported report field. It never grades proof. */
  failureDiagnostic?: FailureDiagnostic;
  /** Assertions the test made. Undefined means the runner did not say. */
  assertions?: number;
  /** Complete observed producer attempt sequence; absent means history is unknown. Never grades proof. */
  retryHistory?: RetryAttempt[];
  /** SHA-256 of a bounded native Allure historyId; case identity only, never assertion or retry proof. */
  allureHistoryDigest?: string;
  /** Digest of producer-reported run + logical invocation IDs; only when attempt history is complete. */
  otrInvocationDigest?: string;
  /** Criterion IDs whose explicit title mapping matched distinct visible TestNG OTR invocations. */
  ambiguousOtrClaims?: string[];
  /** Domain-separated digest of a producer-reported case within one native report; display only, never grades or merges proof. */
  nativeCaseDigest?: string;
  /** Tags reported by the explicit native Robot reader. Only exact criterion tags map to claims. */
  robotTags?: string[];
  /** Set to `lint` when the runner gave no count and `assertions` was filled in because lint found a real assertion in the source (static evidence, recorded in the ledger as `lint-upgraded`). */
  assertionsFrom?: 'lint';
  /** Set by lint: criterion ids this test claims but shares no key word with. Such a test cannot lift those criteria to E2. */
  unrelatedTo?: string[];
  /** JUnit classname, when the runner gave one. Part of the key that merges result files. */
  /** Set by quarantine: a flaky test an active, unexpired .okproof/quarantine.json entry covers. */
  quarantined?: { owner: string; expires: string };
  classname?: string;
  /** Source file the runner reported for the test (JUnit file attribute, CTRF filePath). */
  file?: string;
  /** Enclosing suite names, outermost first, joined with " > " (JUnit testsuite name, CTRF suite). */
  suite?: string;
}

export interface LedgerEntry {
  id: string;
  text: string;
  verdict: Verdict;
  tests: TestOutcome[];
  /** Titles of passing tests that asserted nothing. */
  weak?: string[];
  /** Evidence level achieved (E0-E4). Absent on ledgers written before evidence levels. */
  level?: EvidenceLevel;
  /** Evidence level the proof line (or --min-level) required when the ledger was built. */
  required?: EvidenceLevel;
  /** gaps[i] is what is missing to reach level + 1 + i. */
  gaps?: string[];
  /** Flaky tests set aside by the quarantine file (--allow-quarantined). They stay in `tests`, but never count as evidence. */
  quarantined?: { title: string; owner: string; expires: string }[];
  /** Why the verdict is partial or wrong-build, in plain words. */
  reason?: string;
  /** Titles of passing tests whose assertion count comes from lint, not from the runner (the E1 to E2 step rests on static evidence). */
  'lint-upgraded'?: string[];
  /** True when a red-first record produced by this job shows a test for it failed on the base commit and passes on HEAD. */
  redFirst?: boolean;
  /** The manual tester record this criterion rests on (a criterion with no tagged test; see manual-evidence.ts). */
  manual?: { tester: string; date: string; result: 'pass' | 'fail'; signed: boolean; notes?: string };
}

export interface Ledger {
  /** Format of this file. Written as 1 by current okproof; absent on older ledgers. A greater value is refused. */
  schemaVersion?: 1;
  issue: string;
  title: string;
  entries: LedgerEntry[];
  /** True only when every criterion is met. Untested and unproven never count as a pass. */
  proven: boolean;
  /** sha256 of the results file okproof ingest read. Absent on ledgers not written by ingest. */
  results_sha256?: string;
  /** sha256 of the proof file text the ledger was built from. */
  proof_sha256?: string;
  /** Every results file read, with its sha256. Absent on ledgers written before multi-file ingest. */
  results?: { path: string; sha256: string }[];
  /**
   * Which run wrote the ledger. `commit`, `run_id` and `at` are written by every build; `id` (run id with attempt), `sha` and
   * `timestamp` carry the same facts under the names the multi-file ingest used. Readers accept either set.
   */
  run?: { ci?: CiIdentityClaim; commit?: string; run_id?: string; at?: string; id?: string; sha?: string; timestamp?: string };
  /** Build identity check, present only when an expectation was given. */
  build?: BuildCheck;
  /** Why the run looks incomplete, present only when it does. */
  incomplete?: string[];
}

export interface LedgerOptions {
  /** Treat a test whose assertion count is unknown as weak. Default false. */
  strictAssertions?: boolean;
  /** Level required of a criterion whose proof line names none. Default E2. */
  minLevel?: EvidenceLevel;
  /** Adversarial evidence per criterion id (see readAdversarial). */
  adversarial?: Map<string, Adversarial>;
  /** Where the results came from; both parts must hold for E4. */
  ci?: CiContext;
  /** Policy: E4 also needs a red-first record (okproof red-first) for every criterion not marked pre. */
  requireRedFirst?: boolean;
  /** Build identity and completeness of the run (see build-identity.ts). */
  run?: RunAssessment;
  /** Strict policy: a test whose count comes from lint (`lint-upgraded`) is treated as asserting nothing. */
  excludeLintUpgraded?: boolean;
}

/** A test is weak when it is known to assert nothing (or, in strict mode, when that is not known). */
export function isWeak(outcome: TestOutcome, strict = false): boolean {
  return outcome.assertions === 0 || (strict && outcome.assertions === undefined);
}

export function testngOtrMappingAmbiguity(entry: Pick<LedgerEntry, 'id' | 'tests'>): string | undefined {
  return entry.tests.some(t => t.ambiguousOtrClaims?.includes(entry.id))
    ? 'Ambiguous TestNG OTR title mapping matches multiple visible logical invocations; a title alone cannot identify an individual row. Use distinct reported titles to map the intended test'
    : undefined;
}

export function buildLedger(proof: ProofFile, outcomes: TestOutcome[], options: LedgerOptions = {}): Ledger {
  const strict = options.strictAssertions === true;
  // Index outcomes by claimed id once (linear), instead of re-parsing every title for every criterion.
  const byId = new Map<string, TestOutcome[]>();
  for (const o of outcomes) {
    for (const id of new Set(claimedCriteria(o.title))) {
      const list = byId.get(id);
      if (list) list.push(o);
      else byId.set(id, [o]);
    }
  }
  const built = proof.criteria.map<LedgerEntry>((c) => {
    const all = byId.get(c.id) ?? [];
    // A quarantined flaky test is set aside: it never counts as evidence, so it can never be a criterion's only proof.
    const setAside = all.filter((t) => t.status === 'flaky' && t.quarantined !== undefined);
    const tests = setAside.length > 0 ? all.filter((t) => !(t.status === 'flaky' && t.quarantined !== undefined)) : all;
    const mappingAmbiguity = testngOtrMappingAmbiguity({ id: c.id, tests: all });
    let verdict: Verdict = 'untested';
    const weak = tests.filter((t) => t.status === 'passed' && (isWeak(t, strict) || (options.excludeLintUpgraded === true && t.assertionsFrom === 'lint'))).map((t) => t.title);
    const upgraded = tests.filter((t) => t.status === 'passed' && t.assertionsFrom === 'lint').map((t) => t.title);
    if (tests.length === 0 && all.length > 0) verdict = 'flaky';
    else if (tests.length > 0) {
      // A flaky pass is not proof: every claiming test must pass cleanly. Flaky alone is its own verdict; anything else not passed is failed.
      if (!tests.every((t) => t.status === 'passed')) verdict = tests.every((t) => t.status === 'passed' || t.status === 'flaky') ? 'flaky' : 'failed';
      // Silence is not proof: a pass that asserted nothing proves nothing.
      else if (mappingAmbiguity || weak.length === tests.length) verdict = 'unproven';
      else verdict = 'met';
    }
    // A criterion with no tagged test can rest on a manual tester record (read only under the acceptManual policy).
    const manual = all.length === 0 ? options.adversarial?.get(c.id)?.manual : undefined;
    if (manual && verdict === 'untested') verdict = manual.result === 'pass' ? 'met' : 'failed';
    // A test the report ends inside may have been killed mid-run: its pass is not evidence.
    const cut = tests.filter((t) => options.run?.partial?.interrupted?.includes(t.title));
    const grade = gradeEvidence({ id: c.id, base: (verdict === 'flaky' ? 'failed' : verdict) as 'met' | 'failed' | 'unproven' | 'untested', tests, weak, adversarial: options.adversarial?.get(c.id), ci: options.ci, requireRedFirst: options.requireRedFirst === true && !isPre(c) });
    const required = requiredLevel(c, options.minLevel ?? DEFAULT_MIN_LEVEL);
    // Met needs the evidence the criterion asks for, on top of the test rules.
    if (verdict === 'met' && grade.level < required) verdict = 'insufficient';
    const interrupted = cut.length > 0 && (verdict === 'met' || verdict === 'insufficient' || verdict === 'unproven');
    if (interrupted) verdict = 'partial';
    const entry: LedgerEntry = { id: c.id, text: c.text, verdict, tests: all, level: grade.level, required };
    if (setAside.length > 0) entry.quarantined = setAside.map((t) => ({ title: t.title, owner: t.quarantined!.owner, expires: t.quarantined!.expires }));
    const expected = tests.filter((t) => t.status === EXPECTED_FAILURE);
    if (expected.length > 0) entry.reason = `withheld: ${expected.map((t) => JSON.stringify(t.title)).join(', ')} ${expected.length === 1 ? 'is' : 'are'} marked test.fail()/test.fixme()/test.skip(), and JUnit reports an expected failure as a pass; remove the annotation or read results with the okproof Playwright reporter`;
    if (mappingAmbiguity) entry.reason = entry.reason ? `${entry.reason}; ${mappingAmbiguity}` : mappingAmbiguity;
    if (interrupted) entry.reason = `the report ends inside the test ${JSON.stringify(cut[0]!.title)}, so its pass cannot be trusted: the run was cut off`;
    if (grade.gaps.length > 0) entry.gaps = verdict === 'unproven' && mappingAmbiguity
      ? [mappingAmbiguity, ...grade.gaps.slice(1)] : grade.gaps;
    if (weak.length > 0) entry.weak = weak;
    if (upgraded.length > 0) entry['lint-upgraded'] = upgraded;
    if (options.adversarial?.get(c.id)?.redFirst === true) entry.redFirst = true;
    if (manual) {
      entry.manual = { ...manual };
      if (manual.result === 'fail') entry.reason = `a manual record by ${manual.tester} on ${manual.date} says the criterion failed`;
    }
    return entry;
  });
  const entries = applyRunAssessment(built, options.run);
  return {
    schemaVersion: LEDGER_SCHEMA_VERSION,
    issue: proof.issue,
    title: proof.title,
    entries,
    proven: entries.every((e) => e.verdict === 'met'),
    ...(options.run?.build ? { build: options.run.build } : {}),
    ...(options.run?.partial ? { incomplete: options.run.partial.reasons } : {}),
  };
}

const MARK: Record<Verdict, string> = { met: 'met', failed: 'FAILED', unproven: 'UNPROVEN (no assertions)', untested: 'untested', insufficient: 'INSUFFICIENT EVIDENCE', flaky: 'FLAKY (passed only on retry)', partial: 'PARTIAL (run looks incomplete)', 'wrong-build': 'WRONG BUILD' };

/** Compile-time proof that a switch over `Verdict` handles every case: a new verdict makes the call fail to build. */
export function assertNever(value: never): never {
  throw new Error(`Unhandled value: ${JSON.stringify(value)}`);
}

/** Human label for a verdict, shared by the markdown ledger and other renderers. */
export function verdictLabel(verdict: Verdict): string {
  return MARK[verdict] ?? String(verdict);
}

/** A title-attribution failure is not a claim that assertions did not run. */
export function entryVerdictLabel(entry: LedgerEntry): string {
  return entry.verdict === 'unproven' && testngOtrMappingAmbiguity(entry)
    ? 'UNPROVEN (ambiguous mapping)' : verdictLabel(entry.verdict);
}

/**
 * Makes untrusted text (criterion text, test titles, evidence) safe inside one markdown table cell of a
 * comment the bot authors: line breaks and tabs become spaces, other control characters are dropped,
 * and untrusted HTML, mentions, code, links, images or new columns are escaped. Autolink-shaped references
 * are displayed in deliberate literal spans.
 * Backslashes go first so the escape added for a pipe is not undone by a backslash already there
 * (CodeQL js/incomplete-sanitization).
 */
export function safeCell(s: string): string {
  let normalized = '';
  for (const ch of String(s)) {
    const c = ch.codePointAt(0)!;
    if (c === 10 || c === 13 || c === 9 || c === 0x2028 || c === 0x2029 || c === 0x85) normalized += ' ';
    else if (!(c < 32 || (c >= 127 && c <= 159))) normalized += ch;
  }
  return literalMarkdownReferences(normalized, (text) => {
    let out = '';
    const chars = [...text];
    for (let i = 0; i < chars.length; i++) {
      const ch = chars[i]!;
      if (ch === '\\') out += '\\\\';
      else if (ch === '|') out += '\\|';
      else if (ch === '&') out += '&amp;';
      else if (ch === '<') out += '&lt;';
      else if (ch === '>') out += '&gt;';
      else if (ch === '@') out += '&#64;';
      else if (ch === '`') out += '&#96;';
      // A link needs "](" and an image needs "![": break only those, so plain tags stay readable.
      else if (ch === '[' && chars[i - 1] === '!') out += '&#91;';
      else if (ch === ']' && chars[i + 1] === '(') out += '&#93;';
      else out += ch;
    }
    return out;
  });
}

export interface RenderLedgerOptions {
  /** Evidence cells link to this URL (the CI run). Must already be a validated https URL. */
  evidenceUrl?: string;
}

/** Reuse recorded per-test or legacy title-level assertion provenance in display surfaces only. */
export function assertionOriginResolver(entry: LedgerEntry): (test: TestOutcome) => 'lint' | 'ambiguous' | 'unspecified' {
  const explicitTitles = new Set(entry.tests.filter((t) => t.assertionsFrom === 'lint').map((t) => t.title));
  const legacy = entry['lint-upgraded'];
  const legacyTitles = new Set(Array.isArray(legacy) ? legacy : []);
  const passingTitleCounts = new Map<string, number>();
  for (const t of entry.tests) {
    if (t.status === 'passed') passingTitleCounts.set(t.title, (passingTitleCounts.get(t.title) ?? 0) + 1);
  }
  return (t) => {
    if (t.assertionsFrom === 'lint') return 'lint';
    // Legacy title-only markers refer to passing outcomes, and cannot identify
    // which of several passing outcomes of the same title supplied static evidence.
    if (t.status !== 'passed' || explicitTitles.has(t.title) || !legacyTitles.has(t.title)) return 'unspecified';
    return (passingTitleCounts.get(t.title) ?? 0) > 1 ? 'ambiguous' : 'lint';
  };
}

/** Display only provenance the ledger records; older counts without a source remain unspecified. */
export function assertionEvidenceLabels(entry: LedgerEntry): string[] {
  if (entry.tests.length === 0 && entry.manual) {
    return [`manual record (${entry.manual.signed ? 'signed' : 'unsigned'}; ${entry.manual.result})`];
  }
  let lint = 0, ambiguous = 0, count = 0, unknown = 0;
  const origin = assertionOriginResolver(entry);
  for (const t of entry.tests) {
    const recorded = origin(t);
    if (recorded === 'lint') lint++;
    else if (recorded === 'ambiguous') ambiguous++;
    else if (t.assertions !== undefined) count++;
    else unknown++;
  }
  const labels: string[] = [];
  if (lint) labels.push(`${lint} test(s): source lint (runner count unknown)`);
  if (ambiguous) labels.push(`${ambiguous} test(s): legacy source-lint association ambiguous`);
  if (count) labels.push(`${count} test(s): assertion count recorded (origin unspecified)`);
  if (unknown) labels.push(`${unknown} test(s): assertion count unknown`);
  return labels;
}

export function renderLedgerMarkdown(ledger: Ledger, options: RenderLedgerOptions = {}): string {
  const met = ledger.entries.filter((e) => e.verdict === 'met').length;
  const lines = [
    `### okproof · #${safeCell(String(ledger.issue))} ${safeCell(ledger.title)}`,
    '',
    ...renderDecision(ledger),
    `${ledger.proven ? 'Proven' : 'Not proven'}: ${met} of ${ledger.entries.length} criteria met.`,
    '',
    '| Criterion | Verdict | Level | Evidence |',
    '| --- | --- | --- | --- |',
    ...ledger.entries.map((e) => {
      let evidence = e.tests.map((t) => t.evidence).filter(Boolean).join(', ') || '—';
      if (e.verdict === 'unproven') {
        evidence = `weak tests, add a real assertion: ${(e.weak ?? e.tests.map((t) => t.title)).join(', ')}`;
      }
      if ((e.verdict === 'partial' || e.verdict === 'wrong-build' || (e.verdict === 'failed' && e.reason?.startsWith('withheld:'))) && e.reason) evidence = e.reason;
      if (e.verdict === 'insufficient' && e.gaps?.[0]) evidence = `needs E${e.required}: ${e.gaps.slice(0, Math.max(1, (e.required ?? 0) - (e.level ?? 0))).join('; then ')}`;
      if (e.verdict === 'flaky') evidence = `passed only on retry: ${e.tests.filter((t) => t.status === 'flaky').map((t) => t.title).join(', ')}`;
      const mappingAmbiguity = testngOtrMappingAmbiguity(e);
      if (mappingAmbiguity && e.verdict === 'unproven') evidence = mappingAmbiguity;
      else if (mappingAmbiguity && (e.verdict === 'failed' || e.verdict === 'flaky') && !evidence.includes(mappingAmbiguity)) {
        evidence = [evidence === '—' ? '' : evidence, mappingAmbiguity].filter(Boolean).join('; ');
      }
      const provenance = assertionEvidenceLabels(e);
      if (provenance.length) evidence = [evidence === '—' ? '' : evidence, ...provenance].filter(Boolean).join('; ');
      if (options.evidenceUrl && evidence !== '—') evidence = `[${safeCell(evidence)}](${options.evidenceUrl})`;
      else evidence = safeCell(evidence);
      const level = e.level === undefined || e.required === undefined ? '—' : formatLevel(e.level, e.required);
      return `| ${safeCell(`${e.id} ${e.text}`)} | ${entryVerdictLabel(e)} | ${level} | ${evidence} |`;
    }),
    '',
    'Levels: E0 claimed · E1 a tagged test passed · E2 solid test · E3 survived adversarial verification · E4 proven in CI.',
  ];
  return lines.join('\n') + '\n';
}

const MAX_ENTRIES = 5_000;
/** Also bounds conservative native-case expansion before criterion mapping is applied. */
export const MAX_TESTS_PER_ENTRY = 1_000;
const MAX_STRING = 10_000;
const MAX_LIST = 1_000;
const MAX_PROBLEMS = 20;

type Rec = Record<string, unknown>;
const isRec = (v: unknown): v is Rec => typeof v === 'object' && v !== null && !Array.isArray(v);

/**
 * Checks a parsed ledger file field by field, for every field okproof writes, before anything trusts it.
 * Never throws. `proven` must agree with the entries (true only when every verdict is met): a ledger that
 * contradicts itself is invalid, not "partly right". A missing schemaVersion (older ledger) is accepted;
 * a number above the one this build writes is refused.
 */
export function validateLedger(value: unknown): { ok: true; ledger: Ledger } | { ok: false; problems: string[] } {
  const problems: string[] = [];
  try {
    check(value, problems);
  } catch (e) {
    problems.push(`ledger could not be checked: ${errorMessage(e)}`);
  }
  if (problems.length > 0) return { ok: false, problems: problems.slice(0, MAX_PROBLEMS) };
  return { ok: true, ledger: value as Ledger };
}

function check(value: unknown, problems: string[]): void {
  if (!isRec(value)) {
    problems.push(`ledger must be a JSON object, got ${value === null ? 'null' : Array.isArray(value) ? 'an array' : typeof value}`);
    return;
  }
  const str = (v: unknown, where: string): v is string => {
    if (typeof v !== 'string') {
      problems.push(`${where} must be a string`);
      return false;
    }
    if (v.length > MAX_STRING) {
      problems.push(`${where} is longer than ${MAX_STRING} characters`);
      return false;
    }
    return true;
  };
  const optStr = (v: unknown, where: string): void => {
    if (v !== undefined) str(v, where);
  };
  const strList = (v: unknown, where: string): void => {
    if (v === undefined) return;
    if (!Array.isArray(v)) problems.push(`${where} must be an array of strings`);
    else if (v.length > MAX_LIST) problems.push(`${where} has more than ${MAX_LIST} items`);
    else v.forEach((s, i) => str(s, `${where}[${i}]`));
  };

  if (value.schemaVersion !== undefined) {
    const v = value.schemaVersion;
    if (typeof v === 'number' && Number.isInteger(v) && v > LEDGER_SCHEMA_VERSION) problems.push(`ledger schemaVersion ${v} is newer than this okproof understands: upgrade okproof`);
    else if (v !== LEDGER_SCHEMA_VERSION) problems.push(`ledger schemaVersion must be ${LEDGER_SCHEMA_VERSION}, got ${JSON.stringify(v)?.slice(0, 40)}`);
  }
  str(value.issue, 'issue');
  str(value.title, 'title');
  if (typeof value.proven !== 'boolean') problems.push('proven must be true or false');
  optStr(value.results_sha256, 'results_sha256');
  optStr(value.proof_sha256, 'proof_sha256');
  if (value.results !== undefined) {
    if (!Array.isArray(value.results) || value.results.length > MAX_LIST) problems.push(`results must be an array of at most ${MAX_LIST} { path, sha256 }`);
    else
      value.results.forEach((r, i) => {
        if (!isRec(r)) problems.push(`results[${i}] must be an object`);
        else {
          str(r.path, `results[${i}].path`);
          str(r.sha256, `results[${i}].sha256`);
        }
      });
  }
  if (value.run !== undefined) {
    if (!isRec(value.run)) problems.push('run must be an object');
    else {
      for (const k of ['commit', 'run_id', 'at', 'id', 'sha', 'timestamp']) optStr(value.run[k], `run.${k}`);
      const ci = value.run.ci;
      if (ci !== undefined) {
        if (!isRec(ci)) problems.push('run.ci must be an object');
        else {
          if (typeof ci.provider !== 'string' || !['gitlab-ci','azure-pipelines','circleci','bitbucket-pipelines','unknown'].includes(ci.provider)) problems.push('run.ci.provider is invalid');
          if (typeof ci.state !== 'string' || !['ready','incomplete','opt-in-required','ambiguous'].includes(ci.state)) problems.push('run.ci.state is invalid');
          if (ci.source !== 'environment') problems.push('run.ci.source must be environment');
          for (const k of ['runId','runAttempt','repository','jobId','workflowId','commit','triggerCommit','kind']) optStr(ci[k], `run.ci.${k}`);
        }
      }
    }
  }
  if (value.build !== undefined && !isRec(value.build)) problems.push('build must be an object');
  strList(value.incomplete, 'incomplete');

  if (!Array.isArray(value.entries)) {
    problems.push('entries must be an array');
    return;
  }
  if (value.entries.length > MAX_ENTRIES) {
    problems.push(`entries has ${value.entries.length} items; the limit is ${MAX_ENTRIES}`);
    return;
  }
  let allMet = true;
  let firstUnmet: string | undefined;
  const verdicts = VERDICTS as readonly unknown[];
  value.entries.forEach((e, i) => {
    if (problems.length >= MAX_PROBLEMS) return;
    const at = `entries[${i}]`;
    if (!isRec(e)) {
      problems.push(`${at} must be an object`);
      allMet = false;
      return;
    }
    const idOk = str(e.id, `${at}.id`);
    const where = idOk ? `entry ${String(e.id).slice(0, 60)}` : at;
    str(e.text, `${where}.text`);
    if (typeof e.verdict !== 'string' || !verdicts.includes(e.verdict)) problems.push(`${where}.verdict must be one of ${VERDICTS.join(', ')}`);
    if (e.verdict !== 'met') {
      allMet = false;
      if (firstUnmet === undefined && idOk) firstUnmet = `${String(e.id).slice(0, 60)} is ${typeof e.verdict === 'string' ? e.verdict.slice(0, 40) : 'invalid'}`;
    }
    for (const k of ['level', 'required'] as const) {
      const n = e[k];
      if (n !== undefined && !(typeof n === 'number' && Number.isInteger(n) && n >= 0 && n <= 4)) problems.push(`${where}.${k} must be a whole number from 0 to 4 (E0 to E4)`);
    }
    optStr(e.reason, `${where}.reason`);
    if (e.redFirst !== undefined && typeof e.redFirst !== 'boolean') problems.push(`${where}.redFirst must be true or false`);
    if (e.manual !== undefined) {
      const m = e.manual;
      if (!isRec(m) || typeof m.signed !== 'boolean' || (m.result !== 'pass' && m.result !== 'fail')) problems.push(`${where}.manual must be { tester, date, result, signed }`);
      else {
        str(m.tester, `${where}.manual.tester`);
        str(m.date, `${where}.manual.date`);
        optStr(m.notes, `${where}.manual.notes`);
      }
    }
    strList(e.weak, `${where}.weak`);
    strList(e.gaps, `${where}.gaps`);
    strList(e['lint-upgraded'], `${where}.lint-upgraded`);
    if (!Array.isArray(e.tests)) problems.push(`${where}.tests must be an array`);
    else if (e.tests.length > MAX_TESTS_PER_ENTRY) problems.push(`${where}.tests has ${e.tests.length} items; the limit is ${MAX_TESTS_PER_ENTRY}`);
    else
      e.tests.forEach((t, j) => {
        if (!isRec(t)) return void problems.push(`${where}.tests[${j}] must be an object`);
        str(t.title, `${where}.tests[${j}].title`);
        // Runner statuses are open-ended (passed, failed, flaky, skipped, timed-out, interrupted, ...): require a non-empty string.
        if (str(t.status, `${where}.tests[${j}].status`) && t.status === '') problems.push(`${where}.tests[${j}].status must not be empty`);
        optStr(t.evidence, `${where}.tests[${j}].evidence`);
        if (t.nativeCaseDigest !== undefined && !(typeof t.nativeCaseDigest === "string" && /^[0-9a-f]{64}$/.test(t.nativeCaseDigest))) problems.push(`${where}.tests[${j}].nativeCaseDigest must be a lowercase SHA-256 digest`);
        if (t.otrInvocationDigest !== undefined && !(typeof t.otrInvocationDigest === 'string' && /^[0-9a-f]{64}$/.test(t.otrInvocationDigest))) problems.push(`${where}.tests[${j}].otrInvocationDigest must be a lowercase SHA-256 digest`);
        strList(t.ambiguousOtrClaims, `${where}.tests[${j}].ambiguousOtrClaims`);
        if (t.allureHistoryDigest !== undefined && !(typeof t.allureHistoryDigest === 'string' && /^[0-9a-f]{64}$/.test(t.allureHistoryDigest))) problems.push(`${where}.tests[${j}].allureHistoryDigest must be a lowercase SHA-256 digest`);
        if (t.assertions !== undefined && !(typeof t.assertions === 'number' && Number.isInteger(t.assertions) && t.assertions >= 0)) problems.push(`${where}.tests[${j}].assertions must be a whole number`);
        if (t.failureDiagnostic !== undefined && (t.status !== 'failed' || !validFailureDiagnostic(t.failureDiagnostic))) problems.push(`${where}.tests[${j}].failureDiagnostic is not a supported failure marker`);
        if (t.robotTags !== undefined && !(Array.isArray(t.robotTags) && t.robotTags.length <= 100 && t.robotTags.every((tag) => typeof tag === 'string' && tag.length <= 256 && !/[\u0000\r\n]/.test(tag)))) problems.push(`${where}.tests[${j}].robotTags must be bounded strings`);
        if (t.retryHistory !== undefined && !retryHistoryForStatus(t.retryHistory, t.status)) problems.push(`${where}.tests[${j}].retryHistory must be a bounded contiguous sequence of observed retry ordinals and statuses`);
      });
    if (e.quarantined !== undefined) {
      if (!Array.isArray(e.quarantined) || e.quarantined.length > MAX_LIST) problems.push(`${where}.quarantined must be an array`);
      else
        e.quarantined.forEach((q, j) => {
          if (!isRec(q)) return void problems.push(`${where}.quarantined[${j}] must be an object`);
          for (const k of ['title', 'owner', 'expires']) str(q[k], `${where}.quarantined[${j}].${k}`);
        });
    }
  });
  if (typeof value.proven === 'boolean' && value.proven !== allMet) {
    problems.push(value.proven ? `proven says true but entry ${firstUnmet ?? '(unknown)'}` : 'proven says false but every entry is met');
  }
}

/** JSON.parse then validateLedger, for text read from a ledger file. Never throws. */
export function parseLedgerText(text: string): { ok: true; ledger: Ledger } | { ok: false; problems: string[]; invalidJson: boolean } {
  let doc: unknown;
  try {
    doc = JSON.parse(text);
  } catch (e) {
    return { ok: false, problems: [`not valid JSON: ${errorMessage(e)}`], invalidJson: true };
  }
  const v = validateLedger(doc);
  return v.ok ? v : { ok: false, problems: v.problems, invalidJson: false };
}
