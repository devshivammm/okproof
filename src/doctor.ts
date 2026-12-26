// okproof doctor: read-only checks that the repository actually protects what
// okproof relies on. okproof cannot enforce CODEOWNERS or required reviews; they
// are the real control (docs/trust.md). doctor looks at the working tree and, with
// a repository name, reads branch protection through the GitHub API (GET only; a
// token is optional and is never printed or written anywhere).
import { alternateCiClaim } from './ci.js';
import { errorMessage } from './errors.js';
import { constants } from 'node:fs';
import { access, lstat, readFile, readdir } from 'node:fs/promises';
import { join, parse, resolve, sep } from 'node:path';
import { apiBase } from './github.js';
import { globMatch } from './lint.js';

export type Level = 'pass' | 'warn' | 'fail';
type DoctorStatus = 'passed' | 'failed' | 'skipped' | 'unavailable';
type DoctorCategory = 'configuration' | 'permissions' | 'network';
type DoctorCheckId = 'codeowners' | 'gitignore' | 'workflow' | 'workflow-checks' | 'workflow-labeled'
  | 'base' | 'shallow-guards' | 'fetch-depth' | 'github' | 'required-check' | 'codeowner-review' | 'browser-path' | 'ci-identity';

const SEVERITY = { pass: 'info', warn: 'warning', fail: 'error' } as const;

export interface DoctorCheck {
  level: Level;
  /** Short stable id such as "codeowners". */
  id: DoctorCheckId;
  message: string;
  category: DoctorCategory;
  status: DoctorStatus;
  remediation: string | null;
}

function check(
  id: DoctorCheckId,
  level: Level,
  message: string,
  remediation: string | null = null,
  category: DoctorCategory = 'configuration',
  status: DoctorStatus = level === 'pass' ? 'passed' : 'failed',
): DoctorCheck {
  return { id, level, message, category, status, remediation };
}

export interface DoctorOptions {
  /** Repository root. Default ".". */
  cwd?: string;
  /** Proof folder, relative to cwd. Default ".okproof". */
  dir?: string;
  /** owner/name. Without it the GitHub checks are skipped with a warning. */
  repo?: string;
  /** Read-only token (optional; public data needs none, branch protection needs admin read). */
  token?: string;
  /** Required status check name. Default: any check whose name contains "okproof" or "prove". */
  check?: string;
  apiUrl?: string;
  fetchImpl?: typeof fetch;
  /** Explicit browser setting to inspect as metadata only. Does not start the browser. */
  browserPath?: string;
}

export interface DoctorResult {
  checks: DoctorCheck[];
  /** False when any check failed. */
  ok: boolean;
  lines: string[];
}

export function doctorJson(result: DoctorResult) {
  return {
    schemaVersion: 1 as const,
    command: 'doctor' as const,
    ok: result.ok,
    checks: result.checks.map(({ id, level, message, category, status, remediation }) => ({
      id, severity: SEVERITY[level], status, category, message, remediation,
    })),
  };
}

const MAX_BYTES = 1_000_000;

async function readText(path: string): Promise<string | undefined> {
  try {
    const text = await readFile(path, 'utf8');
    return text.length > MAX_BYTES ? undefined : text;
  } catch {
    return undefined;
  }
}

// ---------------------------------------------------------------------------
// Pattern matching shared by CODEOWNERS and .gitignore. No regular expression is built from input.

/** Does a CODEOWNERS / .gitignore pattern match `path` (relative, "/" separated)? */
export function patternMatches(pattern: string, path: string): boolean {
  let p = pattern.trim();
  if (p === '') return false;
  const dirOnly = p.endsWith('/');
  if (dirOnly) p = p.slice(0, -1);
  let anchored = false;
  if (p.startsWith('/')) {
    anchored = true;
    p = p.slice(1);
  } else if (p.includes('/')) anchored = true;
  if (p === '') return false;
  const glob = anchored ? p : `**/${p}`;
  try {
    // A pattern may name the file itself, or a directory above it.
    if (!dirOnly && globMatch(glob, path)) return true;
    return globMatch(`${glob}/**`, path);
  } catch {
    return false;
  }
}

interface Rule {
  pattern: string;
  owners: string[];
}

