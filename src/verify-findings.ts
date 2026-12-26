// okproof verify-findings: check review findings (machine or human) against the code,
// deterministically, with no model. A finding says "src/a.ts:12 does X"; this
// answers: is that code still there, does the claim reproduce, or did the
// reviewer imagine the code?
//
//   confirmed              the quoted code still matches (at file:line, or moved), and, when
//                          a repro is given and allowed to run, it reproduces the failure
//   fixed                  the quote is gone from the file (it did exist in its history),
//                          or the repro no longer reproduces
//   false-positive-suspect the quote never existed in that file at that revision
//   outside-scope          --base given and the file is not in the pull request's diff
//   unverified             nothing to check against, or a check that could not run
//
// A repro command is only run with allowCommands (--allow-commands): a findings file is
// untrusted input and must not be able to run code by default.
import { errorMessage } from './errors.js';
import { commandEnv, scrubEnv } from './scrub-env.js';
import { literalMarkdownReferences } from './markdown-references.js';
import { readFile } from 'node:fs/promises';
import { lstatSync, realpathSync } from 'node:fs';
import { exec } from 'node:child_process';
import { assertSafeRef, gitAsync, isSafeRef, toPosix } from './git-util.js';
import { dirname, isAbsolute, relative, resolve, sep } from 'node:path';
import type { Action } from './verify/actions.js';

export type Severity = 'low' | 'medium' | 'high' | 'critical';
export const SEVERITIES: readonly Severity[] = ['low', 'medium', 'high', 'critical'];
export type FindingVerdict = 'confirmed' | 'fixed' | 'false-positive-suspect' | 'outside-scope' | 'unverified';

export interface ReproCommand {
  command: string;
}
export interface ReproActions {
  actions: Action[];
  baseUrl?: string;
}
export interface ReviewFinding {
  id: string;
  title: string;
  claim: string;
  file?: string;
  line?: number;
  quote?: string;
  severity?: Severity;
  /** The revision the review was written against (a commit-ish). Default: the history of the file. */
  rev?: string;
  repro?: ReproCommand | ReproActions;
  /** Set when a field could not be used (for example a NUL byte). The finding is then reported unverified with this reason. */
  problem?: string;
}

export interface FindingResult {
  id: string;
  title: string;
  severity: Severity;
  verdict: FindingVerdict;
  /** One plain sentence saying why. */
  reason: string;
  file?: string;
  line?: number;
}

export interface VerifyFindingsOptions {
  /** Repository root. Default: the working directory. */
  cwd?: string;
  /** Pull request base ref: findings about files outside `git diff base...HEAD` are outside-scope. */
  base?: string;
  /** Allow `repro.command` to run. Default false. */
  allowCommands?: boolean;
  /** App URL for action-list repros that carry no baseUrl. */
  url?: string;
  /** Lines of slack around `line` when matching the quote. Default 5. */
  fuzz?: number;
  /** Severity at or above which a confirmed finding blocks. Default high. */
  blockingSeverity?: Severity;
  /** Test hooks. */
  runCommand?: (command: string, cwd: string, timeoutMs?: number) => { status: number | null; output: string } | Promise<{ status: number | null; output: string }>;
  /** Total wall-clock budget for all repro commands in one run, in ms. Default 30 minutes. */
  commandBudgetMs?: number;
  /** Test hook: the clock used for the budget. */
  now?: () => number;
  replayActions?: (actions: Action[], baseUrl: string) => Promise<{ assertions: number; failed: number }>;
}

export const DEFAULT_BLOCKING: Severity = 'high';
const MAX_QUOTE = 4000;
const MAX_FINDINGS = 500;
export const DEFAULT_COMMAND_BUDGET_MS = 30 * 60 * 1000;
const COMMAND_TIMEOUT_MS = 5 * 60 * 1000;

export const isSeverityName = (v: string): v is Severity => (SEVERITIES as readonly string[]).includes(v);
const isSeverity = (v: unknown): v is Severity => typeof v === 'string' && (SEVERITIES as readonly string[]).includes(v);
const rank = (s: Severity): number => SEVERITIES.indexOf(s);

// ------------------------------------------------------------------ parsing

/** A revision goes into git: refuse empty, option-looking, or NUL/CR/LF-carrying names. */
export const isSafeRev = isSafeRef;

function str(v: unknown): string | undefined {
  return typeof v === 'string' && v.trim() !== '' ? v : undefined;
}

