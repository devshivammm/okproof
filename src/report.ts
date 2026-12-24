// okproof report: one static HTML file from one or more ledger JSON files.
//
// No script, no external asset, no network: inline CSS only, and a CSP meta tag that allows
// nothing else. Criterion text and test titles come from issues and test files, so every
// interpolated value goes through esc(). With several ledgers (for example the artifacts of
// earlier runs, given oldest first) the report shows a history per issue; with one it shows
// that run.
import { errorMessage } from './errors.js';
import { readdir } from 'node:fs/promises';
import { readFileCapped } from './proof.js';
import { safeWriteFile } from './safe-write.js';
import { ledgerSourceLabels } from './ledger-source-labels.js';
import { join } from 'node:path';
import { MAX_RESULTS_BYTES } from './junit.js';
import { validateLedger, type Ledger, type LedgerEntry } from './ledger.js';
import { WIDE_CLAIM_NOTE_ABOVE, wideClaims } from './wide-claims.js';

export interface ReportRun {
  /** What to call this run in the history: a file name, a date or a run number. */
  label: string;
  ledger: Ledger;
}

const VERDICTS = ['met', 'failed', 'unproven', 'untested', 'insufficient', 'flaky', 'partial', 'wrong-build'] as const;

export function esc(value: unknown): string {
  return String(value ?? '')
    .split('&').join('&amp;')
    .split('<').join('&lt;')
    .split('>').join('&gt;')
    .split('"').join('&quot;')
    .split("'").join('&#39;');
}

interface Counts {
  total: number;
  flaky: number;
  verdicts: Record<(typeof VERDICTS)[number], number>;
}

export function countEntries(entries: LedgerEntry[]): Counts {
  const verdicts = { met: 0, failed: 0, unproven: 0, untested: 0, insufficient: 0, flaky: 0, partial: 0, 'wrong-build': 0 };
  let flaky = 0;
  for (const e of entries) {
    if (e.verdict in verdicts) verdicts[e.verdict] += 1;
    for (const t of e.tests ?? []) if (t.status === 'flaky') flaky += 1;
  }
  return { total: entries.length, flaky, verdicts };
}

export const CSS = `
:root{color-scheme:light dark;--bg:#fff;--fg:#1c1f23;--mute:#5b636d;--line:#d6dae0;--ok:#116329;--bad:#b3261e;--warn:#8a5a00;--link:#134da5}
@media (prefers-color-scheme:dark){:root{--bg:#14171a;--fg:#e6e8eb;--mute:#9aa3ad;--line:#2d333b;--ok:#56d364;--bad:#ff7b72;--warn:#e3b341;--link:#8ab4ff}}
body{margin:0 auto;max-width:64rem;padding:1.5rem 1rem;background:var(--bg);color:var(--fg);font:15px/1.5 system-ui,sans-serif}
h1{font-size:1.4rem}h2{font-size:1.15rem;margin-top:2rem}table{border-collapse:collapse;width:100%;margin:.5rem 0}
caption{font-weight:600;text-align:left;padding:.25rem 0}
th,td{border-bottom:1px solid var(--line);padding:.35rem .5rem;text-align:left;vertical-align:top}th{color:var(--mute);font-weight:600}
.met{color:var(--ok)}.failed,.insufficient{color:var(--bad)}.unproven,.untested,.flaky{color:var(--warn)}.mute{color:var(--mute)}
a{color:var(--link)}:focus-visible{outline:2px solid var(--link);outline-offset:2px}
main > nav a{display:inline-block;box-sizing:border-box;min-width:24px;min-height:24px;padding:.125rem .25rem}
.wrap{overflow-x:auto}code{font-family:ui-monospace,monospace;font-size:.9em}
`;

/** A labelled scroll target keeps wide tables keyboard-accessible without script. */
export function reportTable(caption: string, columns: readonly string[], rows: string): string {
  const name = esc(caption);
  const headings = columns.map((column) => `<th scope="col">${esc(column)}</th>`).join('');
  return `<div class="wrap" role="region" aria-label="${name}" tabindex="0"><table><caption>${name}</caption><thead><tr>${headings}</tr></thead><tbody>${rows}</tbody></table></div>`;
}

function historyTable(rows: ReportRun[], caption: string): string {
  const body = rows
    .map(({ label, ledger }) => {
      const c = countEntries(ledger.entries);
      return `<tr><th scope="row">${esc(label)}</th><td>${c.verdicts.met} / ${c.total}</td><td class="failed">${c.verdicts.failed}</td><td class="unproven">${c.verdicts.unproven}</td><td class="untested">${c.verdicts.untested}</td><td class="insufficient">${c.verdicts.insufficient}</td><td class="flaky">${c.flaky}</td><td>${ledger.proven ? '<span class="met">proven</span>' : '<span class="failed">not proven</span>'}</td></tr>`;
    })
    .join('');
  return reportTable(caption, ['Run', 'Met', 'Failed', 'Unproven', 'Untested', 'Insufficient', 'Flaky tests', 'Result'], body);
}

