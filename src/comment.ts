// Rendering for the PR comment, the job summary and the check run summary: one
// body for all three, cut at a table-row boundary when it is too long, with
// evidence linked to the CI run that produced it.
import { renderLedgerMarkdown, safeCell, VERDICTS, type Ledger } from './ledger.js';
import { WIDE_CLAIM_NOTE_ABOVE, wideClaims } from './wide-claims.js';

/** Hidden marker a rerun uses to find and update its own comment. */
export const COMMENT_MARKER = '<!-- okproof-ledger -->';

/** owner/name as GitHub allows them. */
export const REPO_PATTERN = /^[A-Za-z0-9-]{1,39}\/[A-Za-z0-9._-]{1,100}$/;

export interface RunEnv {
  GITHUB_SERVER_URL?: string;
  GITHUB_REPOSITORY?: string;
  GITHUB_RUN_ID?: string;
}

/**
 * The URL of this CI run, built only from validated parts (an https server with no
 * credentials, path, query or fragment; owner/name; a numeric run id). Anything else gives undefined.
 */
export function runUrl(env: RunEnv = process.env as RunEnv): string | undefined {
  const { GITHUB_SERVER_URL: server, GITHUB_REPOSITORY: repo, GITHUB_RUN_ID: id } = env;
  if (!server || !repo || !id || !REPO_PATTERN.test(repo) || !/^\d{1,20}$/.test(id)) return undefined;
  try {
    const u = new URL(server);
    if (u.protocol !== 'https:' || u.username || u.password || u.search || u.hash || (u.pathname !== '/' && u.pathname !== '')) return undefined;
    return `${u.origin}/${repo}/actions/runs/${id}`;
  } catch {
    return undefined;
  }
}

const isTableRow = (line: string): boolean => line.startsWith('|') && !line.startsWith('| ---') && !line.startsWith('| Criterion');

/**
 * Cuts `body` to at most `max` characters at a line boundary (never in the middle
 * of a table row) and appends a footer saying how many criteria rows were left out.
 */
export function truncateAtRow(body: string, max: number, where = 'the job summary or the check run'): string {
  if (body.length <= max) return body;
  const lines = body.split('\n');
  const footerFor = (hidden: number): string => `\n_${hidden > 0 ? `${hidden} more criteri${hidden === 1 ? 'on' : 'a'} not shown` : 'Ledger truncated'} — see ${where}, or \`.okproof/ledger-*.md\`, for the full table._\n`;
  let used = 0;
  let keep = 0;
  const reserve = footerFor(99999).length;
  while (keep < lines.length && used + lines[keep]!.length + 1 <= max - reserve) used += lines[keep++]!.length + 1;
  const hidden = lines.slice(keep).filter(isTableRow).length;
  return lines.slice(0, keep).join('\n') + '\n' + footerFor(hidden);
}

/** The reviewer table in the pull request comment is cut to this many characters (the job summary has it whole). */
export const MAX_REVIEWER_CHARS = 20_000;

/**
 * The reviewer table as a collapsed section for the PR comment. Cut at a row boundary to `max` characters, with a
 * note pointing at the job summary; the section is always closed, so the comment stays valid markdown.
 */
export function reviewerDetails(table: string, max = MAX_REVIEWER_CHARS): string {
  const note = '\n_Table truncated to fit the comment; see the job summary for the full reviewer table._';
  let body = table.trim();
  if (body.length > max) {
    const lines = body.split('\n');
    let used = 0;
    let keep = 0;
    while (keep < lines.length && used + lines[keep]!.length + 1 <= max - note.length) used += lines[keep++]!.length + 1;
    body = lines.slice(0, keep).join('\n') + note;
  }
  return `\n<details>\n<summary>Reviewer table</summary>\n\n${body}\n\n</details>\n`;
}

export interface ReportGroup {
  /** Proof folder, shown as a section heading when there is more than one group. */
  dir?: string;
  ledgers: Ledger[];
}

export interface ReportOptions {
  /** Evidence cells link here (the CI run). */
  runUrl?: string;
  /** Existing non-blocking run warnings supplied by the gate check publisher. */
  advisories?: readonly string[];
}

const safeDir = (dir: string): string => [...dir].map((c) => (/[\w./-]/.test(c) ? c : '_')).join('');

