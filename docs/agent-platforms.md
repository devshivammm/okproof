# Stop until proven, on any coding agent

[agent-hooks.md](agent-hooks.md) wires okproof into Claude Code. Every other agent platform can be held to the same rule
with one contract: **the agent may not report the task done until `okproof gate` exits 0.** This page states the contract
and how to apply it on the platforms that run agents unattended.

## The contract

| Exit code of `npx okproof gate --results <file>` | Meaning | What the agent does |
| --- | --- | --- |
| 0 | Every criterion is met | It may say the task is done. |
| 1 | Not proven | Keep working. The output names each unmet criterion and what to do about it. |
| 2 | Usage or read error (no results file, bad flag, unreadable proof file) | Fix the command or run the tests first; this is not a verdict. |

For read-only local evaluation from a current report, call the MCP tool `okproof_status` with `{"results": "results.xml"}`
(`okproof mcp`). Replace the path with one current JUnit XML or CTRF JSON report inside the working directory; for
multiple reports use `okproof gate --results`. okproof 0.5.0 returns text from the status tool. Published 0.6.2 advertises the JSON option.
On a version whose installed tool schema advertises `json` (including published 0.6.2), pass
`{"results": "results.xml", "json": true}` to get `{ done, met, total, todo: [{ issue, id, verdict, action, tag }], warnings }`,
one todo item per unmet criterion. Re-run the tests and call with the new report after fixing a finding. The server uses
its configured evidence policy; maintain the project's strict assertion and other requirements. A local status is not CI approval.

Neither a results-based status call nor `okproof gate --results` needs to write a ledger. Use `okproof ingest <results>`
only to persist evidence for a [local HTML report](github-action.md#ledger-artifact-and-report), the Claude Code
[Stop hook](agent-hooks.md), or other ledger-dependent workflows.

Two rules make the contract hold whoever the agent is:

- No unauthorized weakening of proof or policy; protect `.okproof/` with CODEOWNERS and require the gate. Generated ledgers
  and approved new criteria are allowed. See [attacks blocked](attacks-blocked.md).
- The verdict that counts is the one CI computes from CI's own test run ([trust.md](trust.md)), not the agent's local run.
  The local loop only saves the agent a round trip.

## Instructions file (AGENTS.md and similar)

Most agents read a repository instructions file: `AGENTS.md` (OpenAI Codex, Cursor, Jules, Aider and others),
`.github/copilot-instructions.md` (GitHub Copilot), `.cursor/rules/` (Cursor). `okproof init --agents` writes a
definition-of-done section into `AGENTS.md` that pins the okproof version; copy that section into the file your agent
reads, or use this short form:

```md
## Definition of done

A task is done only when `npx okproof gate --results <results file>` exits 0 after running the tests.
- Read the criteria first: `npx okproof check`.
- Tag each test with the criterion it proves: `[okproof:<id>]` in its title.
- Exit 1: read the unmet criteria it lists, fix the code (never the criterion or the test's assertions), re-run.
- Never change proof criteria or policy without authorization.
```

## GitHub Copilot coding agent

The agent works in a pull request, so the Action is the gate: add it as a required check
([github-action.md](github-action.md)). The agent sees the failing check and the okproof comment on its pull request and
keeps iterating. Add the instructions above to `.github/copilot-instructions.md`, and install the project's test
dependencies in `.github/workflows/copilot-setup-steps.yml` so the agent can run the gate itself.

## Cursor background agents, OpenAI Codex, Devin, Jules

Use the instructions above and register the MCP server (`npx okproof mcp` over stdio) where supported, so agents
can call `okproof_status`. The required PR check enforces the contract.

## Any other runner

Vitest example (adapt reporter flags). Clear old reports first.

```sh
rm -f results.xml || exit 2
runner_status=0
npm test -- --reporter=junit --outputFile=results.xml || runner_status=$?
test -s results.xml || exit 2
gate_status=0
npx okproof gate --results results.xml || gate_status=$?
[ "$gate_status" -eq 0 ] || exit "$gate_status"
[ "$runner_status" -eq 0 ] || exit 1
```

Keep the project's evidence policy; feed exit 1 output back with a round limit.
