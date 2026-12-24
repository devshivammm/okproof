// Criteria-diff guard: what did this pull request do to the acceptance criteria?
//
// The gate judges a pull request against the proof files in the pull request. A change that
// deletes a criterion, rewords it to be easier, lowers its evidence level, adds `pre`, or
// shifts positional ids is therefore judged against the weakened file. This module compares
// the proof files at the base with the ones now, criterion by criterion, and says which
// changes weaken the proof. Pure comparison plus a small git reader; no model, no network.
import { assertSafeRef, gitBlobs, gitTry } from './git-util.js';
import { readdir } from 'node:fs/promises';
import { join, relative, resolve, sep } from 'node:path';
import { DEFAULT_MIN_LEVEL } from './evidence.js';
import { parseProof, readProofFileSafe, type Criterion, type ProofFile } from './proof.js';
import { QUARANTINE_FILE } from './quarantine.js';
import { HOLDOUT_LOCK } from './holdout.js';
import { realOrResolved } from './worktree.js';

export type ChangeKind = 'added' | 'removed' | 'edited' | 'level-lowered' | 'level-raised' | 'pre-added' | 'pre-removed' | 'verify-dropped' | 'renumbered' | 'file-removed'
  // Files around the proof files that a pull request must not quietly add or change (docs/adversarial-evidence.md).
  | 'artifact-committed' | 'quarantine-changed' | 'testers-changed' | 'repro-removed' | 'repro-changed' | 'holdout-changed';

export interface CriteriaChange {
  kind: ChangeKind;
  issue: string;
  /** The criterion id at HEAD (or at the base for removed ones). */
  id: string;
  /** The base id when it differs (renumbered). */
  fromId?: string;
  text: string;
  /** Base text, for an edit. */
  was?: string;
  detail?: string;
  /** The file for the kinds that are about a file rather than a criterion (relative to the repository root). */
  file?: string;
  /** True when the change makes the proof easier to satisfy, so a reviewer must look at it. */
  weakens: boolean;
}

const WEAKENING = new Set<ChangeKind>(['removed', 'edited', 'level-lowered', 'pre-added', 'verify-dropped', 'renumbered', 'file-removed', 'artifact-committed', 'quarantine-changed', 'testers-changed', 'repro-removed', 'repro-changed', 'holdout-changed']);

const norm = (s: string): string => s.replace(/\s+/g, ' ').trim();
/** The level a criterion requires: its own `{E3}`, else the floor the gate is run with (`--min-level`, default E2). */
const levelOf = (c: Criterion, floor: number): number => c.level ?? floor;

