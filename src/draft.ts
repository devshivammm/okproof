// okproof draft: a starting point for a new issue. It reads the issue's acceptance criteria (the same checkboxes
// `okproof sync` reads, or plain bullets under an "Acceptance criteria" heading), writes the proof file, and can write one
// failing test stub per criterion, already tagged. The stubs fail until someone writes the real test, so a criterion is
// never met by a stub, and the first run is red, as red-first proof wants (docs/red-first.md). No model: the criteria
// are the issue's own words.
import { existsSync } from 'node:fs';
import { mkdir, readFile } from 'node:fs/promises';
import { dirname, join, resolve, sep } from 'node:path';
import { errorMessage } from './errors.js';
import { formatCriterionFlags, parseProof, splitCriterionFlags, type Criterion } from './proof.js';
import { slugFor } from './stable-ids.js';
import { safeWriteFile } from './safe-write.js';
import { issueCriteria, proofFromIssue } from './sync.js';

export const DRAFT_RUNNERS = ['vitest', 'jest', 'playwright', 'node', 'pytest'] as const;
export type DraftRunner = (typeof DRAFT_RUNNERS)[number];

// Linear patterns only (no nested or adjacent quantifiers that can backtrack): the text is trimmed in code instead.
const BULLET = /^[ \t]*[-*+][ \t]+(\S.*)$/;
const HEADING = /^(#{1,6})[ \t]+(.*)$/;
const AC_HEADING = /^(?:\*\*|__)?acceptance criteria:?(?:\*\*|__)?:?$/i;

/**
 * The issue's criteria as checkbox lines. Checkboxes win; without any, plain bullets under an "Acceptance criteria"
 * heading are used, so an issue written without checkboxes can still be drafted.
 */
export function draftCriteriaBody(body: string): string {
  const texts = issueCriteria(body).length > 0 ? issueCriteria(body) : bulletCriteria(body);
  // Stable ids by default, as okproof sync writes them (docs/stable-ids-default.md): a test tag survives reordering.
  const taken = new Set<string>();
  for (const t of texts) {
    const id = splitCriterionFlags(t).id;
    if (id) taken.add(id);
  }
  return texts
    .map((t) => {
      const f = splitCriterionFlags(t);
      return `- [ ] ${formatCriterionFlags({ id: f.id ?? slugFor(f.text, taken), level: f.level, pre: f.pre })}${f.text}`;
    })
    .join('\n');
}

/** Plain bullets in the "Acceptance criteria" section. The section ends at a heading of its level or higher, or at the first paragraph line after the list. */
function bulletCriteria(body: string): string[] {
  const out: string[] = [];
  let level = 0;
  let fence = false;
  for (const line of body.split(/\r?\n/)) {
    if (/^\s*(```|~~~)/.test(line)) fence = !fence;
    if (fence) continue;
    const h = HEADING.exec(line);
    if (h) {
      if (AC_HEADING.test(h[2]!.replace(/#+$/, '').trim())) level = h[1]!.length;
      else if (level && h[1]!.length <= level) level = 0;
      continue;
    }
    if (!level || line.trim() === '') continue;
    const b = BULLET.exec(line);
    if (b && !/^\[[ xX]\]/.test(b[1]!)) out.push(b[1]!.trim());
    else if (!b && !/^\s/.test(line) && out.length > 0) level = 0;
  }
  return out;
}

const q = (s: string): string => JSON.stringify(s);
const pyName = (s: string): string => s.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 60) || 'criterion';

/** One failing, tagged test per criterion, in the runner's own syntax. */
export function testStubs(runner: DraftRunner, criteria: Criterion[]): string {
  const reason = 'not written yet: replace this stub with a test that proves the criterion';
  if (runner === 'pytest') {
    const used = new Set<string>();
    const fns = criteria.map((c) => {
      let name = `test_${pyName(c.text)}`;
      for (let n = 2; used.has(name); n++) name = `test_${pyName(c.text)}_${n}`;
      used.add(name);
      // The criterion goes in a comment, never inside a string literal, so no quote or backslash in it can end anything.
      return `@pytest.mark.okproof(${q(c.id)})\ndef ${name}():\n    # ${c.text.replace(/[\r\n]+/g, ' ')}\n    pytest.fail(${q(reason)})\n`;
    });
    return `# Written by okproof draft. Each test fails until it is replaced by a real one.\n# The okproof marker needs the conftest fixture in docs/other-ways-to-attach.md.\nimport pytest\n\n\n${fns.join('\n\n')}`;
  }
  const header =
    runner === 'playwright'
      ? "import { test } from '@playwright/test';"
      : runner === 'vitest'
        ? "import { test } from 'vitest';"
        : runner === 'node'
          ? "import { test } from 'node:test';"
          : '';
  const tests = criteria.map((c) => `test(${q(`${c.text} [okproof:${c.id}]`)}, () => {\n  throw new Error(${q(reason)});\n});\n`);
  return `// Written by okproof draft. Each test fails until it is replaced by a real one.\n${header ? `${header}\n` : ''}\n${tests.join('\n')}`;
}

export interface DraftOptions {
  issue: number;
  title: string;
  body: string;
  /** The proof folder. */
  dir: string;
  runner?: DraftRunner;
  /** Where the stubs go. Defaults to .test.mjs for Node, test_okproof_<issue>.py for pytest, or .test.ts. */
  testsOut?: string;
  /** Print what would be written; write nothing. */
  dryRun?: boolean;
}

export interface DraftResult {
  proofPath: string;
  proof: string;
  testsPath?: string;
  tests?: string;
  written: string[];
}

export async function draft(o: DraftOptions): Promise<DraftResult> {
  if (o.testsOut !== undefined && o.runner === undefined) throw new Error('--tests-out requires --runner.');
  const body = draftCriteriaBody(o.body);
  const proof = proofFromIssue({ issue: o.issue, title: o.title, body });
  const criteria = parseProof(proof).criteria;
  const proofPath = join(o.dir, `${o.issue}.md`);
  const result: DraftResult = { proofPath, proof, written: [] };
  if (o.runner) {
    const filename = o.runner === 'pytest'
      ? `test_okproof_${o.issue}.py`
      : `okproof-${o.issue}.test.${o.runner === 'node' ? 'mjs' : 'ts'}`;
    result.testsPath = o.testsOut ?? join('tests', filename);
    result.tests = testStubs(o.runner, criteria);
  }
  if (o.dryRun) return result;
  // Preflight both destinations before writing either file, so a bad stub path does not strand a proof.
  const paths = result.testsPath === undefined ? [proofPath] : [proofPath, result.testsPath];
  const absolutePaths = paths.map((p) => resolve(p));
  if (absolutePaths.length === 2) {
    const [proof, tests] = absolutePaths as [string, string];
    if (proof === tests || tests.startsWith(proof + sep) || proof.startsWith(tests + sep)) {
      throw new Error('Proof and test output destinations must be distinct files, not nested inside either file.');
    }
  }
  const checkExisting = (): void => {
    for (const p of paths) {
      if (existsSync(p)) throw new Error(`${p} already exists; okproof draft does not overwrite it. Use okproof sync to update a proof file.`);
    }
  };
  // Never overwrite: an existing proof file is reviewed history, and existing tests are someone's work.
  checkExisting();
  for (const p of paths) {
    try {
      await mkdir(dirname(p), { recursive: true });
    } catch (e) {
      throw new Error(`Cannot prepare output destination ${p}: parent directory is unavailable (${errorMessage(e)}).`);
    }
  }
  checkExisting();
  await safeWriteFile(proofPath, proof, { exclusive: true });
  result.written.push(proofPath);
  if (result.testsPath && result.tests) {
    await safeWriteFile(result.testsPath, result.tests, { exclusive: true });
    result.written.push(result.testsPath);
  }
  return result;
}

/** `okproof draft --issue N --title T --issue-body <file> [--runner r] [--tests-out path] [--dry-run] [dir]` */
export async function runDraftCommand(args: string[]): Promise<number> {
  let issue: number | undefined;
  let title = '';
  let bodyFile: string | undefined;
  let runner: DraftRunner | undefined;
  let testsOut: string | undefined;
  let dryRun = false;
  let dir = '.okproof';
  for (let i = 0; i < args.length; i++) {
    const a = args[i]!;
    const value = (): string => {
      const v = args[++i];
      if (v === undefined) throw new Error(`${a} needs a value.`);
      return v;
    };
    try {
      if (a === '--issue') issue = Number(value());
      else if (a === '--title') title = value();
      else if (a === '--issue-body') bodyFile = value();
      else if (a === '--runner') {
        const r = value();
        if (!(DRAFT_RUNNERS as readonly string[]).includes(r)) throw new Error(`--runner must be one of ${DRAFT_RUNNERS.join(', ')}.`);
        runner = r as DraftRunner;
      } else if (a === '--tests-out') testsOut = value();
      else if (a === '--dry-run') dryRun = true;
      else if (a.startsWith('-')) throw new Error(`Unknown option ${a} for okproof draft.`);
      else dir = a;
    } catch (e) {
      console.error(`okproof draft: ${errorMessage(e)}`);
      return 2;
    }
  }
  if (issue === undefined || !Number.isSafeInteger(issue) || issue <= 0 || bodyFile === undefined) {
    console.error('Usage: okproof draft --issue <n> --issue-body <file> [--title t] [--runner vitest|jest|playwright|node|pytest] [--tests-out path] [--dry-run] [dir]');
    return 2;
  }
  if (testsOut !== undefined && runner === undefined) {
    console.error('okproof draft: --tests-out requires --runner.');
    return 2;
  }
  try {
    const body = await readFile(bodyFile, 'utf8');
    const r = await draft({ issue, title, body: body.charCodeAt(0) === 0xfeff ? body.slice(1) : body, dir, runner, testsOut, dryRun });
    if (dryRun) {
      console.log(`--- ${r.proofPath}\n${r.proof}`);
      if (r.testsPath) console.log(`--- ${r.testsPath}\n${r.tests}`);
    } else {
      for (const p of r.written) console.log(`okproof draft: wrote ${p}`);
      if (r.testsPath) console.log('okproof draft: the stubs fail until each is replaced by a real test; then run the tests and okproof gate.');
    }
    return 0;
  } catch (e) {
    console.error(`okproof draft: ${errorMessage(e)}`);
    return 1;
  }
}
