<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/assets/evidence-gate/logo-dark.svg">
    <img src="docs/assets/evidence-gate/logo-light.svg" alt="okproof" width="320">
  </picture>
</p>

# okproof

**Ship with evidence, not assumptions.**

A green build can still miss a requirement.

okproof is an open-source acceptance-evidence layer for AI-agent-generated software. It links acceptance criteria to recorded test results, showing what passed, what failed, and what was never tested.

[![npm](https://img.shields.io/npm/v/okproof.svg)](https://www.npmjs.com/package/okproof)
[![CI](https://github.com/okproof/okproof/actions/workflows/ci.yml/badge.svg)](https://github.com/okproof/okproof/actions/workflows/ci.yml)
[![License](https://img.shields.io/github/license/okproof/okproof.svg)](LICENSE)

[Enterprise demo](#enterprise-rollout) · [Quick start](#quick-start) · [Test runners](#bring-your-own-tests) · [CI](#in-ci) · [Agents](#use-with-coding-agents) · [Docs](#documentation)

<a name="see-it-in-action"></a>
<a name="enterprise-rollout"></a>

## Enterprise rollout: see the acceptance gap

A fictional multi-tenant feature-flag service exercises tenant authorization, deterministic allocation, idempotency, competing revisions, emergency kill and ordered audit history. The same six acceptance criteria are checked against real native JUnit results on the published **okproof 0.6.2**.

[![Enterprise rollout recorded results: omitted check, runner exit 0 and gate exit 1; corrected checks, both exit 0; regression, both exit 1. A separate strict assertions control blocks with gate exit 1.](docs/assets/enterprise-rollout-poster.png)](docs/assets/enterprise-rollout-demo.mp4)

**[Watch the 30-second recorded walkthrough (1080p MP4)](docs/assets/enterprise-rollout-demo.mp4)** · [Run the enterprise example and read the transcript](examples/enterprise-rollout/README.md)

| Observed run | Native runner | Acceptance gate |
| --- | --- | --- |
| Emergency-kill check omitted | 5/5 passed, exit 0 | 5/6 met, exit 1 |
| Missing check restored | 6/6 passed, exit 0 | 6/6 met, exit 0 |
| Emergency-kill latch deliberately removed | 5/6 passed, exit 1 | 5/6 met, exit 1 |
| Strict assertions control | 6/6 passed, exit 0 | 0/6 met, exit 1 |

The first three runs use compatibility mode; the native JUnit reporter does not provide assertion counts. The separate strict run therefore blocks, rather than pretending the counts are known. These local runs do not compare criteria against a base branch and do not prove deployment or all possible behaviors. The video is a silent editorial replay of captured commands and output excerpts; the linked example includes the full record and reproduction steps.

### A smaller first example

![Five requirements checked by okproof: three met, one failed and one untested](docs/assets/demo.svg)

**NOT DONE · 3 met · 1 failed · 1 untested**

A note disappears after reload. Export has no test. The gate exits 1, even though the agent claimed all five requirements were done. [Run the demo](examples/demo/README.md) or [read the ledger](examples/demo/out/ledger-101.md). The demo uses deliberate defects and a scripted verifier.

<a name="what-proven-means-exactly"></a>
<a name="evidence-levels"></a>

> [!IMPORTANT]
> Strict mode does not count unknown assertion counts unless supported source lint supplies evidence. Lint is a heuristic, not a runtime count. The CLI's compatibility default can accept unknown counts; a known-zero count cannot supply proof. Manual evidence is explicit opt-in. A passing gate is not proof of correctness. CI trust requires fresh job results, CODEOWNERS and required review. See [what okproof trusts](docs/trust.md).

<a name="quick-start-30-seconds"></a>
<a name="install"></a>

## Quick start

Use Node.js 22+ for this example. No browser or API key needed.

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

<a name="how-it-works"></a>
<a name="what-makes-okproof-useful"></a>
<a name="how-okproof-thinks"></a>
<a name="where-okproof-fits"></a>
<a name="proof-first-checks"></a>
<a name="works-with"></a>

## Bring your own tests

Keep your existing runner. Give okproof the results and a criterion tag.

- **Playwright:** [native okproof reporter](docs/recipes/playwright.md) (counts `expect` steps and detects retries). Plain Playwright JUnit can hide retry passes.
- **JUnit:** [Vitest, Jest, pytest, Cypress, Go and other producers](docs/recipes/e2e-junit.md).
- **CTRF, TAP, TRX and more:** [results formats](docs/results-formats.md) · [all recipes](docs/recipes/README.md).

<a name="ci-integration"></a>

## Inspect an existing project

Run `npx okproof audit` from the project root before adoption. Add `--json` for
machine-readable output. The audit reads local files without running scripts,
accessing the network, or writing files. It reports likely runners, report
candidates, and a next step. Report freshness, completeness, and proof remain
unknown. `doctor` checks repository trust setup and CI configuration.

Runner detection looks for root Playwright, Vitest and Jest configs and direct
dependencies in `package.json`, inline Jest config, and pytest configuration
in `pytest.ini`, `pytest.toml`, `pyproject.toml`, `setup.cfg` or `tox.ini`.
`init` uses a single detected runner and requires an explicit `--runner` when
several match. If none match, `init --workflow` requires `--runner` when it finds
a project manifest. In a new repository it keeps the Playwright default.
An explicit `--runner` always takes precedence.

Report discovery samples JUnit, CTRF, Jest and Playwright JSON and other common
report shapes in the project root and up to two levels under common report
directories such as `test-results` and `reports`. It skips symlinks and checks
up to 32 candidate files of at most 1 MiB each. Review any candidate and
regenerate it before using it with `okproof gate --results`.

## In CI

For an existing Playwright project with proof 142, scaffold a starter workflow:

```bash
npx okproof init --issue 142 --title "Toy palette" --workflow --runner playwright
```

Pick your runner and reuse your proof's issue number. Review the workflow, protect the proof files and workflow with CODEOWNERS and required reviews, and make the gate a required check. CI must evaluate fresh results from its own test run, not a committed ledger.

[GitHub Action](docs/github-action.md) · [Fork pull requests](docs/fork-pull-requests.md)

## Use with coding agents

Run `okproof mcp` through a compatible client's stdio configuration:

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

Use fresh results in the gate. `init --agents` scaffolds instructions; Claude Code hooks provide local feedback. Neither replaces CI enforcement.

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

[Agent setup](docs/agent-platforms.md) · [Claude Code hooks](docs/agent-hooks.md)

## Documentation

- [Proof files and the gate](docs/proof-files-and-gate.md) · [Evidence levels](docs/evidence-levels.md) · [Assertions](docs/assertion-proof.md)
- [Differential and revert checks](docs/differential-and-revert.md) · [Browser verifier](docs/verifier.md) · [Known limits](docs/known-limits.md)
- [Full documentation](docs/README.md) · [Web reference](https://okproof.github.io/okproof/) · [Roadmap](docs/ROADMAP.md)

<a name="what-we-are-building-toward"></a>
<a name="project"></a>
<a name="cite"></a>
<a name="license"></a>

---

Examples use npm **0.6.2**. CLI/MCP: Node 20+; browser verifier: Node 22+. No runtime dependencies. `main` may contain unreleased features; minor versions may break APIs before 1.0. See [releases](https://github.com/okproof/okproof/releases).

[Contribute](CONTRIBUTING.md) · [Credits](CONTRIBUTING.md#contributors) · [Security](SECURITY.md) · [Apache-2.0](LICENSE) · [Changelog](CHANGELOG.md) · [Project activity](docs/README.md#project-activity)