/** Compares one issue's proof file at the base with the one at HEAD. `base` undefined means the file is new. */
export function diffProof(base: ProofFile | undefined, head: ProofFile | undefined, issue: string, minLevel: number = DEFAULT_MIN_LEVEL): CriteriaChange[] {
  const out: CriteriaChange[] = [];
  const push = (c: Omit<CriteriaChange, 'weakens' | 'issue'>): void => void out.push({ ...c, issue, weakens: WEAKENING.has(c.kind) });
  if (!base && !head) return out;
  if (!head) {
    for (const c of base!.criteria) push({ kind: 'file-removed', id: c.id, text: c.text, detail: `the proof file for #${issue} was deleted` });
    return out;
  }
  if (!base) {
    for (const c of head.criteria) push({ kind: 'added', id: c.id, text: c.text });
    return out;
  }
  if (base.requireVerify && !head.requireVerify) {
    push({ kind: 'verify-dropped', id: `${issue}`, text: head.title || `#${issue}`, detail: 'the {verify} heading flag was removed' });
  }

  const unmatchedBase = new Set(base.criteria);
  const pairs: Array<[Criterion, Criterion]> = [];
  const unmatchedHead: Criterion[] = [];
  // 1. Same stable id. 2. Same text. 3. Same position (an edit). The rest are removed or added.
  const byStable = new Map(base.criteria.filter((c) => c.stableId).map((c) => [c.stableId!, c]));
  const rest: Criterion[] = [];
  for (const h of head.criteria) {
    const b = h.stableId ? byStable.get(h.stableId) : undefined;
    if (b && unmatchedBase.has(b)) {
      pairs.push([b, h]);
      unmatchedBase.delete(b);
    } else rest.push(h);
  }
  const rest2: Criterion[] = [];
  for (const h of rest) {
    const b = [...unmatchedBase].find((c) => !c.stableId && !h.stableId && norm(c.text) === norm(h.text));
    if (b) {
      pairs.push([b, h]);
      unmatchedBase.delete(b);
    } else rest2.push(h);
  }
  for (const h of rest2) {
    const b = [...unmatchedBase].find((c) => c.index === h.index && !c.stableId && !h.stableId);
    if (b) {
      pairs.push([b, h]);
      unmatchedBase.delete(b);
    } else unmatchedHead.push(h);
  }

  for (const [b, h] of pairs) {
    if (norm(b.text) !== norm(h.text)) push({ kind: 'edited', id: h.id, text: h.text, was: b.text });
    const was = levelOf(b, minLevel);
    const now = levelOf(h, minLevel);
    if (now < was) push({ kind: 'level-lowered', id: h.id, text: h.text, detail: `E${was} to E${now}` });
    else if (now > was) push({ kind: 'level-raised', id: h.id, text: h.text, detail: `E${was} to E${now}` });
    if (h.pre && !b.pre) push({ kind: 'pre-added', id: h.id, text: h.text, detail: 'a test that already passes on the base now counts' });
    if (!h.pre && b.pre) push({ kind: 'pre-removed', id: h.id, text: h.text });
    if (b.id !== h.id) push({ kind: 'renumbered', id: h.id, fromId: b.id, text: h.text, detail: `tests tagged [okproof:${b.id}] now point at a different line` });
  }
  for (const b of unmatchedBase) push({ kind: 'removed', id: b.id, text: b.text });
  for (const h of unmatchedHead) push({ kind: 'added', id: h.id, text: h.text });
  return out;
}

/** Compares every proof file under `dirRel` at `baseSha` with the files now. */
export async function diffCriteria(root: string, dirRel: string, baseSha: string, minLevel: number = DEFAULT_MIN_LEVEL): Promise<CriteriaChange[]> {
  const baseFiles = readBaseProofs(root, dirRel, baseSha);
  const headFiles = await readHeadProofs(resolve(root, dirRel));
  const issues = new Set([...baseFiles.keys(), ...headFiles.keys()]);
  const out: CriteriaChange[] = [];
  for (const issue of [...issues].sort()) out.push(...diffProof(baseFiles.get(issue), headFiles.get(issue), issue, minLevel));
  out.push(...(await diffProofSideFiles(root, dirRel, baseSha)));
  return out;
}

export function weakening(changes: CriteriaChange[]): CriteriaChange[] {
  return changes.filter((c) => c.weakens);
}

