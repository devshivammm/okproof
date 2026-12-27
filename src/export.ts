// okproof export: ledger files in formats other tools read.
//
//   csv    the traceability matrix an auditor asks for: requirement, criterion, verdict, evidence level, test, run.
//          One row per criterion and test (a criterion with no test gets one row). Cells that a spreadsheet would run as a
//          formula are prefixed with a quote, so a test title cannot execute in Excel.
//   xray   Xray (Jira) JSON test-execution import: one test per criterion, its status from the verdict, and the issue as
//          the requirement key when --requirement-key gives a template such as "PROJ-{issue}".
//   stats  proof rate per group of ledgers. A group is the folder the ledgers came from, so artifacts kept one folder
//          per agent, model or team (runs/claude/..., runs/copilot/...) give a rate per agent.
//
//   metadata  opt-in JSON summary: only aggregate verdict/evidence counts and numeric CI run IDs.
//
// The verdicts are the ones in the ledgers; nothing is re-judged. Ledgers are validated as `okproof report` does.
import { dirname } from 'node:path';
import { errorMessage } from './errors.js';
import type { EvidenceLevel } from './evidence.js';
import { VERDICTS, type Ledger, type LedgerEntry, type Verdict } from './ledger.js';
import { readRuns, type ReportRun } from './report.js';
import { safeWriteFile } from './safe-write.js';
import { evidencePacketFromFiles } from './evidence-packet.js';

export const EXPORT_FORMATS = ['csv', 'xray', 'stats', 'metadata', 'evidence-packet'] as const;
export type ExportFormat = (typeof EXPORT_FORMATS)[number];

const EXPORT_USAGE = 'Usage: okproof export --format csv|xray|stats|metadata [--out file] [--requirement-key "PROJ-{issue}"] <ledger.json|dir>...';
const PACKET_USAGE = 'Usage: okproof export --format evidence-packet --max-bytes N --policy <policy.json> [--since <prior-packet.json>] <ledger.json>';
const METADATA_PREVIEW = [
  'Included: schema and schema version; per ledger, numeric CI runId (if recorded), proven flag, criterion count, and counts by verdict, achieved level and required level (E0-E4 or unrecorded).',
  'Excluded: issue and criterion IDs, issue titles, criterion text, test names and details, file names and paths, evidence references, commit IDs, timestamps, and all other known or unknown ledger fields.',
  'Counts and run IDs can still reveal information. Review the summary before sharing. This is not a ledger or a verification of its claims.',
].join('\n') + '\n';

const runOf = (l: Ledger): { commit: string; at: string } => ({
  commit: l.run?.commit ?? l.run?.sha ?? '',
  at: l.run?.at ?? l.run?.timestamp ?? '',
});

/** A CSV cell: quoted, quotes doubled, and a leading = + - @ | % or whitespace neutralised (CSV formula injection; some spreadsheets trim before evaluating). */
export function csvCell(value: unknown): string {
  let s = value === undefined || value === null ? '' : String(value);
  if (/^[\s=+\-@|%]/.test(s)) s = `'${s}`;
  return `"${s.replace(/"/g, '""')}"`;
}

const level = (n: number | undefined): string => (n === undefined ? '' : `E${n}`);

export function toCsv(runs: ReportRun[]): string {
  const head = ['run', 'issue', 'issue_title', 'criterion', 'criterion_text', 'verdict', 'level', 'required', 'test', 'test_status', 'test_file', 'evidence', 'commit', 'run_at'];
  const rows: string[] = [head.join(',')];
  for (const { label, ledger } of runs) {
    const { commit, at } = runOf(ledger);
    for (const e of ledger.entries) {
      const base = [label, ledger.issue, ledger.title, e.id, e.text, e.verdict, level(e.level), level(e.required)];
      const tests = e.tests.length > 0 ? e.tests : [undefined];
      for (const t of tests) rows.push([...base, t?.title, t?.status, t?.file, t?.evidence, commit, at].map(csvCell).join(','));
    }
  }
  return rows.join('\r\n') + '\r\n';
}

/** Xray's test statuses: a met criterion passed; anything else failed, except untested, which is TODO. */
function xrayStatus(e: LedgerEntry): string {
  return e.verdict === 'met' ? 'PASSED' : e.verdict === 'untested' ? 'TODO' : 'FAILED';
}

