## What this changes and why

## How it was tested

## Acceptance checklist (see CONTRIBUTING.md)

- [ ] One focused change, described above
- [ ] Behaviour changes have a test that fails without the change and passes with it; documentation-only changes have verified links, commands, and examples
- [ ] `npm test` passes locally (Chrome tests may skip on my machine)
- [ ] `npm run smoke` passes (if I touched package.json, the CLI or the exports)
- [ ] Every non-merge commit is signed off (`git commit -s`)
- [ ] CLA Assistant has recorded my agreement and `license/cla` is green
- [ ] If the existing first-contribution advisory check requested it, I have commented "I have read the okproof CLA and I agree to it."
- [ ] No new runtime dependency, no `RegExp` built from input, no secrets in code, tests or logs
- [ ] Docs updated, with a fragment in changelog.d/ (see changelog.d/README.md; do not edit CHANGELOG.md)
- [ ] Untested, flaky, skipped or known-zero results do not supply proof; unknown counts are distinguished from measured assertions under compatibility and strict policy
