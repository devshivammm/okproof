// Advisory only: the Git index can identify reports that are tracked, not prove
// that the current job generated them. Untracked results are not trusted by
// virtue of being untracked, and a repository need not be available at all.
import { isAbsolute, relative, resolve, sep } from 'node:path';
import { existingLocalRealpath, gitTry } from './git-util.js';
import type { TestOutcome } from './ledger.js';
import { claimedCriteria } from './proof.js';

export function trackedResultWarnings(sourcePaths: readonly string[], cwd: string = process.cwd()): string[] {
  const deadline = performance.now() + 12000; // advisory checks must not hold a gate indefinitely
  const root = gitTry(cwd, ['rev-parse', '--show-toplevel'], 3000);
  if (!root.ok) return [];
  const base = resolve(cwd, root.out.replace(/\r?\n$/, ''));
  const contained = (p: string): boolean => p !== '' && p !== '..' && !p.startsWith('..' + sep) && !isAbsolute(p);
  // Git can report the physical checkout root while an input still has the
  // caller's directory alias (notably a Windows 8.3 short path). Rebase only
  // paths below the selected cwd; never resolve a report leaf or its nested
  // directories to a different tracked file.
  const logicalCwd = resolve(cwd);
  const physicalCwd = existingLocalRealpath(logicalCwd, logicalCwd);
  const physicalBase = existingLocalRealpath(base, base);
  const paths = sourcePaths.map(path => {
    const absolute = resolve(cwd, path);
    const direct = relative(base, absolute);
    if (contained(direct) || physicalCwd === undefined || physicalBase === undefined) return direct;
    const local = relative(logicalCwd, absolute);
    return contained(local) ? relative(physicalBase, resolve(physicalCwd, local)) : direct;
  }).filter(contained);
  // Convert only native separators. A backslash in a POSIX filename is
  // literal, not a separator, and must not alias a different tracked path.
  const requested = new Set(paths.map(path => path.split(sep).join('/')));
  const tracked = new Set<string>();
  // Bound the argument vector for Windows as well as Unix. The literal pathspec
  // mode matters for filenames containing glob metacharacters.
  let batch: string[] = [];
  let bytes = 0;
  const query = (): void => {
    if (!batch.length) return;
    const remaining = deadline - performance.now();
    if (remaining > 0) {
      const listed = gitTry(base, ['--literal-pathspecs', 'ls-files', '-z', '--', ...batch], Math.max(1, Math.floor(Math.min(3000, remaining))));
      // Even a literal pathspec can match indexed descendants of a directory
      // that is now a regular result file. Count only exact selected paths.
      if (listed.ok) for (const path of listed.out.split('\0')) if (requested.has(path)) tracked.add(path);
    }
    batch = [];
    bytes = 0;
  };
  for (const literal of requested) {
    if (batch.length && bytes + literal.length > 8000) query();
    batch.push(literal);
    bytes += literal.length + 4;
  }
  query();
  if (!tracked.size) return [];
  // Bound text in logs/JSON; names are quoted rather than parsed as CI commands.
  const sample = [...tracked].sort().slice(0, 5).map(p => JSON.stringify(p.slice(0, 200)));
  return [`okproof: git-tracked test results (${tracked.size}): ${sample.join(', ')}${tracked.size > sample.length ? ', …' : ''}. Tracking a report is not proof that this job produced it. Prefer fresh reports and use --tests-list with a manifest from this job.`];
}

/** Report only literal claims from the original reported title. A lint scan is
 * incomplete for generated/dynamic titles, mapping or native reporter labels;
 * absence from that scan is not sufficient evidence to fail a gate. */
export function reportedTagsWarning(outcomes: readonly TestOutcome[], missingSourceTags: ReadonlySet<string>): string | undefined {
  if (!missingSourceTags.size) return undefined;
  const remaining = new Set(missingSourceTags);
  const found: string[] = [];
  for (const outcome of outcomes) {
    for (const id of claimedCriteria(outcome.title)) if (remaining.delete(id)) found.push(id);
    if (!remaining.size) break;
  }
  if (!found.length) return undefined;
  const sample = found.sort().slice(0, 10);
  return `okproof: literal source tags for ${found.length} reported criterion claim(s) were not located by the configured lint scan: ${sample.join(', ')}${found.length > sample.length ? ', …' : ''}. This is advisory; source selection, generated titles, or reporter-added tags can explain it. Use --tests-list with a real test manifest to check run membership.`;
}