export function toXray(runs: ReportRun[], requirementKey?: string): Record<string, unknown> {
  // Xray describes one test execution. A single revision cannot attribute
  // records from several revisions (or unknown revisions) to that execution.
  const revisions = new Set(runs.map(({ ledger }) => runOf(ledger).commit));
  if (revisions.size > 1) {
    throw new Error(revisions.has('')
      ? 'Xray export has a missing revision among recorded revisions. Export separate runs.'
      : 'Xray export has mixed revisions. Export separate runs.');
  }
  const definitions = new Set<string>();
  for (const { ledger } of runs) for (const entry of ledger.entries) {
    if (definitions.has(entry.id)) throw new Error('Xray export has a duplicate criterion definition. Export separate runs.');
    definitions.add(entry.id);
  }
  const tests = runs.flatMap(({ ledger }) =>
    ledger.entries.map((e) => ({
      testInfo: {
        summary: `${e.id} ${e.text}`.slice(0, 255),
        type: 'Generic',
        definition: `okproof:${e.id}`,
        ...(requirementKey ? { requirementKeys: [requirementKey.split('{issue}').join(ledger.issue)] } : {}),
      },
      status: xrayStatus(e),
      comment: `okproof verdict: ${e.verdict}${e.level !== undefined ? `, evidence ${level(e.level)} of ${level(e.required)}` : ''}${e.tests.length ? `; tests: ${e.tests.map((t) => `${t.title} (${t.status})`).join('; ')}` : ''}`.slice(0, 4000),
    })),
  );
  const first = runs[0] ? runOf(runs[0].ledger) : { commit: '', at: '' };
  return { info: { summary: 'okproof acceptance criteria', description: 'Exported by okproof export --format xray', ...(first.commit ? { revision: first.commit } : {}) }, tests };
}

export interface GroupStats {
  group: string;
  ledgers: number;
  criteria: number;
  met: number;
  /** Share of criteria met, 0 to 100, one decimal. */
  rate: number;
  /** Ledgers in which every criterion was met. */
  proven: number;
  byVerdict: Record<string, number>;
}

export function toStats(runs: ReportRun[], groupOf: (r: ReportRun) => string): GroupStats[] {
  const groups = new Map<string, GroupStats>();
  for (const r of runs) {
    const name = groupOf(r);
    const g = groups.get(name) ?? { group: name, ledgers: 0, criteria: 0, met: 0, rate: 0, proven: 0, byVerdict: {} };
    g.ledgers++;
    if (r.ledger.proven) g.proven++;
    for (const e of r.ledger.entries) {
      g.criteria++;
      if (e.verdict === 'met') g.met++;
      g.byVerdict[e.verdict] = (g.byVerdict[e.verdict] ?? 0) + 1;
    }
    groups.set(name, g);
  }
  return [...groups.values()].map((g) => ({ ...g, rate: g.criteria === 0 ? 0 : Math.round((1000 * g.met) / g.criteria) / 10 })).sort((a, b) => a.group.localeCompare(b.group));
}

type LevelCounts = Record<`E${EvidenceLevel}` | 'unrecorded', number>;
const levelCounts = (): LevelCounts => ({ E0: 0, E1: 0, E2: 0, E3: 0, E4: 0, unrecorded: 0 });
const levelKey = (level: EvidenceLevel | undefined): keyof LevelCounts => level === undefined ? 'unrecorded' : `E${level}`;

function metadataRunId(run: Ledger['run']): string | undefined {
  // The current writer gives id the attempt suffix; the legacy alias carries only the numeric run ID.
  // Ledger validation allows arbitrary strings, so never pass a run object (or unchecked ID) through.
  if (run?.id !== undefined && /^[0-9]{1,20}(?:\.[0-9]{1,5})?$/.test(run.id)) return run.id;
  if (run?.run_id !== undefined && /^[0-9]{1,20}$/.test(run.run_id)) return run.run_id;
  return undefined;
}

function toMetadata(runs: ReportRun[]) {
  return {
    schema: 'okproof/metadata',
    schemaVersion: 1,
    ledgers: runs.map(({ ledger }) => {
      const runId = metadataRunId(ledger.run);
      const byVerdict = Object.fromEntries(VERDICTS.map((verdict) => [verdict, 0])) as Record<Verdict, number>;
      const byLevel = levelCounts();
      const byRequiredLevel = levelCounts();
      for (const entry of ledger.entries) {
        byVerdict[entry.verdict]++;
        byLevel[levelKey(entry.level)]++;
        byRequiredLevel[levelKey(entry.required)]++;
      }
      return {
        ...(runId === undefined ? {} : { runId }),
        proven: ledger.proven,
        criteria: ledger.entries.length,
        byVerdict,
        byLevel,
        byRequiredLevel,
      };
    }),
  };
}

