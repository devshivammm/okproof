// okproof init: one-step adoption. Scaffolds .okproof/, and optionally a CI workflow and
// the files that teach coding agents the okproof loop. Never overwrites existing files.
import { mkdir, readFile, lstat } from 'node:fs/promises';
import { assertNoSymlinkDirs, assertWritableLeaf, safeWriteFile } from './safe-write.js';
import { readRegularFileCapped } from './proof.js';
import { detectRunner, hasProjectManifest, runnerSummary } from './adoption.js';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { okproofActionRef, packageVersion, pinnedNpx, type ActionRef } from './release-info.js';

/** A literal '$' for the GitHub expression syntax in the workflow templates below, so they need no escape in a template literal. */
const DOLLAR = '$';

export const AGENT_MARKER = '<!-- okproof -->';

/**
 * The section appended to AGENTS.md / CLAUDE.md. Also shown in the README. It names this exact
 * version (npx okproof@x.y.z), so an agent never runs whatever the registry serves that day.
 */
export function agentSnippet(version: string = packageVersion()): string {
  const npx = pinnedNpx(version);
  return `${AGENT_MARKER}
## okproof: definition of done

This repo checks work against acceptance criteria in \`.okproof/<issue>.md\`.

1. Read \`.okproof/<issue>.md\` before you start. Each criterion has an id such as \`142.1\`.
2. Tag every test that covers a criterion with \`[okproof:<id>]\` in its title, for example
   \`test('member changes the theme [okproof:142.1]', ...)\`.
3. Run the tests to a fresh JUnit XML or CTRF JSON report, then \`${npx} gate --results <results>\`.
   For read-only MCP status, call \`okproof_status\` with \`{"results": "results.xml"}\` (replace the path with one current report).
   Add \`"json": true\` if the installed tool schema offers \`json\`; otherwise read the text response.
   Re-run the tests and evaluate the new report after each fix; keep working until the current gate reports proven.
   Keep the project's strict assertion and other evidence settings; local status is not CI approval.
   Use \`${npx} ingest <results>\` only when you need a persisted ledger for a local HTML report, the Claude Code Stop hook, or another ledger-dependent workflow.
4. Never edit or remove existing criteria without telling the user exactly what you changed and why.
5. Add a real assertion to every tagged test. Untested, flaky and assertion-less tests never count.
`;
}

export const AGENT_SNIPPET = agentSnippet();

export const RUNNERS = ['playwright', 'junit', 'ctrf', 'vitest', 'jest', 'pytest'] as const;
export type Runner = (typeof RUNNERS)[number];

export interface InitOptions {
  cwd: string;
  issue?: string;
  title?: string;
  runner?: Runner;
  agents?: boolean;
  workflow?: boolean;
  /** With workflow: write the split-trust pair (okproof-tests.yml and okproof-gate.yml) instead of one okproof.yml. */
  split?: boolean;
  /** Write Claude Code hooks (.claude/settings.json and .claude/hooks/*.mjs). */
  hooks?: boolean;
  /** Apply changes to an existing .claude/settings.json (init never prompts; without this it only shows them). */
  yes?: boolean;
}

export interface InitResult {
  created: string[];
  updated: string[];
  skipped: string[];
  lines: string[];
}

const HOOKS_DOC = 'https://github.com/okproof/okproof/blob/main/docs/agent-hooks.md';
export const HOOK_SETTINGS = '.claude/settings.json';
export const HOOK_STOP_SCRIPT = '.claude/hooks/okproof-stop.mjs';
export const HOOK_PROTECT_SCRIPT = '.claude/hooks/okproof-protect.mjs';


// Pins copied from this repo's own workflows (see .github/workflows/ci.yml).
const CHECKOUT = 'actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7.0.1';
const SETUP_NODE = 'actions/setup-node@8fccf151e3ba8038c300f83b40c8fd1e94f9c5ce # v7.2.0';
const SETUP_PYTHON = 'actions/setup-python@6d4fd22b20465ccc0f7354476588e8df7c9ca0e0 # v7.1.0';
// Same pins as .github/workflows/release.yml (upload-artifact v4.6.2, download-artifact v4.3.0).
const UPLOAD_ARTIFACT = 'actions/upload-artifact@ea165f8d65b6e75b540449e92b4886f43607fa02 # v4.6.2';
const DOWNLOAD_ARTIFACT = 'actions/download-artifact@d3f86a106a0bac45b974a628896c90dbdf5c8093 # v4.3.0';
/** The exact `name:` of the split tests workflow; the gate workflow's workflow_run trigger names it. */
export const SPLIT_TESTS_NAME = 'okproof tests';
export const SPLIT_TESTS_FILE = '.github/workflows/okproof-tests.yml';
export const SPLIT_GATE_FILE = '.github/workflows/okproof-gate.yml';

/** True when something (a file, or a symbolic link even if dangling) is at `path`. */
async function exists(path: string): Promise<boolean> {
  try {
    await lstat(path);
    return true;
  } catch {
    return false;
  }
}