function toFinding(raw: unknown, index: number): ReviewFinding {
  if (raw === null || typeof raw !== 'object') throw new Error(`finding #${index + 1} is not an object.`);
  const o = raw as Record<string, unknown>;
  const id = str(o.id) ?? (typeof o.id === 'number' ? String(o.id) : undefined);
  if (!id) throw new Error(`finding #${index + 1} has no "id".`);
  const title = str(o.title);
  const claim = str(o.claim);
  if (!title || !claim) throw new Error(`finding ${id} needs a "title" and a "claim".`);
  const f: ReviewFinding = { id, title, claim };
  const file = str(o.file);
  if (file) {
    if (file.includes('\0')) f.problem = 'the file path contains a NUL byte.';
    else f.file = file;
  }
  if (o.line !== undefined) {
    const n = typeof o.line === 'string' && /^\d{1,7}$/.test(o.line) ? Number(o.line) : o.line;
    if (typeof n !== 'number' || !Number.isInteger(n) || n < 1) throw new Error(`finding ${id}: "line" must be a positive whole number.`);
    f.line = n;
  }
  const quote = str(o.quote);
  if (quote) {
    if (quote.includes('\0')) f.problem ??= 'the quote contains a NUL byte.';
    else f.quote = quote.length > MAX_QUOTE ? quote.slice(0, MAX_QUOTE) : quote;
  }
  if (o.severity !== undefined) {
    const s = typeof o.severity === 'string' ? o.severity.toLowerCase() : o.severity;
    if (!isSeverity(s)) throw new Error(`finding ${id}: "severity" must be one of ${SEVERITIES.join(', ')}.`);
    f.severity = s;
  }
  const rev = o.rev === undefined ? undefined : typeof o.rev === 'string' ? o.rev : '';
  if (rev !== undefined && rev.trim() !== '') {
    if (!isSafeRev(rev)) f.problem ??= 'the revision is not a plain branch, tag or commit name.';
    else f.rev = rev;
  }
  const repro = o.repro ?? (str(o.test) ? { command: o.test } : undefined);
  if (repro !== undefined) {
    if (typeof repro === 'string') f.repro = { command: repro };
    else if (repro !== null && typeof repro === 'object') {
      const r = repro as Record<string, unknown>;
      if (Array.isArray(r.actions)) f.repro = { actions: r.actions as Action[], ...(str(r.baseUrl) ? { baseUrl: str(r.baseUrl)! } : {}) };
      else if (str(r.command)) f.repro = { command: str(r.command)! };
      else throw new Error(`finding ${id}: "repro" needs "actions" (recorded actions) or "command".`);
    } else throw new Error(`finding ${id}: "repro" must be an object or a command string.`);
  }
  if (f.repro && 'command' in f.repro && f.repro.command.includes('\0')) {
    delete f.repro;
    f.problem ??= 'the repro command contains a NUL byte.';
  }
  return f;
}

