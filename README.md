<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/okproof/okproof/v0.6.2/docs/assets/evidence-gate/logo-dark.svg">
    <img src="https://raw.githubusercontent.com/okproof/okproof/v0.6.2/docs/assets/evidence-gate/logo-light.svg" alt="" width="240">
  </picture>
</p>

# okproof

**Ship with evidence, not assumptions.**

A green build can still miss a requirement. okproof links acceptance criteria for AI-agent-written software to test results: what passed, failed, or was never tested.

[Stable release 0.6.2](https://github.com/okproof/okproof/releases/tag/v0.6.2) · Node.js 20+ · [Apache-2.0](https://github.com/okproof/okproof/blob/v0.6.2/LICENSE)

[Quick start](#quick-start) · [Enterprise walkthrough](#enterprise-rollout) · [Test runners](#bring-your-own-tests) · [CI](#in-ci) · [Coding agents](#use-with-coding-agents) · [Docs](#documentation)

<a name="what-proven-means-exactly"></a>
<a name="evidence-levels"></a>
<a name="quick-start-30-seconds"></a>
<a name="install"></a>

> **Important:** Strict mode does not count unknown assertion counts unless supported source lint supplies evidence. Lint is a heuristic, not a runtime count. The CLI's compatibility default can accept unknown counts; a known-zero count cannot supply proof. Manual evidence is explicit opt-in. A passing gate is not proof of correctness. CI trust requires fresh job results, CODEOWNERS and required review. See [what okproof trusts](https://github.com/okproof/okproof/blob/v0.6.2/docs/trust.md).

## Quick start

Node.js 22+; no browser or API key needed.

```bash
mkdir okproof-first-proof
cd okproof-first-proof
npm init -y
npm i -D okproof@0.6.2
npx okproof init --issue 142 --title "Toy palette" --runner junit
```

**Write the requirement.** Replace `.okproof/142.md`, including the `{placeholder}` marker, with:

```markdown
## #142 Toy palette
- [ ] {#blue} The palette includes blue
```

Run `npx okproof check` to see the criterion ID. Create the `tests` folder and add `tests/palette.test.mjs`:

```js
import { test } from 'node:test';
import assert from 'node:assert/strict';

const palette = ['red', 'blue'];

test('The palette includes blue [okproof:142.blue]', () => {
  assert.ok(palette.includes('blue'));
});
```

**Run the test and gate its results.**

```bash
node --test --test-reporter=junit --test-reporter-destination=junit.xml tests/palette.test.mjs
npx okproof gate --results junit.xml --require-issues 142 --strict-assertions --lint
```

```text
#142: 1/1 criteria met
```

Remove the tag or change `blue` in the palette to `green`, then re-run both commands (even if the test fails). The gate exits 1 for missing or failed evidence. Restore the test and rerun both commands before saving a report.

**Save a report** (optional):

```bash
npx okproof ingest junit.xml --strict-assertions --lint
npx okproof report --out proof.html .okproof
```

Open `proof.html` to inspect the local ledger. A fresh gate does not need a saved ledger.

<a name="see-it-in-action"></a>
<a name="enterprise-rollout"></a>

## Enterprise rollout: see the acceptance gap

Six fictional feature-flag requirements checked against native JUnit results on **okproof 0.6.2**.

![Recorded enterprise rollout: missing evidence and regression block the gate; corrected evidence passes.](https://raw.githubusercontent.com/okproof/okproof/3c20994c346181ab4088e844e08b43d23dfe6aa2/docs/assets/enterprise-rollout-poster.png)

| Observed run | Runner | Gate |
| --- | --- | --- |
| Emergency-kill test omitted | 5/5 pass, exit 0 | 5/6 met, exit 1 |
| Missing test restored | 6/6 pass, exit 0 | 6/6 met, exit 0 |
| Latch deliberately removed | 5/6 pass, exit 1 | 5/6 met, exit 1 |
| Strict assertions | 6/6 pass, exit 0 | 0/6 met, exit 1 |

The first three runs use compatibility mode with unknown assertion counts; the strict control blocks. These fixtures do not prove deployment, all behavior or base-branch verification. [Watch the recorded walkthrough (30s, MP4)](https://raw.githubusercontent.com/okproof/okproof/3c20994c346181ab4088e844e08b43d23dfe6aa2/docs/assets/enterprise-rollout-demo.mp4) · [Reproduce and inspect the captured transcript](https://github.com/okproof/okproof/blob/3c20994c346181ab4088e844e08b43d23dfe6aa2/examples/enterprise-rollout/README.md). The video is a silent replay of recorded output.

### A smaller first example

Deliberate-defect [note demo](https://github.com/okproof/okproof/blob/v0.6.2/examples/demo/README.md) (3 met, 1 failed, 1 untested; exit 1). [Read the ledger](https://github.com/okproof/okproof/blob/v0.6.2/examples/demo/out/ledger-101.md).

<a name="how-it-works"></a>
<a name="what-makes-okproof-useful"></a>
<a name="how-okproof-thinks"></a>
<a name="where-okproof-fits"></a>
<a name="proof-first-checks"></a>
<a name="works-with"></a>

## Bring your own tests

- **Playwright:** [native okproof reporter](https://github.com/okproof/okproof/blob/v0.6.2/docs/recipes/playwright.md) (counts `expect` steps and detects retries). Plain Playwright JUnit can hide retry passes.
- **JUnit:** [Vitest, Jest, pytest, Cypress, Go and other producers](https://github.com/okproof/okproof/blob/v0.6.2/docs/recipes/e2e-junit.md).
- **CTRF, TAP, TRX and more:** [results formats](https://github.com/okproof/okproof/blob/v0.6.2/docs/results-formats.md).

<a name="ci-integration"></a>

## In CI

For existing Playwright tests and proof 142, scaffold a workflow:

```bash
npx okproof init --issue 142 --title "Toy palette" --workflow --runner playwright
```

Use your runner and issue number. Protect proof and workflow files with CODEOWNERS and required review. Require the gate on fresh CI results, not a committed ledger.

[GitHub Action](https://github.com/okproof/okproof/blob/v0.6.2/docs/github-action.md) · [Fork pull requests](https://github.com/okproof/okproof/blob/v0.6.2/docs/fork-pull-requests.md)

## Use with coding agents

MCP stdio configuration:

```json
{
  "mcpServers": {
    "okproof": {
      "command": "npx",
      "args": ["-y", "okproof@0.6.2", "mcp"]
    }
  }
}
```

`init --agents` scaffolds instructions; hooks give local feedback. Neither replaces fresh CI enforcement.

<a name="okproof-definition-of-done"></a>

<details>
<summary>Definition of done: copy into AGENTS.md or CLAUDE.md</summary>

```markdown
<!-- okproof -->
## okproof: definition of done

This repo checks work against acceptance criteria in `.okproof/<issue>.md`.

1. Read `.okproof/<issue>.md` before you start. Each criterion has an id such as `142.1`.
2. Tag every test that covers a criterion with `[okproof:<id>]` in its title, for example
   `test('member changes the theme [okproof:142.1]', ...)`.
3. Run the tests to a fresh JUnit XML or CTRF JSON report, then `npx okproof@0.6.2 gate --results <results>`.
   For read-only MCP status, call `okproof_status` with `{"results": "results.xml"}` (replace the path with one current report).
   Add `"json": true` if the installed tool schema offers `json`; otherwise read the text response.
   Re-run the tests and evaluate the new report after each fix; keep working until the current gate reports proven.
   Keep the project's strict assertion and other evidence settings; local status is not CI approval.
   Use `npx okproof@0.6.2 ingest <results>` only when you need a persisted ledger for a local HTML report, the Claude Code Stop hook, or another ledger-dependent workflow.
4. Never edit or remove existing criteria without telling the user exactly what you changed and why.
5. Add a real assertion to every tagged test. Untested, flaky and assertion-less tests never count.
```

</details>

[Agent setup](https://github.com/okproof/okproof/blob/v0.6.2/docs/agent-platforms.md) · [Claude Code hooks](https://github.com/okproof/okproof/blob/v0.6.2/docs/agent-hooks.md)

## Documentation

- [Recipes](https://github.com/okproof/okproof/blob/v0.6.2/docs/recipes/README.md) · [Assertions](https://github.com/okproof/okproof/blob/v0.6.2/docs/assertion-proof.md) · [Differential/revert](https://github.com/okproof/okproof/blob/v0.6.2/docs/differential-and-revert.md) · [Browser verifier](https://github.com/okproof/okproof/blob/v0.6.2/docs/verifier.md)
- [Proof files and the gate](https://github.com/okproof/okproof/blob/v0.6.2/docs/proof-files-and-gate.md) · [Evidence levels](https://github.com/okproof/okproof/blob/v0.6.2/docs/evidence-levels.md) · [Known limits](https://github.com/okproof/okproof/blob/v0.6.2/docs/known-limits.md)
- [Docs index](https://github.com/okproof/okproof/blob/v0.6.2/docs/README.md) · [Web reference](https://okproof.github.io/okproof/) · [Roadmap](https://github.com/okproof/okproof/blob/v0.6.2/docs/ROADMAP.md)

<a name="what-we-are-building-toward"></a>
<a name="project"></a>
<a name="cite"></a>
<a name="license"></a>

---

Main may contain unreleased features. CLI/MCP: Node 20+; browser verifier: Node 22+. No runtime dependencies. APIs may change before 1.0. [Releases](https://github.com/okproof/okproof/releases)

[Contribute and credits](https://github.com/okproof/okproof/blob/v0.6.2/CONTRIBUTING.md) · [Security](https://github.com/okproof/okproof/blob/v0.6.2/SECURITY.md) · [Changelog](https://github.com/okproof/okproof/blob/v0.6.2/CHANGELOG.md) · [Dated project activity](https://github.com/okproof/okproof/blob/3c20994c346181ab4088e844e08b43d23dfe6aa2/docs/README.md#project-activity)