class Tracker {
  created: string[] = [];
  updated: string[] = [];
  skipped: string[] = [];
  constructor(private cwd: string) {}
  /** Write a new file; skip when it exists. */
  async create(rel: string, content: string, why = 'already exists'): Promise<boolean> {
    const abs = join(this.cwd, rel);
    await assertNoSymlinkDirs(this.cwd, abs);
    await assertWritableLeaf(abs); // a planted symbolic link is an error, not "already exists"
    if (await exists(abs)) {
      this.skipped.push(`${rel} (${why})`);
      return false;
    }
    await mkdir(dirname(abs), { recursive: true });
    await assertNoSymlinkDirs(this.cwd, abs);
    await safeWriteFile(abs, content, { root: this.cwd, exclusive: true });
    this.created.push(rel);
    return true;
  }
}

/** A title as one heading line: control characters (CR, LF, NUL, DEL, NEL, LS, PS) become spaces, ends trimmed. */
function oneLine(text: string | undefined): string {
  if (text === undefined) return '';
  let out = '';
  for (const ch of text) {
    const c = ch.codePointAt(0)!;
    out += c < 0x20 || (c >= 0x7f && c <= 0x9f) || c === 0x2028 || c === 0x2029 ? ' ' : ch;
  }
  return out.trim();
}

export function exampleProof(issue?: string, title?: string): { name: string; content: string } {
  if (issue !== undefined) {
    const t = oneLine(title) || `Issue #${issue}`;
    return {
      name: `${issue}.md`,
      content: `## #${issue} ${t} {placeholder}\n- [ ] Replace this with the first acceptance criterion (or run: npx okproof sync --issue ${issue})\n`,
    };
  }
  return {
    name: '1.md',
    content:
      '## #1 Example: replace with your own acceptance criteria {placeholder}\n' +
      '- [ ] A user can do the first thing the issue asks for\n' +
      '- [ ] The second thing the issue asks for works and is visible in the UI\n',
  };
}

/**
 * How a test claims a criterion, written the way this runner puts it in its report.
 * `snippet` is copy-paste source; `reportedName` is the test name the runner writes
 * into JUnit/CTRF (what okproof matches the tag against).
 */
export function tagExample(runner: Runner, id: string): { snippet: string; reportedName: string } {
  const tag = `[okproof:${id}]`;
  switch (runner) {
    case 'pytest':
      return {
        snippet: `@pytest.mark.parametrize("claim", ["${tag}"])
def test_does_the_thing(claim):
    assert ...`,
        reportedName: `test_does_the_thing[${tag}]`,
      };
    case 'vitest':
    case 'jest':
      return { snippet: `it('does the thing ${tag}', () => { expect(...).toBe(...); });`, reportedName: `does the thing ${tag}` };
    case 'junit':
      return { snippet: `The testcase name in your JUnit XML must contain ${tag}, for example a test named "does the thing ${tag}".`, reportedName: `does the thing ${tag}` };
    case 'ctrf':
      return { snippet: `test('does the thing ${tag}', () => { expect(...).toBe(...); });  // the CTRF "name" field carries the tag`, reportedName: `does the thing ${tag}` };
    default:
      return { snippet: `test('does the thing ${tag}', async ({ page }) => { await expect(page).toHaveURL(...); });`, reportedName: `does the thing ${tag}` };
  }
}

const PLAYWRIGHT_RESULTS = 'okproof-results.json';

/** Keep generated Playwright evidence outside the checkout, so a committed result is not used as fresh output. */
function resultArtifactRoot(runner: Runner): string {
  return runner === 'playwright' ? `${DOLLAR}{{ runner.temp }}/` : '';
}

