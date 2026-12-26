# Evidence levels

Choose the required evidence grade for each criterion, from a claim to CI-bound evidence.

[Reference index](README.md).

## Evidence levels

"Met" is not all the same. okproof grades the evidence behind each criterion on a
scale from E0 to E4, records it in the ledger, and lets a proof file say how much
a criterion needs.

| Level | Name | What it takes |
| --- | --- | --- |
| E0 | claimed | The criterion exists. Nothing else. (A failing tagged test, or a verifier refutation, puts a criterion back here.) |
| E1 | a tagged test passed | At least one test tagged `[okproof:<id>]` passed. |
| E2 | solid test | Every tagged test not set aside by quarantine passed cleanly, and at least one qualifies under the assertion policy and is not called unrelated by lint: a positive runner count or enabled and permitted source lint; unknown counts can qualify only when strict assertions are off. |
| E3 | survived adversarial verification | E2, and `okproof verify` ended `held` for the criterion, or a diff marks it `proven-by-change` or a version 2 revert file records observed failure and `covered` (below). |
| E4 | proven in CI | E3, produced in CI by `okproof gate --results <file>` from this job's own results, on a commit whose `.okproof/` folder is identical to the base branch's. |

**Requiring a level.** Put tokens in one `{...}` block at the start of the
criterion line, separated by spaces:

```
- [ ] {E3} The counter advances once
- [ ] {#counter E3} The counter advances once         (stable id "counter" and a required level)
- [ ] {#counter E3 pre} Existing shortcuts still work  (all three)
```

| Token | Meaning |
| --- | --- |
| `#id` | A stable id (lowercase letters, digits, `-`, with at least one letter), as in [docs/stable-ids.md](stable-ids.md). |
| `E0` to `E4` | The level this criterion requires. Upper case `E`, one digit. |
| `pre` | Marks a criterion that already held before the change. It has no effect on the level; `okproof diff` accepts it as `not-differential` (see "Differential proof"). |

The tokens may come in any order, each at most once (one id, one level). A block
with no recognised token, such as `{JSON} responses are valid`, is ordinary text.
Once a block has a recognised token, an unknown or malformed one (`{E5}`, `{e3}`,
`{#counter urgent}`) is an error, so a typo never silently weakens a criterion.

**Default level.** A criterion that names no level needs **E2**. Change it with
`--min-level E3` (on `ingest`, `gate`, or the Action's `min-level` input) or
`OKPROOF_MIN_LEVEL`. A line's own `{E..}` always wins, so `--min-level` raises or
lowers only the lines that name nothing. `E0` and `E1` never loosen the test
rules: a criterion is **met** only when the tests make it met under the configured
assertion policy **and** its level reaches the requirement. [Manual evidence](manual-evidence.md) is a separate opt-in path only when no tagged test claims the criterion. `{E1}` is the way to
accept a test that lint calls unrelated.

**What you see.** Ledger entries carry `level`, `required` and `gaps`. The
markdown ledger and the PR comment add a Level column with a bar as long as the
requirement, for example `E2/E3 ▰▰▱`. A criterion with passing tests but too
little evidence has the verdict `INSUFFICIENT EVIDENCE`, and the gate says exactly
what is missing:

```
#142 criterion 142.counter has E2 evidence but requires E3: survive adversarial
verification: run okproof verify until it holds for 142.counter, or add
.okproof/diff-142.json marking it proven-by-change, or a version 2 revert-142.json recording observed failure and covered.
```

The MCP `okproof_status` tool shows the same levels and a "Raise the evidence"
list with the next step for each criterion.

**Adversarial evidence (E3).** okproof reads three optional files next to the
proof file `<n>.md`:

- `verify-<n>.json`, written by `okproof verify`: a result with verdict `held`.
- `diff-<n>.json`, written by `okproof diff`: a criterion with status `proven-by-change`.
- `revert-<n>.json`, written by `okproof revert-check`: version 2 `covered` backed by an observed tagged failure. Legacy receipts require a fresh run.

[The differential and revert checks](differential-and-revert.md) do not use a
model. Each file must have a `criteriaHash` matching the current proof criteria.
In GitHub Actions, it must also carry the current run ID and attempt. Missing,
malformed, stale or mismatched files supply no adversarial evidence. Generate
the evidence in the same workflow run rather than committing these files.

**E4 and the Action.** The gate credits E4 only when it rebuilds a ledger in memory
from the job's `--results`. A ledger read from disk is credited with at most E3, so
committing one does not create E4 evidence. The GitHub Action compares `.okproof/`
with the base branch (`base-ref` input, default the pull request base) and passes
`--proof-matches-base` when it is identical; outside the Action pass the flag
yourself, or set `OKPROOF_PROOF_MATCHES_BASE=1`. Because the whole folder must
match, a pull request that adds or edits proof or verifier files cannot reach E4:
land them first, then later pull requests can. For older ledger entries without
a level, only `met` or `insufficient` entries get the legacy E2 credit.

Levels are only as good as their inputs. E2 relies on the runner's assertion
counts or lint's static heuristics. Qualifying E3 records must satisfy the binding
checks above; they still do not establish that a test adequately checks the
requirement. If `--lint` marks the only otherwise qualifying test unrelated, it
cannot supply E2 evidence for that criterion. See the [known limits](known-limits.md).
