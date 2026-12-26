# Pilot guide: the first 3 to 5 projects

Pilot real repositories to learn false verdicts/friction, not collect logos. Use placeholders until participants approve naming.

## What to look for in a good pilot repo

- Several PRs/week by coding agents or humans assisted by them; issues with acceptance criteria (or willingness to write 3–8 checkboxes each).
- JUnit XML or CTRF runner (Playwright, Jest, Vitest, pytest, Cypress, Go...) and existing PR CI.
- Maintainer who can merge a workflow and report faulty output; no security-critical/regulated work or secrets in results. Pre-1.0, assume breaks possible.
- Across 3–5 projects, vary runners, include a monorepo, Python project and flaky suite.

Poor fit: no tests/issues/willingness to write criteria, or expecting a guarantee rather than an experiment.

## 15-minute setup

Work in a branch. Review `init` changes, including merged agent settings.

1. (1 min) Pick one real, recently closed or open issue. Copy its acceptance criteria.
2. (2 min) In the repo root:

   ```bash
   npm i -D okproof@0.5.0
   npx okproof init --issue 142 --title "Require sign-in" --agents --workflow --runner playwright
   ```

   Replace the issue number, title, and runner with your own values. This
   example creates `.okproof/142.md`, `.github/workflows/okproof.yml`, and the
   agent instructions (`AGENTS.md`, `CLAUDE.md`, the skill, `.mcp.json`). Review
   the generated workflow and follow the [Playwright recipe](recipes/playwright.md) for its reporter.
   The 0.6 generated workflow uses retry-aware CTRF; the install pin above is the reviewed published version.
3. (3 min) Edit `.okproof/<number>.md`: one `- [ ]` line per criterion. Remove the `{placeholder}` marker. `npx okproof check` prints each criterion's tag.
4. (4 min) Copy the exact tags printed by `okproof check` into the titles of the
   tests that cover the corresponding criteria. A criterion without relevant
   evidence should remain unproven, not receive a tag on an unrelated test.
5. (3 min) Run tests with a [supported reporter](results-and-runners.md).
   Use the fresh report path from the installed version and generated workflow (JUnit example below):

   ```bash
   npx okproof lint --tests tests/
   npx okproof ingest test-results/junit.xml --lint
   npx okproof gate --results test-results/junit.xml
   ```
6. (2 min) Read the ledger. Open a draft pull request so the workflow runs once in CI.
7. Protect the proof files: add `/.okproof/` to CODEOWNERS and run `npx okproof doctor`.

If any step took longer than the time above, or you had to guess, that is the first piece of feedback.

## Feedback to collect

Ask after one week and again after one month. A short call or a pasted template is enough.

```md
### okproof pilot feedback

- Project / repo: {{placeholder}}
- Runner and CI: {{placeholder}}
- okproof version: {{placeholder}}
- Setup time (minutes), and where it got stuck: 
- Criteria written (count), tests tagged (count): 
- Did the ledger ever say "met" when it should not have? Which criterion, why: 
- Did it say "not met" when it should have been met? Which, why: 
- Did it catch something real (a failed or untested criterion that was a surprise)? What: 
- Did an agent's claim ("done") change because of it? How: 
- False alarms or noisy output (lint, relevance, flaky): 
- What did you ignore or turn off (flags, `allow-*` inputs)? 
- What would make you remove it?
- Would you keep it on? (yes / no / not yet) and why: 
- May we name the project (yes / no)?
```

Record answers below; file one issue per concrete problem. Be honest, including "it caught nothing".

## Tracker

Keep real names out of the repository until the project agrees. Use a stable placeholder.

| Repo | Runner | Status | Feedback |
| --- | --- | --- | --- |
| {{pilot-1}} | {{runner}} | candidate / contacted / setting up / running / feedback received / dropped | {{link to notes or issue}} |
| {{pilot-2}} | | | |
| {{pilot-3}} | | | |
| {{pilot-4}} | | | |
| {{pilot-5}} | | | |

## What the maintainer promises a pilot

- Triage setup/confirmed bugs; share fixes or workarounds.
- Core gate calls no model API. Review CI comment/summary/artifact exposure before real data; optional model-driven verifier needs [privacy/data retention review](privacy.md).
- Lint is heuristic; plain ledgers unsigned. [CI attestation](attestation-policy.md) binds ledger/commit to signing workflow, subject to [trust limits](trust.md).
- To remove: review setup diff, remove dedicated proof files/workflow and only okproof's shared agent-config entries.