/** The install and test steps for a runner, and the results file they write. Shared by the single and the split workflow. */
function runnerSteps(runner: Runner): { setup: string; results: string } {
  let setup: string;
  let results: string;
  switch (runner) {
    case 'playwright':
      results = PLAYWRIGHT_RESULTS;
      setup = `      - run: npm ci
      # Install okproof as a dev dependency and append this entry to your existing Playwright reporters:
      # ['okproof/playwright', { github: false, resultsFile: process.env.OKPROOF_PLAYWRIGHT_RESULTS_FILE }]
      # See https://github.com/okproof/okproof/blob/main/docs/recipes/playwright.md
      - run: npx playwright install --with-deps chromium
      - name: Run tests (retry-aware CTRF)
        env:
          OKPROOF_PLAYWRIGHT_RESULTS_FILE: ${resultArtifactRoot(runner)}${results}
        run: |
          rm -f -- "$OKPROOF_PLAYWRIGHT_RESULTS_FILE"
          npx playwright test
      - name: Require okproof reporter results
        if: ${DOLLAR}{{ !cancelled() }}
        env:
          OKPROOF_PLAYWRIGHT_RESULTS_FILE: ${resultArtifactRoot(runner)}${results}
        run: |
          if ! test -s "$OKPROOF_PLAYWRIGHT_RESULTS_FILE"; then
            echo "::error::No retry-aware results. Add the okproof/playwright reporter to your config as shown above."
            exit 1
          fi`;
      break;
    case 'vitest':
      results = 'junit.xml';
      setup = `      - run: npm ci
      - name: Run tests (JUnit)
        run: npx vitest run --reporter=junit --outputFile=junit.xml`;
      break;
    case 'jest':
      results = 'junit.xml';
      setup = `      # Needs the jest-junit package: npm i -D jest-junit
      - run: npm ci
      - name: Run tests (JUnit)
        run: npx jest --ci --reporters=default --reporters=jest-junit
        env:
          JEST_JUNIT_OUTPUT_DIR: .
          JEST_JUNIT_OUTPUT_NAME: junit.xml`;
      break;
    case 'pytest':
      results = 'junit.xml';
      setup = `      - uses: ${SETUP_PYTHON}
        with:
          python-version: '3.12'
      # Review the Python version and dependency install step for your project's locked environment.
      - name: Install Python dependencies
        run: |
          python -m pip install pytest
          if test -f requirements.txt; then
            python -m pip install -r requirements.txt
          fi
      # Put [okproof:<id>] in a parameterized case id, or opt in to the okproof_pytest marker adapter.
      # See https://github.com/okproof/okproof/blob/main/docs/other-ways-to-attach.md
      - name: Run tests (JUnit)
        run: python -m pytest --junitxml=junit.xml`;
      break;
    case 'ctrf':
      results = 'ctrf-report.json';
      setup = `      - run: npm ci
      # Run your tests with a CTRF reporter so they write ctrf-report.json.
      - name: Run tests (CTRF)
        run: npm test`;
      break;
    default:
      results = 'junit.xml';
      setup = `      - run: npm ci
      # Replace with your test command. It must write JUnit XML to junit.xml.
      - name: Run tests (JUnit)
        run: npm test`;
  }
  return { setup, results };
}

export function workflowFor(runner: Runner, ref: ActionRef = okproofActionRef()): string {
  const { setup, results } = runnerSteps(runner);
  return `name: okproof
on:
  pull_request:
    types: [opened, synchronize, reopened, labeled, unlabeled]

permissions:
  contents: read

jobs:
  prove:
    runs-on: ubuntu-latest
    permissions:
      contents: read
      pull-requests: write # lets okproof post and update its one PR comment
      checks: write # lets okproof publish its check run
    steps:
      - uses: ${CHECKOUT}
        with:
          persist-credentials: false
      - uses: ${SETUP_NODE}
        with:
          node-version: 22
${setup}
${ref.comments.map((c) => `      ${c}\n`).join('')}      - id: okproof
        if: ${DOLLAR}{{ !cancelled() }}
        uses: ${ref.uses}
        with:
          results: ${resultArtifactRoot(runner)}${results}
`;
}

/**
 * The split-trust pair for `okproof init --workflow --split`. The tests workflow runs the pull request's own code with a
 * read-only token and no secrets; the gate workflow holds the write token but never runs that code: it reads the results
 * file as data and runs the pinned, published okproof. See docs/fork-pull-requests.md.
 */