export async function runExportCommand(args: string[]): Promise<number> {
  let format: ExportFormat | undefined;
  let out: string | undefined;
  let requirementKey: string | undefined;
  let hasOut = false;
  let hasRequirementKey = false;
  let preview = false;
  let packetPolicy: string | undefined;
  let packetSince: string | undefined;
  let packetBytes: number | undefined;
  const inputs: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const a = args[i]!;
    if (a === '--format' || a.startsWith('--format=')) {
      const f = a === '--format' ? (args[++i] ?? '') : a.slice('--format='.length);
      if (!(EXPORT_FORMATS as readonly string[]).includes(f)) {
        console.error(`--format must be one of ${EXPORT_FORMATS.join(', ')}.`);
        return 2;
      }
      if (format && format !== f && (format === 'metadata' || f === 'metadata' || format === 'evidence-packet' || f === 'evidence-packet')) {
        console.error(format === 'evidence-packet' || f === 'evidence-packet' ? 'The evidence-packet format cannot be combined with another export format.' : 'The metadata format cannot be combined with another export format.');
        return 2;
      }
      format = f as ExportFormat;
    } else if (a === '--out') {
      hasOut = true;
      out = args[++i];
      if (!out || out.startsWith('--')) {
        console.error('--out requires a file value.');
        return 2;
      }
    } else if (a === '--requirement-key') {
      hasRequirementKey = true;
      requirementKey = args[++i];
      if (!requirementKey || requirementKey.startsWith('--')) {
        console.error('--requirement-key requires a template value, such as PROJ-{issue}.');
        return 2;
      }
    } else if (a === '--max-bytes' || a === '--policy' || a === '--since') {
      const value = args[++i];
      if (!value || value.startsWith('-') || (a === '--max-bytes' && (!/^[1-9][0-9]*$/.test(value) || !Number.isSafeInteger(Number(value))))
          || (a === '--max-bytes' && packetBytes !== undefined) || (a === '--policy' && packetPolicy !== undefined)
          || (a === '--since' && packetSince !== undefined)) {
        console.error(PACKET_USAGE);
        return 2;
      }
      if (a === '--max-bytes') packetBytes = Number(value);
      else if (a === '--policy') packetPolicy = value;
      else packetSince = value;
    } else if (a === '--preview') preview = true;
    else if (a.startsWith('-')) {
      console.error(`Unknown option ${a} for okproof export.`);
      return 2;
    } else inputs.push(a);
  }
  if (format === 'evidence-packet') {
    if (preview || hasOut || hasRequirementKey || inputs.length !== 1 || packetPolicy === undefined || packetBytes === undefined) {
      console.error(PACKET_USAGE);
      return 2;
    }
    try {
      const text = await evidencePacketFromFiles(inputs[0]!, packetPolicy, packetBytes, packetSince);
      await new Promise<void>((resolve, reject) => process.stdout.write(text, error => error ? reject(error) : resolve()));
      return 0;
    } catch (error) {
      // File/JSON errors may expose source paths or user-supplied strings. The
      // packet implementation emits only its own fixed diagnostics.
      const message = errorMessage(error);
      console.error(message.startsWith('evidence packet: ') ? message : 'okproof export: could not read or write the evidence packet.');
      return 2;
    }
  }
  if (packetPolicy !== undefined || packetSince !== undefined || packetBytes !== undefined) {
    console.error(PACKET_USAGE);
    return 2;
  }
  if (preview) {
    if (format !== 'metadata' || hasOut || hasRequirementKey || inputs.length !== 0) {
      console.error('Usage: okproof export --format metadata --preview (no inputs or output file).');
      return 2;
    }
    console.log(METADATA_PREVIEW.trimEnd());
    return 0;
  }
  if (hasRequirementKey && format !== 'xray') {
    console.error('--requirement-key is for Xray export only.');
    return 2;
  }
  if (!format || inputs.length === 0) {
    console.error(`${EXPORT_USAGE}\n${PACKET_USAGE}`);
    return 2;
  }
  let runs: ReportRun[];
  try {
    runs = await readRuns(inputs);
  } catch (e) {
    // Validation can quote extracted ledger fields and filesystem errors can include source paths.
    console.error(format === 'metadata' ? 'okproof export: could not read or validate a ledger. No summary was exported.' : `okproof export: ${errorMessage(e)}`);
    return 2;
  }
  if (runs.length === 0) {
    console.error('okproof export: no ledger files found.');
    return 2;
  }
  let text: string;
  try {
    text = format === 'csv'
      ? toCsv(runs)
      : format === 'xray'
        ? JSON.stringify(toXray(runs, requirementKey), null, 2) + '\n'
        : format === 'metadata'
          ? JSON.stringify(toMetadata(runs), null, 2) + '\n'
          : JSON.stringify({ schema: 'okproof/stats', schemaVersion: 1, groups: toStats(runs, (r) => dirname(r.label)) }, null, 2) + '\n';
  } catch (e) {
    if (format !== 'xray') throw e;
    console.error(`okproof export: ${errorMessage(e)}`);
    return 2;
  }
  if (out) {
    try {
      await safeWriteFile(out, text);
    } catch (e) {
      if (format !== 'metadata') throw e;
      console.error('okproof export: could not write the metadata summary.');
      return 2;
    }
  } else {
    // The CLI exits after this command returns, so let piped output drain first.
    await new Promise<void>((resolve, reject) => {
      process.stdout.write(text, (error) => error ? reject(error) : resolve());
    });
  }
  return 0;
}