/** One line per change a reviewer must read. */
export function describeChange(c: CriteriaChange): string {
  const t = (s: string): string => (s.length > 90 ? `${s.slice(0, 87)}...` : s);
  switch (c.kind) {
    case 'removed': return `#${c.issue} ${c.id} REMOVED: "${t(c.text)}"`;
    case 'edited': return `#${c.issue} ${c.id} REWORDED: "${t(c.was ?? '')}" -> "${t(c.text)}"`;
    case 'level-lowered': return `#${c.issue} ${c.id} evidence level LOWERED (${c.detail}): "${t(c.text)}"`;
    case 'level-raised': return `#${c.issue} ${c.id} evidence level raised (${c.detail}): "${t(c.text)}"`;
    case 'pre-added': return `#${c.issue} ${c.id} marked pre (${c.detail}): "${t(c.text)}"`;
    case 'pre-removed': return `#${c.issue} ${c.id} no longer marked pre: "${t(c.text)}"`;
    case 'verify-dropped': return `#${c.issue} ${c.detail}`;
    case 'renumbered': return `#${c.issue} ${c.fromId} is now ${c.id} (${c.detail}): "${t(c.text)}". Give the criterion a stable id ({#name}) so it cannot move.`;
    case 'file-removed': return `#${c.issue} ${c.id} REMOVED with its proof file: "${t(c.text)}"`;
    case 'artifact-committed': return `${c.file} was ${c.detail}: a pull request must not commit adversarial evidence. Verifier, diff and revert files are produced by CI jobs (and the gate ignores one the job did not produce). Remove the committed file, or add the "${CRITERIA_OVERRIDE_LABEL}" label if a reviewer approves it.`;
    case 'quarantine-changed': return `${c.file} was ${c.detail}: it decides which failing tests the gate may ignore. Revert the change, or add the "${CRITERIA_OVERRIDE_LABEL}" label if a reviewer approves it.`;
    case 'testers-changed': return `${c.file} was ${c.detail}: it lists the keys whose signatures make a manual test record count as E2. Revert the change, or add the "${CRITERIA_OVERRIDE_LABEL}" label if a reviewer approves it.`;
    case 'repro-removed': return `${c.file} was REMOVED: it is a confirmed refutation of the criterion. Restore it, or add the "${CRITERIA_OVERRIDE_LABEL}" label if a reviewer approves dropping it (fix the bug first).`;
    case 'repro-changed': return `${c.file} was CHANGED: it is a confirmed refutation of the criterion. Restore it, or add the "${CRITERIA_OVERRIDE_LABEL}" label if a reviewer approves the new script.`;
    case 'holdout-changed': return `${c.file} was ${c.detail}: it is the commitment to the holdout criteria, and without it the gate checks none of them. Restore it, or add the "${CRITERIA_OVERRIDE_LABEL}" label if a reviewer approves the new commitment.`;
    case 'added': return `#${c.issue} ${c.id} added: "${t(c.text)}"`;
  }
}

export const CRITERIA_OVERRIDE_LABEL = 'okproof-criteria-change';

/** Problems for the gate: every weakening change, unless a person has allowed criteria changes. */
export function criteriaProblems(changes: CriteriaChange[]): string[] {
  const bad = weakening(changes);
  if (bad.length === 0) return [];
  return [
    `This change weakens the acceptance criteria (${bad.length}): ${bad.map(describeChange).join(' | ')}. A reviewer must approve it: add the "${CRITERIA_OVERRIDE_LABEL}" label to the pull request, or pass --allow-criteria-change.`,
  ];
}

// ------------------------------------------------------------------ side files

const same = (a: string, b: string): boolean => a.split('\r\n').join('\n') === b.split('\r\n').join('\n');
/** A side file larger than this is not compared by content: it counts as changed. */
const MAX_SIDE_FILE_BYTES = 1_000_000;
/** A base proof file larger than this is not read (a real one is a few kilobytes). */
const MAX_BASE_PROOF_BYTES = 16 * 1024 * 1024;
const isArtifact = (name: string): boolean => (name.startsWith('verify-') || name.startsWith('diff-') || name.startsWith('revert-') || name.startsWith('redfirst-')) && name.endsWith('.json');

/**
 * verify-/diff-/revert-<n>.json added or changed since the base, quarantine.json changed, and repro/<id>.json removed or
 * changed. Adding a new repro file is allowed (okproof verify writes those to be committed). Pure file comparison.
 */