export function workflowsFor(opts: { runner: Runner; ref?: ActionRef }): { tests: string; gate: string } {
  const ref = opts.ref ?? okproofActionRef();
  const { setup, results } = runnerSteps(opts.runner);
  const artifactRoot = resultArtifactRoot(opts.runner);
  const tests = `# okproof, part 1 of 2: run the project's own tests with NO write access.
# This workflow executes the pull request's code (npm ci, the test command). That code can write any file, so this job
# gets a read-only token and no secrets, and it only produces data: the results file and okproof-pr.json (the pull
# request number, head commit and base branch) in the artifact okproof-results.
# Part 2 (okproof-gate.yml) judges that artifact in a separate, privileged run that never executes the pull request's code.
name: ${SPLIT_TESTS_NAME}
on:
  pull_request:
    types: [opened, synchronize, reopened]

permissions:
  contents: read

jobs:
  tests:
    runs-on: ubuntu-latest
    permissions:
      contents: read
    steps:
      - uses: ${CHECKOUT}
        with:
          persist-credentials: false
      - uses: ${SETUP_NODE}
        with:
          node-version: 22
${setup}
      - name: Record which pull request these results belong to
        if: ${DOLLAR}{{ !cancelled() }}
        env:
          PR_NUMBER: ${DOLLAR}{{ github.event.pull_request.number }}
          HEAD_SHA: ${DOLLAR}{{ github.event.pull_request.head.sha }}
          MERGE_SHA: ${DOLLAR}{{ github.sha }}
          BASE_REF: ${DOLLAR}{{ github.event.pull_request.base.ref }}
          PR_METADATA: ${artifactRoot}okproof-pr.json
        run: |
          node -e 'const e = process.env; require("node:fs").writeFileSync(e.PR_METADATA, JSON.stringify({ pr: Number(e.PR_NUMBER), head_sha: e.HEAD_SHA, merge_sha: e.MERGE_SHA, base_ref: e.BASE_REF }) + "\\n")'
      - uses: ${UPLOAD_ARTIFACT}
        if: ${DOLLAR}{{ !cancelled() }}
        with:
          name: okproof-results
          path: |
            ${artifactRoot}${results}
            ${artifactRoot}okproof-pr.json
          if-no-files-found: error
          retention-days: 7
`;
  const gate = `# okproof, part 2 of 2: judge the results of okproof-tests.yml with the write token.
# This workflow runs from the DEFAULT branch after "${SPLIT_TESTS_NAME}" finishes, so a pull request cannot edit it.
# It holds checks: write, therefore it never runs the pull request's code: the results come in as an artifact (data),
# the pull request identity is checked against GitHub's own record, the head commit is checked out only so okproof can
# read the proof files and the test sources, and okproof itself is the pinned, published, signature-checked package
# (runtime: published), never the pull request's tree. No npm, npx or script from that checkout is ever run.
# It does not stop a pull request from writing a dishonest results file; review of the tests and the tamper guard cover that.
# Not in this template: attestation (it needs OIDC and attestation write permissions), the PR comment, linked-issue and label overrides (the action
# reads those from the pull_request event, which a workflow_run event does not carry). See docs/fork-pull-requests.md.
name: okproof gate
on:
  workflow_run:
    workflows: ["${SPLIT_TESTS_NAME}"]
    types: [completed]

permissions:
  contents: read

jobs:
  prove:
    # Only pull request runs that were not cancelled; a push or a cancelled run has nothing to judge.
    if: ${DOLLAR}{{ github.event.workflow_run.event == 'pull_request' && (github.event.workflow_run.conclusion == 'success' || github.event.workflow_run.conclusion == 'failure') }}
    runs-on: ubuntu-latest
    permissions:
      contents: read
      pull-requests: read # check the artifact's claims against the pull request record
      checks: write # publish the okproof check run on the pull request head commit
      actions: read # download the artifact of the triggering run
    steps:
      - uses: ${DOWNLOAD_ARTIFACT}
        with:
          name: okproof-results
          path: ${DOLLAR}{{ runner.temp }}/okproof-incoming
          run-id: ${DOLLAR}{{ github.event.workflow_run.id }}
          github-token: ${DOLLAR}{{ github.token }}
      - name: Validate the pull request identity
        id: pr
        env:
          INCOMING: ${DOLLAR}{{ runner.temp }}/okproof-incoming
          TRUSTED_HEAD_SHA: ${DOLLAR}{{ github.event.workflow_run.head_sha }}
        run: |
          node --input-type=module - <<'OKPROOF_VALIDATE'
          import { appendFileSync, readFileSync } from 'node:fs';
          import { randomUUID } from 'node:crypto';
          import { join } from 'node:path';
          const fail = (m) => { console.error('okproof: ' + m); process.exit(1); };
          const isHex40 = (v) => typeof v === 'string' && v.length === 40 && [...v].every((c) => '0123456789abcdef'.includes(c));
          const okBranch = (v) => {
            if (typeof v !== 'string' || v.length < 1 || v.length > 200) return false;
            if (v.startsWith('-') || v.startsWith('/') || v.startsWith('.') || v.endsWith('/') || v.endsWith('.') || v.endsWith('.lock')) return false;
            if (v.includes('..') || v.includes('//')) return false;
            return [...v].every((c) => /[A-Za-z0-9._\\/-]/.test(c));
          };
          let data;
          try { data = JSON.parse(readFileSync(join(process.env.INCOMING, 'okproof-pr.json'), 'utf8')); } catch { fail('okproof-pr.json is missing or not JSON.'); }
          if (data === null || typeof data !== 'object' || Array.isArray(data)) fail('okproof-pr.json must be an object.');
          if (!Number.isSafeInteger(data.pr) || data.pr < 1) fail('okproof-pr.json: pr must be a positive integer.');
          if (!isHex40(data.head_sha)) fail('okproof-pr.json: head_sha must be 40 lowercase hex characters.');
          if (!isHex40(data.merge_sha)) fail('okproof-pr.json: merge_sha must be 40 lowercase hex characters.');
          if (!okBranch(data.base_ref)) fail('okproof-pr.json: base_ref is not a plain branch name.');
          if (data.head_sha !== process.env.TRUSTED_HEAD_SHA) fail('okproof-pr.json names a different commit than the run that produced it.');
          const out = { pr: String(data.pr), head_sha: data.head_sha, merge_sha: data.merge_sha, base_ref: data.base_ref };
          const text = Object.entries(out).map(([k, v]) => { const d = 'OKPROOF_' + randomUUID(); return k + '<<' + d + '\\n' + v + '\\n' + d + '\\n'; }).join('');
          appendFileSync(process.env.GITHUB_OUTPUT, text);
          OKPROOF_VALIDATE
      - name: Check the claim against GitHub's record of the pull request
        env:
          GH_TOKEN: ${DOLLAR}{{ github.token }}
          REPO: ${DOLLAR}{{ github.repository }}
          PR: ${DOLLAR}{{ steps.pr.outputs.pr }}
          HEAD_SHA: ${DOLLAR}{{ steps.pr.outputs.head_sha }}
          BASE_REF: ${DOLLAR}{{ steps.pr.outputs.base_ref }}
        run: |
          actual="$(gh api "repos/$REPO/pulls/$PR" --jq '.head.sha + " " + .base.ref')"
          if [ "$actual" != "$HEAD_SHA $BASE_REF" ]; then
            echo "::error::okproof: pull request #$PR does not have that head commit and base branch; refusing to judge the artifact."
            exit 1
          fi
      # The pull request's files are DATA here: nothing from this checkout is installed, built or run.
      - uses: ${CHECKOUT}
        with:
          ref: ${DOLLAR}{{ steps.pr.outputs.head_sha }}
          persist-credentials: false
${ref.comments.map((c) => `      ${c}\n`).join('')}      - id: okproof
        uses: ${ref.uses}
        env:
          # The tests ran in the other workflow, so GITHUB_SHA here (the default branch, on workflow_run) says nothing about them.
          # This is the pull request head the gate already checked against GitHub's record of the run that produced the results.
          OKPROOF_RECORDED_COMMIT: ${DOLLAR}{{ steps.pr.outputs.head_sha }}
        with:
          results: ${DOLLAR}{{ runner.temp }}/okproof-incoming/${results}
          runtime: published
          base-ref: ${DOLLAR}{{ steps.pr.outputs.base_ref }}
          expect-commit: ${DOLLAR}{{ steps.pr.outputs.head_sha }},${DOLLAR}{{ steps.pr.outputs.merge_sha }}
          comment: 'false'
          checks: 'false'
      - name: Publish the okproof check run on the pull request
        if: ${DOLLAR}{{ !cancelled() }}
        env:
          GH_TOKEN: ${DOLLAR}{{ github.token }}
          REPO: ${DOLLAR}{{ github.repository }}
          HEAD_SHA: ${DOLLAR}{{ github.event.workflow_run.head_sha }}
          OUTCOME: ${DOLLAR}{{ steps.okproof.outcome }}
          RUN_URL: ${DOLLAR}{{ github.server_url }}/${DOLLAR}{{ github.repository }}/actions/runs/${DOLLAR}{{ github.run_id }}
        run: |
          if [ "$OUTCOME" = "success" ]; then conclusion=success; title="Every criterion is proven"; else conclusion=failure; title="Not proven: the gate failed or did not run"; fi
          gh api "repos/$REPO/check-runs" -f name=okproof -f head_sha="$HEAD_SHA" -f status=completed -f conclusion="$conclusion" -f details_url="$RUN_URL" -f "output[title]=$title" -f "output[summary]=The ledger is in the job summary of $RUN_URL"
`;
  return { tests, gate };
}

