// A mapping file as another way to attach a criterion to a test (issue #37), for runners and tests that cannot
// carry a [okproof:<id>] tag in their title. `<dir>/mapping.json`:
//
//   { "142.3": ["Signs in with a password", { "title": "Locks out after 5 tries", "file": "tests/auth.test.ts" }] }
//
// Each entry names a test by its exact reported title (and optionally its file). A leaf title may also match a
// runner's delimited suite/describe prefix. The mapped tag is appended to that test's title before the ledger
// is built, exactly as if the title carried it. The file lives in the proof folder, so
// CODEOWNERS covers it like a proof file. Entries naming a criterion that does not exist are left for the dangling-tag
// check; entries matching no test are reported.
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { TestOutcome } from './ledger.js';

export const MAPPING_FILE = 'mapping.json';
const MAX_BYTES = 1_000_000;
const slash = (p: string): string => p.split(String.fromCharCode(92)).join('/');
const ID = /^[\w-]+\.[a-z0-9-]+$/;
// Same suite/name boundary convention used by the source lint's near-title matching.
const PREFIX_BOUNDARY = /[\s>/:.|\u203a-]/u;

export type MappingEntry = { id: string } & (
  { title: string; file?: string } |
  { runnerIdentity: { kind: 'allure-history'; digest: string } }
);

// Used only by live mappings when a single native report contains separate
// same-title rows. The saved ledger retains its existing identity rules.
export const singleReportAllureIdentity = new WeakMap<TestOutcome, string>();
export const ambiguousAllureIdentity = new WeakSet<TestOutcome>();
const digestPattern = /^[0-9a-f]{64}$/;


export interface Mapping {
  entries: MappingEntry[];
  problems: string[];
}

export function parseMapping(text: string): Mapping {
  const out: Mapping = { entries: [], problems: [] };
  let doc: unknown;
  try {
    doc = JSON.parse(text);
  } catch (e) {
    out.problems.push(`${MAPPING_FILE} is not valid JSON: ${(e as Error).message}`);
    return out;
  }
  if (doc === null || typeof doc !== 'object' || Array.isArray(doc)) {
    out.problems.push(`${MAPPING_FILE} must be an object of criterion id to a list of tests.`);
    return out;
  }
  for (const [id, list] of Object.entries(doc as Record<string, unknown>)) {
    if (!ID.test(id)) {
      out.problems.push(`${MAPPING_FILE}: "${id}" is not a criterion id such as 142.3 or 142.login.`);
      continue;
    }
    if (!Array.isArray(list)) {
      out.problems.push(`${MAPPING_FILE}: "${id}" must map to a list.`);
      continue;
    }
    for (const t of list) {
      if (typeof t === 'string' && t.trim() !== '') out.entries.push({ id, title: t.trim() });
      else if (t !== null && typeof t === 'object' && Object.hasOwn(t, 'runnerIdentity')) {
        const entry = t as Record<string, unknown>;
        const selector = entry.runnerIdentity as { kind?: unknown; digest?: unknown } | null;
        if (Object.keys(entry).length !== 1 || !selector || typeof selector !== 'object' || Array.isArray(selector) ||
            Object.keys(selector).length !== 2 || selector.kind !== 'allure-history' ||
            typeof selector.digest !== 'string' || !digestPattern.test(selector.digest)) {
          out.problems.push(`${MAPPING_FILE}: invalid native runner identity under "${id}". Use an exact allure-history digest by itself.`);
          continue;
        }
        out.entries.push({ id, runnerIdentity: { kind: 'allure-history', digest: selector.digest } });
      }
      else if (t !== null && typeof t === 'object' && typeof (t as { title?: unknown }).title === 'string') {
        const file = (t as { file?: unknown }).file;
        out.entries.push({ id, title: (t as { title: string }).title.trim(), ...(typeof file === 'string' && file !== '' ? { file: slash(file) } : {}) });
      } else out.problems.push(`${MAPPING_FILE}: an entry under "${id}" is neither a title nor { title, file }.`);
    }
  }
  return out;
}

/** Reads `<dir>/mapping.json`; an absent file is an empty mapping. */
export async function readMapping(dir: string): Promise<Mapping> {
  let text: string;
  try {
    text = await readFile(join(dir, MAPPING_FILE), 'utf8');
  } catch {
    return { entries: [], problems: [] };
  }
  if (text.length > MAX_BYTES) return { entries: [], problems: [`${MAPPING_FILE} is larger than ${MAX_BYTES} bytes; ignored.`] };
  return parseMapping(text);
}

const sameFile = (a: string | undefined, want: string): boolean => a !== undefined && (slash(a) === want || slash(a).endsWith('/' + want));

/**
 * Appends each mapped tag to the matching tests' titles. Returns the outcomes and the lines to report (unmatched entries).
 * Linear in the number of tests: entry titles are indexed by length, so each test is checked against one set lookup per
 * distinct title length instead of against every entry.
 */
