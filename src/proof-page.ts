// okproof page: one static HTML proof page for a repository, built from its ledgers. For each issue it shows the
// criteria as rows and the runs (in supplied order) as columns, so the history of every criterion's verdict across pull
// requests reads at a glance, and it lists the sha256 of every ledger file so each one can be verified (`sha256sum`
// against the listed digest, and `gh attestation verify` for the signed ledger). No hosting: the output is one file
// with inline CSS, no script and no external asset; publish it wherever static files are served, or keep it as a CI artifact.
import { createHash } from 'node:crypto';
import { readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { PAGE_USAGE } from './cli-usage.js';
import { MAX_RESULTS_BYTES } from './junit.js';
import { readFileCapped } from './proof.js';
import { safeWriteFile } from './safe-write.js';
import { ledgerSourceLabels } from './ledger-source-labels.js';
import { validateLedger, type Ledger } from './ledger.js';
import { CSS, esc, reportTable, reportRunAdvisories } from './report.js';

export interface PageRun {
  label: string;
  ledger: Ledger;
  /** sha256 (hex) of the ledger file's bytes. */
  sha256: string;
}

// Only the run's recorded wording is shown; the saved verdict itself is never changed.
const PAGE_CSS = '.history-wording{display:block;margin-top:.25rem;max-width:28rem;overflow-wrap:anywhere}';

const cell = (entry: Ledger['entries'][number] | undefined, rowText: string | undefined): string => {
  if (entry === undefined) return '<td class="mute">Not in this run</td>';
  const wording = entry.text !== rowText ? `<span class="history-wording mute">Recorded wording differs: ${esc(entry.text)}</span>` : '';
  return `<td class="${esc(entry.verdict)}">${esc(entry.verdict)}${wording}</td>`;
};

export function buildProofPage(runs: PageRun[], opts: { title?: string } = {}): string {
  const title = opts.title ?? 'okproof proof page';
  const byIssue = new Map<string, PageRun[]>();
  for (const r of runs) byIssue.set(r.ledger.issue, [...(byIssue.get(r.ledger.issue) ?? []), r]);
  const issueRuns = [...byIssue.entries()];
  const contents = issueRuns.map(([issue], i) => `<li><a href="#issue-${i + 1}">Issue #${esc(issue)} history</a></li>`).join('');
  const sections = issueRuns.map(([issue, list], i) => {
    const latest = list[list.length - 1]!;
    const ids: string[] = [];
    const text = new Map<string, string>();
    for (const r of list) for (const e of r.ledger.entries) if (!text.has(e.id)) { ids.push(e.id); text.set(e.id, e.text); }
    for (const e of latest.ledger.entries) text.set(e.id, e.text);
    const rows = ids
      .map((id) => `<tr><th scope="row"><code>${esc(id)}</code></th><td>${esc(text.get(id))}</td>${list.map((r) => cell(r.ledger.entries.find((e) => e.id === id), text.get(id))).join('')}</tr>`)
      .join('');
    const state = latest.ledger.proven ? '<span class="met">proven</span>' : '<span class="failed">not proven</span>';
    return `<section><h2 id="issue-${i + 1}" tabindex="-1">#${esc(issue)} ${esc(latest.ledger.title)} ${state}</h2>${reportRunAdvisories(list)}${reportTable(`Criterion history for issue #${issue}`, ['Criterion', 'Text', ...list.map((r) => r.label)], rows)}</section>`;
  });
  const digests = runs.map((r) => `<tr><th scope="row">${esc(r.label)}</th><td>#${esc(r.ledger.issue)}</td><td><code>${esc(r.sha256)}</code></td></tr>`).join('');
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src data:">
<style>@media print{html:root{color-scheme:light;--bg:#fff;--fg:#1c1f23;--mute:#5b636d;--line:#d6dae0;--ok:#116329;--bad:#b3261e;--warn:#8a5a00;--link:#134da5}[aria-label="Ledger digests"] td code{overflow-wrap:anywhere}[aria-label^="Criterion history for issue #"] th[scope="col"]:nth-child(n+3){overflow-wrap:anywhere}}</style>
<title>${esc(title)}</title><style>${CSS}${PAGE_CSS}</style></head><body>
<main>
<h1>${esc(title)}</h1>
<p class="mute">${runs.length} ledger${runs.length === 1 ? '' : 's'}, ${byIssue.size} issue${byIssue.size === 1 ? '' : 's'}; runs in supplied order; each issue status is from its last supplied run. Static file: no scripts, no external assets. Verdicts are copied from the ledgers, not re-judged.</p>
<nav aria-label="On this page"><ul>${contents}<li><a href="#verify-ledgers">Verify the ledgers</a></li></ul></nav>
${sections.join('\n')}
<h2 id="verify-ledgers" tabindex="-1">Verify the ledgers</h2>
<p class="mute">Each ledger file can be checked against its digest with <code>sha256sum</code>; a ledger signed by the Action can be checked with <code>gh attestation verify &lt;ledger&gt; --repo &lt;owner/repo&gt;</code>.</p>
${reportTable('Ledger digests', ['Run', 'Issue', 'sha256'], digests)}
</main>
</body></html>
`;
}

/** Reads ledger files (a directory contributes its ledger-*.json files, by name), keeping each file's sha256. Order given is order shown. */
export async function readPageRuns(inputs: string[]): Promise<PageRun[]> {
  const files: string[] = [];
  for (const p of inputs) {
    if (p.endsWith('.json')) files.push(p);
    else files.push(...(await readdir(p)).filter((n) => n.startsWith('ledger-') && n.endsWith('.json')).sort().map((n) => join(p, n)));
  }
  const runs: PageRun[] = [];
  const labels = ledgerSourceLabels(files);
  for (const [i, f] of files.entries()) {
    const read = await readFileCapped(f, MAX_RESULTS_BYTES);
    if ('skipped' in read) throw new Error(`${f} ${read.skipped}; refusing to read it.`);
    let doc: unknown;
    try {
      doc = JSON.parse(read.text);
    } catch (e) {
      throw new Error(`${f} is not valid JSON: ${(e as Error).message}`);
    }
    const checked = validateLedger(doc);
    if (!checked.ok) throw new Error(`${f} is not a valid okproof ledger: ${checked.problems.slice(0, 3).join('; ')}`);
    runs.push({ label: labels[i]!, ledger: checked.ledger, sha256: createHash('sha256').update(read.text).digest('hex') });
  }
  return runs;
}

/** okproof page [--out file.html] [--title text] <ledger.json|dir>... */
export async function runPageCommand(argv: string[]): Promise<number> {
  const usage = `Usage: ${PAGE_USAGE}`;
  let out = 'okproof-proof-page.html';
  let title: string | undefined;
  const inputs: string[] = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    if (a === '--out') out = argv[++i] ?? '';
    else if (a.startsWith('--out=')) out = a.slice(6);
    else if (a === '--title') title = argv[++i];
    else if (a.startsWith('--title=')) title = a.slice(8);
    else if (a.startsWith('--')) {
      console.error(`Unknown option ${a}. ${usage}`);
      return 2;
    } else inputs.push(a);
  }
  if (out === '' || inputs.length === 0) {
    console.error(usage);
    return 2;
  }
  const runs = await readPageRuns(inputs);
  if (runs.length === 0) {
    console.error('No ledger files found.');
    return 2;
  }
  try {
    await safeWriteFile(out, buildProofPage(runs, { title }));
  } catch (e) {
    const message = (e as Error).message;
    if (!message.startsWith('Refusing to write')) throw e;
    console.error(message);
    return 2;
  }
  console.log(`Wrote ${out} (${runs.length} ledger${runs.length === 1 ? '' : 's'}).`);
  return 0;
}
