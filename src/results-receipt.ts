import { createHash, createPrivateKey, createPublicKey, randomBytes, sign, verify, type KeyObject } from 'node:crypto';
import { constants } from 'node:fs';
import { lstat, open, link, unlink } from 'node:fs/promises';
import { dirname, resolve, join } from 'node:path';
import { MAX_RESULTS_BYTES } from './junit.js';
import { parseArgs } from './argv.js';

const DOMAIN = 'okproof-results-receipt-v1';
const MAX_SMALL_FILE = 16 * 1024;
export interface ReceiptBinding { key: string; commit: string; nonce: string }
export interface SignReceiptOptions extends ReceiptBinding { out: string }
export interface VerifyReceiptOptions extends ReceiptBinding { receipt: string }
interface Receipt {
  version: 1; algorithm: 'Ed25519'; commit: string; nonce: string;
  bytes: number; sha256: string; signature: string;
}
function binding(options: ReceiptBinding): void {
  if (!/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(options.commit)) throw new Error('Expected a full lowercase Git commit identifier.');
  if (!/^[A-Za-z0-9_-]{22,128}$/.test(options.nonce) || Buffer.from(options.nonce, 'base64url').toString('base64url') !== options.nonce) throw new Error('Expected a canonical base64url nonce of 16–96 bytes.');
}
function sameFile(a: {dev:number; ino:number}, b: {dev:number; ino:number}): boolean {
  return a.ino === b.ino && a.dev === b.dev;
}
// Explicit paths in a trusted working directory. Reject leaf links and nonregular files;
// check the same open handle before/after reading, including unexpected shrink/growth.
async function readBounded(path: string, max: number): Promise<Buffer> {
  const before = await lstat(path);
  if (!before.isFile() || before.size > max) throw new Error('Invalid receipt input file.');
  const fh = await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
  try {
    const st = await fh.stat();
    if (!st.isFile() || !sameFile(before,st) || st.size > max) throw new Error('Invalid receipt input file.');
    const buf = Buffer.alloc(st.size + 1);
    let n = 0;
    while (n < buf.length) {
      const got = await fh.read(buf,n,buf.length-n,null);
      if (!got.bytesRead) break;
      n += got.bytesRead;
    }
    const end = await fh.stat();
    const named = await lstat(path);
    if (n !== st.size || end.size !== st.size || end.mtimeMs !== st.mtimeMs || end.ctimeMs !== st.ctimeMs || !named.isFile() || !sameFile(st,named)) throw new Error('Receipt input changed while reading.');
    return buf.subarray(0,n);
  } finally { await fh.close(); }
}
async function loadKey(path: string, privateKey: boolean): Promise<KeyObject> {
  const pem = await readBounded(path, MAX_SMALL_FILE);
  try {
    const header = privateKey ? 'PRIVATE KEY' : 'PUBLIC KEY';
    const text = pem.toString('ascii').trim();
    if (!text.startsWith('-----BEGIN '+header+'-----\n') && !text.startsWith('-----BEGIN '+header+'-----\r\n')) throw new Error('Invalid key format.');
    const lines = text.split(/\r?\n/);
    if (lines.at(-1) !== '-----END '+header+'-----' || lines.length < 3 || lines.slice(1,-1).some(line => !/^[A-Za-z0-9+/]+={0,2}$/.test(line))) throw new Error('Invalid key format.');
    const key = privateKey ? createPrivateKey(pem) : createPublicKey(pem);
    if (key.asymmetricKeyType !== 'ed25519') throw new Error('Expected Ed25519.');
    return key;
  } finally { pem.fill(0); }
}
function message(r: Omit<Receipt,'signature'>): Buffer {
  return Buffer.from(JSON.stringify([DOMAIN,r.version,r.algorithm,r.commit,r.nonce,r.bytes,r.sha256]),'utf8');
}
async function digest(path: string): Promise<{bytes:number;sha256:string}> {
  const data = await readBounded(path, MAX_RESULTS_BYTES);
  return {bytes:data.length, sha256:createHash('sha256').update(data).digest('hex')};
}
// Hard-link the complete private temporary file into a new name, atomically and
// without replacing any pre-existing receipt (including a symlink).
async function publish(path: string, receipt: Receipt): Promise<void> {
  const out = resolve(path);
  const temp = join(dirname(out), '.okproof-receipt-'+randomBytes(16).toString('hex'));
  const fh = await open(temp, 'wx', 0o600);
  try {
    try { await fh.writeFile(JSON.stringify(receipt)+'\n'); await fh.sync(); } finally { await fh.close(); }
    await link(temp,out);
  } finally { await unlink(temp); }
}
export async function signResultsReceipt(results: string, options: SignReceiptOptions, expectedBytes?: Buffer): Promise<void> {
  binding(options);
  const key = await loadKey(options.key,true);
  const body = {version:1 as const,algorithm:'Ed25519' as const,commit:options.commit,nonce:options.nonce,...await digest(results)};
  if (expectedBytes && (body.bytes !== expectedBytes.length || body.sha256 !== createHash('sha256').update(expectedBytes).digest('hex'))) throw new Error('Written report differs from reporter output.');
  await publish(options.out,{...body, signature:sign(null,message(body),key).toString('base64url')});
}
export async function verifyResultsReceipt(results: string, options: VerifyReceiptOptions): Promise<boolean> {
  binding(options);
  const key = await loadKey(options.key,false);
  const raw = (await readBounded(options.receipt,MAX_SMALL_FILE)).toString('utf8');
  const r = JSON.parse(raw) as Receipt;
  if (!r || typeof r !== 'object' || r.version !== 1 || r.algorithm !== 'Ed25519' || r.commit !== options.commit || r.nonce !== options.nonce ||
    !Number.isSafeInteger(r.bytes) || r.bytes < 0 || r.bytes > MAX_RESULTS_BYTES ||
    typeof r.sha256 !== 'string' || !/^[0-9a-f]{64}$/.test(r.sha256) ||
    typeof r.signature !== 'string' || !/^[A-Za-z0-9_-]{86}$/.test(r.signature)) return false;
  const sig = Buffer.from(r.signature,'base64url');
  if (sig.length !== 64 || sig.toString('base64url') !== r.signature) return false;
  // Reject duplicate or unknown fields, noncanonical encodings and extra data.
  const canonical: Receipt = {version:r.version,algorithm:r.algorithm,commit:r.commit,nonce:r.nonce,bytes:r.bytes,sha256:r.sha256,signature:r.signature};
  if (raw !== JSON.stringify(canonical)+'\n') return false;
  if (!verify(null,message(canonical),key,sig)) return false;
  const observed = await digest(results);
  return observed.bytes === r.bytes && observed.sha256 === r.sha256;
}
export async function runResultsReceiptCommand(args: string[]): Promise<number> {
  try {
    const operation = args[0];
    if (operation !== 'sign' && operation !== 'verify') throw new Error('Expected sign or verify.');
    const target = operation === 'sign' ? 'out' : 'receipt';
    const parsed = parseArgs(args.slice(1),{valued:['key','commit','nonce',target],bool:[]});
    if (args.slice(1).filter(a => a.startsWith('--')).length !== 4 || parsed.positional.length !== 1 || parsed.values.size !== 4) throw new Error('Required receipt arguments are missing.');
    const options = {key:parsed.values.get('key')!,commit:parsed.values.get('commit')!,nonce:parsed.values.get('nonce')!};
    if (operation === 'sign') {
      await signResultsReceipt(parsed.positional[0]!,{...options,out:parsed.values.get(target)!});
      console.log('okproof: signed exact results bytes.');
    } else {
      if (!await verifyResultsReceipt(parsed.positional[0]!,{...options,receipt:parsed.values.get(target)!})) throw new Error('Receipt mismatch.');
      console.log('okproof: results receipt verified (authentic bytes only, not semantic proof).');
    }
    return 0;
  } catch {
    // No key material, local paths or untrusted receipt strings in diagnostics.
    console.error('okproof: results receipt operation failed. Check arguments, trusted key, commit, nonce and completed files; signing requires a new receipt path.');
    return 1;
  }
}
