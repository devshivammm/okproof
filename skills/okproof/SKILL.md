---
name: okproof
description: Use before telling the user a coding task is done, whenever the repo has an .okproof/ folder of proof files. Checks that each acceptance criterion for the task is backed by a passing test tagged to it, and lists what is still unproven. Also use when asked to verify acceptance criteria, check the definition of done, or write tests for a criterion in .okproof/. Does not run tests itself.
---

# okproof: the definition of done

This repo proves work against acceptance criteria in `.okproof/<issue>.md`. A task
is not finished until okproof says so.

1. Call `okproof_criteria` to see the criteria and the tag for each, e.g. `[okproof:142.1]`.
2. Write or update tests so each criterion has a test whose title contains its tag,
   e.g. `test('member changes the theme [okproof:142.1]', ...)`.
3. Run the tests and keep the fresh report. Prefer the okproof Playwright reporter
   with a results file (or a compatible CTRF reporter) when retry evidence matters;
   JUnit alone cannot express a Playwright retry-pass.
4. **Before saying the task is done, evaluate the fresh report.** Call `okproof_status` with `{"results": "results.xml"}`
   (replace the path with one current JUnit XML or CTRF JSON report). Add `"json": true` if the installed tool schema offers `json`;
   otherwise read the text response. For an unmet criterion, call `okproof_explain`
   with the criterion id (e.g. `142.3`) and the current results path. Re-run tests
   after fixes; then evaluate the new report. Do not report completion until the
   current gate reports proven. Keep the project's evidence settings, including
   strict assertions. Local status is not CI approval.

If the okproof tools (`okproof_criteria`, `okproof_status`, ...) are not available in this session, the
MCP server is not connected. Do not skip the check: use the CLI from the repo root instead.
Install the reviewed version locally first (or pin the exact reviewed version in `npx`). `npx okproof check` lists the criteria, and
`npx okproof gate --results <junit.xml|ctrf.json>` evaluates the report without a
ledger write. Use the same policy and assertion/lint settings for that local gate
as your project requires; CI independently evaluates its own results. For several
report files, use the CLI gate rather than the single-path MCP status tool.
Run `npx okproof capabilities --json` for the installed CLI's command inventory,
options, prerequisites, and possible effects. Inspect `tools/list` on the
connected server for the MCP tool schemas.

To connect the server, run `npx okproof init --agents` or add `npx okproof mcp` to the
agent's MCP settings (see the README, "Use with coding agents").

Use `okproof_ingest_junit` (or `npx okproof ingest <results>`) only when you need
persisted ledgers, such as a local HTML report, the Claude Code Stop hook, or a
later workflow that reads the ledger. Ingest writes ledger files; it is not needed
for a fresh read-only status or gate call.

Rules:

- Use `okproof_add_criterion` to record a new requirement you discover. There is no
  tool to remove or edit criteria, and you must not hand-edit or delete lines in a
  proof file to make a task pass.
- Never weaken a proof file (rewording a criterion to be easier, deleting it,
  ticking it off by hand) without telling the user exactly what you changed and why.
- If a criterion looks wrong or impossible, stop and ask the user.
- A stale-ledger warning means the tests need re-running before you trust the result.
