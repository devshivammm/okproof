// Runner-neutral core: turn test outcomes into ledgers, write them, and
// publish them. Every adapter (Playwright, JUnit, ...) ends here.
import { errorMessage } from './errors.js';
import { readFile, readdir } from 'node:fs/promises';
import { safeWriteFile } from './safe-write.js';
import { join } from 'node:path';
import { parseProof } from './proof.js';
import { buildLedger, renderLedgerMarkdown, testngOtrMappingAmbiguity, type Ledger, type TestOutcome } from './ledger.js';
import { publishToGitHub } from './github.js';
import { evaluateGate } from './gate.js';
import { sha256Hex } from './trust.js';
import { runIdentity } from './run-identity.js';
import { applyVerifyFile, criteriaHash, readVerifyFile } from './verify/ledger.js';
import { applyTechniques } from './techniques.js';
import { assessEnvOnly, type RunAssessment } from './build-identity.js';
import { readAdversarialDetailed, type EvidenceLevel } from './evidence.js';

export interface FinalizeOptions {
  /** Folder holding proof files. Default ".okproof". */
  dir?: string;
  /** Only check this issue's proof file. Default: every proof file in dir. */
  issue?: string;
  /** Post the ledger as a PR comment and job summary in GitHub Actions. Default true. */
  github?: boolean;
  /**
   * Treat a test whose assertion count is unknown as weak (unproven).
   * Default: true only when OKPROOF_STRICT_ASSERTIONS=1.
   */
  strictAssertions?: boolean;
  /** sha256 of the results file, recorded in each ledger as results_sha256. */
  resultsSha256?: string;
  /** Level required of a criterion whose proof line names none. Default E2. */
  minLevel?: EvidenceLevel;
  /** The .okproof/ folder is identical to the base branch (the Action sets it); with a results file this allows E4. */
  proofMatchesBase?: boolean;
  /** Which results files were read and where the run came from; written into each ledger. */
  ledgerExtra?: Pick<Ledger, 'results' | 'run'>;
  /** Issues the pull request links; each needs a proof file or the comment says "not proven" (same verdict as okproof gate). */
  requireIssues?: string[];
  /** Build identity and completeness of the results (assessRun). Default: environment only. */
  run?: RunAssessment;
}

export interface FinalizeResult {
  ledgers: Ledger[];
  /** Human-readable lines for the runner's output. */
  lines: string[];
}

export async function finalize(outcomes: TestOutcome[], options: FinalizeOptions = {}): Promise<FinalizeResult> {
  const dir = options.dir ?? '.okproof';
  let names: string[];
  try {
    names = await readdir(dir);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e;
    return { ledgers: [], lines: [`okproof: no proof folder at ${dir}, nothing to do`] };
  }
  const files = names.filter(
    (f) => f.endsWith('.md') && !f.startsWith('ledger-') && (!options.issue || f === `${options.issue}.md`),
  );
  const strict = options.strictAssertions ?? process.env.OKPROOF_STRICT_ASSERTIONS === '1';
  const run = options.run ?? assessEnvOnly();
  const ledgers: Ledger[] = [];
  const lines: string[] = [];
  for (const f of files) {
    const proofText = await readFile(join(dir, f), 'utf8');
    let proof;
    try {
      proof = parseProof(proofText);
    } catch (e) {
      // One malformed proof file must not stop the ledgers for the others; the gate reports it by file.
      lines.push(`okproof: ${f} skipped: ${errorMessage(e)}`);
      continue;
    }
    const { evidence: adversarial, ignored } = await readAdversarialDetailed(dir, proof, { acceptManual: process.env.OKPROOF_ACCEPT_MANUAL === '1' });
    for (const note of ignored) lines.push(`okproof #${proof.issue}: ${note}`);
    const ci = { resultsBound: options.resultsSha256 !== undefined, proofMatchesBase: options.proofMatchesBase === true };
    let ledger: Ledger = { ...buildLedger(proof, outcomes, { strictAssertions: strict, minLevel: options.minLevel, requireRedFirst: process.env.OKPROOF_REQUIRE_RED_FIRST === '1', adversarial, ci, run }), ...(options.resultsSha256 ? { results_sha256: options.resultsSha256 } : {}), proof_sha256: sha256Hex(proofText), run: runIdentity(), ...(options.ledgerExtra ?? {}) };
    // A criterion the verifier refuted (and replay confirmed) fails regardless of tests.
    const verified = await readVerifyFile(dir, ledger.issue);
    if (verified && verified.criteriaHash === criteriaHash(proof)) ledger = applyVerifyFile(ledger, verified);
    else if (verified) lines.push(`okproof #${ledger.issue}: verifier results are stale; re-run okproof verify or delete verify-${ledger.issue}.json (okproof gate will fail until then)`);
    ledger = await applyTechniques(ledger, dir, proof);
    ledgers.push(ledger);
    await safeWriteFile(join(dir, `ledger-${ledger.issue}.json`), JSON.stringify(ledger, null, 2));
    await safeWriteFile(join(dir, `ledger-${ledger.issue}.md`), renderLedgerMarkdown(ledger));
    const met = ledger.entries.filter((e) => e.verdict === 'met').length;
    const unproven = ledger.entries.filter((e) => e.verdict === 'unproven');
    const ambiguous = unproven.filter(e => testngOtrMappingAmbiguity(e)).length;
    const weak = unproven.length - ambiguous;
    const weakNote = (weak > 0 ? `, ${weak} unproven (no assertions)` : '') +
      (ambiguous > 0 ? `, ${ambiguous} unproven (ambiguous TestNG OTR mapping)` : '');
    const short = ledger.entries.filter((e) => e.verdict === 'insufficient').length;
    const levelNote = short > 0 ? `, ${short} below the required evidence level` : '';
    lines.push(`okproof #${ledger.issue}: ${met}/${ledger.entries.length} criteria met${weakNote}${levelNote}, ${ledger.proven ? 'proven' : 'not proven'}`);
  }
  if (options.github !== false && ledgers.length > 0) {
    const published = await publishToGitHub(ledgers, undefined, undefined, await evaluateGate(dir, { issue: options.issue, ledgers, minLevel: options.minLevel, checkNames: true, requireIssues: options.requireIssues }));
    if (published.comment !== 'skipped') lines.push(`okproof: pull request comment ${published.comment}`);
    else if (published.reason !== 'not running in GitHub Actions') {
      // As a warning annotation, so a comment left over from an earlier commit is not mistaken for this run's result.
      const reason = (published.reason ?? '').replace(/[\r\n]+/g, ' ');
      lines.push(`${process.env.GITHUB_ACTIONS === 'true' ? '::warning::' : ''}okproof: no PR comment (${reason})`);
    }
  }
  return { ledgers, lines };
}