/** The `- key: value` markdown form (docs/review-findings.md). One finding per "## id: title" heading. */
export function parseFindingsMarkdown(text: string): unknown[] {
  const out: Record<string, unknown>[] = [];
  let cur: Record<string, unknown> | undefined;
  for (const line of text.split(/\r?\n/)) {
    const h = line.startsWith('#') ? line.replace(/^#+\s*/, '') : undefined;
    if (h !== undefined && line.startsWith('##')) {
      const colon = h.indexOf(':');
      cur = colon === -1 ? { id: h.trim(), title: h.trim() } : { id: h.slice(0, colon).trim(), title: h.slice(colon + 1).trim() };
      out.push(cur);
      continue;
    }
    if (!cur) continue;
    const m = /^\s*[-*]\s+([A-Za-z]+):\s*(.*)$/.exec(line);
    if (!m) continue;
    const key = m[1]!.toLowerCase();
    let value = m[2]!.trim();
    if (value.length >= 2 && value.startsWith('`') && value.endsWith('`')) value = value.slice(1, -1);
    if (key === 'quote' && cur.quote !== undefined) cur.quote = `${cur.quote as string}\n${value}`;
    else cur[key] = value;
  }
  return out;
}

/** Reads findings from JSON (an array, or {findings: [...]}) or from the markdown form. Throws a plain message on a bad file. */
export function parseFindings(text: string, file = ''): ReviewFinding[] {
  const t = text.trimStart();
  let raw: unknown;
  if (t.startsWith('[') || t.startsWith('{')) {
    try {
      raw = JSON.parse(text);
    } catch (e) {
      throw new Error(`${file || 'findings'} is not valid JSON: ${errorMessage(e)}`);
    }
    if (raw !== null && typeof raw === 'object' && !Array.isArray(raw)) raw = (raw as { findings?: unknown }).findings;
  } else raw = parseFindingsMarkdown(text);
  if (!Array.isArray(raw)) throw new Error(`${file || 'findings'}: expected a list of findings (a JSON array, {"findings": [...]}, or "## id: title" sections).`);
  if (raw.length > MAX_FINDINGS) throw new Error(`${file || 'findings'} has ${raw.length} findings; the limit is ${MAX_FINDINGS}.`);
  const seen = new Set<string>();
  return raw.map((r, i) => {
    const f = toFinding(r, i);
    if (seen.has(f.id)) throw new Error(`finding id ${f.id} appears twice.`);
    seen.add(f.id);
    return f;
  });
}

// ------------------------------------------------------------------ checking

// Async git: this runs on the MCP server's path, where a blocking child process stalls every other request.
const git = gitAsync;

const collapse = (s: string): string => s.trim().split(/\s+/).join(' ');

function quoteLines(quote: string): string[] {
  return quote.split(/\r?\n/).map(collapse).filter((l) => l !== '');
}

/** Where the quote's lines start in `content` (1-based), preferring a start near `line`. Linear in the file size per candidate. */
export function findQuote(content: string, quote: string, line?: number, fuzz = 5): { at?: number; nearLine: boolean } {
  const want = quoteLines(quote);
  if (want.length === 0) return { nearLine: false };
  const have = content.split(/\r?\n/).map(collapse);
  const starts: number[] = [];
  for (let i = 0; i < have.length; i++) {
    if (have[i] !== want[0] && !(want.length === 1 && have[i]!.includes(want[0]!))) continue;
    // The quote's remaining lines must follow, ignoring blank lines in the file.
    let j = i + 1;
    let k = 1;
    while (k < want.length && j < have.length) {
      if (have[j] === '') { j++; continue; }
      if (have[j] !== want[k]) break;
      j++;
      k++;
    }
    if (k === want.length) starts.push(i + 1);
  }
  if (starts.length === 0) return { nearLine: false };
  if (line !== undefined) {
    const near = starts.find((s) => Math.abs(s - line) <= fuzz);
    if (near !== undefined) return { at: near, nearLine: true };
  }
  return { at: starts[0], nearLine: false };
}

const escapes = (rel: string): boolean => rel === '' || rel === '..' || rel.startsWith(`..${sep}`) || isAbsolute(rel);

function insideRepo(cwd: string, file: string): string | undefined {
  const abs = resolve(cwd, file);
  return escapes(relative(resolve(cwd), abs)) ? undefined : abs;
}

/**
 * Lexical and real-path confinement. A symlink leaf is refused, and so is any path whose real location is outside the
 * repository. A missing target is confined through its nearest existing parent (readFile then simply finds nothing).
 */
function confine(cwd: string, file: string): { abs?: string; reason?: string } {
  const abs = insideRepo(cwd, file);
  if (!abs) return { reason: `${file} is outside the repository.` };
  try {
    const root = realpathSync(resolve(cwd));
    let probe = abs;
    for (;;) {
      let st;
      try {
        st = lstatSync(probe);
      } catch (e) {
        const code = (e as NodeJS.ErrnoException).code;
        if (code !== 'ENOENT' && code !== 'ENOTDIR') throw e;
        const up = dirname(probe);
        if (up === probe) return { reason: `${file} is outside the repository.` };
        probe = up;
        continue;
      }
      if (probe === abs && st.isSymbolicLink()) return { reason: `${file} is a symbolic link, which is treated as outside the repository.` };
      const real = realpathSync(probe);
      if (real !== root && escapes(relative(root, real))) return { reason: `${file} resolves to a location outside the repository.` };
      return { abs };
    }
  } catch {
    return { reason: `${file} could not be checked and is treated as outside the repository.` };
  }
}

export { scrubEnv };


function defaultRunCommand(command: string, cwd: string, timeoutMs = COMMAND_TIMEOUT_MS): Promise<{ status: number | null; output: string }> {
  // Policy errors are usage errors, not inconclusive reproduction results.
  const env = commandEnv(process.env);
  return new Promise((done) => {
    try {
      exec(command, { cwd, encoding: 'utf8', timeout: Math.min(COMMAND_TIMEOUT_MS, Math.max(1, timeoutMs)), maxBuffer: 16 * 1024 * 1024, env }, (err, stdout, stderr) => {
        // A command killed by the timeout (or one that could not start) has no numeric exit code: status null, like spawnSync.
        const code = err === null ? 0 : typeof (err as { code?: unknown }).code === 'number' && err.killed !== true ? ((err as { code: number }).code) : null;
        done({ status: code, output: `${stdout ?? ''}${stderr ?? ''}`.trim().slice(-600) });
      });
    } catch {
      done({ status: null, output: '' });
    }
  });
}

/** The commit a revision names, as a full hex id; undefined when it is unsafe or does not resolve. */
async function resolveRev(cwd: string, rev: string): Promise<string | undefined> {
  if (!isSafeRev(rev)) return undefined;
  const spec = `${rev}^{commit}`;
  // --end-of-options needs git 2.24; an older git rejects it, and then the (non-dash) spec is passed without it.
  let r = await git(cwd, ['rev-parse', '--verify', '--quiet', '--end-of-options', spec]);
  if (!r.ok) r = await git(cwd, ['rev-parse', '--verify', '--quiet', spec]);
  const id = r.out.trim();
  return r.ok && /^[0-9a-f]{40,64}$/.test(id) ? id : undefined;
}

/** Did the quoted text ever exist in `file`, at `rev` when given, else anywhere in its history? undefined: git cannot say. */
async function existedBefore(cwd: string, file: string, quote: string, rev?: string): Promise<boolean | undefined> {
  if ((await git(cwd, ['rev-parse', '--git-dir'])).ok === false) return undefined;
  const path = toPosix(file);
  if (rev) {
    const id = await resolveRev(cwd, rev);
    if (!id) return undefined;
    const shown = await git(cwd, ['show', `${id}:${path}`]);
    return shown.ok ? findQuote(shown.out, quote).at !== undefined : false;
  }
  const lines = quoteLines(quote);
  // Pickaxe on the longest line: a literal, whitespace-exact search of every change to the file.
  const needle = [...lines].sort((a, b) => b.length - a.length)[0]!;
  const log = await git(cwd, ['log', '--all', '--format=%h', '-n', '1', '-S', needle, '--', path]);
  if (!log.ok) return undefined;
  return log.out.trim() !== '';
}

interface Budget {
  spent: number;
  total: number;
}

async function reproVerdict(f: ReviewFinding, o: VerifyFindingsOptions, cwd: string, budget: Budget): Promise<{ reproduced?: boolean; note: string }> {
  const r = f.repro;
  if (!r) return { note: '' };
  if ('command' in r) {
    if (!o.allowCommands) return { note: `its repro command was not run (pass --allow-commands to run commands from a findings file)` };
    if (budget.spent >= budget.total) return { note: 'the time budget for repro commands in this run was spent, so this command was not run' };
    const now = o.now ?? Date.now;
    const t0 = now();
    const run = await (o.runCommand ?? defaultRunCommand)(r.command, cwd, budget.total - budget.spent);
    budget.spent += Math.max(0, now() - t0);
    if (run.status === null) return { note: `its repro command could not run or timed out` };
    return run.status !== 0 ? { reproduced: true, note: `the repro command still fails (exit ${run.status})` } : { reproduced: false, note: 'the repro command passes now' };
  }
  const baseUrl = r.baseUrl ?? o.url;
  if (!baseUrl) return { note: 'its recorded actions need an app URL (--url or repro.baseUrl)' };
  const replay = o.replayActions;
  if (!replay) return { note: 'replaying recorded actions is not available here' };
  const res = await replay(r.actions, baseUrl);
  if (res.assertions === 0) return { note: 'its recorded actions contain no assertion, so replaying them proves nothing' };
  return res.failed > 0 ? { reproduced: true, note: `${res.failed} of ${res.assertions} recorded assertions still fail` } : { reproduced: false, note: 'every recorded assertion passes now' };
}

let diffCache: { key: string; files: Set<string> | undefined } | undefined;
async function diffFiles(cwd: string, base: string): Promise<Set<string> | undefined> {
  const key = `${cwd}\0${base}`;
  if (diffCache?.key === key) return diffCache.files;
  // -z: git prints a path with non-ASCII characters quoted otherwise, and a finding's plain file name would never match it.
  const r = await git(cwd, ['diff', '--name-only', '-z', `${base}...HEAD`]);
  const files = r.ok ? new Set(r.out.split('\0').filter(Boolean).map(toPosix)) : undefined;
  diffCache = { key, files };
  return files;
}

/** A base ref goes into `git diff <base>...HEAD`: refuse anything git could read as an option (for example --output=<file>). */
export function assertSafeBase(base: string): void {
  assertSafeRef(base, 'base ref');
}

export async function verifyFindings(findings: ReviewFinding[], o: VerifyFindingsOptions = {}): Promise<FindingResult[]> {
  if (o.base !== undefined) assertSafeBase(o.base);
  if (o.allowCommands && findings.some((f) => f.repro && 'command' in f.repro)) commandEnv(process.env);
  const cwd = resolve(o.cwd ?? '.');
  const fuzz = o.fuzz ?? 5;
  const budget: Budget = { spent: 0, total: o.commandBudgetMs ?? DEFAULT_COMMAND_BUDGET_MS };
  const out: FindingResult[] = [];
  for (const f of findings) {
    const base = { id: f.id, title: f.title, severity: f.severity ?? ('medium' as Severity), ...(f.file ? { file: f.file } : {}), ...(f.line ? { line: f.line } : {}) };
    const done = (verdict: FindingVerdict, reason: string): void => void out.push({ ...base, verdict, reason });

    if (f.problem) {
      done('unverified', `${f.problem[0]!.toUpperCase()}${f.problem.slice(1)} The finding was not checked.`);
      continue;
    }
    if (f.rev !== undefined && !isSafeRev(f.rev)) {
      done('unverified', 'the revision is not a plain branch, tag or commit name, so it was not used.');
      continue;
    }
    if ((f.file !== undefined && f.file.includes('\0')) || (f.quote !== undefined && f.quote.includes('\0'))) {
      done('unverified', 'the file or quote contains a NUL byte, so the finding was not checked.');
      continue;
    }

    // Scope first: a finding about code the pull request did not touch is not this PR's to fix.
    if (o.base && f.file) {
      const files = await diffFiles(cwd, o.base);
      if (files && !files.has(toPosix(f.file).replace(/^\.\//, ''))) {
        done('outside-scope', `${f.file} is not in the diff against ${o.base}.`);
        continue;
      }
    }

    let quoteState: 'present' | 'moved' | 'gone' | 'never' | 'unknown' | 'none' = 'none';
    let where = '';
    if (f.quote) {
      if (!f.file) {
        done('unverified', 'the finding quotes code but names no file.');
        continue;
      }
      const { abs, reason: outside } = confine(cwd, f.file);
      if (!abs) {
        done('unverified', outside ?? `${f.file} is outside the repository.`);
        continue;
      }
      let content: string | undefined;
      try {
        content = await readFile(abs, 'utf8');
      } catch {
        content = undefined;
      }
      const hit = content === undefined ? undefined : findQuote(content, f.quote, f.line, fuzz);
      if (hit?.at !== undefined) {
        quoteState = hit.nearLine || f.line === undefined ? 'present' : 'moved';
        // A quote that exists now but was not in the revision the review names was not what the reviewer saw.
        if (f.rev) {
          const was = await existedBefore(cwd, f.file, f.quote, f.rev);
          if (was === false) {
            done('false-positive-suspect', `the quoted code is in ${f.file} now but was not there at ${f.rev}, the revision the review names.`);
            continue;
          }
          if (was === undefined) {
            done('unverified', `the revision ${f.rev} could not be resolved to a commit, so the quote could not be checked against it.`);
            continue;
          }
        }
        where = ` at ${f.file}:${hit.at}${quoteState === 'moved' ? ` (the finding said line ${f.line})` : ''}`;
      } else {
        const existed = await existedBefore(cwd, f.file, f.quote, f.rev);
        quoteState = existed === undefined ? 'unknown' : existed ? 'gone' : 'never';
      }
    }

    if (quoteState === 'never') {
      done('false-positive-suspect', `the quoted code never appears in ${f.file}${f.rev ? ` at ${f.rev}` : ' in its history'}, so the reviewer may have misread or invented it.`);
      continue;
    }
    if (quoteState === 'gone') {
      done('fixed', `the quoted code is no longer in ${f.file}.`);
      continue;
    }
    if (quoteState === 'unknown') {
      done('unverified', `the quoted code is not in ${f.file} now and git history is not available to say whether it ever was.`);
      continue;
    }

    if (f.repro) {
      const r = await reproVerdict(f, o, cwd, budget);
      if (r.reproduced === true) done('confirmed', `${quoteState === 'none' ? '' : `the quoted code is present${where}, and `}${r.note}.`);
      else if (r.reproduced === false) done('fixed', `${r.note}${quoteState === 'none' ? '' : ` (the quoted code is still present${where})`}.`);
      else done('unverified', `${quoteState === 'none' ? '' : `the quoted code is present${where}, but `}${r.note}.`);
      continue;
    }
    if (quoteState === 'present' || quoteState === 'moved') {
      done('confirmed', `the quoted code is still present${where}. No repro was given, so the claim itself was not run.`);
      continue;
    }
    done('unverified', 'no quote and no repro to check the claim against.');
  }
  return out;
}

export const isBlocking = (r: FindingResult, threshold: Severity = DEFAULT_BLOCKING): boolean => r.verdict === 'confirmed' && rank(r.severity) >= rank(threshold);

export function renderFindingsJson(results: FindingResult[], threshold: Severity = DEFAULT_BLOCKING): string {
  return JSON.stringify({ version: 1, blockingSeverity: threshold, blocking: results.filter((r) => isBlocking(r, threshold)).map((r) => r.id), results }, null, 2);
}

/** Makes untrusted display text safe in a Markdown cell/line; autolink-shaped references get literal spans. */
export function mdSafe(s: string): string {
  let normalized = '';
  for (const ch of s) {
    const c = ch.codePointAt(0)!;
    // C0/C1, DEL, line/paragraph separators, bidi controls and zero-width characters.
    if (c < 0x20 || (c >= 0x7f && c <= 0x9f) || c === 0x2028 || c === 0x2029 || (c >= 0x202a && c <= 0x202e) || (c >= 0x2066 && c <= 0x2069) || (c >= 0x200b && c <= 0x200f) || c === 0xfeff) {
      normalized += c === 0x09 || c === 0x0a || c === 0x0d || c === 0x2028 || c === 0x2029 ? ' ' : '';
    } else normalized += ch;
  }
  return literalMarkdownReferences(normalized, (text) => {
    let out = '';
    for (const ch of text) {
      switch (ch) {
        case '\\': out += '\\\\'; break;
        case '|': out += '\\|'; break;
        case '&': out += '&amp;'; break;
        case '<': out += '&lt;'; break;
        case '>': out += '&gt;'; break;
        case '[': out += '\\['; break;
        case ']': out += '\\]'; break;
        case '`': out += '&#96;'; break;
        case '@': out += '&#64;'; break;
        default: out += ch;
      }
    }
    return out;
  });
}

const cell = mdSafe;

export function renderFindingsMarkdown(results: FindingResult[], threshold: Severity = DEFAULT_BLOCKING): string {
  const counts = new Map<FindingVerdict, number>();
  for (const r of results) counts.set(r.verdict, (counts.get(r.verdict) ?? 0) + 1);
  const blocking = results.filter((r) => isBlocking(r, threshold));
  const lines = [
    '### okproof · review findings',
    '',
    `${results.length} finding${results.length === 1 ? '' : 's'}: ${[...counts].map(([v, n]) => `${n} ${v}`).join(' · ') || 'none'}. ${blocking.length > 0 ? `**${blocking.length} blocking** (confirmed, ${threshold} or above): ${blocking.map((r) => mdSafe(r.id)).join(', ')}.` : `No confirmed finding at ${threshold} or above.`}`,
    '',
    '| Finding | Severity | Verdict | Why |',
    '| --- | --- | --- | --- |',
    ...results.map((r) => `| ${cell(`${r.id} ${r.title}`)} | ${cell(r.severity)} | ${cell(r.verdict)} | ${cell(r.reason)} |`),
    '',
    'Verdicts are deterministic, with no model: confirmed (code still matches, repro still fails) · fixed · false-positive-suspect (quote never existed) · outside-scope (not in the PR diff) · unverified.',
  ];
  return lines.join('\n') + '\n';
}
