// Compact, advisory context for an agent. A packet is not a ledger, approval,
// signature, independent verification, or a claim about the historical policy.
import { createHash } from 'node:crypto';
import { constants, type BigIntStats } from 'node:fs';
import { lstat, open, type FileHandle } from 'node:fs/promises';
import { win32 } from 'node:path';
import { parseLedgerText, VERDICTS, type LedgerEntry, type Verdict } from './ledger.js';
import { MAX_JSON_BYTES } from './proof.js';

const sha256 = (bytes: Buffer | string): string => createHash('sha256').update(bytes).digest('hex');
const record = (x: unknown): x is Record<string, unknown> => x !== null && typeof x === 'object' && !Array.isArray(x);
const digest = (x: unknown): x is string => typeof x === 'string' && /^[0-9a-f]{64}$/.test(x);
const issueId = (x: unknown): x is string => typeof x === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(x);
const criterionId = (x: unknown, issue: string): x is string => typeof x === 'string' && x.startsWith(issue + '.') && /^[a-z0-9-]{1,128}$/.test(x.slice(issue.length + 1));
const level = (x: unknown): boolean => Number.isInteger(x) && Number(x) >= 0 && Number(x) <= 4;

const policyFlags = ['strictAssertions', 'allowQuarantined', 'requireRedFirst', 'acceptManual', 'requireBase', 'refuseCommittedLedgers'] as const;
function checkedPolicy(value: unknown) {
  if (!record(value) || !level(value.minLevel) || (value.tagScope !== 'test' && value.tagScope !== 'suite')
      || !Array.isArray(value.requireIssues) || value.requireIssues.length > 1000
      || !value.requireIssues.every(x => typeof x === 'string' && /^[1-9][0-9]{0,19}$/.test(x))
      || !policyFlags.every(k => typeof value[k] === 'boolean')
      || Object.keys(value).some(k => !['minLevel', 'tagScope', 'requireIssues', ...policyFlags].includes(k as never))) {
    throw new Error('evidence packet: invalid or unsupported caller policy.');
  }
  return {
    minLevel: value.minLevel, strictAssertions: value.strictAssertions, tagScope: value.tagScope,
    allowQuarantined: value.allowQuarantined, requireRedFirst: value.requireRedFirst, acceptManual: value.acceptManual,
    requireIssues: [...new Set(value.requireIssues as string[])].sort(),
    requireBase: value.requireBase, refuseCommittedLedgers: value.refuseCommittedLedgers,
  };
}
const advice: Record<Verdict, readonly [string, string]> = {
  met: ['recorded-met', 'inspect-full-evidence'],
  failed: ['recorded-failed', 'inspect-failure-and-rerun'],
  unproven: ['recorded-unproven', 'collect-qualifying-assertion-evidence'],
  untested: ['recorded-untested', 'add-and-run-criterion-test'],
  insufficient: ['recorded-insufficient', 'collect-required-evidence-level'],
  flaky: ['recorded-flaky', 'investigate-retry-and-rerun'],
  partial: ['recorded-partial', 'collect-complete-results'],
  'wrong-build': ['recorded-wrong-build', 'verify-intended-build-and-rerun'],
};
function packetEntry(e: LedgerEntry) {
  const [reasonCode, nextStepCode] = advice[e.verdict];
  return {
    id: e.id, verdict: e.verdict, ...(e.level === undefined ? {} : { level: e.level }),
    ...(e.required === undefined ? {} : { required: e.required }), reasonCode, nextStepCode,
    // Domain-separated fingerprint of the whole stored entry, not its abbreviated
    // projection. Even edits to excluded fields invalidate an exact-match omission.
    entryDigest: sha256('okproof/evidence-packet-entry/v1\0' + JSON.stringify(e)),
  };
}