async function appendSection(t: Tracker, cwd: string, rel: string): Promise<void> {
  const abs = join(cwd, rel);
  await assertNoSymlinkDirs(cwd, abs);
  await assertWritableLeaf(abs);
  if (!(await exists(abs))) {
    await safeWriteFile(abs, AGENT_SNIPPET, { root: cwd });
    t.created.push(rel);
    return;
  }
  const current = await readFile(abs, 'utf8');
  if (current.includes(AGENT_MARKER)) {
    t.skipped.push(`${rel} (okproof section already present)`);
    return;
  }
  const sep = current.length === 0 || current.endsWith('\n\n') ? '' : current.endsWith('\n') ? '\n' : '\n\n';
  await safeWriteFile(abs, current + sep + AGENT_SNIPPET, { root: cwd });
  t.updated.push(`${rel} (okproof section appended)`);
}

async function mergeMcp(t: Tracker, cwd: string): Promise<void> {
  const rel = '.mcp.json';
  const abs = join(cwd, rel);
  // An exact version: the agent starts this server on every session, so it must not float.
  const server = { command: 'npx', args: ['-y', `okproof@${packageVersion()}`, 'mcp'] };
  await assertNoSymlinkDirs(cwd, abs);
  await assertWritableLeaf(abs);
  if (!(await exists(abs))) {
    await safeWriteFile(abs, JSON.stringify({ mcpServers: { okproof: server } }, null, 2) + '\n', { root: cwd });
    t.created.push(rel);
    return;
  }
  let json: Record<string, unknown>;
  try {
    const parsed: unknown = JSON.parse(await readFile(abs, 'utf8'));
    if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('not an object');
    json = parsed as Record<string, unknown>;
  } catch {
    t.skipped.push(`${rel} (not valid JSON; left untouched, add the okproof server by hand)`);
    return;
  }
  const servers = json.mcpServers;
  if (servers !== undefined && (servers === null || typeof servers !== 'object' || Array.isArray(servers))) {
    t.skipped.push(`${rel} (mcpServers is not an object; left untouched)`);
    return;
  }
  const map = (servers ?? {}) as Record<string, unknown>;
  if ('okproof' in map) {
    t.skipped.push(`${rel} (okproof server already configured)`);
    return;
  }
  json.mcpServers = { ...map, okproof: server };
  await safeWriteFile(abs, JSON.stringify(json, null, 2) + '\n', { root: cwd });
  t.updated.push(`${rel} (okproof server added)`);
}


