# Roadmap

Plans, not promises. See [v1 readiness #451](https://github.com/okproof/okproof/issues/451) and the [incremental milestones](https://github.com/okproof/okproof/milestones). Discuss changes in issues; [adr/](adr/) changes need a new ADR. Delivered work: [changelog](../CHANGELOG.md).

## Now (0.x hardening)

- Keep the gate honest: forged or stale evidence must never lift a criterion.
- Unify argument parsing and command tables (strict flags exist on `check` and `verify`).
- Draft v1 [proof-record fixtures](spec/fixtures/README.md) and reader tests shipped by v0.6.2; improve conformance, not stability claims.
- npm trusted publishing worked for v0.6.2. CI builds/tests Python, Rust and Docker launchers; registry publication from CI remains planned.
- Treat candidate features as unpublished until verified.

## Next

- Live issue readers for GitLab, Bitbucket, Jira and Linear (file exports are read today).
- A published verifier benchmark with opt-in live-API tests.
- A criterion-quality lint; a status badge for adopter repositories.

## Later, not built

- Firefox and WebKit in the driver ([browser-engines.md](browser-engines.md)).
- A cross-pull-request dashboard (a static proof page exists: `okproof page`).
- Per-criterion mutation scores; non-functional criteria (latency, accessibility count, bundle size); multi-repository criteria.

## Toward 1.0

No fixed date. Review compatibility and follow [release policy](../RELEASING.md): before v1, compatible fixes are patches; meaningful new capabilities or breaking changes require a minor release. v1 freezes proof, ledger and JSON formats, limits the public API to documented exports, and requires independent security-relevant review. Document migrations and at least two minor releases of deprecation; verify the exact candidate and published package. Readiness, not patch count.

## Not planned

Replacing your test runner, a browser-agent platform, visual diffing, load testing, monitoring, grading with a model's opinion. See [../WHY.md](../WHY.md).