type PacketEntry = ReturnType<typeof packetEntry>;
function priorEntries(value: unknown, issue: string, policyDigest: string): { ledgerSha256: string; entries: Map<string, Record<string, unknown>> } {
  const fail = (): never => { throw new Error('evidence packet: prior must be a complete, same-scope, same-policy v1 packet.'); };
  if (!record(value) || value.schema !== 'okproof/evidence-packet' || value.schemaVersion !== 1 || value.advisory !== true
      || value.issue !== issue || value.policyDigest !== policyDigest || value.policyProvenance !== 'caller-supplied-not-ledger-verified' || !digest(value.ledgerSha256)
      || value.fullEvidence !== 'sha256:' + value.ledgerSha256
      || value.baselineLedgerSha256 !== null || !record(value.omissions)
      || value.omissions.changedForBudget !== 0 || value.omissions.unchangedAgainstPrior !== 0
      || value.omissions.removedSincePrior !== 0 || !Array.isArray(value.entries)
      || value.criteria !== value.entries.length) return fail();
  try {
    if (sha256('okproof/evidence-packet-policy/v1\0' + JSON.stringify(checkedPolicy(value.policy))) !== policyDigest) return fail();
  } catch { return fail(); }
  const entries = new Map<string, Record<string, unknown>>();
  for (const current of value.entries) {
    if (!record(current) || !criterionId(current.id, issue) || !digest(current.entryDigest) || entries.has(current.id)
      || typeof current.verdict !== 'string' || !(VERDICTS as readonly string[]).includes(current.verdict)
      || current.reasonCode !== advice[current.verdict as Verdict][0] || current.nextStepCode !== advice[current.verdict as Verdict][1]
      || (current.level !== undefined && !level(current.level)) || (current.required !== undefined && !level(current.required))) return fail();
    entries.set(current.id, current);
  }
  return { ledgerSha256: value.ledgerSha256, entries };
}

function decode(bytes: Buffer) {
  // Fail on invalid UTF-8 instead of hashing a replacement-decoded surrogate.
  return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
}