type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => v !== null && typeof v === 'object' && !Array.isArray(v);

interface HookPlan {
  settingsExists: boolean;
  json: Obj;
  /** One line per entry that will be added. Empty: the settings already hold both hooks. */
  additions: string[];
  /** Hook scripts that already exist with content other than okproof's. Kept as they are, and no settings entry is added for them. */
  foreign: string[];
}

/** The text of a bundled hook script, with the release version filled in. */
async function bundledHook(name: string): Promise<string> {
  const text = await readFile(fileURLToPath(new URL(`../../skills/okproof/hooks/${name}`, import.meta.url)), 'utf8');
  return text.replace('__OKPROOF_VERSION__', packageVersion());
}

/** Drops the pinned okproof version (`const PACKAGE = 'okproof@x.y.z'`) so a script from an older okproof release still counts as okproof's own. */
function withoutVersionPin(text: string): string {
  const marker = "const PACKAGE = 'okproof@";
  const at = text.indexOf(marker);
  if (at === -1) return text;
  const from = at + marker.length;
  const to = text.indexOf("'", from);
  return to === -1 ? text : text.slice(0, from) + text.slice(to);
}

/** True when a hook script exists, is a regular file, and is not okproof's (this or an older release). */
async function isForeignHook(cwd: string, script: string, bundled: string): Promise<boolean> {
  const abs = join(cwd, script);
  try {
    const read = await readRegularFileCapped(abs, 1024 * 1024);
    if ('skipped' in read) return false; // a link, folder or oversize file: the write step reports it
    const norm = (text: string): string => withoutVersionPin(text.replaceAll(String.fromCharCode(13), ''));
    return norm(read.text) !== norm(bundled);
  } catch {
    return false;
  }
}

/** The tools the protect hook blocks; it must name every tool the script checks. */
const PROTECT_MATCHER = 'Edit|Write|MultiEdit|NotebookEdit';
/** The matcher earlier versions wrote. A group of ours that still has it is widened on the next run. */
const OLD_PROTECT_MATCHERS = new Set(['Edit|Write|MultiEdit']);

/** The settings entries okproof adds. The command names the script; $CLAUDE_PROJECT_DIR is set by Claude Code. */
function hookEntries(): { event: 'Stop' | 'PreToolUse'; script: string; group: Obj }[] {
  const cmd = (script: string): string => `node "$CLAUDE_PROJECT_DIR/${script}"`;
  return [
    { event: 'Stop', script: HOOK_STOP_SCRIPT, group: { hooks: [{ type: 'command', command: cmd(HOOK_STOP_SCRIPT), timeout: 120 }] } },
    { event: 'PreToolUse', script: HOOK_PROTECT_SCRIPT, group: { matcher: PROTECT_MATCHER, hooks: [{ type: 'command', command: cmd(HOOK_PROTECT_SCRIPT) }] } },
  ];
}

/** True when a hook group already runs this exact command. Matching the exact command keeps a second run a no-op, and a different command that merely mentions the script path is not mistaken for ours. */
function runsCommand(groups: unknown[], command: string): boolean {
  return groups.some((g) => isObj(g) && Array.isArray(g.hooks) && g.hooks.some((h) => isObj(h) && typeof h.command === 'string' && h.command === command));
}

/** Reads the settings and works out what to add, without writing. Throws (changing nothing) when the file cannot be merged safely. */
async function planHooks(cwd: string): Promise<HookPlan> {
  const abs = join(cwd, HOOK_SETTINGS);
  const settingsExists = await exists(abs);
  let json: Obj = {};
  if (settingsExists) {
    let parsed: unknown;
    try {
      parsed = JSON.parse((await readFile(abs, 'utf8')).replace(/^\uFEFF/, ''));
    } catch {
      throw new Error(`${HOOK_SETTINGS} is not valid JSON (comments and trailing commas are not allowed there either), so okproof left it and wrote nothing. Fix the file, or add the hooks by hand: see https://github.com/okproof/okproof/blob/main/docs/agent-hooks.md.`);
    }
    if (!isObj(parsed)) throw new Error(`${HOOK_SETTINGS} is not a JSON object, so okproof left it and wrote nothing.`);
    json = parsed;
  }
  if (json.hooks !== undefined && !isObj(json.hooks)) throw new Error(`"hooks" in ${HOOK_SETTINGS} is not an object, so okproof left the file alone and wrote nothing. Add the hooks by hand: see https://github.com/okproof/okproof/blob/main/docs/agent-hooks.md.`);
  const hooks = (json.hooks ?? {}) as Obj;
  const additions: string[] = [];
  const foreign: string[] = [];
  const next: Obj = { ...hooks };
  for (const { event, script, group } of hookEntries()) {
    const current = hooks[event];
    if (current !== undefined && !Array.isArray(current)) throw new Error(`"hooks.${event}" in ${HOOK_SETTINGS} is not a list, so okproof left the file alone and wrote nothing. Add the hooks by hand: see https://github.com/okproof/okproof/blob/main/docs/agent-hooks.md.`);
    if (await isForeignHook(cwd, script, await bundledHook(script.slice(script.lastIndexOf('/') + 1)))) {
      foreign.push(script);
      continue;
    }
    const command = (group.hooks as Obj[])[0]!.command as string;
    if (current !== undefined && runsCommand(current, command)) {
      if (typeof group.matcher !== 'string') continue;
      const stale = current.findIndex((g) => isObj(g) && typeof g.matcher === 'string' && OLD_PROTECT_MATCHERS.has(g.matcher) && runsCommand([g], command));
      if (stale < 0) continue;
      next[event] = current.map((g, i) => (i === stale ? { ...(g as Obj), matcher: group.matcher } : g));
      additions.push(`hooks.${event}: matcher ${String((current[stale] as Obj).matcher)} -> ${group.matcher} for ${command}`);
      continue;
    }
    next[event] = [...(current ?? []), group];
    const matcher = typeof group.matcher === 'string' ? ` (matcher ${group.matcher})` : '';
    additions.push(`hooks.${event}${matcher}: ${(group.hooks as Obj[])[0]!.command as string}`);
  }
  return { settingsExists, json: additions.length > 0 ? { ...json, hooks: next } : json, additions, foreign };
}

