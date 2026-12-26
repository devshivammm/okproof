// Stable criterion ids as the default (docs/stable-ids.md, docs/stable-ids-default.md).
//
//   slugFor(text, taken)         a readable, unique {#slug} for a criterion text
//   addStableIds(source)         rewrites a proof file so every positional criterion gets a {#slug}
//   migrateStableIds(...)        okproof migrate-ids: the same for a folder, plus the test tags that named the old ids
//   positionalIdWarnings(...)    gate: a proof file the pull request changed that still uses positional ids
import { constants } from 'node:fs';
import { access, lstat, readdir, realpath } from 'node:fs/promises';
import { assertNoSymlinkDirs, assertWritableLeaf, safeWriteFile } from './safe-write.js';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';
import { matchItem, parseProof, splitCriterionFlags, formatCriterionFlags, readProofFileSafe, readRegularFileCapped, type ProofFile } from './proof.js';
import { discoverTestFiles, MAX_FILE_BYTES } from './lint.js';
import { readBaseProofs, readHeadProofs } from './criteria-diff.js';

const MAX_SLUG = 40;
const MAX_WORDS = 5;
const FILLER = new Set(['a', 'an', 'the', 'can', 'is', 'are', 'be', 'to', 'of', 'and', 'or', 'on', 'in', 'for', 'with', 'user', 'users']);

/** A slug for the criterion text: lower-case a-z0-9 words joined by "-", at least one letter, unique among `taken` (which it extends). */
export function slugFor(text: string, taken: Set<string>): string {
  const ascii = text
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase();
  const all = ascii.split(/[^a-z0-9]+/).filter((w) => w !== '');
  const meaningful = all.filter((w) => !FILLER.has(w));
  const words = (meaningful.length >= 2 ? meaningful : all).slice(0, MAX_WORDS);
  let base = words.join('-').slice(0, MAX_SLUG).replace(/-+$/, '');
  if (!/[a-z]/.test(base)) base = base === '' ? 'criterion' : `c-${base}`;
  let slug = base;
  for (let n = 2; taken.has(slug); n++) slug = `${base}-${n}`;
  taken.add(slug);
  return slug;
}

export interface IdRewrite {
  /** Positional id, such as "142.3". */
  from: string;
  /** Stable id, such as "142.sign-out". */
  to: string;
}

