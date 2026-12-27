#!/usr/bin/env node
// Evidence levels (E0-E4, see README): --min-level <E0..E4> sets the level a criterion needs when its proof line names none (default E2);
// --proof-matches-base (ingest, and gate with --results) says .okproof/ is identical to the base branch, which allows E4.
// okproof check  [dir] [--issue-body <file> [--issue N]]
//                                 validate proof files and print each criterion's tag;
//                                 with --issue-body, fail if the issue's checkboxes differ

// okproof sync --issue <n> [--repo owner/name] [--body-file f] [--title t] [--check | --push] [dir]
//                                 write .okproof/<n>.md from the GitHub issue (or a body file);
//                                 with --check, change nothing and exit 1 if it would change
// okproof ingest <file|glob> [dir] | --results <file|glob>... [--dir <folder>...] [--lint [path|glob]]
//                                 build ledgers from JUnit XML or CTRF JSON (--format junit|ctrf); several files, globs and
//                                 several proof folders (one comment section each) are merged;
//                                 with --lint, tests lint finds weak count as asserting nothing
// okproof explain <issue>.<n> [--results <file|glob>...] [--json]   which tests claim a criterion and why it is in its state
// okproof suggest [--results <file|glob>...] [--tests <path>] [--json]   rank existing tests for untested criteria (advisory)
// Flags for check, gate and lint: --json (one machine-readable document, schema in docs/json-output.md); gate and ingest: --allow-quarantined, --tag-scope suite, --checks
// okproof gate   [dir] [--results <file> [--format junit|ctrf]] [--require-issues 142,143] [--allow-empty]
//                                 exit 1 unless every proof file has a fresh, fully met ledger;
//                                 with --results, ledgers are rebuilt in memory from the test results
//                                 and committed ledgers are ignored
// okproof lint   [--tests <path>] [--strict-relevance] [--max-claims N] [dir]  flag tagged tests that assert nothing or only trivially (exit 1); warn on tests unrelated to their criterion or claiming more than N criteria (default 3)
// okproof init [--issue N --title T] [--runner r] [--agents] [--workflow [--split]] [--hooks] [--yes]
// okproof draft --issue <n> --issue-body <file> [--runner r]   proof file and failing tagged test stubs from an issue
// okproof coverage-diff --base <ref> --lcov <file> [--min pct] [--branches] [--min-branches pct]  changed source lines no test ran
// okproof export --format csv|xray|stats|metadata <ledger.json|dir>...  traceability, reports and sharing summaries
//                                 scaffold .okproof/, and optionally CI and agent files; never overwrites
// okproof diff --base <ref> --test "<command>" --results <file> [--format junit|ctrf] [--timeout s] [--allow-preexisting] [dir]
//                                 differential proof: run the tests on the base and on HEAD; a test that passes on both proves nothing
// okproof revert-check --base <ref> --test "<command>" --results <file> [--issue N] [--max-runs n] [--allow-uncovered] [--mutate [--max-mutants n] [--allow-survivors]] [dir]
//                                 revert each changed source file and see which criteria's tests notice
// okproof report [--out file.html] <ledger.json|dir>...   one static HTML report from ledger files (history when several)
// okproof page [--out file.html] [--title t] <ledger.json|dir>...   one static proof page: criteria by run, with ledger digests
// okproof attestation verify <ledger.json> --repo owner/name   check a signed ledger with gh attestation verify
// okproof mcp [--allow-commands]     serve okproof to coding agents over MCP (stdio); the flag lets the agent run repro commands from findings
import { errorMessage } from './errors.js';
import { cliException, printCliError } from './cli-error.js';
import { cliCapabilities } from './cli-capabilities.js';
import { safeWriteFile } from './safe-write.js';
import { readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import type { Writable } from 'node:stream';
import { parseProof, compareToIssueBody, splitStableId, readProofFileSafe } from './proof.js';
import { FILE_SOURCES, githubSource } from './issue-sources.js';
import { syncProofFile, describeSync, issueCriteria } from './sync.js';
import type { LintRequest } from './trust.js';
import { runGate } from './gate-run.js';
import { runIngest } from './ingest-run.js';
import { runExplain } from './explain.js';
import { renderSuggestions, suggestTests } from './suggest.js';
import { parseTagScope, type TagScope } from './tag-scope.js';
import { CliUsageError, proofDirs, requireScalarValue, takeValues } from './args.js';
import { completeHelp } from './cli-usage.js';
import { parseIssueList, parseRequiredIssueList } from './gate.js';
import { parseCommits } from './build-identity.js';
// The verifier, the browser driver, the MCP server and the less used commands are loaded when their command runs,
// so `gate`, `ingest` and the agent hooks do not pay for them on every call.
import type { Effort } from './verify/model.js';
import type { Confirm } from './verify/run.js';
import type { collectHeaders as CollectHeaders } from './verify/safety.js';
import type { WaitUntil } from './driver/index.js';
import type { AuthOptions } from './verify/auth.js';
import { runCriteriaDiff } from './criteria-diff-cli.js';
import { runTamperCheck } from './tamper-cli.js';
import { runReviewCommand } from './review-cli.js';
import { runMatrixCommand } from './matrix-cli.js';
import { tableCriteriaBody } from './issue-table.js';
import { SPEC_FORMATS, renderSpecCriteria, scanSpecImport, validateSpecCriteria } from './specs/index.js';
import { norm as specNorm } from './specs/common.js';
import { runLintCommand } from './lint-cli.js';
import { runInit, RUNNERS, type Runner } from './init.js';
import { runManualCommand } from './manual-cli.js';
import { runDiffCommand, runRevertCommand, runRedFirstCommand } from './techcli.js';
import { DEFAULT_MIN_LEVEL, parseLevel, type EvidenceLevel } from './evidence.js';
import { doctorJson, repoFromRemote, runDoctor } from './doctor.js';
import { spawnSync } from 'node:child_process';
import { runReportCommand } from './report.js';
import { pushMissingCriteria } from './sync-push.js';
import { runMigrateIds } from './stable-ids.js';
import { RESULT_FORMATS } from './formats.js';
import { runTagHash } from './taghash.js';
import { runBriefCheckCli } from './brief-cli.js';
import { packageVersion } from './release-info.js';

const USAGE_ONE_LINE = 'Usage: okproof check [dir] [--dir d]... [--json] [--issue-body <file> [--issue N]] | okproof sync --issue <n> [--repo owner/name] [--body-file f] [--title t] [--table <heading> [--id-col ID] [--text-col Expected] | --from ears|openspec|speckit|spec] [--check | --push] [dir] | okproof tag-hash <id> [dir] | okproof migrate-ids [dir] [--tests <path|glob>] [--dry-run] | okproof ingest <junit.xml|ctrf.json|glob> [dir] | --results <file|glob>... [--dir d]... [--format junit|ctrf] [--lint [path|glob]] [--allow-quarantined] [--tag-scope suite] | okproof review --results <file|glob>... [--base <ref>] [--dir d]... [--json] | okproof criteria-diff --base <ref> [--json] [--allow-criteria-change] [dir] | okproof tamper-check --base <ref> [--json] [--allow-test-change] | okproof coverage-diff --base <ref> --lcov <lcov.info> [--min <percent>] [--branches] [--min-branches <percent>] [--report-only] [--json] | okproof gate [dir] [--results <junit.xml|ctrf.json> [--format junit|ctrf]] [--base <ref>] [--allow-criteria-change] [--allow-test-change] [--skip-criteria-check] [--skip-tamper-check] [--changed-only] [--require-base] [--refuse-committed-ledgers] [--require-new-tests-for-new-claims] [--tests-list <file>] [--exclude-lint-upgraded] [--override-requires-code-owner] [--require-issues 142,143] [--allow-empty] [--allow-survivors] [--require-red-first] [--accept-manual] [--lint [path|glob]] [--json] [--allow-quarantined] [--checks] | okproof lint [--tests <path|glob>] [--strict-relevance] [--max-claims N] [--json] [dir] | okproof explain <id> [--results <file|glob>...] [--json] | okproof suggest [--results <file|glob>...] [--tests <path>] [--json] | okproof init [--issue N --title T] [--runner playwright|junit|ctrf|vitest|jest|pytest] [--agents] [--workflow [--split]] [--hooks] [--yes] | okproof draft --issue <n> --issue-body <file> [--title t] [--runner vitest|jest|playwright|node|pytest] [--tests-out path] [--dry-run] [dir] | okproof diff --base <ref> --test "<command>" --results <file> [--format junit|ctrf] [--timeout s] [--allow-preexisting] [dir] | okproof revert-check --base <ref> --test "<command>" --results <file> [--issue N] [--max-runs n] [--allow-uncovered] [--mutate [--max-mutants n] [--allow-survivors]] [dir] | okproof red-first --base <ref> --test "<command>" --results <file> [--format junit|ctrf] [--timeout s] [--issue N] [dir] | okproof manual add --issue <n> --criterion <id> --tester <id> --result pass|fail --build <commit> [--date d] [--notes t] [--expires d] [--sign-key <file>] [dir] | okproof manual check [--issue <n>] [dir] | okproof verify-findings <file> [--base <ref>] [--allow-commands] [--blocking-severity high] | okproof brief-check <brief.md> [dir] [--strict] | okproof doctor [--repo owner/name] [--dir .okproof] [--check <job name>] [--no-network] [--json] | okproof report [--out file.html] <ledger.json|dir>... | okproof export --format csv|xray|stats|metadata [--out file] [--requirement-key "PROJ-{issue}"] <ledger.json|dir>... | okproof export --format metadata --preview | okproof attestation verify <ledger.json> --repo owner/name | okproof matrix --results <file|glob>... [--dir d]... [--json] [--html <file>] [--report-only] | okproof mcp [--allow-commands] | okproof verify --url <baseUrl> [--probes-only | --no-probes] [--no-variants] [--no-sequences] [--wait-until load|domcontentloaded|networkidle] [--max-steps n] [--budget-tokens n] [--model id] [--dry-run] [--read-only | --allow-destructive] [--allow-external-navigation] [--confirm 2of3] [--concurrency n] [--timeout seconds] [--storage-state f] [--header "Name: value"] [--login script] [--storage-state-b f] [--header-b "Name: value"] [--check-links] [--replay-only [--json [file]] [--variants]] [options]. okproof gate also takes --replays <file> and --require-replays. Any command that builds or checks ledgers also takes --min-level E0..E4 (default E2), --expect-commit <sha[,sha]>, --expect-url <origin> and --baseline <n|results file>; ingest and gate --results take --proof-matches-base';
/** The usage text, one command per line (the source string keeps commands apart with " | "). */
const USAGE = USAGE_ONE_LINE
  .replace('--from ears|openspec|speckit|spec]', '--from ears|openspec|speckit|spec [--strict-import]]')
  .replace(/^Usage: /, 'Usage:\n  ').replace(/ \| okproof /g, '\n  okproof ').replace(/\. okproof gate also takes/, '.\n\nokproof gate also takes').replace(/\. Any command that builds/, '.\n\nAny command that builds');
const argv = process.argv.slice(2);
const HELP_USAGE = completeHelp(USAGE);

/** The usage lines of one command (`okproof gate --help`, `okproof help gate`), or undefined for an unknown command. */
function commandUsage(usage: string, command: string): string | undefined {
  const lines = usage.split('\n').filter((l) => l.startsWith(`  okproof ${command} `) || l === `  okproof ${command}`);
  if (lines.length === 0) return undefined;
  const notes = usage.slice(usage.indexOf('\n\n') + 2).trim();
  const defaults = command === 'draft'
    ? '\n\nDefault stub paths: tests/okproof-<issue>.test.mjs (node), tests/test_okproof_<issue>.py (pytest), tests/okproof-<issue>.test.ts (vitest, jest, playwright). Use --tests-out to override.'
    : '';
  return `Usage:\n${lines.join('\n')}${defaults}${notes ? `\n\n${notes}` : ''}`;
}

const helpTarget = argv[1] === '--help' || argv[1] === '-h' ? 'help' : argv[1];
const helpFor = argv[0] === 'help' ? helpTarget : argv.slice(1).some((a) => a === '--help' || a === '-h') ? argv[0] : undefined;
if (argv[0] === '--help' || argv[0] === '-h' || (argv[0] === 'help' && helpFor === undefined)) {
  console.log(HELP_USAGE);
  await exitAfterOutput(0);
}
if (helpFor !== undefined && !helpFor.startsWith('-')) {
  const one = commandUsage(HELP_USAGE, helpFor);
  console.log(one ?? `Unknown command "${helpFor}".\n\n${HELP_USAGE}`);
  await exitAfterOutput(one === undefined ? 2 : 0);
}
if (argv[0] === '--version' || argv[0] === '-v' || argv[0] === 'version') {
  console.log(packageVersion());
  await exitAfterOutput(0);
}
if (argv[0] === 'capabilities') {
  if (argv.length !== 2 || argv[1] !== '--json') {
    console.error('Usage: okproof capabilities --json');
    await exitAfterOutput(2);
  }
  try {
    console.log(JSON.stringify(cliCapabilities(packageVersion(), HELP_USAGE)));
  } catch (e) {
    await exitAfterOutput(cliException('capabilities', true, e));
  }
  await exitAfterOutput(0);
}
const errorJsonCommands = new Set(['check', 'gate', 'explain']);
const wantsJsonError = argv.includes('--json') && errorJsonCommands.has(argv[0] ?? '');
function usageError(message: string): 2 {
  return printCliError(argv[0] ?? 'check', wantsJsonError, 'usage_error', message);
}
const JSON_COMMANDS = new Set(['check', 'gate', 'explain', 'suggest', 'matrix']);
// Keep compatibility with earlier versions that accepted global evidence flags on
// every command, but tell callers when an explicit flag cannot affect that command.
// Environment defaults are deliberately not recorded as explicit CLI requests.
const evidenceCommands = ['ingest', 'gate', 'explain', 'review', 'matrix'];
const lintCommands = ['ingest', 'gate', 'explain', 'lint'];
const POLICY_COMMANDS: Readonly<Record<string, readonly string[]>> = {
  '--strict-assertions': evidenceCommands,
  '--strict-relevance': lintCommands,
  '--max-claims': lintCommands,
  '--lint': ['ingest', 'gate', 'explain'],
  '--min-level': [...evidenceCommands, 'criteria-diff'],
  '--proof-matches-base': ['ingest', 'gate', 'review', 'matrix'],
  '--allow-quarantined': evidenceCommands,
  '--checks': ['gate'],
  '--tag-scope': evidenceCommands,
  '--expect-commit': [...evidenceCommands, 'mcp'],
  '--expect-url': [...evidenceCommands, 'mcp'],
  '--baseline': [...evidenceCommands, 'mcp'],
  '--tests': [...lintCommands, 'suggest', 'migrate-ids'],
  '--format': [...evidenceCommands, 'suggest', 'diff', 'revert-check', 'red-first', 'export'],
};
const explicitPolicyFlags = new Set<string>();
const lintRequest = (): LintRequest | undefined => (lintFlag === undefined ? undefined : { ...(typeof lintFlag === 'string' ? { tests: lintFlag } : tests !== undefined ? { tests } : {}), strictRelevance, ...(maxClaims !== undefined ? { maxClaims } : {}) });
let format: string | undefined;
let tests: string | undefined;
let strictAssertions = process.env.OKPROOF_STRICT_ASSERTIONS === '1';
let strictRelevance = false;
let maxClaims: number | undefined;
/** --lint [path]: true for bare --lint, a string for --lint=<path> or --lint <path>. */
let lintFlag: string | true | undefined;
let minLevelFlag: string | undefined = process.env.OKPROOF_MIN_LEVEL || undefined;
let proofMatchesBase = process.env.OKPROOF_PROOF_MATCHES_BASE === '1';
let jsonFlag = false;
let allowQuarantined = process.env.OKPROOF_ALLOW_QUARANTINED === '1';
let checksFlag = process.env.OKPROOF_CHECKS === '1';
let tagScopeFlag: string | undefined = process.env.OKPROOF_TAG_SCOPE || undefined;
// Standalone export, lint and doctor validate their own arguments before doing any I/O.
const commandOwnsArgs = argv[0] === 'export' || argv[0] === 'lint' || argv[0] === 'doctor' || argv[0] === 'results-receipt' || argv[0] === 'ci-diagnose';
const args: string[] = commandOwnsArgs ? [...argv] : [];
let commandArg = 0;
let requireIssuesFlag: string | undefined = process.env.OKPROOF_REQUIRE_ISSUES || undefined;
try {
  for (let i = 0; !commandOwnsArgs && i < argv.length; i++) {
    const a = argv[i]!;
    const scalar = (flag: string): string => {
      if (Object.hasOwn(POLICY_COMMANDS, flag)) explicitPolicyFlags.add(flag);
      return requireScalarValue(flag, a === flag ? argv[++i] : a.slice(flag.length + 1), a === flag);
    };
    // For ingest only: gate parses its own --require-issues.
    if (argv[0] === 'ingest' && (a === '--require-issues' || a.startsWith('--require-issues='))) {
      const value = scalar('--require-issues');
      parseRequiredIssueList(value);
      requireIssuesFlag = value;
    }
    else if (argv[i] === '--strict-assertions') { explicitPolicyFlags.add('--strict-assertions'); strictAssertions = true; }
    else if (argv[i] === '--strict-relevance') { explicitPolicyFlags.add('--strict-relevance'); strictRelevance = true; }
    else if (argv[i] === '--max-claims' || argv[i].startsWith('--max-claims=')) {
      explicitPolicyFlags.add('--max-claims');
      const raw = argv[i] === '--max-claims' ? argv[++i] : argv[i].slice('--max-claims='.length);
      if (raw === undefined || !/^[1-9]\d{0,5}$/.test(raw)) {
        await exitAfterOutput(usageError(`--max-claims needs a positive whole number. ${USAGE}`));
      }
      maxClaims = Number(raw);
    }
    else if (argv[i] === '--lint') {
      explicitPolicyFlags.add('--lint');
      // A following word that is not a flag is the test path or glob. Put the proof folder before --lint, or write --lint=<path>.
      const nxt = argv[i + 1];
      lintFlag = nxt !== undefined && !nxt.startsWith('-') ? argv[++i] : true;
    } else if (argv[i].startsWith('--lint=')) { explicitPolicyFlags.add('--lint'); lintFlag = argv[i].slice('--lint='.length) || true; }
    else if (a === '--min-level' || a.startsWith('--min-level=')) minLevelFlag = scalar('--min-level');
    else if (argv[i] === '--proof-matches-base') { explicitPolicyFlags.add('--proof-matches-base'); proofMatchesBase = true; }
    // verify, verify-findings and brief-check parse their own --json.
    else if (argv[i] === '--json' && JSON_COMMANDS.has(argv[0] ?? 'check')) jsonFlag = true;
    else if (argv[i] === '--allow-quarantined') { explicitPolicyFlags.add('--allow-quarantined'); allowQuarantined = true; }
    else if (argv[i] === '--checks') { explicitPolicyFlags.add('--checks'); checksFlag = true; }
    else if (a === '--tag-scope' || a.startsWith('--tag-scope=')) tagScopeFlag = scalar('--tag-scope');
    // Build identity and completeness (see build-identity.ts): flags set the env the library reads.
    else if (a === '--expect-commit' || a.startsWith('--expect-commit=')) {
      const value = scalar('--expect-commit');
      if (value.trim().toLowerCase() !== 'off' && parseCommits(value).length === 0) throw new Error('--expect-commit needs at least one commit.');
      process.env.OKPROOF_EXPECT_COMMIT = value;
    }
    else if (a === '--expect-url' || a.startsWith('--expect-url=')) process.env.OKPROOF_EXPECT_URL = scalar('--expect-url');
    else if (a === '--baseline' || a.startsWith('--baseline=')) process.env.OKPROOF_BASELINE = scalar('--baseline');
    else if (a === '--tests' || a.startsWith('--tests=')) tests = scalar('--tests');
    else if (a === '--format' || a.startsWith('--format=')) format = scalar('--format');
    else {
      if (args.length === 0) commandArg = i;
      args.push(argv[i]);
    }
  }
} catch (e) {
  await exitAfterOutput(usageError(errorMessage(e)));
}
// The GitHub Action sets these once (scripts/action-options.mjs); a command-line flag wins.
if (process.env.OKPROOF_STRICT_RELEVANCE === '1') strictRelevance = true;
if (maxClaims === undefined && /^[1-9]\d{0,5}$/.test(process.env.OKPROOF_MAX_CLAIMS ?? '')) maxClaims = Number(process.env.OKPROOF_MAX_CLAIMS);
if (lintFlag === undefined) {
  const fromEnv = process.env.OKPROOF_LINT;
  if (fromEnv !== undefined && fromEnv !== '' && fromEnv !== 'off') lintFlag = fromEnv === 'auto' ? true : fromEnv;
}

// okproof verify --url <baseUrl> [--issue N] [--dir .okproof] [--max-steps 15] [--model id] [--effort e] [--replay-only]
function flags(argv: string[]): Map<string, string | true> {
  const out = new Map<string, string | true>();
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    if (!a.startsWith('--')) continue;
    const eq = a.indexOf('=');
    if (eq !== -1) { out.set(a.slice(2, eq), a.slice(eq + 1)); continue; }
    const next = argv[i + 1];
    if (next === undefined || next.startsWith('--')) out.set(a.slice(2), true);
    else { out.set(a.slice(2), next); i++; }
  }
  return out;
}