export function applyMapping(outcomes: TestOutcome[], mapping: Mapping): { outcomes: TestOutcome[]; lines: string[] } {
  if (mapping.entries.length === 0) return { outcomes, lines: mapping.problems.map((p) => `okproof: ${p}`) };
  const lines = mapping.problems.map((p) => `okproof: ${p}`);
  const byTitle = new Map<string, number[]>();
  const byIdentity = new Map<string, number[]>();
  for (const [k, m] of mapping.entries.entries()) {
    if ('runnerIdentity' in m) {
      const digest = m.runnerIdentity.digest;
      const list = byIdentity.get(digest);
      if (list) list.push(k);
      else byIdentity.set(digest, [k]);
      continue;
    }
    const list = byTitle.get(m.title);
    if (list) list.push(k);
    else byTitle.set(m.title, [k]);
  }
  const lengths = [...new Set([...byTitle.keys()].map((title) => title.length))];
  const observed = new Map<string, number>();
  const identityOf = (o: TestOutcome): string | undefined => o.allureHistoryDigest ?? singleReportAllureIdentity.get(o);
  if (byIdentity.size > 0) for (const o of outcomes) {
    const digest = identityOf(o);
    if (digest && byIdentity.has(digest)) observed.set(digest, (observed.get(digest) ?? 0) +
      (ambiguousAllureIdentity.has(o) ? 2 : 1));
  }
  const hit = new Set<number>();
  // Remember why title candidates were rejected, without retaining or printing their file paths.
  const missingFile = new Set<number>();
  const differentFile = new Set<number>();
  const extra = new Map<number, string[]>();
  // Track only explicit title selectors over complete TestNG OTR identities.
  // Each matching row keeps its native outcome; ambiguous attribution is a
  // separate criterion-scoped marker, not a rewritten status/assertion count.
  const otrMatches = new Map<number, number[]>();
  const ambiguousOtrClaims = new Map<number, Set<string>>();
  outcomes.forEach((o, i) => {
    const exact = o.title.trim();
    const stripped = o.title.replace(/\s*\[okproof:[^\]]*\]/g, '').trim();
    const matched = new Set<number>(byTitle.get(exact) ?? []);
    const digest = byIdentity.size > 0 ? identityOf(o) : undefined;
    if (digest && observed.get(digest) === 1) {
      for (const k of byIdentity.get(digest) ?? []) matched.add(k);
    }
    for (const len of lengths) {
      const start = stripped.length - len;
      if (start < 0 || (start > 0 && !PREFIX_BOUNDARY.test(stripped[start - 1]!))) continue;
      for (const k of byTitle.get(stripped.slice(start)) ?? []) matched.add(k);
    }
    for (const k of [...matched].sort((a, b) => a - b)) {
      const m = mapping.entries[k]!;
      if ('title' in m && m.file !== undefined && !sameFile(o.file, m.file)) {
        (o.file === undefined || o.file.trim() === '' ? missingFile : differentFile).add(k);
        continue;
      }
      hit.add(k);
      if ('title' in m && o.otrInvocationDigest !== undefined) {
        const rows = otrMatches.get(k);
        if (rows) rows.push(i);
        else otrMatches.set(k, [i]);
      }
      const tag = `[okproof:${m.id}]`;
      if (o.title.includes(tag)) continue;
      const list = extra.get(i) ?? [];
      if (!list.includes(tag)) list.push(tag);
      extra.set(i, list);
    }
  });
  for (const [k, rows] of otrMatches) {
    if (new Set(rows.map(i => outcomes[i]!.otrInvocationDigest)).size < 2) continue;
    const id = mapping.entries[k]!.id;
    for (const i of rows) {
      const ids = ambiguousOtrClaims.get(i);
      if (ids) ids.add(id);
      else ambiguousOtrClaims.set(i, new Set([id]));
    }
  }
  for (const [k, m] of mapping.entries.entries()) {
    if (hit.has(k)) continue;
    if ('runnerIdentity' in m) {
      const cause = observed.has(m.runnerIdentity.digest) ? 'several tests share that native identity' : 'no test with that native identity ran or the identity could not be retained during merge';
      lines.push(`okproof: ${MAPPING_FILE} maps ${m.id} by native identity, but ${cause}.`);
      continue;
    }
    const prefix = `okproof: ${MAPPING_FILE} maps ${m.id} to "${m.title}", but`;
    if (missingFile.has(k)) {
      const reason = differentFile.has(k)
        ? 'tests with that title ran, some without usable file metadata and others with a nonmatching file'
        : 'a test with that title ran without usable file metadata';
      lines.push(`${prefix} ${reason}. Configure the runner to report the source file (pytest JUnit: -o junit_family=xunit1), and check the mapping's file if needed.`);
    } else if (differentFile.has(k)) {
      lines.push(`${prefix} a test with that title ran with a nonmatching file. Check the mapping's file against the reported source file.`);
    } else {
      lines.push(`${prefix} no test with that title ran.`);
    }
  }
  return { outcomes: outcomes.map((o, i) => {
    const tags = extra.get(i);
    const ambiguous = ambiguousOtrClaims.get(i);
    if (!tags && !ambiguous) return o;
    return {
      ...o,
      ...(tags ? { title: `${o.title} ${tags.join(' ')}` } : {}),
      ...(ambiguous ? { ambiguousOtrClaims: [...new Set([...(o.ambiguousOtrClaims ?? []), ...ambiguous])] } : {}),
    };
  }), lines };
}