async function applyHooks(t: Tracker, cwd: string, plan: HookPlan, yes: boolean): Promise<void> {
  for (const script of plan.foreign) {
    t.skipped.push(`${script} (exists with different content than okproof's script; kept as it is and no settings entry was added for it. Review and preserve your script before resolving the conflict and re-running)`);
  }
  if (plan.additions.length === 0) {
    if (plan.foreign.length === 0) t.skipped.push(`${HOOK_SETTINGS} (okproof hooks already present)`);
  } else if (plan.settingsExists && !yes) {
    // Never change a settings file the user already has without being asked.
    t.skipped.push(`${HOOK_SETTINGS} (exists; not changed. Would add: ${plan.additions.join(' | ')}. Re-run with --yes to apply)`);
    return;
  } else {
    const abs = join(cwd, HOOK_SETTINGS);
    await assertNoSymlinkDirs(cwd, abs);
    await mkdir(dirname(abs), { recursive: true });
    await safeWriteFile(abs, JSON.stringify(plan.json, null, 2) + '\n', { root: cwd });
    if (plan.settingsExists) t.updated.push(`${HOOK_SETTINGS} (added ${plan.additions.join(' | ')})`);
    else t.created.push(`${HOOK_SETTINGS} (${plan.additions.join(' | ')})`);
  }
  if (!plan.foreign.includes(HOOK_STOP_SCRIPT)) await t.create(HOOK_STOP_SCRIPT, await bundledHook('okproof-stop.mjs'));
  if (!plan.foreign.includes(HOOK_PROTECT_SCRIPT)) await t.create(HOOK_PROTECT_SCRIPT, await bundledHook('okproof-protect.mjs'));
}