/** Adds a {#slug} to every criterion line of a proof file that has none. Existing ids, levels and flags are kept. */
export function addStableIds(source: string): { text: string; rewrites: IdRewrite[] } {
  const proof = parseProof(source);
  const taken = new Set<string>(proof.criteria.flatMap((c) => (c.stableId ? [c.stableId] : [])));
  const lines = source.split('\n');
  const rewrites: IdRewrite[] = [];
  let fence: string | undefined;
  let index = 0;
  for (let n = 0; n < lines.length; n++) {
    const line = lines[n]!;
    const t = line.trimStart();
    const m = /^(`{3,}|~{3,})/.exec(t);
    if (fence !== undefined) {
      if (m && m[1]![0] === fence && t.trim() === m[1]) fence = undefined;
      continue;
    }
    if (m) {
      fence = m[1]![0];
      continue;
    }
    const item = matchItem(line.replace(/\r$/, ''));
    if (item === undefined) continue;
    index++;
    const flags = splitCriterionFlags(item);
    if (flags.id !== undefined) continue;
    // The item text starts where matchItem found it; replace that suffix.
    const at = line.lastIndexOf(item);
    if (at < 0) continue;
    const slug = slugFor(flags.text, taken);
    const prefix = formatCriterionFlags({ id: slug, level: flags.level, pre: flags.pre });
    lines[n] = `${line.slice(0, at)}${prefix}${flags.text}${line.endsWith('\r') ? '\r' : ''}`;
    rewrites.push({ from: `${proof.issue}.${index}`, to: `${proof.issue}.${slug}` });
  }
  const text = lines.join('\n');
  parseProof(text);
  return { text, rewrites };
}

/** Rewrites `[okproof:<from>` and `[okproof:<from>#hash]` tags in a source text. Returns the text and the number of tags changed. */
export function retag(source: string, rewrites: IdRewrite[]): { text: string; changed: number } {
  const map = new Map(rewrites.map((r) => [r.from, r.to]));
  let changed = 0;
  const text = source.replace(/\[okproof:([\w-]+\.[a-z0-9-]+)(?=[\]#])/g, (whole, id: string) => {
    const to = map.get(id);
    if (to === undefined) return whole;
    changed++;
    return `[okproof:${to}`;
  });
  return { text, changed };
}

export interface MigrateOptions {
  dir?: string;
  /** Project root whose test files are retagged. Default ".". */
  root?: string;
  /** Tests path or glob, as for okproof lint. Default: everything lint scans. */
  tests?: string;
  /** Report only; write nothing. */
  dryRun?: boolean;
}

export interface MigrateResult {
  files: { file: string; rewrites: IdRewrite[] }[];
  retagged: { file: string; tags: number }[];
  lines: string[];
}

// Migration is a local mutation, not just a lint scan. A selected test scope
// must be complete and contained in the project root before any ID changes.
const MAX_MIGRATION_PLAN_BYTES = 64 * 1024 * 1024;
const inside = (root: string, path: string): boolean => {
  const rel = relative(root, path);
  return rel !== '..' && !rel.startsWith('..' + sep) && !isAbsolute(rel);
};

async function requireDirectory(path: string): Promise<void> {
  const st = await lstat(path);
  if (st.isSymbolicLink()) throw new Error(`Refusing to migrate under ${path}: it is a symbolic link.`);
  if (!st.isDirectory()) throw new Error(`Refusing to migrate under ${path}: it is not a directory.`);
}

async function preflightTestScope(root: string, spec: string): Promise<void> {
  const segments = spec.split(sep).join('/').split('/');
  const firstGlob = segments.findIndex(s => /[*?]/.test(s));
  const prefix = firstGlob < 0 ? spec : segments.slice(0, firstGlob).join('/');
  const path = resolve(root, prefix);
  if (!inside(root, path)) throw new Error(`--tests path is outside the project root: ${spec}.`);
  await assertNoSymlinkDirs(root, path);
  const st = await lstat(path).catch((e: NodeJS.ErrnoException) => {
    if (e.code === 'ENOENT' || e.code === 'ENOTDIR') throw new Error(`No such test path: ${spec}`);
    throw e;
  });
  if (st.isSymbolicLink()) throw new Error(`Refusing to migrate ${path}: it is a symbolic link.`);
  if (!st.isDirectory() && (firstGlob >= 0 || !st.isFile())) throw new Error(`--tests must name a regular file, directory or glob: ${spec}.`);
}

async function preflightFile(root: string, path: string): Promise<void> {
  if (!inside(root, resolve(path)) || resolve(path) === root) throw new Error(`Refusing to migrate a file outside the selected root: ${path}.`);
  await assertNoSymlinkDirs(root, path);
  await assertWritableLeaf(path);
}

/** okproof migrate-ids: gives every positional criterion in a proof folder a stable id and rewrites the matching test tags. */
export async function migrateStableIds(opts: MigrateOptions = {}): Promise<MigrateResult> {
  const dir = opts.dir ?? '.okproof';
  const root = resolve(opts.root ?? '.');
  const dirAbs = resolve(dir);
  await requireDirectory(root);
  // The caller can deliberately select a different proof directory. It is its
  // own write root; when it lies inside the project also validate its prefix.
  if (inside(root, dirAbs)) await assertNoSymlinkDirs(root, join(dirAbs, '.okproof-migration-check'));
  await requireDirectory(dirAbs);
  const proofRoot = await realpath(dirAbs);
  const names = (await readdir(proofRoot)).filter(n => n.endsWith('.md') && !n.startsWith('ledger-')).sort();
  const result: MigrateResult = { files: [], retagged: [], lines: [] };
  const all: IdRewrite[] = [];
  const writes: { root: string; path: string; text: string }[] = [];
  const plannedPaths = new Set<string>();
  let planBytes = 0;
  const planWrite = (base: string, path: string, text: string): void => {
    if (opts.dryRun) return;
    if (plannedPaths.has(path)) throw new Error(`Refusing to migrate ${path} as both proof and test.`);
    plannedPaths.add(path);
    planBytes += Buffer.byteLength(text, 'utf8');
    if (planBytes > MAX_MIGRATION_PLAN_BYTES) throw new Error('Migration write plan is larger than 64 MiB. Migrate a smaller proof and test scope.');
    writes.push({ root: base, path, text });
  };
  for (const n of names) {
    const path = join(proofRoot, n);
    await preflightFile(proofRoot, path);
    const read = await readProofFileSafe(path);
    if ('skipped' in read) throw new Error(`Cannot migrate ${path}: it ${read.skipped}.`);
    try { parseProof(read.text); } catch { continue; }
    const { text, rewrites } = addStableIds(read.text);
    if (rewrites.length === 0) continue;
    planWrite(proofRoot, path, text);
    result.files.push({ file: join(dir, n), rewrites });
    all.push(...rewrites);
    for (const r of rewrites) result.lines.push(`  ${r.from} -> ${r.to}`);
  }
  if (opts.tests !== undefined) await preflightTestScope(root, opts.tests);
  if (all.length > 0 || opts.tests !== undefined) {
    // Request strict traversal for mutation, including inaccessible directories.
    // The default project scan may legitimately find no tests; an explicit scope
    // that matches nothing and an incomplete/truncated scan are both errors.
    const { files, notes } = await discoverTestFiles(root, opts.tests ?? '.', true);
    if (notes.some(n => n.startsWith('scan stopped early'))) throw new Error(notes.join('; '));
    if (opts.tests !== undefined && files.length === 0) throw new Error(`No test files matched --tests "${opts.tests}".`);
    if (all.length > 0) for (const f of files) {
      await preflightFile(root, f);
      const read = await readRegularFileCapped(f, MAX_FILE_BYTES);
      if ('skipped' in read) throw new Error(`Cannot migrate ${f}: it ${read.skipped}.`);
      const { text, changed } = retag(read.text, all);
      if (changed === 0) continue;
      planWrite(root, f, text);
      result.retagged.push({ file: f, tags: changed });
      result.lines.push(`  retagged ${changed} tag(s) in ${f}`);
    }
  }
  // Check all planned targets before the first write. The safe writer repeats
  // its own checks during mutation; this preflight is not a filesystem transaction.
  for (const write of writes) {
    await preflightFile(write.root, write.path);
    await access(write.path, constants.W_OK);
  }
  for (const write of writes) await safeWriteFile(write.path, write.text, { root: write.root });
  return result;
}

/** CLI entry for `okproof migrate-ids [dir] [--tests <path|glob>] [--dry-run]`. */
export async function runMigrateIds(list: string[]): Promise<number> {
  let dir: string | undefined;
  let tests: string | undefined;
  let dryRun = false;
  for (let i = 0; i < list.length; i++) {
    const a = list[i]!;
    if (a === '--dry-run') dryRun = true;
    else if (a === '--tests') tests = list[++i];
    else if (a.startsWith('--tests=')) tests = a.slice('--tests='.length);
    else if (a.startsWith('--')) {
      console.error(`Unknown option ${a}. Usage: okproof migrate-ids [dir] [--tests <path|glob>] [--dry-run]`);
      return 2;
    } else dir = a;
  }
  let r: MigrateResult;
  try {
    r = await migrateStableIds({ dir, tests, dryRun });
  } catch (e) {
    console.error(`migrate-ids: ${(e as Error).message}`);
    return 2;
  }
  if (r.files.length === 0) console.log('Every criterion already has a stable id.');
  else {
    console.log(`${dryRun ? 'Would give' : 'Gave'} ${r.files.reduce((s, f) => s + f.rewrites.length, 0)} criteria a stable id:`);
    for (const l of r.lines) console.log(l);
    if (!dryRun) console.log('Review the diff, commit it, and let a code owner approve the proof file change.');
  }
  return 0;
}

/** Positional ids still used by a proof file (those without a {#id}). */
export function positionalCriteria(p: ProofFile): string[] {
  return p.criteria.filter((c) => c.stableId === undefined).map((c) => c.id);
}

/** Gate: proof files that differ from the base and still have positional criteria. One message per file. */
export async function positionalIdWarnings(root: string, dirRel: string, baseSha: string, dir: string): Promise<string[]> {
  const base = readBaseProofs(root, dirRel, baseSha);
  const head = await readHeadProofs(resolve(dir));
  const out: string[] = [];
  for (const [issue, p] of [...head.entries()].sort(([a], [b]) => a.localeCompare(b))) {
    const pos = positionalCriteria(p);
    if (pos.length === 0) continue;
    const b = base.get(issue);
    const same = b !== undefined && JSON.stringify(b.criteria.map((c) => [c.id, c.text])) === JSON.stringify(p.criteria.map((c) => [c.id, c.text]));
    if (same) continue;
    out.push(`#${issue}: proof file changed and ${pos.length} criterion/criteria still use positional ids (${pos.slice(0, 3).join(', ')}${pos.length > 3 ? ', ...' : ''}); an inserted or removed line would re-point their tags. Run okproof migrate-ids.`);
  }
  return out;
}