function codeownersRules(text: string): Rule[] {
  const rules: Rule[] = [];
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (line === '' || line.startsWith('#')) continue;
    const parts = line.split(/\s+/);
    const hash = parts.findIndex((x) => x.startsWith('#'));
    const owners = (hash === -1 ? parts.slice(1) : parts.slice(1, hash)).filter((o) => o.startsWith('@') || o.includes('@'));
    rules.push({ pattern: parts[0]!, owners });
  }
  return rules;
}

/** Owners of `path` under CODEOWNERS rules: the last matching rule wins. undefined when no rule matches. */
export function ownersOf(rules: Rule[], path: string): string[] | undefined {
  let hit: Rule | undefined;
  for (const r of rules) if (patternMatches(r.pattern, path)) hit = r;
  return hit?.owners;
}

/** Is `path` ignored under .gitignore text (last match wins, "!" negates)? */
export function isIgnored(gitignore: string, path: string): boolean {
  let ignored = false;
  for (const raw of gitignore.split(/\r?\n/)) {
    const line = raw.trim();
    if (line === '' || line.startsWith('#')) continue;
    const negate = line.startsWith('!');
    if (patternMatches(negate ? line.slice(1) : line, path)) ignored = !negate;
  }
  return ignored;
}

// ---------------------------------------------------------------------------
// Local checks

async function checkCodeowners(cwd: string, dir: string, out: DoctorCheck[]): Promise<void> {
  let text: string | undefined;
  let where = '';
  for (const rel of ['.github/CODEOWNERS', 'CODEOWNERS', 'docs/CODEOWNERS']) {
    text = await readText(join(cwd, rel));
    if (text !== undefined) {
      where = rel;
      break;
    }
  }
  if (text === undefined) {
    out.push(check('codeowners', 'fail', `No CODEOWNERS file. Add .github/CODEOWNERS with "/${dir}/ @your-team" so criteria cannot change without review.`, `Add .github/CODEOWNERS with "/${dir}/ @your-team".`));
    return;
  }
  const probe = `${dir}/probe.md`;
  const owners = ownersOf(codeownersRules(text), probe);
  if (owners === undefined) out.push(check('codeowners', 'fail', `${where} has no rule covering ${dir}/. Add "/${dir}/ @your-team".`, `Add "/${dir}/ @your-team" to ${where}.`));
  else if (owners.length === 0) out.push(check('codeowners', 'fail', `${where}: the rule matching ${dir}/ names no owner, which leaves it unowned.`, `Name an owner for ${dir}/ in the matching ${where} rule.`));
  else out.push(check('codeowners', 'pass', `${where} covers ${dir}/ (${owners.join(' ')}).`));
}

async function checkGitignore(cwd: string, dir: string, out: DoctorCheck[]): Promise<void> {
  const text = (await readText(join(cwd, '.gitignore'))) ?? '';
  const paths = [`${dir}/ledger-1.json`, `${dir}/ledger-1.md`];
  const missing = paths.filter((p) => !isIgnored(text, p));
  if (missing.length === 0) out.push(check('gitignore', 'pass', `.gitignore ignores ${dir}/ledger-* (ledgers are rebuilt from test results, never trusted from git).`));
  else out.push(check('gitignore', 'warn', `.gitignore does not ignore ${missing.map((m) => m.replace('1', '*')).join(', ')}. Committed ledgers can be written by hand; add "${dir}/ledger-*" to .gitignore.`, `Add "${dir}/ledger-*" to .gitignore.`));
}

/** Lines of the `with:` block of the step that starts at `usesLine` (same step only). */
function withBlock(lines: string[], usesLine: number): string[] {
  const indent = (s: string): number => s.length - s.trimStart().length;
  const stepIndent = indent(lines[usesLine]!);
  const block: string[] = [];
  let inWith = false;
  let withIndent = 0;
  for (let i = usesLine + 1; i < lines.length; i++) {
    const l = lines[i]!;
    if (l.trim() === '' || l.trim().startsWith('#')) continue;
    const ind = indent(l);
    if (!inWith) {
      // Another step (a "- " at or left of the step key) ends the search.
      if (ind < stepIndent || (ind === stepIndent && l.trimStart().startsWith('- '))) break;
      if (l.trim() === 'with:' || l.trim().startsWith('with:')) {
        inWith = true;
        withIndent = ind;
      }
      continue;
    }
    if (ind <= withIndent) break;
    block.push(l.trim());
  }
  return block;
}