/** The first flag in `f` that is not in `known`, as a CLI error message; undefined when all are known. A typo must fail, not be ignored. */
function unknownFlag(f: Map<string, string | true>, known: readonly string[], command: string): string | undefined {
  for (const k of f.keys()) if (!known.includes(k)) return `Unknown option --${k} for okproof ${command}. Run okproof --help for the options.`;
  return undefined;
}

const VERIFY_FLAGS = ['dir', 'issue', 'url', 'max-steps', 'budget-tokens', 'timeout', 'allow-external-navigation', 'wait-until', 'confirm', 'allow-destructive', 'read-only', 'concurrency', 'replay-only', 'dry-run', 'no-probes', 'probes-only', 'model', 'effort', 'strict-detectors', 'check-links', 'no-variants', 'no-sequences', 'variants', 'json', 'header', 'header-b', 'storage-state', 'storage-state-b', 'login'] as const;

/** --storage-state, --login and every --header 'Name: value'. Throws a message that never repeats a secret. */
function authFlags(list: string[], str: (k: string) => string | undefined, collectHeaders: typeof CollectHeaders): AuthOptions {
  const headers = collectHeaders(list, '--header');
  return { storageState: str('storage-state'), login: str('login'), ...(Object.keys(headers).length > 0 ? { headers } : {}) };
}