export async function runInit(opts: InitOptions): Promise<InitResult> {
  const { cwd } = opts;
  const detection = opts.runner === undefined ? await detectRunner(cwd) : undefined;
  const summary = detection ? runnerSummary(detection) : undefined;
  const override = `Use --runner to choose explicitly: ${RUNNERS.join(', ')}.`;
  if (detection?.status === 'ambiguous') throw new Error(`${summary} ${override}`);
  if (detection?.status === 'unknown' && opts.workflow && await hasProjectManifest(cwd)) {
    throw new Error(`${summary} ${override} No workflow was generated.`);
  }
  const runner = opts.runner ?? detection?.candidates[0]?.runner ?? 'playwright';
  if (!RUNNERS.includes(runner)) throw new Error(`Unknown --runner "${runner}". Use one of: ${RUNNERS.join(', ')}.`);
  if (opts.issue !== undefined && !/^[\w-]+$/.test(opts.issue)) throw new Error('--issue must be an issue number (letters, digits, - and _ only).');
  const t = new Tracker(cwd);
  // Read the hook settings first: an unusable file must stop init before anything is written.
  const hookPlan = opts.hooks ? await planHooks(cwd) : undefined;

  const proof = exampleProof(opts.issue, opts.title);
  await t.create(`.okproof/${proof.name}`, proof.content);

  if (opts.split && !opts.workflow) throw new Error('--split needs --workflow.');
  if (opts.workflow && opts.split) {
    const pair = workflowsFor({ runner });
    await t.create(SPLIT_TESTS_FILE, pair.tests);
    await t.create(SPLIT_GATE_FILE, pair.gate);
  } else if (opts.workflow) await t.create('.github/workflows/okproof.yml', workflowFor(runner));

  if (opts.agents) {
    await appendSection(t, cwd, 'AGENTS.md');
    await appendSection(t, cwd, 'CLAUDE.md');
    const skill = await readFile(fileURLToPath(new URL('../../skills/okproof/SKILL.md', import.meta.url)), 'utf8');
    await t.create('.claude/skills/okproof/SKILL.md', skill);
    await mergeMcp(t, cwd);
  }

  if (hookPlan) await applyHooks(t, cwd, hookPlan, opts.yes === true);

  const lines: string[] = [];
  if (summary !== undefined) {
    const fallback = detection?.status === 'unknown' ? ' Using the default Playwright template.' : '';
    lines.push(`${summary}${fallback} ${override}`);
  }
  for (const f of t.created) lines.push(`created  ${f}`);
  for (const f of t.updated) lines.push(`updated  ${f}`);
  for (const f of t.skipped) lines.push(`skipped  ${f}`);
  const id = proof.name.replace(/\.md$/, '');
  lines.push('', 'Next steps:');
  lines.push(`  1. Edit .okproof/${proof.name}: one "- [ ]" line per acceptance criterion (or: npx okproof sync --issue <n>).`);
  lines.push('  2. npx okproof check   # prints the [okproof:<id>] tag for each criterion');
  lines.push(`  3. Tag every test that covers a criterion with [okproof:<id>] in its title (${runner}); copy this:`);
  for (const l of tagExample(runner, `${id}.1`).snippet.split('\n')) lines.push(`       ${l}`);
  if (runner === 'playwright' && opts.workflow) {
    lines.push('  4. Install okproof as a dev dependency, then append this entry to your existing Playwright reporters:');
    lines.push("       ['okproof/playwright', { github: false, resultsFile: process.env.OKPROOF_PLAYWRIGHT_RESULTS_FILE }]");
    lines.push(`     Run locally (POSIX): OKPROOF_PLAYWRIGHT_RESULTS_FILE=${PLAYWRIGHT_RESULTS} npx playwright test`);
    lines.push(`     Gate those results: npx okproof gate --results ${PLAYWRIGHT_RESULTS} --strict-assertions`);
  } else if (runner === 'ctrf') {
    lines.push('  4. Run your tests with a CTRF reporter that writes ctrf-report.json.');
    lines.push('     Gate those fresh results: npx okproof gate --results ctrf-report.json --strict-assertions');
    lines.push('     If the reporter omits assertion counts, use an assertion-aware reporter or add --lint for supported test source; a recorded zero cannot be upgraded.');
    lines.push('     To persist a local ledger for a report or Stop hook: npx okproof ingest ctrf-report.json --strict-assertions (add --lint when needed as above).');
  } else {
    lines.push('  4. Run your tests with a JUnit reporter, then: npx okproof gate --results junit.xml --strict-assertions --strict-relevance --lint');
    lines.push("     These flags match the Action's default assertion and relevance settings (with source lint); an unknown count needs qualifying source-lint evidence. Local status is not CI approval.");
    lines.push('     Use npx okproof ingest junit.xml --strict-assertions --strict-relevance --lint only when a local ledger is needed (e.g. a report or the Stop hook).');
  }
  if (!opts.workflow) lines.push(`  5. Add CI with: npx okproof init --issue=${id} --workflow --runner=${runner}`);
  else if (opts.split) lines.push('  5. Commit the two files in .github/workflows/ (okproof-tests.yml, okproof-gate.yml) to the default branch and make the "okproof" check required. See docs/fork-pull-requests.md.');
  else lines.push('  5. Commit .github/workflows/okproof.yml and make the "prove" job a required check.');
  if (opts.hooks && hookPlan) {
    const installed = hookPlan.additions.length === 0 || !hookPlan.settingsExists || opts.yes === true;
    if (hookPlan.foreign.length > 0) {
      lines.push(`  Hooks: WARNING ${hookPlan.foreign.join(' and ')} already exist with other content than okproof's, so okproof kept them and did not add a settings entry for them. Review and preserve your scripts before resolving the conflicts and re-running init --hooks.`);
    }
    if (!installed) {
      lines.push(`  Hooks: not installed yet. Re-run with --yes to apply the proposed settings changes to the existing ${HOOK_SETTINGS}.`);
    } else if (hookPlan.foreign.length === 2) {
      lines.push(`  Hooks: setup blocked by script conflicts. Neither script was installed by okproof; --yes does not resolve these conflicts. See ${HOOKS_DOC}`);
    } else if (hookPlan.foreign.length === 1) {
      const managed = hookPlan.foreign.includes(HOOK_STOP_SCRIPT) ? 'PreToolUse' : 'Stop';
      lines.push(`  Hooks: partial setup. Managed hook: ${managed}. Leave user-owned scripts and settings intact. See ${HOOKS_DOC} for limits and removal guidance.`);
    } else {
      lines.push('  Hooks: the Stop hook can block the agent from finishing while okproof gate fails; the PreToolUse hook can block edits under .okproof/.');
      lines.push(`  To remove them: delete ${HOOK_STOP_SCRIPT} and ${HOOK_PROTECT_SCRIPT} if they are still okproof-owned, then remove only their okproof settings entries in ${HOOK_SETTINGS} (hooks.Stop and hooks.PreToolUse). Limits: ${HOOKS_DOC}`);
    }
  }
  lines.push('  Tip: protect .okproof/ (the proof files and quarantine.json) with CODEOWNERS (for example "/.okproof/ @your-team") so criteria cannot change without review.');
  return { created: t.created, updated: t.updated, skipped: t.skipped, lines };
}
