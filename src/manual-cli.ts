// `okproof manual add` and `okproof manual check` (docs/manual-evidence.md).
import { readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { parseProof, readProofFileSafe, type ProofFile } from './proof.js';
import { addManualRecord, manualExpiryWarningDays, readManualEvidence } from './manual-evidence.js';

const USAGE = 'Usage: okproof manual add --issue <n> --criterion <id> --tester <id> --result pass|fail --build <commit> [--date YYYY-MM-DD] [--notes <text>] [--expires YYYY-MM-DD] [--sign-key <private key file>] [dir]\n       okproof manual check [--issue <n>] [dir]';

interface Parsed {
  values: Map<string, string>;
  positional: string[];
}

function parse(list: string[], valued: string[]): Parsed {
  const out: Parsed = { values: new Map(), positional: [] };
  for (let i = 0; i < list.length; i++) {
    const a = list[i]!;
    if (!a.startsWith('--')) {
      out.positional.push(a);
      continue;
    }
    const eq = a.indexOf('=');
    const key = eq === -1 ? a.slice(2) : a.slice(2, eq);
    if (!valued.includes(key)) throw new Error(`Unknown option ${a}. ${USAGE}`);
    const v = eq === -1 ? list[++i] : a.slice(eq + 1);
    if (v === undefined || (eq === -1 && v.startsWith('--'))) throw new Error(`--${key} needs a value.`);
    out.values.set(key, v);
  }
  return out;
}

async function loadProof(dir: string, issue: string): Promise<ProofFile> {
  const r = await readProofFileSafe(join(dir, `${issue}.md`)).catch(() => undefined);
  if (!r || 'skipped' in r) throw new Error(`No readable proof file ${join(dir, `${issue}.md`)}.`);
  return parseProof(r.text);
}

export async function runManualCommand(list: string[]): Promise<number> {
  try {
    const sub = list[0];
    if (sub === 'add') {
      const p = parse(list.slice(1), ['issue', 'criterion', 'tester', 'result', 'build', 'date', 'notes', 'expires', 'sign-key']);
      const need = (k: string): string => {
        const v = p.values.get(k);
        if (v === undefined) throw new Error(`--${k} is required. ${USAGE}`);
        return v;
      };
      const issue = need('issue').replace(/^#/, '');
      const result = need('result');
      if (result !== 'pass' && result !== 'fail') throw new Error(`--result must be pass or fail, got "${result}".`);
      const dir = p.positional[0] ?? '.okproof';
      const proof = await loadProof(dir, issue);
      const rawId = need('criterion');
      const criterion = rawId.includes('.') ? rawId : `${issue}.${rawId}`;
      const rec = await addManualRecord({ dir, proof, criterion, tester: need('tester'), result, build: need('build'), date: p.values.get('date'), notes: p.values.get('notes'), expires: p.values.get('expires'), signKey: p.values.get('sign-key') });
      console.log(`Recorded ${rec.result} for ${rec.criterion} by ${rec.tester} on ${rec.date} in ${join(dir, `manual-${issue}.json`)} (${rec.signature ? 'signed' : 'unsigned: counts as E1 until signed'}).`);
      console.log('Commit the file. The gate counts it only with --accept-manual (or OKPROOF_ACCEPT_MANUAL=1).');
      return 0;
    }
    if (sub === 'check') {
      const p = parse(list.slice(1), ['issue']);
      const dir = p.positional[0] ?? '.okproof';
      const only = p.values.get('issue')?.replace(/^#/, '');
      const entries = await readdir(dir, { withFileTypes: true });
      const names = entries.map((e) => e.name).filter((n) => n.endsWith('.md') && !n.startsWith('ledger-') && (!only || n === `${only}.md`)).sort();
      const warnExpiryDays = manualExpiryWarningDays();
      let bad = 0;
      let seen = 0;
      const matchedHistories = new Set<string>();
      for (const n of names) {
        const proof = await loadProof(dir, n.slice(0, -3)).catch(() => undefined);
        if (!proof) continue;
        matchedHistories.add(`manual-${proof.issue}.json`);
        const m = await readManualEvidence(dir, proof, { warnExpiryDays });
        if (!m.present) continue;
        seen++;
        console.log(`#${proof.issue} manual-${proof.issue}.json`);
        for (const [id, e] of m.evidence) {
          const expiry = m.expiryDates.get(id);
          console.log(`  ${id}  ${e.result}  by ${e.tester} on ${e.date}  ${e.signed ? 'signed (E2)' : 'unsigned (E1)'}  ${expiry === undefined ? 'no expiry' : `expires ${expiry}`}`);
        }
        for (const x of m.notes) console.log(`  note: ${x}`);
        for (const x of m.problems) console.log(`  PROBLEM: ${x}`);
        bad += m.problems.length;
      }
      // Histories without a readable current proof cannot be judged. Name them
      // without reading or modifying the orphaned record content.
      const orphaned = entries.filter((e) => e.isFile() || e.isSymbolicLink()).map((e) => e.name)
        .filter((n) => /^manual-[\w-]+\.json$/.test(n) && (!only || n === `manual-${only}.json`) && !matchedHistories.has(n)).sort();
      for (const n of orphaned) console.log(`  note: ${n} ignored: no matching readable proof file.`);
      if (seen === 0 && orphaned.length === 0) console.log('No manual evidence files.');
      return bad > 0 ? 1 : 0;
    }
    console.error(USAGE);
    return 2;
  } catch (e) {
    console.error((e as Error).message);
    return 2;
  }
}