const keyOf = (line: string): string => line.slice(0, line.indexOf(':')).trim();
const valueOf = (line: string): string => line.slice(line.indexOf(':') + 1).trim().replace(/^['"]|['"]$/g, '');

/** The text of the `pull_request:` trigger block (its lines up to the next key at the same or lower indent), or undefined when the workflow has none. */
function pullRequestTrigger(lines: string[]): string | undefined {
  const indent = (x: string): number => x.length - x.trimStart().length;
  for (let i = 0; i < lines.length; i++) {
    const m = /^(\s*)pull_request(?:_target)?\s*:(.*)$/.exec(lines[i]!);
    if (!m) continue;
    const base = m[1]!.length;
    const block = [m[2]!];
    for (let j = i + 1; j < lines.length; j++) {
      const l = lines[j]!;
      if (l.trim() === '' || l.trim().startsWith('#')) continue;
      if (indent(l) <= base) break;
      block.push(l);
    }
    return block.join('\n');
  }
  return undefined;
}

/** Warnings for a workflow that uses the Action but cannot publish a check run or read the criteria-change label override. */
export function workflowCapabilityChecks(name: string, text: string): DoctorCheck[] {
  const out: DoctorCheck[] = [];
  if (/^\s*checks\s*:\s*write\b/m.test(text)) out.push(check('workflow-checks', 'pass', `${name}: has checks: write, so the Action can publish a check run.`, null, 'permissions'));
  else out.push(check('workflow-checks', 'warn', `${name}: no "checks: write" permission, so the Action falls back to the job summary instead of a check run. Add "checks: write" under the job's permissions.`, 'Add "checks: write" to the job permissions.', 'permissions'));
  const trigger = pullRequestTrigger(text.split(/\r?\n/));
  if (trigger !== undefined) {
    if (/\blabeled\b/.test(trigger) && /\bunlabeled\b/.test(trigger)) out.push(check('workflow-labeled', 'pass', `${name}: runs on labeled and unlabeled, so the okproof-criteria-change label override takes effect at once.`));
    else out.push(check('workflow-labeled', 'warn', `${name}: the pull_request trigger does not list labeled and unlabeled, so the okproof-criteria-change label override is ignored until the next push. Use "types: [opened, synchronize, reopened, labeled, unlabeled]".`, 'Add labeled and unlabeled to the pull_request trigger types.'));
  }
  return out;
}

async function checkWorkflows(cwd: string, out: DoctorCheck[]): Promise<void> {
  let names: string[] = [];
  try {
    names = (await readdir(join(cwd, '.github', 'workflows'))).filter((n) => n.endsWith('.yml') || n.endsWith('.yaml')).sort();
  } catch {
    /* none */
  }
  let found = false;
  for (const n of names) {
    const text = await readText(join(cwd, '.github', 'workflows', n));
    if (text === undefined) continue;
    const lines = text.split(/\r?\n/);
    const differential = /differential/i.test(text);
    let capsDone = false;
    for (let i = 0; i < lines.length; i++) {
      const t = lines[i]!.trim().replace(/^-\s+/, '');
      const usesAction = t.startsWith('uses:') && /okproof@|okproof\/okproof/.test(t);
      if (usesAction) {
        found = true;
        if (!capsDone) {
          capsDone = true;
          out.push(...workflowCapabilityChecks(n, text));
        }
        const w = withBlock(lines, i);
        const results = w.find((l) => keyOf(l) === 'results');
        const committed = w.find((l) => keyOf(l) === 'allow-committed-ledgers');
        if (results && valueOf(results) !== '') out.push(check('workflow', 'pass', `${n}: the okproof Action gets a results input.`));
        else if (committed && valueOf(committed) === 'true') out.push(check('workflow', 'warn', `${n}: allow-committed-ledgers is true, so the gate trusts ledgers committed to git.`, 'Provide a results input and stop trusting committed ledgers.'));
        else out.push(check('workflow', 'fail', `${n}: the okproof Action has no results input; it would trust committed ledgers. Set results: junit.xml (or your CTRF file).`, 'Set results to your JUnit or CTRF output file.'));
        const allowEmpty = w.find((l) => keyOf(l) === 'allow-empty');
        if (allowEmpty && valueOf(allowEmpty) === 'true') out.push(check('workflow', 'pass', `${n}: allow-empty is on, so the check can run on every pull request.`));
      } else if (/\bokproof\s+gate\b/.test(t) && !t.startsWith('#')) {
        found = true;
        if (/--results\b/.test(t)) out.push(check('workflow', 'pass', `${n}: okproof gate runs with --results.`));
        else out.push(check('workflow', 'fail', `${n}: okproof gate runs without --results; it would trust committed ledgers.`, 'Pass --results with the test result file.'));
        if (!/(?:^|\s)--base(?:\s|=)/.test(t) && !/OKPROOF_REQUIRE_BASE/.test(text)) out.push(check('base', 'warn', `${n}: okproof gate runs without --base, so weakened criteria and changed tests are not detected. Add --base origin/<branch> and set OKPROOF_REQUIRE_BASE=1 (or --require-base) to fail a run that has no base.`, 'Pass --base origin/<branch> and enable --require-base.'));
      }
    }
    // The criteria and test guards compare with the merge base. A depth-1 checkout has none, so the guards fall back to the base tip and can report changes made on the base branch.
    const guardsOn = !/criteria-guard:\s*['"]?false/.test(text);
    const depthText = /fetch-depth:\s*['"]?(\d+)/.exec(text);
    const shallow = depthText ? depthText[1] === '1' : /\bokproof\s+gate\b[^\n]*--base\b/.test(text);
    if (guardsOn && shallow && /okproof/.test(text)) out.push(check('shallow-guards', 'warn', `${n}: the checkout is depth 1 (fetch-depth: 1 or the default) while the criteria guard compares with the base branch. Use fetch-depth: 0, or the Action, which deepens the history itself; otherwise the guard may report changes made on the base branch as this pull request's.`, 'Use fetch-depth: 0 or let the okproof Action deepen the checkout.'));
    if (differential && found) {
      const depth = /fetch-depth:\s*['"]?(\d+)/.exec(text);
      if (depth && (depth[1] === '0' || Number(depth[1]) > 1)) out.push(check('fetch-depth', 'pass', `${n}: differential checks have history to compare (fetch-depth ${depth[1]}).`));
      else out.push(check('fetch-depth', 'fail', `${n}: differential checks need git history, but actions/checkout has no fetch-depth: 0 (the default is a single commit).`, 'Set actions/checkout fetch-depth to 0.'));
    }
  }
  if (!found) out.push(check('workflow', 'fail', 'No workflow in .github/workflows runs okproof (uses the Action or runs okproof gate).', 'Configure a workflow to run the okproof Action or okproof gate.'));
}

// ---------------------------------------------------------------------------
// GitHub checks (GET only)

interface Api {
  get(path: string): Promise<{ status: number; body: unknown }>;
}

function api(opts: DoctorOptions, base: string): Api {
  const f = opts.fetchImpl ?? fetch;
  return {
    async get(path) {
      const headers: Record<string, string> = { accept: 'application/vnd.github+json', 'x-github-api-version': '2022-11-28' };
      if (opts.token) headers.authorization = `Bearer ${opts.token}`;
      const res = await f(`${base}${path}`, { method: 'GET', headers });
      let body: unknown = undefined;
      try {
        body = await res.json();
      } catch {
        /* no body */
      }
      return { status: res.status, body };
    },
  };
}

const isObj = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === 'object' && !Array.isArray(v);

// 403 can also mean rate limiting, so only classify it as access denial when
// the API supplies a recognizable permissions error. Never infer it from 404.
function deniedAccess(status: number, body: unknown): boolean {
  return status === 401 || (status === 403 && isObj(body) && typeof body.message === 'string'
    && /resource not accessible|requires authentication|insufficient permissions/i.test(body.message));
}

function accessRemedy(category: DoctorCategory): string {
  return category === 'permissions'
    ? 'Check that your read token can access the repository.'
    : 'Verify the repository name, GitHub API access, and repository settings; then retry.';
}

interface Findings {
  /** Status check names required, or undefined when this source could not say. */
  contexts?: string[];
  /** require_code_owner_reviews, or undefined when unknown. */
  codeOwnerReview?: boolean;
  readable: boolean;
  denied?: boolean;
  /** The branch is definitively unprotected by this source. */
  unprotected?: boolean;
}

function fromRulesets(body: unknown): Findings {
  if (!Array.isArray(body)) return { readable: false };
  const contexts: string[] = [];
  let codeOwnerReview = false;
  for (const r of body) {
    if (!isObj(r)) continue;
    const params = isObj(r.parameters) ? r.parameters : {};
    if (r.type === 'required_status_checks' && Array.isArray(params.required_status_checks)) {
      for (const c of params.required_status_checks) if (isObj(c) && typeof c.context === 'string') contexts.push(c.context);
    }
    if (r.type === 'pull_request' && params.require_code_owner_review === true) codeOwnerReview = true;
  }
  return { readable: true, contexts, codeOwnerReview };
}

function fromProtection(status: number, body: unknown): Findings {
  if (status === 200 && isObj(body)) {
    const contexts: string[] = [];
    const rsc = isObj(body.required_status_checks) ? body.required_status_checks : undefined;
    if (rsc) {
      if (Array.isArray(rsc.contexts)) for (const c of rsc.contexts) if (typeof c === 'string') contexts.push(c);
      if (Array.isArray(rsc.checks)) for (const c of rsc.checks) if (isObj(c) && typeof c.context === 'string') contexts.push(c.context);
    }
    const prr = isObj(body.required_pull_request_reviews) ? body.required_pull_request_reviews : undefined;
    return { readable: true, contexts, codeOwnerReview: prr?.require_code_owner_reviews === true };
  }
  if (status === 404 && isObj(body) && body.message === 'Branch not protected') return { readable: true, unprotected: true, contexts: [], codeOwnerReview: false };
  return { readable: false, denied: deniedAccess(status, body) };
}

async function checkGitHub(opts: DoctorOptions, out: DoctorCheck[]): Promise<void> {
  const repo = opts.repo;
  if (!repo) {
    out.push(check('github', 'warn', 'No repository given (--repo owner/name), so branch protection was not checked.', 'Run without --no-network and supply --repo owner/name or configure a GitHub origin.', 'network', 'skipped'));
    return;
  }
  if (!isRepoName(repo)) {
    out.push(check('github', 'fail', `--repo must look like owner/name, got "${repo}".`, 'Supply a GitHub repository as --repo owner/name.'));
    return;
  }
  // Same rule as the GitHub client: https only, no credentials, query or fragment (the token is sent to this URL).
  const base = apiBase(opts.apiUrl);
  if (base === undefined) {
    out.push(check('github', 'fail', 'The GitHub API URL must be an https URL without credentials, a query or a fragment; branch protection was not checked.', 'Use an HTTPS GitHub API URL with no credentials, query, or fragment.'));
    return;
  }
  const a = api(opts, base);
  let branch: string;
  try {
    const r = await a.get(`/repos/${repo}`);
    if (r.status !== 200 || !isObj(r.body) || typeof r.body.default_branch !== 'string') {
      const category = deniedAccess(r.status, r.body) ? 'permissions' : 'network';
      out.push(check('github', 'warn', `Could not read ${repo} (HTTP ${r.status}); branch protection was not checked. ${opts.token ? '' : 'A token may be needed for a private repository.'}`.trim(), accessRemedy(category), category, 'unavailable'));
      return;
    }
    branch = r.body.default_branch;
  } catch (e) {
    out.push(check('github', 'warn', `Could not reach GitHub (${errorMessage(e)}); branch protection was not checked.`, 'Check network access to the GitHub API and retry.', 'network', 'unavailable'));
    return;
  }
  if (!/^[\w./-]+$/.test(branch)) {
    out.push(check('github', 'warn', 'The default branch name is unusual; branch protection was not checked.', 'Verify the default branch protection in the repository settings.', 'network', 'unavailable'));
    return;
  }
  const enc = branch.split('/').map(encodeURIComponent).join('/');
  const sources: Findings[] = [];
  try {
    const rs = await a.get(`/repos/${repo}/rules/branches/${enc}`);
    sources.push(rs.status === 200 ? fromRulesets(rs.body) : { readable: false, denied: deniedAccess(rs.status, rs.body) });
    const bp = await a.get(`/repos/${repo}/branches/${enc}/protection`);
    sources.push(fromProtection(bp.status, bp.body));
  } catch (e) {
    out.push(check('github', 'warn', `Could not read branch protection (${errorMessage(e)}).`, 'Check network access to the GitHub API and retry.', 'network', 'unavailable'));
    return;
  }
  const readable = sources.filter((s) => s.readable);
  const wanted = (c: string): boolean => (opts.check ? c === opts.check || c.endsWith(` / ${opts.check}`) : /okproof|prove/i.test(c));
  const contexts = readable.flatMap((s) => s.contexts ?? []);
  const required = contexts.filter(wanted);
  const reviewed = readable.some((s) => s.codeOwnerReview === true);
  const allReadable = readable.length === sources.length;
  const nothingKnown = readable.length === 0;
  const unavailableCategory = sources.some((source) => source.denied) ? 'permissions' : 'network';

  if (required.length > 0) out.push(check('required-check', 'pass', `${branch} requires the status check "${required[0]}".`));
  else if (nothingKnown) out.push(check('required-check', 'warn', `Could not read protection for ${branch} (no token, or it lacks admin read). Check by hand that the okproof job is a required status check.`, 'Verify in the repository settings that the okproof job is a required check.', unavailableCategory, 'unavailable'));
  else if (!allReadable) out.push(check('required-check', 'warn', `No ruleset on ${branch} requires an okproof check, and classic branch protection could not be read (needs a token with admin read). Check by hand.`, 'Verify the required okproof check in the repository settings.', unavailableCategory, 'unavailable'));
  else out.push(check('required-check', 'fail', `${branch} does not require the okproof check${opts.check ? ` "${opts.check}"` : ''}. Add it as a required status check (branch protection or a ruleset).`, 'Make the okproof check required in branch protection or a ruleset.'));

  if (reviewed) out.push(check('codeowner-review', 'pass', `${branch} requires code-owner review.`));
  else if (nothingKnown) out.push(check('codeowner-review', 'warn', `Could not read protection for ${branch}. Check by hand that code-owner review is required; without it CODEOWNERS does not protect ${opts.dir ?? '.okproof'}/.`, 'Verify in the repository settings that code-owner review is required.', unavailableCategory, 'unavailable'));
  else if (!allReadable) out.push(check('codeowner-review', 'warn', `No ruleset on ${branch} requires code-owner review, and classic branch protection could not be read. Check by hand.`, 'Verify code-owner review in the repository settings.', unavailableCategory, 'unavailable'));
  else out.push(check('codeowner-review', 'fail', `${branch} does not require code-owner review, so CODEOWNERS is advisory. Turn on "Require review from Code Owners".`, 'Enable required code-owner review in branch protection or a ruleset.'));
}

// ---------------------------------------------------------------------------

/** owner/name: two segments of word characters, dots and dashes; neither is "." or starts with ".." (no path traversal into the API path). */
export function isRepoName(s: string): boolean {
  if (!/^[\w.-]+\/[\w.-]+$/.test(s)) return false;
  return s.split('/').every((p) => p !== '.' && !p.startsWith('..'));
}

/** Parses owner/name out of a git remote URL without keeping credentials. */
export function repoFromRemote(url: string): string | undefined {
  let s = url.trim();
  const scp = /^[\w.-]+@[\w.-]+:([\w.-]+\/[\w.-]+?)(?:\.git)?$/.exec(s);
  if (scp) return isRepoName(scp[1]!) ? scp[1] : undefined;
  if (s.includes('://')) {
    let u: URL;
    try { u = new URL(s); } catch { return undefined; }
    if (u.hostname.toLowerCase() !== 'github.com' && u.hostname.toLowerCase() !== 'www.github.com') return undefined;
    const path = u.pathname.replace(/^\/+/, '').replace(/\.git$/, '').replace(/\/+$/, '');
    return isRepoName(path) ? path : undefined;
  }
  return undefined;
}

async function checkBrowserPath(cwd: string, configured: string, out: DoctorCheck[]): Promise<void> {
  const path = resolve(cwd, configured);
  const choose = 'Set OKPROOF_CHROME to the absolute path of a trusted Chrome, Chromium, or Edge executable.';
  const verify = 'If the launcher exits early, repair the browser installation or point OKPROOF_CHROME to a working executable.';
  const warn = (message: string, remediation: string, status: DoctorStatus = 'failed'): void => {
    out.push(check('browser-path', 'warn', message, remediation, 'configuration', status));
  };
  // Do not probe UNC paths or Windows device namespaces as part of a local diagnostic.
  if (process.platform === 'win32' && (path.startsWith('\\\\') || path.startsWith('//'))) {
    warn('OKPROOF_CHROME is not a local browser path that doctor can inspect. Launch not verified.', choose, 'skipped');
    return;
  }
  // resolve() can erase a linked or missing intermediate directory before '..',
  // or remove a trailing directory marker. Do not inspect a different file.
  const configuredParts = configured.slice(parse(configured).root.length)
    .split(process.platform === 'win32' ? /[\\/]/ : '/');
  const finalPart = configuredParts.at(-1);
  if (configuredParts.includes('..') || finalPart === '.' || finalPart === '') {
    warn('OKPROOF_CHROME is not a direct browser file path that doctor can inspect. Launch not verified.', choose, 'skipped');
    return;
  }
  try {
    const { root } = parse(path);
    let prefix = root;
    let regularFile = false;
    // lstat checks the final component only. Check each prefix before looking
    // at its children so a linked installation directory is left unverified too.
    for (const part of path.slice(root.length).split(sep).filter(Boolean)) {
      prefix = join(prefix, part);
      const entry = await lstat(prefix);
      if (entry.isSymbolicLink()) {
        warn('OKPROOF_CHROME includes a symbolic link or junction. Launch not verified.', choose, 'skipped');
        return;
      }
      regularFile = entry.isFile();
    }
    if (!regularFile) {
      warn('OKPROOF_CHROME is not a regular file.', choose);
      return;
    }
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    warn(code === 'ENOENT' || code === 'ENOTDIR'
      ? 'The file configured in OKPROOF_CHROME does not exist.'
      : 'Doctor could not inspect the file configured in OKPROOF_CHROME.', choose);
    return;
  }
  // Windows does not have POSIX executable permission bits. A regular file
  // on either platform can still be a launcher whose browser is missing.
  if (process.platform !== 'win32') {
    try {
      await access(path, constants.X_OK);
    } catch {
      warn('The file configured in OKPROOF_CHROME is not executable or cannot be accessed.', choose);
      return;
    }
  }
  warn('OKPROOF_CHROME points to a browser candidate. Launch not verified.', verify, 'skipped');
}

export async function runDoctor(options: DoctorOptions = {}): Promise<DoctorResult> {
  const cwd = options.cwd ?? '.';
  const dir = (options.dir ?? '.okproof').replace(/\\/g, '/').replace(/^\.\//, '').replace(/\/+$/, '');
  const checks: DoctorCheck[] = [];
  const ci = alternateCiClaim();
  if (ci) checks.push(check('ci-identity', ci.state === 'ready' ? 'pass' : 'warn',
    `CI identity (${ci.provider}): ${ci.state}; an environment claim only, not authenticated test evidence.`,
    ci.state === 'ready' ? null : 'Select the documented provider with OKPROOF_CI_PROVIDER and supply its complete native job identity; report the tested commit in results.'));
  await checkCodeowners(cwd, dir, checks);
  await checkGitignore(cwd, dir, checks);
  await checkWorkflows(cwd, checks);
  if (options.browserPath) await checkBrowserPath(cwd, options.browserPath, checks);
  await checkGitHub({ ...options, dir }, checks);
  // API errors can be supplied by a custom transport; do not expose the token
  // even if it was included in an exception message.
  if (options.token) {
    for (const check of checks) {
      check.message = check.message.replaceAll(options.token, '[redacted]');
      if (check.remediation !== null) check.remediation = check.remediation.replaceAll(options.token, '[redacted]');
    }
  }
  const lines = checks.map((c) => `${c.level.toUpperCase().padEnd(4)}  ${c.message}`);
  const fails = checks.filter((c) => c.level === 'fail').length;
  const warns = checks.filter((c) => c.level === 'warn').length;
  lines.push(`okproof doctor: ${checks.length - fails - warns} passed, ${warns} warning${warns === 1 ? '' : 's'}, ${fails} failed`);
  return { checks, ok: fails === 0, lines };
}
