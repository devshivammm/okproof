// The merge gate. The proof files are the source of truth: a ledger is only a
// record of one test run, so the gate re-reads every proof file and checks the
// ledger against it. It never trusts a ledger's own `proven` field.
import { errorMessage } from './errors.js';
import { readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { MAX_PROOF_BYTES, parseProof, readJsonFileSafe, readProofFileSafe, type ProofFile } from './proof.js';
import { assertNever, parseLedgerText, testngOtrMappingAmbiguity, type Ledger, type Verdict } from './ledger.js';
import { criteriaHash, readVerifyFile } from './verify/ledger.js';
import { techniqueFindings } from './techniques.js';
import { redFirstFindings } from './red-first-gate.js';
import { manualExpiryWarningDays, readManualEvidence } from './manual-evidence.js';
import { staleTagProblems } from './taghash.js';
import { ledgerBuildProblem, resolveExpectation, verifyUrlProblem, type BuildExpectation } from './build-identity.js';
import { criteriaProblems, diffCriteria, weakening } from './criteria-diff.js';
import { tamperCheck, tamperProblems } from './tamper.js';
import { committedLevel } from './committed-cap.js';
import { DEFAULT_MIN_LEVEL, effectiveLevel, readAdversarial, requiredLevel, shortfall, weakAssertionGuidance, type EvidenceLevel } from './evidence.js';

export interface GateOptions {
  /** Pass when there is nothing to prove (no folder or no proof files). Default false. */
  allowEmpty?: boolean;
  /** Only check this issue (its proof file, ledger and verifier file). */
  issue?: string;
  /** Only check these issues (gate --changed-only). Combined with `issue`, both must hold. */
  issues?: string[];
  /** Fail when verify-<issue>.json is missing for every proof file (also set per proof file with a {verify} heading flag). */
  requireVerify?: boolean;
  /** Ledgers rebuilt in memory from this job's test results (trust.ts). When set, committed ledgers are ignored. */
  ledgers?: Ledger[];
  /** Accept criteria whose tests also pass on the base commit (okproof diff). */
  allowPreexisting?: boolean;
  /** Accept criteria whose tests stay green when the change is reverted (okproof revert-check). */
  allowUncovered?: boolean;
  /** Accept criteria with surviving mutants (okproof revert-check --mutate). */
  allowSurvivors?: boolean;
  /** Policy: accept manual tester records (.okproof/manual-<n>.json) for criteria with no tagged test. */
  acceptManual?: boolean;
  /** Policy: every criterion not marked pre needs a red-first record from this job (okproof red-first). */
  requireRedFirst?: boolean;
  /** Evidence level required of a criterion whose proof line names none. Default E2. */
  minLevel?: EvidenceLevel;
  /** Issues the pull request links: each needs its own proof file, or the gate fails. */
  requireIssues?: string[];
  /** Internal optional observer for ledger-row problems, distinct from independent gate checks. */
  observeRowProblem?: (problem: string, id: string, verdict: Verdict, level?: EvidenceLevel, required?: EvidenceLevel, detail?: string) => void;
  /** Fail when a proof file is not named for the issue its heading names (the CLI gate, the PR comment and MCP status all set it). */
  checkNames?: boolean;
  /** Results of `verify --replay-only` run in this job: every repro file needs a passing one (see replayProblems). */
  replays?: ReplayResults;
  /** Treat every repro file as a problem unless `replays` holds a passing result for it (implied when `replays` is given). */
  requireReplays?: boolean;
  /** The build the tests must have run against (default: OKPROOF_EXPECT_COMMIT / OKPROOF_EXPECT_URL). */
  expect?: BuildExpectation;
  /** Compare the proof folder with the base commit; a weakened criterion fails the gate unless `allow` (a reviewer approved it). */
  criteria?: { root: string; dirRel: string; baseSha: string; allow?: boolean };
  /** Compare the tests with the base commit; a deleted, skipped or snapshot-rewritten test fails the gate unless `allow`. */
  tamper?: { root: string; baseSha: string; allow?: boolean };
}

/** What `okproof verify --replay-only --json` writes: one entry per repro file replayed. */
export interface ReplayResults {
  /** ISO time the replays ran. */
  at?: string;
  results: { file: string; sha256?: string; criterionId: string; reproduced: boolean; aborted?: boolean; refused?: boolean }[];
}

export interface GateResult {
  ok: boolean;
  /** One line per reason the gate failed. Empty when ok. */
  problems: string[];
  /** One line per proof file that passed or was checked, for the log. */
  notes: string[];
}


/** Verifier-file problems for one proof file (stale hash), plus an optional note. */
/** Names of saved repro scripts for an issue (.okproof/repro/<issue>.*.json), by plain prefix match. */
async function reproFiles(dir: string, issue: string): Promise<string[]> {
  try {
    return (await readdir(join(dir, 'repro'))).filter((n) => n.startsWith(`${issue}.`) && n.endsWith('.json')).sort();
  } catch {
    return [];
  }
}

async function verifyCheck(dir: string, proof: ProofFile, requireVerify: boolean): Promise<{ problem?: string; note?: string }> {
  let file;
  try {
    file = await readVerifyFile(dir, proof.issue);
  } catch (e) {
    return { problem: `#${proof.issue}: ${errorMessage(e)}` };
  }
  if (file) {
    if (file.criteriaHash !== criteriaHash(proof)) {
      return { problem: `#${proof.issue}: verifier results are stale; re-run okproof verify or delete the file (verify-${proof.issue}.json was not written for the current criteria).` };
    }
    return {};
  }
  // A missing verifier file must not hide a refutation: if a repro exists, the file was deleted (or never committed).
  const repros = await reproFiles(dir, proof.issue);
  if (repros.length > 0) {
    return { problem: `#${proof.issue}: repro file ${repros[0]} exists in ${dir}/repro but verify-${proof.issue}.json is missing, so refutations are not being applied. Restore verify-${proof.issue}.json from git (git checkout -- ${dir}/verify-${proof.issue}.json) or re-run okproof verify.` };
  }
  if (requireVerify) {
    return { problem: `#${proof.issue}: verification is required (${proof.requireVerify ? '{verify} in the proof file heading' : '--require-verify'}) but verify-${proof.issue}.json is missing. Run okproof verify --issue ${proof.issue} and commit the result, or restore the file.` };
  }
  return {};
}

/**
 * A committed repro file is a refutation that persists in the tree. In CI it only counts as handled when this job
 * replayed it (okproof verify --replay-only --json) and the bug no longer reproduces.
 */
async function replayProblems(dir: string, issue: string, replays: ReplayResults | undefined, required: boolean): Promise<string[]> {
  if (!replays && !required) return [];
  const out: string[] = [];
  for (const name of await reproFiles(dir, issue)) {
    const how = `Run okproof verify --replay-only --json replays.json and pass --replays replays.json to the gate, or delete ${dir}/repro/${name} once the bug is fixed.`;
    if (!replays) {
      out.push(`#${issue}: repro/${name} has no replay result from this job. ${how}`);
      continue;
    }
    const hit = replays.results.find((r) => r.file === name);
    let sha = '';
    try {
      const r = await readJsonFileSafe(join(dir, 'repro', name));
      if ('text' in r) sha = createHash('sha256').update(r.text).digest('hex');
    } catch {
      /* unreadable: the hash will not match */
    }
    if (!hit) out.push(`#${issue}: repro/${name} was not replayed in this job. ${how}`);
    else if (hit.sha256 !== sha) out.push(`#${issue}: the replay result for repro/${name} is for a different version of the file. ${how}`);
    else if (hit.refused) out.push(`#${issue}: repro/${name} tried to leave the app origin and was refused. Re-record it with okproof verify.`);
    else if (hit.reproduced) out.push(`#${issue}: repro/${name} still reproduces the bug in this job's replay (${hit.criterionId}).`);
    else if (hit.aborted) out.push(`#${issue}: the replay of repro/${name} stopped before it finished, so it does not show the bug is gone. Re-record it with okproof verify or delete it if the page changed on purpose.`);
  }
  return out;
}

const RERUN = 'Re-run your tests (or okproof ingest) to rebuild the ledger.';

/** Why a ledger no longer describes its proof file, or undefined if it still does. */
export function staleness(proof: ProofFile, ledger: Ledger): string | undefined {
  const entries = Array.isArray(ledger.entries) ? ledger.entries : [];
  const have = new Map(entries.map((e) => [e.id, e.text]));
  const want = new Map(proof.criteria.map((c) => [c.id, c.text]));
  const added = [...want.keys()].filter((id) => !have.has(id));
  const removed = [...have.keys()].filter((id) => !want.has(id));
  const edited = [...want.keys()].filter((id) => have.has(id) && have.get(id) !== want.get(id));
  if (added.length + removed.length + edited.length === 0 && entries.length === proof.criteria.length) return undefined;
  const parts = [
    added.length ? `added ${added.join(', ')}` : '',
    removed.length ? `removed ${removed.join(', ')}` : '',
    edited.length ? `edited ${edited.join(', ')}` : '',
  ].filter(Boolean);
  return `#${proof.issue} STALE: the proof file changed after the ledger was written (${parts.join('; ') || 'duplicate criteria'}). ${RERUN}`;
}

/** Reads the file `okproof verify --replay-only --json <file>` wrote. Throws a plain message when it is not that. */
export async function readReplays(path: string): Promise<ReplayResults> {
  let doc: unknown;
  try {
    const r = await readJsonFileSafe(path);
    if ('skipped' in r) throw new Error(r.skipped);
    doc = JSON.parse(r.text);
  } catch {
    throw new Error(`Could not read replay results from ${path}. Write them with okproof verify --replay-only --json ${path}.`);
  }
  const results = (doc as { results?: unknown } | null)?.results;
  if (!Array.isArray(results) || !results.every((r) => r && typeof r.file === 'string' && typeof r.reproduced === 'boolean')) {
    throw new Error(`${path} is not a replay results file (expected { results: [{ file, sha256, reproduced }] }).`);
  }
  return doc as ReplayResults;
}

/** One verdict everywhere: the proof-file checks that need more than one file, run for every caller that passes the options. */
export async function evaluateGate(dir: string, options: GateOptions = {}): Promise<GateResult> {
  const core = await evaluateGateCore(dir, options);
  const extra: string[] = [];
  if (options.checkNames) extra.push(...(await proofNameProblems(dir)));
  if (options.requireIssues && options.requireIssues.length > 0) extra.push(...(await requiredIssueProblems(dir, options.requireIssues)));
  const notes = [...core.notes];
  if (options.criteria) {
    const changes = await diffCriteria(options.criteria.root, options.criteria.dirRel, options.criteria.baseSha, options.minLevel ?? DEFAULT_MIN_LEVEL);
    if (options.criteria.allow) {
      const n = weakening(changes).length;
      if (n > 0) notes.push(`${n} criteria change${n === 1 ? '' : 's'} that weaken the proof, allowed by a reviewer.`);
    } else extra.push(...criteriaProblems(changes));
  } else if (options.ledgers) {
    notes.push('warning: the criteria were not compared with a base branch, so a criterion edited after its tests were written (weakened) is not detected. Pass --base <ref> to the gate (the Action does this on pull requests); okproof doctor checks the setup.');
  }
  if (options.tamper) {
    const { findings } = tamperCheck(options.tamper.root, options.tamper.baseSha);
    const errors = findings.filter((f) => f.severity === 'error');
    for (const w of findings.filter((f) => f.severity === 'warn')) notes.push(`${w.file}: ${w.text}`);
    if (options.tamper.allow) {
      if (errors.length > 0) notes.push(`${errors.length} test change${errors.length === 1 ? '' : 's'} that can make a criterion pass without proving it, allowed by a reviewer.`);
    } else extra.push(...tamperProblems(findings));
  }
  if (extra.length === 0) return { ...core, notes };
  return { ok: false, problems: [...core.problems, ...extra], notes };
}

async function proofNames(dir: string): Promise<string[]> {
  try {
    return (await readdir(dir)).filter((n) => n.endsWith('.md') && !n.startsWith('ledger-')).sort();
  } catch {
    return [];
  }
}

/** A proof file must be named for the issue its heading names, or it can stand in for another issue. */
export async function proofNameProblems(dir: string): Promise<string[]> {
  const problems: string[] = [];
  for (const name of await proofNames(dir)) {
    let issue: string;
    try {
      const r = await readProofFileSafe(join(dir, name));
      if ('skipped' in r) continue;
      issue = parseProof(r.text).issue;
    } catch {
      continue;
    }
    const stem = name.slice(0, -'.md'.length);
    if (stem !== issue) problems.push(`${name}: heading says #${issue} but the file is named for #${stem}. Rename the file or fix the heading.`);
  }
  return problems;
}

/** Parses "142,143" (or "#142, #143") into issue numbers as strings. Throws on anything else. */
export function parseIssueList(list: string): string[] {
  const out: string[] = [];
  for (const part of list.split(',')) {
    const p = part.trim().replace(/^#/, '');
    if (p === '') continue;
    if (!/^[1-9]\d{0,8}$/.test(p)) throw new Error(`--require-issues takes issue numbers like 142,143, got "${part.trim()}".`);
    if (!out.includes(p)) out.push(p);
  }
  return out;
}

/** An explicit required-issues option must name at least one issue. */
export function parseRequiredIssueList(list: string): string[] {
  const issues = parseIssueList(list);
  if (issues.length === 0) throw new Error('--require-issues needs at least one issue number.');
  return issues;
}

/** One problem for each required issue that has no proof file named for it. */
export async function requiredIssueProblems(dir: string, issues: string[]): Promise<string[]> {
  const have = new Set((await proofNames(dir)).map((n) => n.slice(0, -'.md'.length)));
  return issues
    .filter((n) => !have.has(n))
    .map((n) => `#${n} is linked by the pull request but there is no proof file ${join(dir, `${n}.md`).replace(/\\/g, '/')}. Add one (okproof sync --issue ${n}, or sync: write in the Action); renaming another issue's proof file does not count.`);
}

async function evaluateGateCore(dir: string, options: GateOptions = {}): Promise<GateResult> {
  const problems: string[] = [];
  const notes: string[] = [];
  let names: string[];
  try {
    names = await readdir(dir);
  } catch {
    names = [];
  }
  const only = options.issue;
  const within = options.issues ? new Set(options.issues) : undefined;
  const keep = (issue: string): boolean => (!only || issue === only) && (!within || within.has(issue));
  const proofFiles = names.filter((n) => n.endsWith('.md') && !n.startsWith('ledger-') && keep(n.slice(0, -'.md'.length))).sort();
  const ledgerFiles = names.filter((n) => n.startsWith('ledger-') && n.endsWith('.json') && keep(n.slice('ledger-'.length, -'.json'.length))).sort();

  if (proofFiles.length === 0 && ledgerFiles.length === 0) {
    // --changed-only left nothing to judge in this folder, though it has proof files: not an empty folder.
    if (within && names.some((n) => n.endsWith('.md') && !n.startsWith('ledger-'))) {
      return { ok: problems.length === 0, problems, notes: [...notes, `${dir}: no issue here is touched by this change (--changed-only).`] };
    }
    if (options.allowEmpty) return { ok: true, problems, notes: [`No proof files in ${dir}; nothing to prove (--allow-empty).`] };
    return {
      ok: false,
      problems: [`No proof files in ${dir}, so there is nothing to prove. Add .okproof/<issue>.md with the acceptance criteria, or pass --allow-empty if this change has none.`],
      notes,
    };
  }

  const seen = new Set<string>();
  for (const f of proofFiles) {
    let proof: ProofFile;
    try {
      const r = await readProofFileSafe(join(dir, f));
      if ('skipped' in r) {
        problems.push(`${f}: not read, it ${r.skipped}. A proof file must be a regular file of at most ${MAX_PROOF_BYTES} bytes.`);
        continue;
      }
      proof = parseProof(r.text);
    } catch (e) {
      problems.push(`${f}: ${errorMessage(e)}`);
      continue;
    }
    if (seen.has(proof.issue)) {
      problems.push(`#${proof.issue}: more than one proof file describes this issue (${f}).`);
      continue;
    }
    seen.add(proof.issue);
    if (proof.ticked && proof.ticked.length > 0) notes.push(`#${proof.issue}: ${proof.ticked.length} criterion line${proof.ticked.length === 1 ? ' is' : 's are'} ticked by hand ([x]) in ${f}; the tick is ignored. Only a passing tagged test proves a criterion.`);

    if (proof.placeholder) {
      problems.push(`#${proof.issue}: ${f} is the placeholder written by okproof init; replace the example criteria with real ones (or run okproof sync --issue ${proof.issue}) and remove {placeholder} from the heading.`);
      continue;
    }
    const v = await verifyCheck(dir, proof, options.requireVerify === true || proof.requireVerify === true);
    if (v.problem) problems.push(v.problem);
    if (v.note) notes.push(v.note);
    problems.push(...(await replayProblems(dir, proof.issue, options.replays, options.requireReplays === true || options.replays !== undefined)));

    const injected = options.ledgers?.find((l) => l.issue === proof.issue);
    if (options.ledgers && !injected) {
      problems.push(`#${proof.issue} has no ledger rebuilt from the test results.`);
      continue;
    }
    let ledger: Ledger;
    try {
      if (injected) ledger = injected;
      else {
        const r = await readJsonFileSafe(join(dir, `ledger-${proof.issue}.json`));
        if ('skipped' in r) {
          problems.push(`#${proof.issue}: ledger-${proof.issue}.json was not read, it ${r.skipped}. ${RERUN}`);
          continue;
        }
        const parsed = parseLedgerText(r.text);
        if (!parsed.ok) {
          const shown = parsed.problems.slice(0, 3).join('; ') + (parsed.problems.length > 3 ? `; and ${parsed.problems.length - 3} more` : '');
          problems.push(
            parsed.invalidJson
              ? `#${proof.issue}: ledger-${proof.issue}.json is not valid JSON. ${RERUN}`
              : `#${proof.issue}: ledger-${proof.issue}.json is not a valid okproof ledger (${shown}), so it counts for nothing. ${RERUN}`,
          );
          continue;
        }
        ledger = parsed.ledger;
      }
    } catch (e) {
      const missing = (e as NodeJS.ErrnoException).code === 'ENOENT';
      problems.push(
        missing
          ? `#${proof.issue} has no ledger. Run your tests with the okproof reporter, or run okproof ingest, first.`
          : `#${proof.issue}: ledger-${proof.issue}.json is not valid JSON. ${RERUN}`,
      );
      continue;
    }

    const stale = staleness(proof, ledger);
    if (stale) {
      problems.push(stale);
      continue;
    }
    const expectation = options.expect ?? resolveExpectation();
    const wrongBuild = ledgerBuildProblem(proof.issue, ledger, expectation);
    if (wrongBuild) problems.push(wrongBuild);
    const urlProblem = await verifyUrlProblem(dir, proof.issue, expectation);
    if (urlProblem) problems.push(urlProblem);
    // Verdict from the entries themselves, in the proof file's order.
    const entries = new Map(ledger.entries.map((e) => [e.id, e]));
    // The proof file sets the required level, never the ledger. Only a ledger rebuilt in this job
    // from its results can be credited with E4.
    const minLevel = options.minLevel ?? DEFAULT_MIN_LEVEL;
    // A committed ledger claiming E3 is credited with it only while the adversarial evidence is valid now.
    const fresh = injected ? undefined : await readAdversarial(dir, proof);
    const levelOf = (e: { verdict?: string; level?: unknown; id: string }): EvidenceLevel => (injected ? effectiveLevel(e, true) : committedLevel(e, fresh?.get(e.id)));
    const unmet = proof.criteria.filter((c) => {
      const e = entries.get(c.id);
      if (e?.verdict === 'met' || e?.verdict === 'insufficient') return levelOf(e) < requiredLevel(c, minLevel);
      return true;
    });
    if (unmet.length > 0) {
      for (const c of unmet) {
        const e = entries.get(c.id);
        const mappingAmbiguity = e && testngOtrMappingAmbiguity(e);
        const rowProblem = (message: string, verdict: Verdict, level?: EvidenceLevel, required?: EvidenceLevel, detail?: string) => {
          if (mappingAmbiguity && ['failed','flaky','unproven'].includes(verdict)) {
            message += ` ${mappingAmbiguity}.`;
            detail = mappingAmbiguity;
          }
          problems.push(message);
          options.observeRowProblem?.(message, c.id, verdict, level, required, detail);
        };
        if (e === undefined) {
          rowProblem(`#${proof.issue} criterion ${c.id} is untested: ${c.text}`, 'untested');
          continue;
        }
        switch (e.verdict) {
          case 'met':
          case 'insufficient': {
            const level = levelOf(e);
            const required = requiredLevel(c, minLevel);
            rowProblem(`#${proof.issue} criterion ${c.id} has E${level} evidence but requires E${required}: ${shortfall(c.id, e, level, required)}. ${c.text}`, 'insufficient', level, required);
            break;
          }
          case 'unproven': {
            if (mappingAmbiguity) {
              rowProblem(`#${proof.issue} criterion ${c.id} is unproven: ${c.text}`, e.verdict);
              break;
            }
            const advice = weakAssertionGuidance(e.tests, e.weak);
            const label = advice.recordedZeroOnly ? 'UNPROVEN (no assertions)' : 'UNPROVEN (insufficient assertion evidence)';
            rowProblem(`#${proof.issue} criterion ${c.id} is ${label}: ${advice.text}. ${c.text}`, e.verdict);
            break;
          }
          case 'wrong-build':
            if (!wrongBuild) rowProblem(`#${proof.issue} criterion ${c.id} is wrong-build: tested a different build. ${e.reason ?? ''} ${c.text}`.replace(/ +/g, ' '), e.verdict, undefined, undefined, e.reason);
            break;
          case 'partial':
            rowProblem(`#${proof.issue} criterion ${c.id} is partial: the test run looks incomplete, so nothing covers it. ${e.reason ?? ''} ${c.text}`.replace(/ +/g, ' '), e.verdict, undefined, undefined, e.reason);
            break;
          case 'failed': {
            const blockers = e.tests.filter((t) => t.status !== 'passed');
            if (blockers.length > 0 && blockers.every((t) => t.status === 'skipped')) {
              const count = blockers.length;
              const skipped = count === 1 ? 'a tagged test was skipped' : `${count} tagged tests were skipped`;
              rowProblem(`#${proof.issue} criterion ${c.id} is blocked: ${skipped}. Run the skipped ${count === 1 ? 'test' : 'tests'} to collect evidence. ${c.text}`, e.verdict);
            } else {
              rowProblem(`#${proof.issue} criterion ${c.id} is failed: ${c.text}`, e.verdict);
            }
            break;
          }
          case 'flaky':
          case 'untested':
            rowProblem(`#${proof.issue} criterion ${c.id} is ${e.verdict}: ${c.text}`, e.verdict);
            break;
          default:
            assertNever(e.verdict);
        }
      }
    } else {
      notes.push(`#${proof.issue}: ${proof.criteria.length}/${proof.criteria.length} criteria met`);
    }
    // Differential and revert-check results, when present, can fail a criterion the tests call met.
    for (const f of await techniqueFindings(dir, proof, options)) problems.push(f.message);
    if (options.requireRedFirst) for (const f of await redFirstFindings(dir, proof)) problems.push(f.message);
    {
      const m = await readManualEvidence(dir, proof, { warnExpiryDays: options.acceptManual ? manualExpiryWarningDays() : undefined });
      if (options.acceptManual) {
        problems.push(...m.problems);
        for (const n of m.notes) notes.push(`#${proof.issue}: ${n}`);
      } else if (m.present) notes.push(`#${proof.issue}: manual-${proof.issue}.json was ignored: manual evidence is not accepted here. Pass --accept-manual (or set OKPROOF_ACCEPT_MANUAL=1) to count it.`);
    }
    problems.push(...staleTagProblems(proof, ledger));
  }

  // A ledger with no proof file means a proof file was deleted.
  for (const f of options.ledgers ? [] : ledgerFiles) {
    const issue = f.slice('ledger-'.length, -'.json'.length);
    if (!seen.has(issue) && !proofFiles.some((p) => p === `${issue}.md`)) {
      problems.push(`#${issue} has a ledger but no proof file. If the proof file was deleted on purpose, delete ${f} too.`);
    }
  }
  return { ok: problems.length === 0, problems, notes };
}
