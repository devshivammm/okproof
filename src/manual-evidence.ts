// Manual tester evidence (docs/manual-evidence.md): a criterion nobody can automate is checked by a named person, who
// leaves a record in .okproof/manual-<issue>.json. A record is bound to the criterion id, to the proof file's criteria
// (criteriaHash), to the tester, the date and the commit tested, and carries a sha256 over all of that. It may carry an
// SSH signature over the digest, verified with the platform's own `ssh-keygen -Y verify` against a key listed in
// .okproof/testers.json (no dependency). Evidence levels: a record with a verified signature counts as E2, an unsigned
// one (or one whose signature cannot be checked because the tool or the key list is missing) as E1. Nothing manual
// ever reaches E3. Records are read only for a criterion with no tagged test, and only when the policy accepts them
// (`gate --accept-manual`, or OKPROOF_ACCEPT_MANUAL=1).
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { commitMatches, resolveExpectation } from './build-identity.js';
import { isIsoCalendarDay as validDay } from './iso-date.js';
import { readJsonFileSafe, type ProofFile } from './proof.js';
import { safeWriteFile } from './safe-write.js';
import { criteriaHash } from './verify/ledger.js';

export const MANUAL_NAMESPACE = 'okproof-manual';
export const TESTERS_FILE = 'testers.json';
/** The most a manual record can be worth. */
export const SIGNED_LEVEL = 2;
export const UNSIGNED_LEVEL = 1;

export interface ManualRecord {
  criterion: string;
  tester: string;
  /** YYYY-MM-DD. */
  date: string;
  /** The commit that was tested. */
  build: string;
  result: 'pass' | 'fail';
  notes?: string;
  /** YYYY-MM-DD. After this day the record counts for nothing. */
  expires?: string;
  /** sha256 over the record's content and the criteria hash (see recordDigest). */
  sha256: string;
  /** An `ssh-keygen -Y sign` signature (armored) over `okproof-manual-v1:<sha256>`. */
  signature?: string;
}

export interface ManualFile {
  schemaVersion: 1;
  issue: string;
  criteriaHash: string;
  records: ManualRecord[];
}

/** What the ledger and the gate use for one criterion. */
export interface ManualEvidence {
  tester: string;
  date: string;
  result: 'pass' | 'fail';
  /** True only when the signature was verified against .okproof/testers.json. */
  signed: boolean;
  notes?: string;
}

const TESTER = /^[A-Za-z0-9._@+-]{1,64}$/;
const HEX_SHA = /^[0-9a-f]{7,64}$/;
const MAX_NOTES = 500;
const MAX_MANUAL_RECORDS = 1000;
const DAY_MS = 86_400_000;
const DEFAULT_WARN_DAYS = 14;

/** Advisory only: invalid environment configuration keeps the default instead of failing the gate. */
export function manualExpiryWarningDays(value = process.env.OKPROOF_MANUAL_WARN_DAYS): number {
  if (value === undefined || !/^\d{1,4}$/.test(value)) return DEFAULT_WARN_DAYS;
  const days = Number(value);
  return days <= 3650 ? days : DEFAULT_WARN_DAYS;
}

/** The digest a record commits to: every field but the digest and the signature, plus the proof file's criteria hash. */
export function recordDigest(r: Omit<ManualRecord, 'sha256' | 'signature'>, hash: string): string {
  const canonical = JSON.stringify([hash, r.criterion, r.tester, r.date, r.build, r.result, r.notes ?? '', r.expires ?? '']);
  return createHash('sha256').update(canonical).digest('hex');
}

const signedMessage = (digest: string): string => `okproof-manual-v1:${digest}`;

export type SignatureCheck = { state: 'verified' } | { state: 'unverifiable'; why: string } | { state: 'bad'; why: string };

interface Tester {
  name: string;
  publicKey: string;
}

async function readTesters(dir: string): Promise<{ testers: Tester[]; problem?: string }> {
  let text: string;
  try {
    const r = await readJsonFileSafe(join(dir, TESTERS_FILE));
    if ('skipped' in r) return { testers: [], problem: `${TESTERS_FILE} was not read, it ${r.skipped}` };
    text = r.text;
  } catch {
    return { testers: [], problem: `${TESTERS_FILE} is missing` };
  }
  try {
    const list = (JSON.parse(text) as { testers?: unknown }).testers;
    if (!Array.isArray(list)) return { testers: [], problem: `${TESTERS_FILE} has no "testers" list` };
    const testers = list.filter((t): t is Tester => !!t && typeof (t as Tester).name === 'string' && TESTER.test((t as Tester).name) && typeof (t as Tester).publicKey === 'string' && /^[a-z0-9@.-]+ [A-Za-z0-9+/=]+( .*)?$/.test((t as Tester).publicKey.trim()) && !/[\r\n]/.test((t as Tester).publicKey));
    return { testers };
  } catch {
    return { testers: [], problem: `${TESTERS_FILE} is not valid JSON` };
  }
}