function criteriaTable(ledger: Ledger): string {
  const body = ledger.entries
    .map((e) => {
      const level = e.level === undefined ? '' : `E${e.level}${e.required !== undefined ? ` (needs E${e.required})` : ''}`;
      const tests = (e.tests ?? []).map((t) => `${esc(t.title)} <span class="mute">[${esc(t.status)}]</span>`).join('<br>') || '<span class="mute">no test claims it</span>';
      return `<tr><th scope="row"><code>${esc(e.id)}</code></th><td>${esc(e.text)}</td><td class="${esc(e.verdict)}">${esc(e.verdict)}</td><td>${esc(level)}</td><td>${tests}</td></tr>`;
    })
    .join('');
  return reportTable(`Criteria for issue #${ledger.issue}`, ['Criterion', 'Text', 'Verdict', 'Level', 'Tests'], body);
}

/** The report as one HTML document. Runs are in the order given (oldest first). */
export function buildReportHtml(runs: ReportRun[]): string {
  const issues = new Map<string, ReportRun[]>();
  for (const r of runs) {
    const list = issues.get(r.ledger.issue) ?? [];
    list.push(r);
    issues.set(r.ledger.issue, list);
  }
  const issueRuns = [...issues.entries()];
  const contents = issueRuns.map(([issue], i) => `<li><a href="#issue-${i + 1}">Issue #${esc(issue)} summary</a> · <a href="#criteria-${i + 1}">Issue #${esc(issue)} criteria</a></li>`).join('');
  const sections = issueRuns.map(([issue, list], i) => {
    const latest = list[list.length - 1]!;
    const history = list.length > 1 ? `<h3>History (${list.length} runs, oldest first)</h3>${historyTable(list, `Run history for issue #${issue}`)}` : '';
    return `<section><h2 id="issue-${i + 1}" tabindex="-1">#${esc(issue)} ${esc(latest.ledger.title)}</h2>${historyTable([latest], `Latest run for issue #${issue}`)}${history}<h3 id="criteria-${i + 1}" tabindex="-1">Criteria in ${esc(latest.label)}</h3>${criteriaTable(latest.ledger)}</section>`;
  });
  const wide = wideClaims(runs.map((r) => r.ledger));
  const wideHtml = wide.length ? `<section><h2>Tests claiming more than ${WIDE_CLAIM_NOTE_ABOVE} criteria</h2><p class="mute">One test standing in for many criteria: check it really proves each one, or set a limit with --max-claims.</p><ul>${wide.map((w) => `<li>${esc(w.title)}: ${w.ids.length} criteria (${esc(w.ids.join(', '))})</li>`).join('')}</ul></section>` : '';
  const all = runs.flatMap((r) => r.ledger.entries);
  const total = countEntries(all);
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src data:">
<title>okproof report</title><style>${CSS}</style></head><body>
<main>
<h1>okproof report</h1>
<p class="mute">${runs.length} ledger${runs.length === 1 ? '' : 's'}, ${issues.size} issue${issues.size === 1 ? '' : 's'}. Static file: no scripts, no external assets. Verdicts are those in the ledger files; this report does not re-judge them. ${total.flaky} flaky test result${total.flaky === 1 ? '' : 's'} across all runs.</p>
${contents ? `<nav aria-label="On this page"><ul>${contents}</ul></nav>` : ''}
${sections.join('\n')}
${wideHtml}
</main>
</body></html>
`;
}

/** Reads ledger JSON files; a directory contributes its ledger-*.json files, by name. */
export async function readRuns(inputs: string[]): Promise<ReportRun[]> {
  const files: string[] = [];
  for (const p of inputs) {
    if (p.endsWith('.json')) files.push(p);
    else files.push(...(await readdir(p)).filter((n) => n.startsWith('ledger-') && n.endsWith('.json')).sort().map((n) => join(p, n)));
  }
  const runs: ReportRun[] = [];
  const labels = ledgerSourceLabels(files);
  for (const [i, f] of files.entries()) {
    let doc: unknown;
    const read = await readFileCapped(f, MAX_RESULTS_BYTES);
    if ('skipped' in read) throw new Error(`${f} ${read.skipped}; refusing to read it.`);
    try {
      doc = JSON.parse(read.text);
    } catch (e) {
      throw new Error(`${f} is not valid JSON: ${errorMessage(e)}`);
    }
    const checked = validateLedger(doc);
    if (!checked.ok) throw new Error(`${f} is not a valid okproof ledger: ${checked.problems.slice(0, 3).join('; ')}`);
    runs.push({ label: labels[i]!, ledger: checked.ledger });
  }
  return runs;
}

/** okproof report [--out file] <ledger.json|dir>... */
export async function runReportCommand(argv: string[]): Promise<number> {
  let out = 'okproof-report.html';
  const inputs: string[] = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    if (a === '--out') out = argv[++i] ?? '';
    else if (a.startsWith('--out=')) out = a.slice('--out='.length);
    else if (a.startsWith('--')) {
      console.error(`Unknown option ${a}. Usage: okproof report [--out file.html] <ledger.json|dir>...`);
      return 2;
    } else inputs.push(a);
  }
  if (out === '' || inputs.length === 0) {
    console.error('Usage: okproof report [--out file.html] <ledger.json|dir>... (a directory contributes its ledger-*.json files)');
    return 2;
  }
  const runs = await readRuns(inputs);
  if (runs.length === 0) {
    console.error('No ledger files found.');
    return 2;
  }
  try {
    await safeWriteFile(out, buildReportHtml(runs));
  } catch (e) {
    const message = errorMessage(e);
    if (!message.startsWith('Refusing to write')) throw e;
    console.error(message);
    return 2;
  }
  console.log(`Wrote ${out} (${runs.length} ledger${runs.length === 1 ? '' : 's'}).`);
  return 0;
}
