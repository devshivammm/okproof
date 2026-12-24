# Proof files, tags, ledger and the merge gate

Part of the okproof reference; the [README](../README.md) has the short version and the full list of pages.

## 1. Write a proof file

`.okproof/142.md`:

```md
## #142 Workspace theme settings
- [ ] {#change-theme} A member can change the workspace theme from Settings
- [ ] {#preview-theme} The theme preview shows the selected colors before saving
- [ ] {#viewer-no-edit} A viewer (non-admin) cannot see the edit button
```

Run `npx okproof check` to print the tag for each criterion.

One proof file covers one issue. After the `## #142` heading, another `##` heading is allowed only as a plain notes
section: its text is ignored. If checkboxes (`- [ ]` / `- [x]`) follow it, `okproof check` fails and names the line, because
they would silently become criteria of the first issue. Write `## #<id> Title` in its own file for another issue, drop the
brackets to make plain list items, or move them under the first heading. `###` headings and code fences are not affected.

## 2. Claim criteria in test names

```ts
test('member changes the workspace theme [okproof:142.change-theme]', async ({ page }) => {
  // ...
});
```

**Prefer stable IDs.** When writing a proof file by hand, give each criterion a
`{#slug}` prefix as in the example above. A line without a prefix uses a
positional ID such as `142.3`, which can change if a line above it is added or
removed. `okproof sync` assigns stable IDs to new criteria by default and
preserves stable IDs on retained criteria. A retained positional criterion can
be renumbered when an earlier item is removed. Review the renumbering warning,
update the affected test tags, and use `okproof check` to confirm the exact tags.
See [stable criterion IDs](stable-ids.md) and [stable ID defaults](stable-ids-default.md).

## 3. Build the ledger

**Playwright Test**: add the reporter.

```ts
// playwright.config.ts
export default defineConfig({
  reporter: [['list'], ['okproof/playwright']],
});
```

A test that passes only after a retry counts as flaky, which is not proven.
When Playwright records a trace, the ledger links it as evidence.

**Any other runner**: write JUnit XML, then ingest it.

```bash
npx vitest run --reporter=junit --outputFile=junit.xml
npx okproof ingest junit.xml
```

Or use CTRF (Common Test Report Format, ctrf.io). Many runners have a CTRF
reporter; ingest the JSON it writes. A test with `flaky: true` or retries that
passes is flaky, which is not proven.

```bash
npx okproof ingest ctrf-report.json
```

`ingest` picks the format from the file (`.json` is CTRF, otherwise JUnit XML).
Force it with `--format junit` or `--format ctrf`.

Both write `.okproof/ledger-<issue>.json` and `.md`. In GitHub Actions they also
write the ledger to the job summary and post it as one pull request comment
that reruns update. Give the job `pull-requests: write`, or pass
`{ github: false }` to turn this off.

## 4. Gate the merge

`npx okproof gate` exits 1 unless every criterion is met. Make it a required
check. The gate re-reads the proof files, so a stale ledger, a missing ledger or
stale verifier results fail it; the Action's `proven` output, the PR comment and
the MCP `okproof_status` verdict all use the same function.

A committed ledger is only a claim, so in CI gate from the job's own results:
`npx okproof gate --results junit.xml --require-issues 142,143` rebuilds the
ledgers in memory and ignores committed ones (the Action does this when its
`results` input is set). Do not commit `.okproof/ledger-*`. See
[docs/trust.md](trust.md). What one source-only security pass found, fixed and left alone is in
[docs/security-audit-2026-12.md](security-audit-2026-12.md).

### Large repositories: `--changed-only`

`npx okproof gate --base origin/main --changed-only --results junit.xml` judges only the issues the change touches:
proof files that changed, issues claimed by tags in the changed test files, and the `--require-issues` /
`OKPROOF_REQUIRE_ISSUES` list. The criteria and tamper checks still cover the whole folder. A change that touches none of
these is judged in full, so the flag can never turn a required check into a pass. A source-only change that breaks an
existing criterion's test is caught only by a full gate, so run one on the default branch too (on push, or nightly).
pytest markers in changed test files are not read for this; the linked issues still are.

### Protect `.okproof/` with CODEOWNERS

Nothing in okproof stops an agent (or anyone with write access) from editing a
proof file to weaken a criterion. Make that a reviewed change: add a
`CODEOWNERS` entry for the folder and turn on required code-owner review.

```
# .github/CODEOWNERS
/.okproof/ @your-org/reviewers
```

Then in the repository settings (Branch protection or a ruleset for your
default branch) enable "Require a pull request before merging" and "Require
review from Code Owners", and make the okproof gate a required status check. A
pull request that touches `.okproof/*.md` now needs a human owner's approval, so
criteria cannot be silently removed or reworded by the author of the change.
Use a team or a person who is not the agent's account.

Run `npx okproof doctor` to check this setup. It is read-only: it looks at
`.github/CODEOWNERS` (does a rule cover `.okproof/` with an owner), `.gitignore`
(are ledgers ignored), your workflows (does the Action get `results`, and
`fetch-depth` when differential checks are on) and, for the repository in
`origin` or `--repo owner/name`, branch protection and rulesets through the GitHub
API (the okproof check is required, code-owner review is required). A token
(`GITHUB_TOKEN` or `GH_TOKEN`) is optional; anything it cannot read is a warning,
never a failure. It exits 1 when a check fails. `--no-network` skips GitHub.

A proof file can also demand verification. Put `{verify}` at the end of its
heading (`## #142 Workspace theme settings {verify}`), or pass `--require-verify` to the gate:
then `verify-<issue>.json` must exist. Independently, a saved repro under
`.okproof/repro/<issue>.*.json` with no `verify-<issue>.json` fails the gate, so
deleting the verifier file cannot hide a refutation.

**Refutations persist in CI.** `verify-*.json` is a local result and is git-ignored,
so a bug found on a laptop would not block a merge on its own. Commit the model-free
repro scripts instead (`.okproof/repro/*.json`, never `verify-*.json`) and replay them
in the job: `okproof verify --replay-only --url <preview> --json replays.json`, then
`okproof gate --replays replays.json` (the Action input `replays` does this). With
`--replays` (or `--require-replays`) every repro file is a problem unless this job
replayed that exact file and the bug no longer reproduces; a replay that was refused,
stopped early or hit a file changed since it ran also fails. When the bug is fixed,
delete the repro file in the same pull request. A repro that leaves the app origin is
refused, and with `--header`, `--storage-state` or `--login` the replay needs `--url`
and refuses a repro recorded against another origin.

### Require a complete run

Opt into `okproof gate --results report.xml --require-complete-run` (or
`OKPROOF_REQUIRE_COMPLETE_RUN=1`; the Action input is `require-complete-run: true`).
Confirmed omissions, truncation and abort markers already detected by the results
assessment, including a count below a configured baseline, now also block the
overall gate. Individual-report summary count mismatches block this policy even
when merging reports would hide them. The individual criterion verdicts and
evidence levels are unchanged.
The gate reports a run-level problem in human output, JSON and the Action outputs.
This requires actual results, not committed ledgers. The default remains advisory;
missing unique criterion evidence already blocks the gate regardless of the option.
Absence of detected incompleteness is not proof of suite completeness: reports
without counts or expected test identities cannot certify all intended tests ran.