/** Runs ssh-keygen; `undefined` when the tool does not exist. */
function ssh(bin: string, args: string[], input: string, cwd: string): { status: number | null; stdout: string; stderr: string } | undefined {
  const r = spawnSync(bin, args, { input, cwd, encoding: 'utf8', timeout: 20_000, windowsHide: true });
  if (r.error && (r.error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
  return { status: r.status, stdout: r.stdout ?? '', stderr: r.stderr ?? '' };
}

export interface ToolOptions {
  /** The ssh-keygen to use. Default "ssh-keygen". */
  sshKeygen?: string;
}

/** Verifies the signature of one record with `ssh-keygen -Y verify`, against the key listed for its tester. */
export async function verifySignature(dir: string, record: ManualRecord, tools: ToolOptions = {}): Promise<SignatureCheck> {
  const bin = tools.sshKeygen ?? 'ssh-keygen';
  const { testers, problem } = await readTesters(dir);
  if (problem) return { state: 'unverifiable', why: `${problem}, so the signature cannot be checked` };
  const mine = testers.filter((t) => t.name === record.tester);
  if (mine.length === 0) return { state: 'unverifiable', why: `${record.tester} is not listed in ${TESTERS_FILE}` };
  const work = await mkdtemp(join(tmpdir(), 'okproof-manual-'));
  try {
    const allowed = join(work, 'allowed_signers');
    await writeFile(allowed, mine.map((t) => `${t.name} namespaces="${MANUAL_NAMESPACE}" ${t.publicKey.trim()}\n`).join(''));
    const sig = join(work, 'sig');
    await writeFile(sig, `${record.signature!.trim()}\n`);
    const r = ssh(bin, ['-Y', 'verify', '-f', allowed, '-I', record.tester, '-n', MANUAL_NAMESPACE, '-s', sig], signedMessage(record.sha256), work);
    if (!r) return { state: 'unverifiable', why: 'ssh-keygen is not installed, so the signature cannot be checked' };
    if (r.status === 0) return { state: 'verified' };
    // A tool that does not know `-Y` (very old OpenSSH) cannot verify at all; that is not a forged signature.
    if (/unknown option|illegal option|invalid option|usage:/i.test(r.stderr) && !/Could not verify|Good|Bad/i.test(r.stderr)) return { state: 'unverifiable', why: 'this ssh-keygen cannot verify signatures (-Y verify needs OpenSSH 8.0 or later)' };
    return { state: 'bad', why: `the signature does not verify for ${record.tester} (${(r.stderr || r.stdout).trim().split('\n')[0] ?? 'ssh-keygen refused it'})` };
  } finally {
    await rm(work, { recursive: true, force: true });
  }
}

/** Signs the digest of a record with a private key file (`ssh-keygen -Y sign`). Throws a plain message on failure. */
export async function signDigest(keyPath: string, digest: string, tools: ToolOptions = {}): Promise<string> {
  const bin = tools.sshKeygen ?? 'ssh-keygen';
  // The signing process uses an isolated cwd; preserve the caller's key path.
  const key = resolve(keyPath);
  const work = await mkdtemp(join(tmpdir(), 'okproof-manual-'));
  try {
    const r = ssh(bin, ['-Y', 'sign', '-f', key, '-n', MANUAL_NAMESPACE], signedMessage(digest), work);
    if (!r) throw new Error('ssh-keygen is not installed, so the record cannot be signed. Leave it unsigned (it then counts as E1) or install OpenSSH.');
    if (r.status !== 0 || !r.stdout.includes('BEGIN SSH SIGNATURE')) throw new Error(`ssh-keygen could not sign with ${keyPath}: ${r.stderr.trim().split('\n')[0] ?? 'unknown error'}. The key must be an unencrypted private key, or loaded in an agent and given as its public key.`);
    return r.stdout.trim();
  } finally {
    await rm(work, { recursive: true, force: true });
  }
}

export interface ManualRead {
  /** The record that counts for each criterion id. */
  evidence: Map<string, ManualEvidence>;
  /** Expiration dates for selected records only; kept out of the ledger format. */
  expiryDates: Map<string, string>;
  /** Manual evidence validation errors reported by checks and gates that accept it. */
  problems: string[];
  /** Records or files set aside, and why. */
  notes: string[];
  /** The file exists (whether or not it counted). */
  present: boolean;
}

export interface ReadOptions extends ToolOptions {
  /** Today, for `expires`. Default now. */
  now?: Date;
  /** Include advisory expiry notes within this many UTC calendar days; omitted means no advisory. */
  warnExpiryDays?: number;
  /** Commits the tested build may be. Default: OKPROOF_EXPECT_COMMIT. */
  commits?: string[];
}

const empty = (): ManualRead => ({ evidence: new Map(), expiryDates: new Map(), problems: [], notes: [], present: false });

function oversizedHistory(name: string, count: number): string {
  return `${name} has ${count} records; the limit is ${MAX_MANUAL_RECORDS}. Archive older records separately and reduce the active file to at most ${MAX_MANUAL_RECORDS} records.`;
}

/** Reads and judges `.okproof/manual-<issue>.json` for one proof file. A missing file is no evidence and no problem. */
export async function readManualEvidence(dir: string, proof: ProofFile, options: ReadOptions = {}): Promise<ManualRead> {
  const name = `manual-${proof.issue}.json`;
  const out = empty();
  let text: string;
  try {
    const r = await readJsonFileSafe(join(dir, name));
    if ('skipped' in r) {
      out.present = true;
      out.problems.push(`#${proof.issue}: ${name} was not read, it ${r.skipped}.`);
      return out;
    }
    text = r.text;
  } catch {
    return out;
  }
  out.present = true;
  let doc: Partial<ManualFile>;
  try {
    doc = JSON.parse(text) as Partial<ManualFile>;
  } catch {
    out.problems.push(`#${proof.issue}: ${name} is not valid JSON.`);
    return out;
  }
  const hash = criteriaHash(proof);
  if (doc === null || typeof doc !== 'object' || doc.schemaVersion !== 1 || doc.issue !== proof.issue || !Array.isArray(doc.records)) {
    out.problems.push(`#${proof.issue}: ${name} is not a manual evidence file for this issue (expected schemaVersion 1, issue "${proof.issue}" and a records list).`);
    return out;
  }
  if (doc.criteriaHash !== hash) {
    out.notes.push(`${name} ignored: its criteriaHash does not match the proof file, so the criteria changed since the testing. Test again and re-record (okproof manual add).`);
    return out;
  }
  if (doc.records.length > MAX_MANUAL_RECORDS) {
    out.problems.push(oversizedHistory(name, doc.records.length));
    return out;
  }
  const ids = new Set(proof.criteria.map((c) => c.id));
  const commits = options.commits ?? resolveExpectation()?.commits ?? [];
  const today = (options.now ?? new Date()).toISOString().slice(0, 10);
  const candidates = new Map<string, { evidence: ManualEvidence; expires?: string }>();
  for (const [i, raw] of doc.records.entries()) {
    const r = raw as Partial<ManualRecord> | null;
    const at = `${name} record ${i + 1}`;
    if (!r || typeof r !== 'object' || typeof r.criterion !== 'string' || typeof r.tester !== 'string' || typeof r.date !== 'string' || typeof r.build !== 'string' || (r.result !== 'pass' && r.result !== 'fail') || typeof r.sha256 !== 'string') {
      out.problems.push(`${at} is malformed (needs criterion, tester, date, build, result and sha256).`);
      continue;
    }
    if (!ids.has(r.criterion)) {
      out.notes.push(`${at} ignored: criterion ${r.criterion.slice(0, 40)} is not in the proof file.`);
      continue;
    }
    if (!TESTER.test(r.tester) || !validDay(r.date) || !HEX_SHA.test(r.build) || (r.expires !== undefined && !validDay(String(r.expires))) || (r.notes !== undefined && (typeof r.notes !== 'string' || r.notes.length > MAX_NOTES)) || (r.signature !== undefined && (typeof r.signature !== 'string' || r.signature.length > 4000))) {
      out.problems.push(`${at} has an invalid field (tester ${TESTER}, dates YYYY-MM-DD, build a commit sha, notes up to ${MAX_NOTES} characters).`);
      continue;
    }
    const rec = r as ManualRecord;
    if (recordDigest(rec, hash) !== rec.sha256) {
      out.problems.push(`${at} (${rec.criterion}): its sha256 does not match its content, so it was edited after it was recorded. Record it again (okproof manual add).`);
      continue;
    }
    if (rec.expires !== undefined && rec.expires < today) {
      out.notes.push(`${at} (${rec.criterion}) ignored: it expired on ${rec.expires}.`);
      continue;
    }
    if (commits.length > 0 && !commitMatches(commits, rec.build)) {
      out.notes.push(`${at} (${rec.criterion}) ignored: it tested build ${rec.build.slice(0, 12)}, not the commit under test.`);
      continue;
    }
    let signed = false;
    if (rec.signature !== undefined) {
      const check = await verifySignature(dir, rec, options);
      if (check.state === 'bad') {
        out.problems.push(`${at} (${rec.criterion}): ${check.why}.`);
        continue;
      }
      if (check.state === 'verified') signed = true;
      else out.notes.push(`${at} (${rec.criterion}) counts as unsigned: ${check.why}.`);
    }
    const evidence: ManualEvidence = { tester: rec.tester, date: rec.date, result: rec.result, signed, ...(rec.notes ? { notes: rec.notes } : {}) };
    const have = candidates.get(rec.criterion)?.evidence;
    // The latest record wins; on the same day a failure wins over a pass.
    if (!have || evidence.date > have.date || (evidence.date === have.date && evidence.result === 'fail')) {
      candidates.set(rec.criterion, { evidence, expires: rec.expires });
    }
  }
  const todayMs = Date.parse(`${today}T00:00:00Z`);
  for (const [id, { evidence, expires }] of candidates) {
    out.evidence.set(id, evidence);
    if (expires === undefined) continue;
    out.expiryDates.set(id, expires);
    if (options.warnExpiryDays === undefined) continue;
    const days = (Date.parse(`${expires}T00:00:00Z`) - todayMs) / DAY_MS;
    if (days <= options.warnExpiryDays) {
      out.notes.push(`Manual evidence for ${id} expires on ${expires} (${days === 0 ? 'today' : `in ${days} day${days === 1 ? '' : 's'}`}, UTC); test again and re-record (okproof manual add).`);
    }
  }
  return out;
}

export interface AddOptions extends ToolOptions {
  dir: string;
  proof: ProofFile;
  criterion: string;
  tester: string;
  result: 'pass' | 'fail';
  build: string;
  date?: string;
  notes?: string;
  expires?: string;
  /** A private key file to sign with. Omitted: the record is unsigned. */
  signKey?: string;
}

/** Adds (or replaces, for the same criterion, tester and date) one record in manual-<issue>.json. Returns the record. */
export async function addManualRecord(o: AddOptions): Promise<ManualRecord> {
  if (!o.proof.criteria.some((c) => c.id === o.criterion)) throw new Error(`Criterion ${o.criterion} is not in the proof file for #${o.proof.issue}.`);
  if (!TESTER.test(o.tester)) throw new Error(`--tester must be 1 to 64 characters of letters, digits and . _ @ + - (an id or an email), got "${o.tester}".`);
  const date = o.date ?? new Date().toISOString().slice(0, 10);
  if (!validDay(date)) throw new Error(`--date must be YYYY-MM-DD, got "${date}".`);
  if (o.expires !== undefined && !validDay(o.expires)) throw new Error(`--expires must be YYYY-MM-DD, got "${o.expires}".`);
  if (!HEX_SHA.test(o.build)) throw new Error(`--build must be the commit that was tested (7 to 64 hex digits), got "${o.build}".`);
  if (o.notes !== undefined && o.notes.length > MAX_NOTES) throw new Error(`--notes may be at most ${MAX_NOTES} characters.`);
  const hash = criteriaHash(o.proof);
  const base = { criterion: o.criterion, tester: o.tester, date, build: o.build.toLowerCase(), result: o.result, ...(o.notes ? { notes: o.notes } : {}), ...(o.expires ? { expires: o.expires } : {}) } as const;
  const sha256 = recordDigest(base, hash);
  const signature = o.signKey ? await signDigest(o.signKey, sha256, o) : undefined;
  const record: ManualRecord = { ...base, sha256, ...(signature ? { signature } : {}) };
  const name = `manual-${o.proof.issue}.json`;
  const path = join(o.dir, name);
  let existing: ManualFile | undefined;
  try {
    existing = JSON.parse(await readFile(path, 'utf8')) as ManualFile;
  } catch {
    /* new file */
  }
  let file: ManualFile = { schemaVersion: 1, issue: o.proof.issue, criteriaHash: hash, records: [] };
  // Records for other criteria text are void; keep the file for the current criteria only.
  if (existing?.criteriaHash === hash && Array.isArray(existing.records)) {
    if (existing.records.length > MAX_MANUAL_RECORDS) {
      throw new Error(oversizedHistory(name, existing.records.length));
    }
    file = existing;
  }
  const otherRecords = file.records.filter((r) => !(r.criterion === record.criterion && r.tester === record.tester && r.date === record.date));
  if (otherRecords.length >= MAX_MANUAL_RECORDS) {
    throw new Error(`${name} is at its limit of ${MAX_MANUAL_RECORDS} records. Archive older records separately and remove them from the active file, or replace a record with the same criterion, tester and date.`);
  }
  file.records = [...otherRecords, record];
  await safeWriteFile(path, JSON.stringify(file, null, 2) + '\n');
  return record;
}