export function createEvidencePacket(source: Buffer, policyInput: unknown, maxBytes: number, prior?: unknown): string {
  if (!Number.isSafeInteger(maxBytes) || maxBytes < 1 || maxBytes > MAX_JSON_BYTES)
    throw new Error('evidence packet: byte budget must be a positive integer no greater than ' + MAX_JSON_BYTES + '.');
  if (source.length > MAX_JSON_BYTES) throw new Error('evidence packet: ledger input exceeds the file limit.');
  const policy = checkedPolicy(policyInput);
  let parsed: ReturnType<typeof parseLedgerText>;
  try { parsed = parseLedgerText(decode(source)); } catch { throw new Error('evidence packet: invalid ledger encoding.'); }
  if (!parsed.ok) throw new Error('evidence packet: invalid ledger.');
  const ledger = parsed.ledger;
  if (!issueId(ledger.issue)) throw new Error('evidence packet: unsupported ledger issue identifier.');
  const seen = new Set<string>();
  const entries = ledger.entries.map(e => {
    if (!criterionId(e.id, ledger.issue) || seen.has(e.id)) throw new Error('evidence packet: invalid or duplicate criterion identifier.');
    seen.add(e.id);
    return packetEntry(e);
  });
  entries.sort((a, b) => Number(a.verdict === 'met') - Number(b.verdict === 'met') || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  const policyDigest = sha256('okproof/evidence-packet-policy/v1\0' + JSON.stringify(policy));
  const baseline = prior === undefined ? undefined : priorEntries(prior, ledger.issue, policyDigest);
  const changed = entries.filter(e => {
    const previous = baseline?.entries.get(e.id);
    // A caller can edit the visible projection without changing its claimed
    // digest. Never omit a recorded decision that contradicts the prior row.
    return !previous || previous.entryDigest !== e.entryDigest || previous.verdict !== e.verdict ||
      previous.level !== e.level || previous.required !== e.required || previous.reasonCode !== e.reasonCode ||
      previous.nextStepCode !== e.nextStepCode;
  });
  const ledgerSha256 = sha256(source);
  const commit = ledger.run?.commit ?? ledger.run?.sha;
  if (commit !== undefined && (typeof commit !== 'string' || !/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(commit))) throw new Error('evidence packet: invalid recorded commit.');
  if (ledger.run?.commit !== undefined && ledger.run.sha !== undefined && ledger.run.commit !== ledger.run.sha) throw new Error('evidence packet: conflicting recorded commit identifiers.');
  if (ledger.proof_sha256 !== undefined && !digest(ledger.proof_sha256)) throw new Error('evidence packet: invalid recorded proof digest.');
  const packet = {
    schema: 'okproof/evidence-packet', schemaVersion: 1, advisory: true,
    issue: ledger.issue, criteria: entries.length,
    ledgerSha256, fullEvidence: 'sha256:' + ledgerSha256, commit: commit ?? null, proofSha256: ledger.proof_sha256 ?? null,
    policy, policyDigest, policyProvenance: 'caller-supplied-not-ledger-verified',
    baselineLedgerSha256: baseline?.ledgerSha256 ?? null,
    entries: [] as PacketEntry[],
    omissions: {
      changedForBudget: changed.length,
      unchangedAgainstPrior: entries.length - changed.length,
      removedSincePrior: baseline === undefined ? 0 : [...baseline.entries.keys()].filter(id => !seen.has(id)).length,
      excludedFields: ['criterion-text', 'test-details', 'paths-and-evidence-urls', 'free-text-reasons-and-notes', 'other-ledger-fields'],
    },
  };
  // Use the worst-case envelope (maximum omission-count digit length) to compute
  // an exact safe upper bound without repeatedly serializing the growing entries array.
  const emptyBytes = Buffer.byteLength(JSON.stringify(packet) + '\n');
  if (emptyBytes > maxBytes) throw new Error('evidence packet: byte budget cannot hold the packet envelope.');
  let used = emptyBytes;
  for (const e of changed) {
    const n = Buffer.byteLength(JSON.stringify(e)) + (packet.entries.length === 0 ? 0 : 1);
    if (used + n > maxBytes) break; // never skip a higher-priority entry to fit a later one
    packet.entries.push(e);
    packet.omissions.changedForBudget--;
    used += n;
  }
  return JSON.stringify(packet) + '\n';
}

/** Match the opened handle and named leaf identity and content-change metadata.
 * The byte digest still binds only the actual bytes read, not a mutable filesystem path.
 */
function samePacketInput(a: BigIntStats, b: BigIntStats): boolean {
  return a.isFile() && b.isFile() && a.dev === b.dev && a.ino === b.ino
    && a.size === b.size && a.mtimeNs === b.mtimeNs && a.ctimeNs === b.ctimeNs;
}

/** Windows device/pipe namespaces and DOS device components are not regular-file inputs.
 * Check path syntax without a filesystem preflight; normal local and UNC paths remain eligible.
 */
function rejectWindowsDevicePath(path: string): void {
  const normalized = win32.normalize(path);
  const withoutDrive = normalized.replace(/^[a-z]:/i, '');
  if (/^\\\\[.?]\\/.test(normalized) || /^\\\\[^\\]+\\(?:pipe|mailslot|ipc\$)(?:\\|$)/i.test(normalized)
      || withoutDrive.includes(':')
      || withoutDrive.split('\\').some(part => /^(?:con|prn|aux|nul|conin\$|conout\$|com[1-9¹²³]|lpt[1-9¹²³])(?:[ .]|$)/i.test(part))) {
    throw new Error('invalid input file');
  }
}

/** Acquire the descriptor before inspecting filesystem metadata. No path check authorizes a later open. */
async function readPacketInput(path: string): Promise<Buffer> {
  if (process.platform === 'win32') rejectWindowsDevicePath(path);
  let fh: FileHandle;
  try {
    fh = await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
  } catch {
    throw new Error('invalid input file');
  }
  try {
    const info = await fh.stat({ bigint: true });
    const namedAtOpen = await lstat(path, { bigint: true });
    if (!info.isFile() || info.size > BigInt(MAX_JSON_BYTES)
        || !samePacketInput(info, namedAtOpen)) throw new Error('invalid input file');
    const buffer = Buffer.allocUnsafe(64 * 1024);
    let total = 0;
    const chunks: Buffer[] = [];
    while (total <= MAX_JSON_BYTES) {
      const { bytesRead } = await fh.read(buffer, 0, Math.min(buffer.length, MAX_JSON_BYTES + 1 - total), null);
      if (!bytesRead) break;
      total += bytesRead;
      if (total > MAX_JSON_BYTES) throw new Error('input exceeds file limit');
      chunks.push(Buffer.from(buffer.subarray(0, bytesRead)));
    }
    // A completed packet must not silently represent a file that was rewritten,
    // truncated, grown, or replaced while the handle was being consumed.
    const finished = await fh.stat({ bigint: true });
    const named = await lstat(path, { bigint: true });
    if (BigInt(total) !== info.size || !samePacketInput(info, finished)
        || !samePacketInput(finished, named)) throw new Error('invalid input file');
    return Buffer.concat(chunks, total);
  } finally { await fh.close(); }
}

export async function evidencePacketFromFiles(ledgerPath: string, policyPath: string, maxBytes: number, priorPath?: string): Promise<string> {
  const source = await readPacketInput(ledgerPath);
  const policy = JSON.parse(decode(await readPacketInput(policyPath))) as unknown;
  const prior = priorPath === undefined ? undefined : JSON.parse(decode(await readPacketInput(priorPath))) as unknown;
  return createEvidencePacket(source, policy, maxBytes, prior);
}