export async function diffProofSideFiles(root: string, dirRel: string, baseSha: string): Promise<CriteriaChange[]> {
  const prefix = dirRel.split(sep).join('/').replace(/^\.\//, '').replace(/\/$/, '');
  // Both sides come from git objects (the base commit and HEAD), never from the working tree. A file the job wrote during
  // this run (the differential step writes diff-<n>.json before the gate) is not a change the pull request made, and a
  // committed symlink is a blob holding its target's text, so nothing is followed and nothing outside the repository is read.
  const namesAt = (rev: string): Set<string> => {
    const names = new Set<string>();
    // -z: without it git prints a path with non-ASCII characters quoted ("packages/caf\303\251/..."), which no prefix test matches.
    const listing = gitOut(root, ['ls-tree', '-r', '--name-only', '-z', rev, '--', prefix === '' ? '.' : prefix]);
    for (const path of listing ? listing.split('\0') : []) if (path !== '') names.add(path);
    return names;
  };
  const baseNames = namesAt(baseSha);
  const headNames = namesAt('HEAD');
  const watched = (path: string): 'artifact' | 'quarantine' | 'testers' | 'repro' | 'holdout' | undefined => {
    const rel = prefix === '' ? path : path.startsWith(`${prefix}/`) ? path.slice(prefix.length + 1) : undefined;
    if (rel === undefined) return undefined;
    if (rel === QUARANTINE_FILE) return 'quarantine';
    if (rel === HOLDOUT_LOCK) return 'holdout';
    if (rel === 'testers.json') return 'testers';
    if (!rel.includes('/')) return isArtifact(rel) ? 'artifact' : undefined;
    return rel.startsWith('repro/') && !rel.slice(6).includes('/') && rel.endsWith('.json') ? 'repro' : undefined;
  };
  const out: CriteriaChange[] = [];
  const push = (kind: ChangeKind, path: string, detail: string): void => {
    const digits = path.slice(path.lastIndexOf('/') + 1).split('.')[0]!.replace(/^[a-z]+-/, '');
    out.push({ kind, issue: digits, id: path, text: path, file: path, detail, weakens: true });
  };
  const paths = [...new Set([...baseNames, ...headNames])].sort().filter((path) => watched(path) !== undefined);
  // One git process for every blob; a blob too big to compare reads as undefined and so counts as changed.
  const specs = paths.flatMap((path) => [...(baseNames.has(path) ? [`${baseSha}:${path}`] : []), ...(headNames.has(path) ? [`HEAD:${path}`] : [])]);
  const blobs = gitBlobs(root, specs, MAX_SIDE_FILE_BYTES);
  const textAt = (rev: string, path: string): string | undefined => blobs.get(`${rev}:${path}`);
  for (const path of paths) {
    const what = watched(path)!;
    const inBase = baseNames.has(path);
    const inHead = headNames.has(path);
    const baseText = inBase ? textAt(baseSha, path) : undefined;
    const headText = inHead ? textAt('HEAD', path) : undefined;
    const unchanged = baseText !== undefined && headText !== undefined && same(baseText, headText);
    if (unchanged) continue;
    if (what === 'repro') {
      if (inBase && !inHead) push('repro-removed', path, 'removed');
      else if (inBase && inHead) push('repro-changed', path, 'changed');
    } else if (what === 'testers') {
      push('testers-changed', path, inBase ? (inHead ? 'changed' : 'removed') : 'added');
    } else if (what === 'holdout') {
      // Adding a commitment only adds criteria; changing or removing one can drop them.
      if (inBase) push('holdout-changed', path, inHead ? 'changed' : 'removed');
    } else if (what === 'quarantine') {
      push('quarantine-changed', path, inBase ? (inHead ? 'changed' : 'removed') : 'added');
    } else if (inHead) {
      push('artifact-committed', path, inBase ? 'changed' : 'added');
    }
  }
  return out;
}

// ------------------------------------------------------------------ readers

function gitOut(root: string, args: string[]): string | undefined {
  const r = gitTry(root, args);
  return r.ok ? r.out : undefined;
}

export interface CriteriaBase {
  sha: string;
  /** 'merge-base' is exact. 'tip' means this clone has no merge base (a shallow clone), so the base branch tip was used. */
  comparedAgainst: 'merge-base' | 'tip';
  /** One line for people when the comparison is against the tip. */
  note?: string;
}

/** The note printed (and put in the JSON) when the comparison is against the tip of the base ref. */
export function tipNote(ref: string): string {
  return `no merge base in this clone: comparing with the tip of ${ref}, which may include changes made on that branch; fetch more history (fetch-depth: 0) for an exact comparison`;
}

/** The commit the criteria are compared against: the merge base with HEAD when there is one, else the ref tip (a shallow clone) with a note. */
export function resolveCriteriaBaseInfo(root: string, ref: string): CriteriaBase {
  assertSafeRef(ref, '--base');
  const sha = gitOut(root, ['rev-parse', '--verify', '--quiet', `${ref}^{commit}`])?.trim();
  if (!sha || !/^[0-9a-f]{40,64}$/.test(sha)) throw new Error(`Cannot resolve base ref "${ref}". In CI fetch the base branch first.`);
  const head = gitOut(root, ['rev-parse', 'HEAD'])?.trim() ?? '';
  const mb = head ? gitOut(root, ['merge-base', sha, head])?.trim() : undefined;
  if (mb && /^[0-9a-f]{40,64}$/.test(mb)) return { sha: mb, comparedAgainst: 'merge-base' };
  return { sha, comparedAgainst: 'tip', note: tipNote(ref) };
}

export function resolveCriteriaBase(root: string, ref: string): string {
  return resolveCriteriaBaseInfo(root, ref).sha;
}

export function readBaseProofs(root: string, dirRel: string, baseSha: string): Map<string, ProofFile> {
  const out = new Map<string, ProofFile>();
  const prefix = dirRel.split(sep).join('/').replace(/^\.\//, '').replace(/\/$/, '');
  // -z: git quotes a path with non-ASCII characters otherwise, and then no proof file of that folder would be found.
  const listing = gitOut(root, ['ls-tree', '-r', '--name-only', '-z', baseSha, '--', prefix === '' ? '.' : prefix]);
  if (!listing) return out;
  const paths = listing.split('\0').filter((path) => {
    const name = path.slice(path.lastIndexOf('/') + 1);
    // direct children only
    return path !== '' && name.endsWith('.md') && !name.startsWith('ledger-') && path === (prefix === '' ? name : `${prefix}/${name}`);
  });
  // One git process for all of them: a folder of thousands of proof files would otherwise start thousands of processes.
  const blobs = gitBlobs(root, paths.map((path) => `${baseSha}:${path}`), MAX_BASE_PROOF_BYTES);
  for (const path of paths) {
    const text = blobs.get(`${baseSha}:${path}`);
    if (text === undefined) continue;
    try {
      const p = parseProof(text);
      out.set(p.issue, p);
    } catch {
      /* a proof file that did not parse at the base has nothing to weaken */
    }
  }
  return out;
}

/** Reads the proof files in a folder. Symlinks, non-regular and oversize files are skipped, each with a line in `notes`. */
export async function readHeadProofs(dir: string, notes: string[] = []): Promise<Map<string, ProofFile>> {
  const out = new Map<string, ProofFile>();
  let names: string[];
  try {
    names = (await readdir(dir)).filter((n) => n.endsWith('.md') && !n.startsWith('ledger-')).sort();
  } catch {
    return out;
  }
  for (const n of names) {
    try {
      const r = await readProofFileSafe(join(dir, n));
      if ('skipped' in r) {
        notes.push(`skipped ${n}: it ${r.skipped}.`);
        continue;
      }
      const p = parseProof(r.text);
      out.set(p.issue, p);
    } catch {
      /* the gate reports an unreadable proof file itself */
    }
  }
  return out;
}

/**
 * Folder relative to the repository root, for git. Both sides go through their real paths: git reports the root in
 * one spelling and the folder may be given in another (on Windows runners, RUNNER~1 against runneradmin), and
 * comparing the two spellings would give a path full of `..` that finds no files.
 */
export function proofDirRelative(root: string, dir: string): string {
  return relative(realOrResolved(root), realOrResolved(dir)).split(sep).join('/');
}
