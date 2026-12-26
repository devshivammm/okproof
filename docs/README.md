# okproof documentation

Every page in this folder, grouped by what you are trying to do. New here? Read the [README](../README.md), then
[Proof files, tags, ledger and the merge gate](proof-files-and-gate.md).

## Start

- [Proof files, tags, ledger and the merge gate](proof-files-and-gate.md)
- [Offline walkthrough: an acceptance-gated pull request](../examples/offline-walkthrough/README.md)
- [Draft a proof file and test stubs from an issue](draft.md)
- [Writing criteria that can be proven](criterion-quality.md)
- [GitHub Action](github-action.md)
- [Adopter due-diligence checklist](adopter-checklist.md)
- [Pilot guide: the first 3 to 5 projects](adoption.md) and the [pilot plan template](pilot-plan.md)
- [Recipes](recipes/README.md): Playwright, [native Node JUnit](recipes/node-junit.md), CTRF, end-to-end JUnit

## Use

- Results: [Results files, runners and flaky tests](results-and-runners.md), [Results formats](results-formats.md), [What counts as an assertion, runner by runner](assertion-proof.md)
- Attaching tests to criteria: [Other ways to attach a criterion to a test](other-ways-to-attach.md), [Stable criterion ids](stable-ids.md), [Stable ids by default](stable-ids-default.md), [Tag text hash length](tag-hash-length.md)
- Criteria sources: [Issue sources](issue-sources.md), [Criteria from a spec file](spec-adapters.md), [Reviewing a pull request and keeping criteria in sync](reviewing-and-sync.md), [Reviewing a pull request with okproof](reviewing-prs.md), [Reviewer table in the comment](reviewer-table-in-comment.md)
- Stronger proof: [Evidence levels](evidence-levels.md), [The proof-first checks](proof-first.md), [Red-first proof](red-first.md), [Differential proof and revert check](differential-and-revert.md), [Revert check and mutation mode](mutation-and-revert-check.md), [Holdout criteria](holdout-criteria.md), [Changed code that no test ran](coverage-diff.md), [Manual tester evidence](manual-evidence.md), [Harden](harden.md)
- Coding agents: [Claude Code hooks](agent-hooks.md), [Stop until proven, on any coding agent](agent-platforms.md), [Editor integration](editor-integration.md)
- Browser verifier: [Browser driver and verifier](verifier.md), [Privacy and data retention for verify](privacy.md), [Firefox and WebKit design](browser-engines.md), [Semantic auditor](semantic-auditor.md)
- Output: [JSON output](json-output.md) and its [schemas](schemas/), [Exporting ledgers: traceability, Xray, proof rate](export.md), [Proof page](proof-page.md), [Review findings file](review-findings.md), [Adversarial evidence files](adversarial-evidence.md)
- Other languages: [Relevance and brief-check beyond English](non-english.md)

## Reference

- [Environment variables](environment.md)
- [doctor: workflow capability checks](doctor-workflow-checks.md)
- [Acceptance proof record (draft spec)](spec/acceptance-proof-record.md)
- [Weak and unrelated tests](weak-tests.md)
- [Repeatable ingestion and source-scan benchmarks](benchmarks.md)

## Trust and security

- [What the gate trusts](trust.md)
- [Attacks okproof blocks](attacks-blocked.md)
- [Known limits of the gate](known-limits.md)
- [Fork pull requests and the split-trust workflow](fork-pull-requests.md), [Split-trust workflow template](split-trust.md)
- [Enforcing the attestation in a policy engine](attestation-policy.md) (OPA, Kyverno)
- [Who made okproof, and how to check it](provenance.md), [SBOM, licences and SPDX headers](sbom-and-licences.md)
- [Security audit, December 2026](security-audit-2026-12.md)

## Project

- [Roadmap](ROADMAP.md), [Architecture decision records](adr/README.md)
- [Good first issues](good-first-issues.md), [Reviewers wanted](reviewers-wanted.md)

## Project activity

Historical snapshot from data through 25 December 2026 (UTC).

| Metric | Count | Reporting period (UTC, inclusive) |
| --- | ---: | --- |
| GitHub clone events | 10,485 | 12–25 Dec 2026 |
| GitHub unique cloners (GitHub deduplication) | 849 | 12–25 Dec 2026 |
| npm package downloads | 1,101 | 19–25 Dec 2026 |

Sources: [GitHub Traffic](https://github.com/okproof/okproof/graphs/traffic) (repository push access required) · [npm downloads API](https://api.npmjs.org/downloads/point/2026-12-19:2026-12-25/okproof).

These are activity counts, not unique people, installs, customers or adoption. Clone events and downloads can include automation and repeats. The reporting periods differ. This is a dated, manually refreshed snapshot, not a live counter; if newer source data is unavailable, retain the last verified snapshot rather than reporting zero or estimating missing data.

## Maintainers

- [Maintainers and review policy](maintainers.md), [Succession plan](succession.md)
- [Listing in the MCP Registry](mcp-registry.md)