/** --storage-state-b and every --header-b 'Name: value': the second actor's own identity for the two-actors check. Undefined when neither is given. */
function authFlagsB(list: string[], str: (k: string) => string | undefined, collectHeaders: typeof CollectHeaders): AuthOptions | undefined {
  const headers = collectHeaders(list, '--header-b');
  const storageState = str('storage-state-b');
  if (storageState === undefined && Object.keys(headers).length === 0) return undefined;
  return { storageState, ...(Object.keys(headers).length > 0 ? { headers } : {}) };
}

async function runVerify(): Promise<number> {
  const { AnthropicModel, MISSING_KEY_MESSAGE } = await import('./verify/model.js');
  const { parseConfirm, planVerify, DEFAULT_CONFIRM, replayOnly, verify } = await import('./verify/run.js');
  const { setAllowExternalNavigationDefault, setReadOnlyDefault } = await import('./verify/actions.js');
  const { baseUrlWarning, collectHeaders, parseBudgetTokens, parseMaxSteps, parseTimeoutSeconds, validateBaseUrl } = await import('./verify/safety.js');
  const { DEFAULT_BUDGET_TOKENS } = await import('./verify/agent.js');
  const { runProbesCli } = await import('./verify/probe-cli.js');
  const { WAIT_UNTIL_VALUES } = await import('./driver/index.js');
  const { prepareAuth } = await import('./verify/auth.js');
  const f = flags(args.slice(1));
  const str = (k: string): string | undefined => (typeof f.get(k) === 'string' ? (f.get(k) as string) : undefined);
  const badFlag = unknownFlag(f, VERIFY_FLAGS, 'verify');
  if (badFlag) {
    console.error(badFlag);
    return 2;
  }
  let auth: AuthOptions;
  let authB: AuthOptions | undefined;
  try {
    // Check every explicit scalar occurrence before any authentication setup, even if a later flag repeats it.
    const valued = new Set(['--dir', '--issue', '--url', '--max-steps', '--budget-tokens', '--timeout', '--wait-until', '--confirm', '--concurrency', '--model', '--effort', '--header', '--header-b', '--storage-state', '--storage-state-b', '--login']);
    const list = args.slice(1);
    for (let i = 0; i < list.length; i++) {
      const a = list[i]!;
      const eq = a.indexOf('=');
      const flag = eq < 0 ? a : a.slice(0, eq);
      if (valued.has(flag)) requireScalarValue(flag, eq < 0 ? list[++i] : a.slice(eq + 1), eq < 0);
    }
    auth = authFlags(args.slice(1), str, collectHeaders);
    authB = authFlagsB(args.slice(1), str, collectHeaders);
    await prepareAuth(auth); // fail on a bad file or login script before anything else
    if (authB) await prepareAuth(authB);
  } catch (e) {
    console.error(errorMessage(e));
    return 2;
  }
  const dir = str('dir') ?? '.okproof';
  const issue = str('issue');
  const url = str('url');
  let maxSteps: number;
  let budgetTokens: number | undefined;
  let timeoutSeconds: number;
  try {
    if (url !== undefined) {
      validateBaseUrl(url, { label: '--url' });
      const warning = baseUrlWarning(url);
      if (warning) console.error(warning);
    } else if (f.has('url')) {
      throw new Error('--url needs a value: the http(s) base URL of the app.');
    }
    maxSteps = parseMaxSteps(f.has('max-steps') ? (str('max-steps') ?? '') : undefined);
    budgetTokens = parseBudgetTokens(f.has('budget-tokens') ? (str('budget-tokens') ?? '') : undefined);
    timeoutSeconds = parseTimeoutSeconds(f.has('timeout') ? (str('timeout') ?? '') : undefined);
  } catch (e) {
    console.error(errorMessage(e));
    return 2;
  }
  setAllowExternalNavigationDefault(f.get('allow-external-navigation') === true);
  let waitUntil: WaitUntil | undefined;
  if (f.has('wait-until')) {
    const w = str('wait-until');
    if (!w || !(WAIT_UNTIL_VALUES as readonly string[]).includes(w)) {
      console.error(`--wait-until must be one of: ${WAIT_UNTIL_VALUES.join(', ')}.`);
      return 2;
    }
    waitUntil = w as WaitUntil;
  }
  let confirm: Confirm | undefined;
  if (f.has('confirm')) {
    try {
      confirm = parseConfirm(str('confirm') ?? '');
    } catch (e) {
      console.error(errorMessage(e));
      return 2;
    }
  }
  // Read-only is the default in CI: a verifier pointed at a shared environment must not delete or pay for anything.
  const allowDestructive = f.get('allow-destructive') === true;
  setReadOnlyDefault(!allowDestructive && (f.get('read-only') === true || (process.env.CI === 'true' && f.get('read-only') !== 'false')));
  const concurrencyText = str('concurrency');
  const concurrency = concurrencyText === undefined ? 1 : Number(concurrencyText);
  if (!Number.isInteger(concurrency) || concurrency < 1 || concurrency > 8) {
    console.error(`--concurrency needs a whole number from 1 to 8, got "${concurrencyText}". The default is 1.`);
    return 2;
  }
  if (f.get('replay-only') !== true && typeof (globalThis as { WebSocket?: unknown }).WebSocket !== 'function' && f.get('dry-run') !== true) {
    console.error(`okproof verify needs Node 22 or later (this is Node ${process.versions.node}); its browser driver uses the global WebSocket. okproof check, ingest, gate and lint run on Node 20.`);
    return 2;
  }
  if (f.get('dry-run') === true) {
    for (const l of await planVerify({ dir, issue, maxSteps, budgetTokens: budgetTokens ?? DEFAULT_BUDGET_TOKENS, probes: f.get('no-probes') !== true, confirm: confirm ?? DEFAULT_CONFIRM })) console.log(l);
    return 0;
  }
  if (f.get('replay-only') === true) {
    let results: Awaited<ReturnType<typeof replayOnly>>;
    try {
      results = await replayOnly({ dir, issue, baseUrl: url, chrome: process.env.OKPROOF_CHROME, waitUntil, confirm, variants: f.get('variants') === true, authB, ...auth });
    } catch (e) {
      console.error(errorMessage(e));
      return 2;
    }
    if (results.length === 0) {
      console.error(`No repro files in ${dir}/repro. Run okproof verify first.`);
      return 2;
    }
    let reproduced = false;
    const jsonFlag = f.get('json');
    const say = jsonFlag === true ? (l: string) => console.error(l) : (l: string) => console.log(l);
    for (const r of results) {
      say(`${r.criterionId}: ${r.refused ? 'REFUSED (repro leaves the app origin)' : r.reproduced ? 'BUG REPRODUCED' : 'not reproduced'}`);
      for (const l of r.lines) say(`  ${l}`);
      reproduced ||= r.reproduced || r.refused === true;
    }
    if (jsonFlag !== undefined) {
      const payload = JSON.stringify({ at: new Date().toISOString(), results: results.map(({ file, sha256, criterionId, reproduced: rep, aborted, refused }) => ({ file, sha256, criterionId, reproduced: rep, ...(aborted ? { aborted } : {}), ...(refused ? { refused } : {}) })) }, null, 2);
      if (typeof jsonFlag === 'string') await safeWriteFile(jsonFlag, payload + '\n');
      else process.stdout.write(payload + '\n');
    }
    return reproduced ? 1 : 0;
  }
  if (!url) {
    console.error(`Name the app to test with --url <baseUrl>. ${USAGE}`);
    return 2;
  }
  const probesOnly = f.get('probes-only') === true;
  if (probesOnly || f.get('no-probes') !== true) {
    return runProbesCli({ dir, issue, url, auth, waitUntil, mode: probesOnly ? 'only' : 'first', model: str('model'), effort: str('effort') as Effort | undefined, maxSteps, strictDetectors: f.has('strict-detectors'), budgetTokens, checkLinks: f.get('check-links') === true, confirm, concurrency, variants: f.get('no-variants') !== true, sequences: f.get('no-sequences') !== true, authB, timeoutSeconds });
  }
  let model: InstanceType<typeof AnthropicModel>;
  try {
    model = new AnthropicModel({ model: str('model'), effort: str('effort') as Effort | undefined });
  } catch (e) {
    const message = errorMessage(e);
    console.error(message === MISSING_KEY_MESSAGE ? `${message}\nTo re-run saved repro scripts without a model, add --replay-only.` : message);
    return 2;
  }
  const runs = await verify({ dir, issue, baseUrl: url, model, maxSteps, budgetTokens, strictDetectors: f.has('strict-detectors'), checkLinks: f.get('check-links') === true, confirm, concurrency, waitUntil, variants: f.get('no-variants') !== true, timeoutSeconds, ...auth, log: (l) => console.log(l) });
  let refuted = false;
  for (const run of runs) {
    for (const r of run.results) {
      console.log(`${r.criterionId}: ${r.verdict}${r.repro ? ` (repro: ${r.repro})` : ''}`);
      const used = r.tokens ?? r.usage.input + r.usage.output;
      console.log(`  tokens: ${used}${r.budgetTokens ? ` of ${r.budgetTokens}` : ''} (input ${r.usage.input}, output ${r.usage.output}), ${r.steps} step${r.steps === 1 ? '' : 's'}`);
      if (r.outcome === 'budget') console.log('  stopped at the token budget, so the verdict is inconclusive. Raise --budget-tokens, or spend less with --max-steps or a smaller --model.');
      for (const x of r.findings) console.log(`  ${x.confirmed ? 'confirmed' : 'unconfirmed'} [${x.severity}] ${x.title}`);
      refuted ||= r.verdict === 'refuted';
    }
  }
  return refuted ? 1 : 0;
}
/** Arguments that are neither a flag nor the value of one of `valued`. */
function positional(list: string[], valued: string[]): string[] {
  const out: string[] = [];
  for (let i = 0; i < list.length; i++) {
    const a = list[i]!;
    if (!a.startsWith('--')) out.push(a);
    else if (valued.includes(a.slice(2))) i++;
  }
  return out;
}
/** okproof sync: parses its own flags because --check is a bare switch. */
async function runSync(): Promise<number> {
  const valued = new Set(['issue', 'repo', 'body-file', 'title', 'table', 'id-col', 'text-col', 'from', 'source', 'ref']);
  const v = new Map<string, string>();
  let check = false;
  let push = false;
  let strictImport = false;
  let positionalIds = process.env.OKPROOF_POSITIONAL_IDS === '1';
  const rest: string[] = [];
  const list = args.slice(1);
  for (let i = 0; i < list.length; i++) {
    const a = list[i]!;
    if (a === '--check') check = true;
    else if (a === '--push') push = true;
    else if (a === '--strict-import') strictImport = true;
    else if (a === '--positional-ids') positionalIds = true;
    else if (a.startsWith('--')) {
      const eq = a.indexOf('=');
      const k = eq === -1 ? a.slice(2) : a.slice(2, eq);
      if (!valued.has(k)) {
        console.error(`Unknown option ${a}. ${USAGE}`);
        return 2;
      }
      const val = eq === -1 ? list[++i] : a.slice(eq + 1);
      if (val === undefined) {
        console.error(`--${k} needs a value. ${USAGE}`);
        return 2;
      }
      v.set(k, val);
    } else rest.push(a);
  }
  const raw = v.get('issue');
  if (raw === undefined || !/^#?[1-9]\d{0,8}$/.test(raw)) {
    console.error(`Name the issue with --issue <positive number>. ${USAGE}`);
    return 2;
  }
  const issue = Number(raw.replace(/^#/, ''));
  const dir = rest[0] ?? '.okproof';
  // Checked before anything reaches the network: --push patches the GitHub issue, so a combination that is
  // going to be refused must be refused first.
  if (push && (v.has('table') || v.has('id-col') || v.has('text-col'))) {
    console.error(`--table builds criteria from a table, so it cannot be combined with --push. ${USAGE}`);
    return 2;
  }
  const from = v.get('from');
  if (strictImport && from === undefined) {
    console.error('--strict-import requires --from <format>.');
    return 2;
  }
  if (from !== undefined && !SPEC_FORMATS.includes(from)) {
    console.error(`--from: unknown format "${from}". Use one of: ${SPEC_FORMATS.join(', ')}. ${USAGE}`);
    return 2;
  }
  if (from !== undefined && (v.has('table') || v.has('id-col') || v.has('text-col'))) {
    console.error(`--from and --table are two ways to build criteria; use one. ${USAGE}`);
    return 2;
  }
  if (push && from !== undefined) {
    console.error(`--from builds criteria from a spec, so it cannot be combined with --push. ${USAGE}`);
    return 2;
  }
  if (push && (check || v.has('body-file'))) {
    console.error(`--push writes to the GitHub issue, so it cannot be combined with --check or --body-file. ${USAGE}`);
    return 2;
  }
  let title: string | undefined = v.get('title');
  let body: string;
  let updatedAt: string | undefined;
  const bodyFile = v.get('body-file');
  const srcName = v.get('source');
  let fromSource: Awaited<ReturnType<ReturnType<(typeof FILE_SOURCES)[string]>['read']>> | undefined;
  if (srcName !== undefined) {
    const make = Object.hasOwn(FILE_SOURCES, srcName) ? FILE_SOURCES[srcName] : undefined;
    if (!make || !v.get('ref')) {
      console.error(`--source takes one of ${Object.keys(FILE_SOURCES).join(', ')} and needs --ref <path>. ${USAGE}`);
      return 2;
    }
    try {
      fromSource = await make().read(v.get('ref')!);
    } catch (e) {
      console.error(`--source ${srcName}: ${(e as Error).message}`);
      return 2;
    }
  }
  if (fromSource) {
    title = title ?? fromSource.title;
    body = fromSource.body;
    updatedAt = fromSource.updatedAt;
  } else if (bodyFile !== undefined) {
    body = await readFile(bodyFile, 'utf8');
    if (title === undefined) {
      for (const line of body.split(/\r?\n/)) {
        const h = /^#{1,6}\s+(.+?)\s*#*\s*$/.exec(line);
        if (h && !/^acceptance criteria:?$/i.test(h[1]!)) {
          title = h[1];
          break;
        }
      }
    }
    if (title === undefined) {
      // Keep the title the proof file already has, if any.
      try {
        title = parseProof(await readFile(join(dir, `${issue}.md`), 'utf8')).title;
      } catch {
        title = `Issue #${issue}`;
      }
    }
  } else {
    const repo = v.get('repo') ?? process.env.GITHUB_REPOSITORY;
    if (!repo) {
      console.error(`Name the repository with --repo owner/name or GITHUB_REPOSITORY, or use --body-file. ${USAGE}`);
      return 2;
    }
    const fetched = await githubSource({
      repo,
      token: process.env.GITHUB_TOKEN || process.env.GH_TOKEN,
      apiUrl: process.env.GITHUB_API_URL,
    }).read(String(issue));
    title = title ?? fetched.title;
    body = fetched.body;
    updatedAt = fetched.updatedAt;
    if (push) {
      // Opt-in: append criteria only the proof file has to the issue, so the sync below keeps them.
      let mine: string[] = [];
      try {
        mine = parseProof(await readFile(join(dir, `${issue}.md`), 'utf8')).criteria.map((c) => c.text);
      } catch {
        /* no proof file yet: nothing to push */
      }
      const pushed = await pushMissingCriteria({ repo, issue, criteria: mine, token: process.env.GITHUB_TOKEN || process.env.GH_TOKEN, apiUrl: process.env.GITHUB_API_URL });
      body = pushed.body;
      for (const t of pushed.added) console.log(`  pushed to #${issue}: ${t}`);
    }
  }
  const tableHeading = v.get('table');
  if (tableHeading !== undefined || v.has('id-col') || v.has('text-col')) {
    try {
      body = tableCriteriaBody(body, { heading: tableHeading === '' ? undefined : tableHeading, idCol: v.get('id-col') ?? 'ID', textCol: v.get('text-col') ?? 'Expected' });
    } catch (e) {
      console.error(`--table: ${errorMessage(e)}`);
      return 2;
    }
  }
  const idNotes: string[] = [];
  if (from !== undefined) {
    try {
      const { criteria, omissions } = scanSpecImport(body, from);
      const skipped = omissions.filter((d) => d.kind === 'skipped').length;
      const unrecognized = omissions.length - skipped;
      const summary = [
        `Import summary: ${criteria.length} imported, ${skipped} skipped, ${unrecognized} unrecognized (${from}).`,
        ...omissions.map((d) => `  line ${d.line}: ${d.kind}: ${d.reason}`),
      ];
      if (strictImport && unrecognized > 0) summary.push('--strict-import: refusing to sync unrecognized requirement blocks.');
      // A large diagnostic can exceed the pipe buffer. Flush it before main exits, even on strict refusal.
      await new Promise<void>((resolve, reject) => process.stderr.write(summary.join('\n') + '\n', (e) => e ? reject(e) : resolve()));
      if (strictImport && unrecognized > 0) return 2;
      const list = validateSpecCriteria(criteria, from);
      body = renderSpecCriteria(list);
      // sync keeps the id a proof file already has for a criterion with the same text. Say so when the spec now implies another.
      let have: Map<string, string> | undefined;
      try {
        have = new Map(parseProof(await readFile(join(dir, `${issue}.md`), 'utf8')).criteria.flatMap((c) => (c.stableId ? [[specNorm(c.text), c.stableId] as [string, string]] : [])));
      } catch {
        /* no proof file yet, or one that will simply be rewritten */
      }
      for (const c of list) {
        const kept = have?.get(c.text);
        if (kept !== undefined && kept !== c.id) idNotes.push(`warning: the proof file keeps id "${kept}" for "${c.text.slice(0, 60)}", but the spec now implies "${c.id}". Tests keep using "${kept}". To adopt the spec's ids, delete ${join(dir, `${issue}.md`)}, run okproof sync again and re-tag the tests.`);
      }
    } catch (e) {
      console.error(`--from ${from}: ${errorMessage(e)}`);
      return 2;
    }
  }
  let result;
  try {
    result = await syncProofFile({ dir, issue, title, body, write: !check, issueUpdatedAt: updatedAt, stableIds: !positionalIds });
  } catch (e) {
    if (from !== undefined && /duplicate criterion id/.test(errorMessage(e))) {
      console.error(`--from ${from}: ${errorMessage(e)} The spec's ids shifted (a criterion was inserted or renumbered) while the proof file keeps the ids it already had. Delete ${join(dir, `${issue}.md`)}, run okproof sync again and re-tag the tests.`);
      return 2;
    }
    throw e;
  }
  for (const n of idNotes) console.error(n);
  const { lines, warnings } = describeSync(issue, result, !check);
  for (const l of lines) console.log(l);
  for (const w of warnings) console.error(w);
  if (check && result.changed) {
    console.error(`proof file is out of date with issue #${issue}; review changes, then rerun the same sync command without --check`);
    return 1;
  }
  return 0;
}
/** okproof init: scaffold proof files, CI and agent files. --yes lets --hooks change an existing .claude/settings.json; init never prompts. */
async function runInitCmd(): Promise<number> {
  const f = flags(args.slice(1));
  const str = (k: string): string | undefined => (typeof f.get(k) === 'string' ? (f.get(k) as string) : undefined);
  for (const k of ['issue', 'title', 'runner']) {
    if (f.get(k) === true) {
      console.error(`--${k} needs a value. ${USAGE}`);
      return 2;
    }
  }
  const runner = str('runner');
  if (runner !== undefined && !(RUNNERS as readonly string[]).includes(runner)) {
    console.error(`Unknown --runner "${runner}". Use one of: ${RUNNERS.join(', ')}.`);
    return 2;
  }
  if (f.get("split") === true && f.get("workflow") !== true) {
    console.error(`--split needs --workflow. ${USAGE}`);
    return 2;
  }
  try {
    const result = await runInit({
      cwd: process.cwd(),
      issue: str('issue')?.replace(/^#/, ''),
      title: str('title'),
      runner: runner as Runner | undefined,
      agents: f.get('agents') === true,
      workflow: f.get('workflow') === true,
      split: f.get('split') === true,
      hooks: f.get('hooks') === true,
      yes: f.get('yes') === true,
    });
    for (const l of result.lines) console.log(l);
    return 0;
  } catch (e) {
    console.error(errorMessage(e));
    return 2;
  }
}
/** okproof doctor: read-only checks of CODEOWNERS, branch protection, .gitignore and workflows. */
async function runDoctorCmd(): Promise<number> {
  const { values } = parseArgs({
    args: args.slice(1),
    allowPositionals: false,
    options: {
      repo: { type: 'string' },
      dir: { type: 'string' },
      check: { type: 'string' },
      'no-network': { type: 'boolean' },
      json: { type: 'boolean' },
    },
  });
  for (const key of ['repo', 'dir', 'check'] as const) {
    const value = values[key];
    if (value !== undefined && value.trim() === '') throw new Error(`--${key} needs a nonempty value.`);
  }
  let repo = values.repo;
  if (repo === undefined && values['no-network'] !== true) {
    const r = spawnSync('git', ['remote', 'get-url', 'origin'], { encoding: 'utf8' });
    if (r.status === 0) repo = repoFromRemote(r.stdout);
  }
  const result = await runDoctor({
    cwd: process.cwd(),
    dir: values.dir,
    check: values.check,
    repo: values['no-network'] === true ? undefined : repo,
    token: process.env.GITHUB_TOKEN || process.env.GH_TOKEN,
    apiUrl: process.env.GITHUB_API_URL,
    browserPath: process.env.OKPROOF_CHROME,
  });
  if (values.json === true) console.log(JSON.stringify(doctorJson(result), null, 2));
  else for (const l of result.lines) console.log(l);
  return result.ok ? 0 : 1;
}
const cmd = args[0] ?? 'check';
for (const flag of explicitPolicyFlags) {
  // Manual check validates recorded build commits, unlike manual add.
  if (flag === '--expect-commit' && cmd === 'manual' && args[1] === 'check') continue;
  if (!POLICY_COMMANDS[flag]?.includes(cmd)) console.error(`okproof: ${flag} has no effect on okproof ${cmd}. Run okproof ${cmd} --help for applicable options.`);
}

/** The --min-level flag (or OKPROOF_MIN_LEVEL) as a level; throws a message for a bad value. */
function minLevel(): EvidenceLevel {
  if (minLevelFlag === undefined) return DEFAULT_MIN_LEVEL;
  try {
    return parseLevel(minLevelFlag);
  } catch (e) {
    throw new CliUsageError(errorMessage(e));
  }
}

/** The --tag-scope flag (or OKPROOF_TAG_SCOPE); throws a message for a bad value. */
function tagScope(): TagScope {
  try {
    return parseTagScope(tagScopeFlag);
  } catch (e) {
    throw new CliUsageError(errorMessage(e));
  }
}

/** Issues the pull request links (ingest --require-issues, or OKPROOF_REQUIRE_ISSUES from the Action). */
function requireIssues(): string[] {
  return requireIssuesFlag === undefined ? [] : parseIssueList(requireIssuesFlag);
}

async function main(): Promise<number> {
  if (cmd === 'check') {
    const dirFlags = takeValues(args.slice(1), 'dir');
    const f = flags(dirFlags.rest);
    const value = (k: string): string | undefined => (typeof f.get(k) === 'string' ? (f.get(k) as string) : undefined);
    const badFlag = unknownFlag(f, ['issue-body', 'issue'], 'check');
    if (badFlag) {
      return usageError(badFlag);
    }
    const bodyFile = value('issue-body');
    if (f.has('issue-body') && !bodyFile) {
      return usageError(`--issue-body needs a file holding the issue text. ${USAGE}`);
    }
    if (f.has('issue') && !value('issue')) {
      return usageError('--issue needs an issue number value.');
    }
    if (f.has('issue') && bodyFile === undefined) {
      return usageError('--issue requires --issue-body.');
    }
    const positions = positional(dirFlags.rest, ['issue-body', 'issue']);
    if (positions.length > 1) {
      return usageError('Unexpected extra positional proof directory. Use repeated --dir flags to check several directories.');
    }
    const dirs = proofDirs(dirFlags.values, positions[0]);
    const proofs = [];
    const doc: { schemaVersion: number; command: string; ok: boolean; dirs: unknown[]; drift?: unknown } = { schemaVersion: 1, command: 'check', ok: true, dirs: [] };
    const say = (line: string): void => {
      if (!jsonFlag) console.log(line);
    };
    for (const dir of dirs) {
      const inDir = [];
      for (const name of (await readdir(dir)).filter((n) => n.endsWith('.md') && !n.startsWith('ledger-')).sort()) {
        const read = await readProofFileSafe(join(dir, name));
        if ('skipped' in read) {
          console.error(`${JSON.stringify(join(dir, name))}: not read, it ${read.skipped}.`);
          return 2;
        }
        const proof = parseProof(read.text);
        proofs.push(proof);
        inDir.push({ issue: proof.issue, title: proof.title, criteria: proof.criteria.map((c) => ({ id: c.id, text: c.text, ...(c.level !== undefined ? { level: c.level } : {}) })) });
        say(`#${proof.issue} ${proof.title}`);
        if (proof.ticked?.length) console.error(`note: #${proof.issue} has ${proof.ticked.length} criterion line${proof.ticked.length === 1 ? '' : 's'} ticked by hand ([x]); the tick is ignored. Only a passing tagged test proves a criterion.`);
        for (const c of proof.criteria) say(`  [okproof:${c.id}] ${c.text}${c.level !== undefined ? ` (requires E${c.level})` : ''}`);
      }
      doc.dirs.push({ dir, proofs: inDir });
    }
    if (bodyFile === undefined) {
      if (jsonFlag) console.log(JSON.stringify(doc));
      return 0;
    }
    const wanted = value('issue');
    const target = wanted ? proofs.find((p) => p.issue === wanted.replace(/^#/, '')) : proofs.length === 1 ? proofs[0] : undefined;
    if (!target) {
      return usageError(wanted ? `No proof file for issue #${wanted.replace(/^#/, '')} in ${dirs.join(', ')}.` : `${proofs.length} proof files in ${dirs.join(', ')}: say which one the issue body belongs to with --issue <number>.`);
    }
    const drift = compareToIssueBody(target, await readFile(bodyFile, 'utf8'), (b) => issueCriteria(b).map((t) => splitStableId(t).text));
    const same = drift.onlyInIssue.length === 0 && drift.onlyInProof.length === 0;
    if (jsonFlag) {
      doc.ok = same;
      doc.drift = { issue: target.issue, onlyInIssue: drift.onlyInIssue, onlyInProof: drift.onlyInProof };
      console.log(JSON.stringify(doc));
      return same ? 0 : 1;
    }
    if (same) {
      console.log(`#${target.issue}: proof file matches the issue body.`);
      return 0;
    }
    console.error(`#${target.issue}: proof file and issue body disagree.`);
    for (const t of drift.onlyInIssue) console.error(`  in the issue, missing from the proof file: ${t}`);
    for (const t of drift.onlyInProof) console.error(`  in the proof file, missing from the issue: ${t}`);
    return 1;
  }
  if (cmd === 'sync') return runSync();
  if (cmd === 'tag-hash') return runTagHash(args.slice(1));
  if (cmd === 'migrate-ids') return runMigrateIds([...args.slice(1), ...(tests === undefined ? [] : [`--tests=${tests}`])]);
  if (cmd === 'ingest') {
    if (format !== undefined && !(RESULT_FORMATS as readonly string[]).includes(format)) {
      console.error(`Unknown --format "${format}". Use junit, ctrf, trx, tap, cucumber, jest, allure or playwright-json; explicit experimental testng-otr or junit-otr, nunit, cucumber-messages, go-json or robot-json are also supported. ${USAGE}`);
      return 2;
    }
    return runIngest(args.slice(1), {
      format,
      strictAssertions,
      lint: lintRequest(),
      minLevel: minLevel(),
      proofMatchesBase,
      tagScope: tagScope(),
      requireIssues: requireIssues(),
      allowQuarantined,
      // The GitHub Action sets this when its `comment` input is false.
      noComment: process.env.OKPROOF_NO_COMMENT === '1',
      // The GitHub Action sets this when its `reviewer-table` input is true.
      ...(process.env.OKPROOF_REVIEWER_COMMENT === '1' ? { reviewerTable: { base: process.env.OKPROOF_REVIEW_BASE || undefined } } : {}),
    });
  }
  if (cmd === 'gate') {
    return runGate(args.slice(1), { format, strictAssertions, lint: lintRequest(), minLevel: minLevel(), proofMatchesBase, tagScope: tagScope(), allowQuarantined, json: jsonFlag, checks: checksFlag });
  }
  if (cmd === 'lint') return runLintCommand(argv.filter((_, i) => i !== commandArg));
  if (cmd === 'explain') return runExplain(args.slice(1), { format, strictAssertions, lint: lintRequest(), tagScope: tagScope(), allowQuarantined, minLevel: minLevel(), json: jsonFlag });
  if (cmd === 'suggest') {
    const r = takeValues(args.slice(1), 'results');
    const d = takeValues(r.rest, 'dir');
    const m = takeValues(d.rest, 'max');
    const maxText = m.values[0];
    const max = maxText === undefined ? 3 : Number(maxText);
    if (!Number.isInteger(max) || max < 1 || max > 20) {
      console.error(`--max needs a whole number from 1 to 20. ${USAGE}`);
      return 2;
    }
    const out = await suggestTests({ dirs: proofDirs(d.values, m.rest.filter((a) => !a.startsWith('--'))[0]), results: r.values, tests, max, format });
    if (jsonFlag) console.log(JSON.stringify({ schemaVersion: 1, command: 'suggest', ...out }));
    else for (const line of renderSuggestions(out)) console.log(line);
    return 0;
  }
  if (cmd === 'criteria-diff') return runCriteriaDiff(args.slice(1), minLevel());
  if (cmd === 'tamper-check') return runTamperCheck(args.slice(1));
  if (cmd === 'coverage-diff') return (await import('./coverage-diff.js')).runCoverageDiff(args.slice(1));
  if (cmd === 'review') return runReviewCommand(args.slice(1), format, jsonFlag, { minLevel: minLevel(), proofMatchesBase, tagScope: tagScope(), allowQuarantined, strictAssertions });
  if (cmd === 'matrix') return runMatrixCommand(args.slice(1), format, jsonFlag, { minLevel: minLevel(), proofMatchesBase, tagScope: tagScope(), allowQuarantined, strictAssertions });
  if (cmd === 'diff') return runDiffCommand(args.slice(1), format);
  if (cmd === 'revert-check') return runRevertCommand(args.slice(1), format);
  if (cmd === 'manual') return runManualCommand(args.slice(1));
  if (cmd === 'red-first') return runRedFirstCommand(args.slice(1), format);
  if (cmd === 'mcp') {
    const allowCommands = args.includes('--allow-commands') || process.env.OKPROOF_MCP_ALLOW_COMMANDS === '1';
    const { startMcpServer } = await import('./mcp/server.js');
    await startMcpServer(process.stdin, process.stdout, { allowCommands });
    return 0;
  }
  if (cmd === 'verify') return runVerify();
  if (cmd === 'verify-findings') return (await import('./findings-cli.js')).runVerifyFindingsCli(args.slice(1));
  if (cmd === 'brief-check') return runBriefCheckCli(args.slice(1));
  if (cmd === 'init') return runInitCmd();
  if (cmd === 'draft') return (await import('./draft.js')).runDraftCommand(args.slice(1));
  if (cmd === 'doctor') return runDoctorCmd();
  if (cmd === 'ci-diagnose') return (await import('./ci-diagnose.js')).runCiDiagnose(args.slice(1));
  if (cmd === 'report') return runReportCommand(args.slice(1));
  if (cmd === 'export') return (await import('./export.js')).runExportCommand(args.slice(1));
  if (cmd === 'page') return (await import('./proof-page.js')).runPageCommand(args.slice(1));
  if (cmd === 'harden') return (await import('./harden.js')).runHardenCommand(args.slice(1));
  if (cmd === 'results-receipt') return (await import('./results-receipt.js')).runResultsReceiptCommand(args.slice(1));
  if (cmd === 'attestation') return (await import('./attestation.js')).runAttestationCommand(args.slice(1));
  console.error(`Unknown command "${cmd}". ${USAGE}`);
  return 2;
}

function flushPendingOutput(stream: Writable): Promise<Error | undefined> {
  if (stream.errored) return Promise.resolve(stream.errored);
  if (stream.destroyed || stream.writableEnded) return Promise.resolve(new Error('Output stream closed before flushing'));
  if (stream.writableLength === 0) return Promise.resolve(undefined);
  return new Promise((resolve) => {
    // A zero-length write adds no bytes. Its callback is ordered behind
    // queued writes, including a large document on an asynchronous pipe.
    const onError = (error: Error): void => resolve(error);
    stream.once('error', onError);
    stream.write('', (error) => {
      // The error event follows an errored write callback; keep its listener.
      if (error) onError(error);
      else {
        stream.off('error', onError);
        resolve(stream.errored ?? (stream.destroyed ? new Error('Output stream closed before flushing') : undefined));
      }
    });
  });
}

async function exitAfterOutput(code: number): Promise<never> {
  const [stdoutError, stderrError] = await Promise.all([
    flushPendingOutput(process.stdout),
    flushPendingOutput(process.stderr),
  ]);
  const outputError = stdoutError ?? stderrError;
  if (outputError && !stderrError && !process.stderr.destroyed) {
    console.error(`okproof: could not finish writing command output: ${errorMessage(outputError)}`);
    await flushPendingOutput(process.stderr);
  }
  // Keep the CLI's explicit shutdown and the command's nonzero result.
  process.exit(outputError && code === 0 ? 2 : code);
}

main().then(
  exitAfterOutput,
  (err: Error) => {
    return exitAfterOutput(cliException(cmd, wantsJsonError, err));
  },
);
