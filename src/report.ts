// okproof report: one static HTML file from one or more ledger JSON files.
//
// No script, no external asset, no network: inline CSS only, and a CSP meta tag that allows
// nothing else. Criterion text and test titles come from issues and test files, so every
// interpolated value goes through esc(). With several ledgers (for example the artifacts of
// earlier runs, in supplied order) the report shows a history per issue; with one it shows
// that run.
import { errorMessage } from './errors.js';
import { readdir } from 'node:fs/promises';
import { readFileCapped } from './proof.js';
import { safeWriteFile } from './safe-write.js';
import { ledgerSourceLabels } from './ledger-source-labels.js';
import { join } from 'node:path';
import { MAX_RESULTS_BYTES } from './junit.js';
import { assertionEvidenceLabels, validateLedger, testngOtrMappingAmbiguity, type Ledger, type LedgerEntry } from './ledger.js';
import { WIDE_CLAIM_NOTE_ABOVE, wideClaims } from './wide-claims.js';
import { blockingReason, needsLiveCheck } from './decision.js';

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
h1,h2,h3{overflow-wrap:anywhere}
h1{font-size:1.4rem}h2{font-size:1.15rem;margin-top:2rem}table{border-collapse:collapse;width:100%;margin:.5rem 0}
caption{font-weight:600;text-align:left;padding:.25rem 0}
th,td{border-bottom:1px solid var(--line);padding:.35rem .5rem;text-align:left;vertical-align:top}th{color:var(--mute);font-weight:600}
.met{color:var(--ok)}.failed,.insufficient{color:var(--bad)}.unproven,.untested,.flaky{color:var(--warn)}.mute{color:var(--mute)}
a{color:var(--link)}:focus-visible{outline:2px solid var(--link);outline-offset:2px}
main > nav a{display:inline-block;box-sizing:border-box;min-width:24px;min-height:24px;padding:.125rem .25rem}
.wrap{overflow-x:auto}code{font-family:ui-monospace,monospace;font-size:.9em}
.run-advisories{border-inline-start:3px solid var(--warn);padding:.25rem .75rem;margin:1rem 0;overflow-wrap:anywhere}.run-advisories h3{margin:.25rem 0}.run-advisories ul{padding-inline-start:1.25rem}.run-advisories p{margin:.35rem 0}
`;

// Report-only styles keep the history/proof-page presentation and its keyboard contract unchanged.
// Embedded data URLs are the checked-in light/dark logo marks, not external report assets.
const REPORT_CSS = `
@media print{html:root{color-scheme:light;--bg:#fff;--fg:#1c1f23;--mute:#5b636d;--line:#d6dae0;--ok:#116329;--bad:#b3261e;--warn:#8a5a00;--link:#134da5}}
.report-ui{max-width:58rem;font-size:15px}.report-ui h1{display:flex;align-items:center;gap:.6rem;font-size:1.5rem;margin:0 0 1rem}
.report-ui h1::before{content:"";display:block;width:1.9rem;height:1.9rem;flex:none;background:center/contain no-repeat url(data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHZpZXdCb3g9IjAgMCAxMzYgMTM4IiB3aWR0aD0iMTM2IiBoZWlnaHQ9IjEzOCIgcm9sZT0iaW1nIiBhcmlhLWxhYmVsPSJva3Byb29mIGV2aWRlbmNlIGdhdGUgbWFyayBjb25jZXB0Ij48dGl0bGU+b2twcm9vZiBldmlkZW5jZSBnYXRlIG1hcmsgY29uY2VwdDwvdGl0bGU+PHBhdGggZD0iTTEzIDM2IEw3NyA5IFE4MyA2IDg3IDEwIFE5MCAxMyA5MCAxOCBMOTAgMzIgTDM2IDU1IEwzNiAxMDAgTDEzIDExMCBaIiBmaWxsPSIjMTAyYjI0Ii8+PHBhdGggZD0iTTQyIDU4IEwxMDYgMzEgUTExMyAyOCAxMTcgMzIgUTEyMCAzNSAxMjAgNDEgTDEyMCA5OCBMOTggMTA3IEw5OCA2NSBMNjUgNzkgTDY1IDEyMCBMNDIgMTMwIFoiIGZpbGw9IiMwYTZiM2EiLz48L3N2Zz4=)}
@media screen and (prefers-color-scheme:dark){.report-ui h1::before{background-image:url(data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHZpZXdCb3g9IjAgMCAxMzYgMTM4IiB3aWR0aD0iMTM2IiBoZWlnaHQ9IjEzOCIgcm9sZT0iaW1nIiBhcmlhLWxhYmVsPSJva3Byb29mIEV2aWRlbmNlIEdhdGUgbWFyayBmb3IgZGFyayBzdXJmYWNlcyI+PHRpdGxlPm9rcHJvb2YgRXZpZGVuY2UgR2F0ZSBtYXJrIGZvciBkYXJrIHN1cmZhY2VzPC90aXRsZT48cGF0aCBkPSJNMTMgMzYgTDc3IDkgUTgzIDYgODcgMTAgUTkwIDEzIDkwIDE4IEw5MCAzMiBMMzYgNTUgTDM2IDEwMCBMMTMgMTEwIFoiIGZpbGw9IiNmNGZmZjciLz48cGF0aCBkPSJNNDIgNTggTDEwNiAzMSBRMTEzIDI4IDExNyAzMiBRMTIwIDM1IDEyMCA0MSBMMTIwIDk4IEw5OCAxMDcgTDk4IDY1IEw2NSA3OSBMNjUgMTIwIEw0MiAxMzAgWiIgZmlsbD0iIzU1OWQ3NSIvPjwvc3ZnPg==)}}
.report-ui section{margin-block:2rem;padding-block-start:.25rem}.report-ui h2{font-size:1.2rem;margin:0 0 .8rem}
.report-decision{display:flex;align-items:center;justify-content:space-between;gap:1rem;flex-wrap:wrap;border:1px solid var(--line);border-left:4px solid var(--line);border-radius:8px;padding:1rem}
.report-decision:has(.failed){border-left-color:var(--bad)}.report-decision:has(.met){border-left-color:var(--ok)}.report-decision strong{font-size:1.5rem;display:block;text-transform:capitalize}
.report-decision .report-met-count{font-size:1.2rem;font-weight:700;text-align:end}
.report-counts{display:grid;grid-template-columns:repeat(auto-fit,minmax(7rem,1fr));gap:.5rem;margin:.75rem 0 1rem}.report-counts div{border:1px solid var(--line);padding:.45rem .65rem;border-radius:6px;display:flex;gap:.5rem;align-items:center;flex-wrap:wrap}.report-counts dt{font-size:.85rem;overflow-wrap:anywhere}.report-counts dd{font-size:1.15rem;font-weight:700;margin:0;order:-1}
.report-attention{list-style:none;margin:.5rem 0 1.2rem;padding:0;display:grid;gap:.5rem}.report-attention li{border:1px solid var(--line);border-radius:8px;padding:.85rem;min-width:0;overflow-wrap:anywhere}.report-attention li p{margin:.35rem 0}.report-attention-head{display:flex;justify-content:space-between;align-items:flex-start;gap:.5rem;flex-wrap:wrap}.report-attention-head code{overflow-wrap:anywhere}.report-status{font-size:.8rem;font-weight:700;display:inline-block;border:1px solid currentColor;border-radius:4px;padding:.1rem .4rem}.report-status.wrong-build{color:var(--bad)}.report-status.partial{color:var(--warn)}.report-counts .wrong-build,.report-ui td.wrong-build{color:var(--bad)}.report-counts .partial,.report-ui td.partial{color:var(--warn)}
.report-assertion-origin{margin-block-start:.25rem}
.report-source{margin:.5rem 0 1.2rem;padding:.35rem 0;border-block:1px solid var(--line);overflow-wrap:anywhere}.report-source summary{cursor:pointer;min-height:24px;font-weight:600}.report-source p{margin:.45rem 0}.report-ui .wrap{max-width:100%}.report-ui th,.report-ui td{overflow-wrap:anywhere}.report-ui h3{font-size:1.03rem}
.report-ui th[scope="col"]{overflow-wrap:normal}
.report-ui td:is(.met,.failed,.unproven,.untested,.insufficient,.flaky,.partial,.wrong-build),.report-ui td>span:is(.met,.failed){overflow-wrap:normal;white-space:nowrap}
@media (max-width:480px){.report-ui{padding:.9rem .7rem}.report-ui section{margin-block:1.5rem}.report-decision{padding:.7rem;gap:.5rem}.report-decision strong{font-size:1.25rem}.report-decision .report-met-count{font-size:1rem;text-align:start}.report-counts{grid-template-columns:repeat(auto-fit,minmax(6.5rem,1fr))}.report-attention li{padding:.65rem}}
`;

const MAX_ATTENTION_ENTRIES = 12;
const NEXT_STEP: Record<Exclude<LedgerEntry['verdict'], 'met'>, string> = {
  failed: 'Inspect the failed tagged test, fix the behavior, and rerun.',
  untested: 'Add a tagged test for this criterion and rerun.',
  unproven: 'Supply qualifying assertion evidence and rerun.',
  insufficient: 'Supply the evidence level required by this criterion.',
  flaky: 'Resolve the flaky test and rerun; retry-only passes are not proof.',
  partial: 'Obtain complete results and rerun.',
  'wrong-build': 'Confirm the tested build identity and rerun.',
};

/** Surface only stored run advisories, independently of the saved criterion verdicts. */
export function reportRunAdvisories(runs: readonly ReportRun[]): string {
  const affected = runs.filter(({ ledger }) => (ledger.incomplete?.length ?? 0) > 0);
  if (affected.length === 0) return '';
  const limit = MAX_ATTENTION_ENTRIES;
  const latest = runs[runs.length - 1];
  const short = (value: string): string => esc(value.length > 300 ? value.slice(0, 300) + '…' : value);
  const items = affected.slice(-limit).map(run => {
    const reasons = run.ledger.incomplete!;
    const details = reasons.slice(0, limit).map(short).join('; ');
    const more = reasons.length > limit ? `; ${reasons.length - limit} more recorded reasons` : '';
    return `<li><strong>${short(run.label)}${run === latest ? ' (latest supplied run)' : ''}:</strong> ${details}${more}</li>`;
  }).join('');
  const omitted = affected.length > limit ? `<p class="mute">${affected.length - limit} earlier affected runs not shown.</p>` : '';
  return `<div class="run-advisories"><h3>Recorded incomplete-run advisory</h3><p>A failing result may be missing; rerun the tests before trusting a met criterion. Saved verdicts are unchanged.</p>${omitted}<ul>${items}</ul></div>`;
}

function reportDecision(ledger: Ledger): string {
  const counts = countEntries(ledger.entries);
  const status = ledger.proven ? 'met' : 'failed';
  const verdict = ledger.proven ? 'proven' : 'not proven';
  const reason = blockingReason(ledger);
  const live = needsLiveCheck(ledger);
  const metrics = VERDICTS.filter((v) => v === 'met' || counts.verdicts[v] > 0)
    .map((v) => `<div><dt>${esc(v)}</dt><dd class="${esc(v)}">${counts.verdicts[v]}</dd></div>`).join('');
  const liveDetails = live.length ? `<p class="mute">Still needs a live check after deploy: ${live.slice(0, MAX_ATTENTION_ENTRIES).map((v) => esc(`${v.id} (${v.why})`)).join(', ')}${live.length > MAX_ATTENTION_ENTRIES ? `; and ${live.length - MAX_ATTENTION_ENTRIES} more` : ''}.</p>` : '';
  return `<div class="report-decision"><div><span class="mute">Latest supplied result</span><strong class="${status}">${verdict}</strong></div><span class="report-met-count">${counts.verdicts.met} / ${counts.total} criteria met</span></div><dl class="report-counts" aria-label="Latest supplied verdict counts">${metrics}</dl>${reason ? `<p>Blocked because ${esc(reason)}</p>` : ''}${liveDetails}`;
}

function attentionNextStep(entry: LedgerEntry & { verdict: Exclude<LedgerEntry['verdict'], 'met'> }): string {
  if (entry.verdict === 'partial') return NEXT_STEP.partial;
  if (entry.verdict === 'unproven') {
    const ambiguity = testngOtrMappingAmbiguity(entry);
    if (ambiguity) return ambiguity;
  }
  if (entry.gaps?.[0] !== undefined) return entry.gaps[0];
  if (entry.verdict === 'failed') {
    // Respect only the quarantine disposition recorded in this saved ledger;
    // do not re-evaluate it or infer it from a matching title alone.
    const recorded = new Set((entry.quarantined ?? []).map(q => JSON.stringify([q.title, q.owner, q.expires])));
    const counted = entry.tests.filter(t => !(t.status === 'flaky' && t.quarantined &&
      recorded.has(JSON.stringify([t.title, t.quarantined.owner, t.quarantined.expires]))));
    if (counted.some(t => t.status === 'skipped') && counted.every(t => t.status === 'passed' || t.status === 'skipped')) {
      return 'Run the skipped tagged test and evaluate fresh results; skipped tests do not prove the criterion.';
    }
  }
  return NEXT_STEP[entry.verdict];
}

function reportAttention(ledger: Ledger): string {
  const entries = ledger.entries.filter((e): e is LedgerEntry & { verdict: Exclude<LedgerEntry['verdict'], 'met'> } => e.verdict !== 'met');
  if (entries.length === 0) return '';
  const rows = entries.slice(0, MAX_ATTENTION_ENTRIES).map((e) => {
    const level = e.level === undefined ? '' : `E${e.level}${e.required === undefined ? '' : ` / E${e.required} required`}`;
    return `<li><div class="report-attention-head"><code>${esc(e.id)}</code><span class="report-status ${esc(e.verdict)}">${esc(e.verdict)}</span></div><p><strong>${esc(e.text)}</strong></p>${e.reason ? `<p>${esc(e.reason)}</p>` : ''}<p class="mute">${esc(level)}${level ? ' · ' : ''}Next: ${esc(attentionNextStep(e))}</p></li>`;
  }).join('');
  const more = entries.length > MAX_ATTENTION_ENTRIES ? `<p class="mute">${entries.length - MAX_ATTENTION_ENTRIES} more unmet criteria; see the full criteria table below.</p>` : '';
  return `<h3>What needs attention (${entries.length})</h3><ul class="report-attention">${rows}</ul>${more}`;
}

function reportSource(latest: ReportRun): string {
  const { ledger } = latest;
  const run = ledger.run;
  const fields = [
    ['Source', latest.label],
    ['Recorded run ID', run?.id ?? run?.run_id],
    ['Recorded commit', run?.sha ?? run?.commit],
    ['Recorded time', run?.timestamp ?? run?.at],
    ['Results digest', ledger.results_sha256],
    ['Proof digest', ledger.proof_sha256],
  ].filter((v): v is [string, string] => v[1] !== undefined && v[1] !== '');
  return `<details class="report-source"><summary>Source and run information</summary>${fields.map(([name, value]) => `<p><strong>${esc(name)}:</strong> <code>${esc(value)}</code></p>`).join('')}<p class="mute">${run?.id || run?.run_id || run?.sha || run?.commit ? 'Recorded run information is shown as supplied by the ledger.' : 'No CI run identity is supplied by this ledger.'} The static report is not a CI attestation.</p></details>`;
}

/** A labelled scroll target keeps wide tables keyboard-accessible without script. */
export function reportTable(caption: string, columns: readonly string[], rows: string): string {
  const name = esc(caption);
  const headings = columns.map((column) => `<th scope="col">${esc(column)}</th>`).join('');
  return `<div class="wrap" role="region" aria-label="${name}" tabindex="0"><table><caption>${name}</caption><thead><tr>${headings}</tr></thead><tbody>${rows}</tbody></table></div>`;
}

function historyTable(rows: ReportRun[], caption: string): string {
  const hasPartial = rows.some(({ ledger }) => ledger.entries.some(e => e.verdict === 'partial'));
  const hasWrongBuild = rows.some(({ ledger }) => ledger.entries.some(e => e.verdict === 'wrong-build'));
  const body = rows
    .map(({ label, ledger }) => {
      const c = countEntries(ledger.entries);
      return `<tr><th scope="row">${esc(label)}</th><td>${c.verdicts.met} / ${c.total}</td><td class="failed">${c.verdicts.failed}</td><td class="unproven">${c.verdicts.unproven}</td><td class="untested">${c.verdicts.untested}</td><td class="insufficient">${c.verdicts.insufficient}</td>${hasPartial ? `<td class="partial">${c.verdicts.partial}</td>` : ''}${hasWrongBuild ? `<td class="wrong-build">${c.verdicts['wrong-build']}</td>` : ''}<td class="flaky">${c.flaky}</td><td>${ledger.proven ? '<span class="met">proven</span>' : '<span class="failed">not proven</span>'}</td></tr>`;
    })
    .join('');
  return reportTable(caption, ['Run', 'Met', 'Failed', 'Unproven', 'Untested', 'Insufficient', ...(hasPartial ? ['Partial'] : []), ...(hasWrongBuild ? ['Wrong build'] : []), 'Flaky tests', 'Result'], body);
}

function criteriaTable(ledger: Ledger): string {
  const body = ledger.entries
    .map((e) => {
      const level = e.level === undefined ? '' : `E${e.level}${e.required !== undefined ? ` (needs E${e.required})` : ''}`;
      const tests = (e.tests ?? []).map((t) => `${esc(t.title)} <span class="mute">[${esc(t.status)}]</span>`).join('<br>') || '<span class="mute">no test claims it</span>';
      const origins = assertionEvidenceLabels(e);
      const origin = origins.length ? `<div class="mute report-assertion-origin">${origins.map(esc).join('<br>')}</div>` : '';
      return `<tr><th scope="row"><code>${esc(e.id)}</code></th><td>${esc(e.text)}</td><td class="${esc(e.verdict)}">${esc(e.verdict)}</td><td>${esc(level)}</td><td>${tests}${origin}</td></tr>`;
    })
    .join('');
  return reportTable(`Criteria for issue #${ledger.issue}`, ['Criterion', 'Text', 'Verdict', 'Level', 'Tests'], body);
}

/** The report as one HTML document. Runs are in the supplied order; timestamps do not reorder them. */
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
    const history = list.length > 1 ? `<h3>History (${list.length} runs, supplied order)</h3>${historyTable(list, `Run history for issue #${issue}`)}` : '';
    return `<section><h2 id="issue-${i + 1}" tabindex="-1">#${esc(issue)} ${esc(latest.ledger.title)}</h2>${reportDecision(latest.ledger)}${reportRunAdvisories(list)}${reportAttention(latest.ledger)}${reportSource(latest)}${historyTable([latest], `Latest supplied run for issue #${issue}`)}${history}<h3 id="criteria-${i + 1}" tabindex="-1">Criteria in ${esc(latest.label)}</h3>${criteriaTable(latest.ledger)}</section>`;
  });
  const wide = wideClaims(runs.map((r) => r.ledger));
  const wideHtml = wide.length ? `<section><h2>Tests claiming more than ${WIDE_CLAIM_NOTE_ABOVE} criteria</h2><p class="mute">One test standing in for many criteria: check it really proves each one, or set a limit with --max-claims.</p><ul>${wide.map((w) => `<li>${esc(w.title)}: ${w.ids.length} criteria (${esc(w.ids.join(', '))})</li>`).join('')}</ul></section>` : '';
  const all = runs.flatMap((r) => r.ledger.entries);
  const total = countEntries(all);
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src data:">
<title>okproof report</title><style>${CSS}${REPORT_CSS}</style></head><body class="report-ui">
<main>
<h1>okproof report</h1>
<p class="mute">${runs.length} ledger${runs.length === 1 ? '' : 's'}, ${issues.size} issue${issues.size === 1 ? '' : 's'}. Runs are in supplied order; each issue status is from its last supplied run. Static file: no scripts, no external assets. Verdicts are those in the ledger files; this report does not re-judge them. ${total.flaky} flaky test result${total.flaky === 1 ? '' : 's'} across all runs.</p>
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