/**
 * The comment / summary body. The headline comes from the gate result when given
 * (the proof files are the source of truth, so a stale ledger is never "proven").
 * Without one it is recomputed from the entries, never read from `ledger.proven`.
 */
export function renderReport(groups: ReportGroup[], gate?: { ok: boolean; problems: string[] }, options: ReportOptions = {}): string {
  const all = groups.flatMap((g) => g.ledgers);
  const proven = gate ? gate.ok : all.every((l) => l.entries.length > 0 && l.entries.every((e) => e.verdict === 'met'));
  const head = proven ? '## okproof: every criterion proven' : '## okproof: not proven yet';
  const entries = all.flatMap((l) => l.entries);
  const counts = VERDICTS.map((v) => [v, entries.filter((e) => e.verdict === v).length] as const);
  const met = counts.find(([v]) => v === 'met')?.[1] ?? 0;
  const rest = counts.filter(([v, n]) => v !== 'met' && n > 0).map(([v, n]) => `${n} ${v}`);
  // Counts describe saved/report entries only; the gate result above remains authoritative, including stale/missing proof.
  const status = ['','**Reported ledger entries:** ' + [`${met} / ${entries.length} met`, ...rest].join(' · ')];
  const advisories = [...new Set(options.advisories ?? [])];
  const advisoryNote = advisories.length ? ['', '**Run advisories (non-blocking):**', ...advisories.slice(0, 8).map((w) => `- ${safeCell(w.length > 1024 ? w.slice(0, 1021) + '...' : w)}`), ...(advisories.length > 8 ? [`- ${advisories.length - 8} more advisories; see the gate log.`] : [])] : [];
  const why = gate && !gate.ok && gate.problems.length ? ['', '**Gate findings:**', ...gate.problems.map((p) => `- ${safeCell(p)}`)] : [];
  const unproven = all.flatMap((l) => l.entries.filter((e) => e.verdict === 'unproven').map((e) => `#${l.issue} ${e.id}`));
  const note = unproven.length ? ['', `Silence is not proof: ${unproven.join(', ')} did not establish qualifying assertion evidence. Review the recorded counts and configured policy, then rerun.`] : [];
  const short = all.flatMap((l) => l.entries.filter((e) => e.verdict === 'insufficient').map((e) => `#${l.issue} ${e.id} (E${e.level ?? 0} of E${e.required ?? 0})`));
  const levelNote = short.length ? ['', `Below the evidence level the criterion requires: ${short.join(', ')}. The Evidence column says what is missing.`] : [];
  const flaky = all.flatMap((l) => l.entries.filter((e) => e.verdict === 'flaky').map((e) => `#${l.issue} ${e.id}`));
  const flakyNote = flaky.length ? ['', `Flaky, not failed: ${flaky.join(', ')} passed only on a retry. A flaky pass is not proof; fix the test, or quarantine it with an owner and an expiry (docs: flaky tests).`] : [];
  const quarantined = all.flatMap((l) => l.entries.flatMap((e) => (e.quarantined ?? []).map((q) => `#${l.issue} ${e.id}: ${safeCell(q.title)} (owner ${safeCell(q.owner)}, expires ${safeCell(q.expires)})`)));
  const quarantineNote = quarantined.length ? ['', 'Quarantined flaky tests, set aside and not counted as evidence:', ...quarantined.map((q) => `- ${q.replace(/[\r\n]+/g, ' ')}`)] : [];
  // Always shown, limit or not: one test standing in for many criteria is worth a reviewer's look.
  const wide = wideClaims(all);
  const wideNote = wide.length ? ['', `Tests claiming more than ${WIDE_CLAIM_NOTE_ABOVE} criteria (one test standing in for many; check it really proves each, or set --max-claims):`, ...wide.map((w) => `- ${safeCell(w.title)}: ${w.ids.length} criteria (${w.ids.join(', ')})`)] : [];
  const multi = groups.length > 1;
  const sections = groups.flatMap((g) => [...(multi && g.dir !== undefined ? ['', `### Proof folder \`${safeDir(g.dir)}\``] : []), '', ...g.ledgers.map((l) => renderLedgerMarkdown(l, { evidenceUrl: options.runUrl }))]);
  return [COMMENT_MARKER, head, ...status, ...advisoryNote, ...why, ...note, ...levelNote, ...flakyNote, ...quarantineNote, ...wideNote, ...sections].join('\n');
}
