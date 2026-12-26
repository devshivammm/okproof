# Contributing to okproof

Anyone can contribute a bug fix, documentation improvement, runner recipe, or
feature. This guide covers the process from your first fork to a reviewed pull
request.

## The short version

1. Open an issue (or comment on one) so we agree on the approach.
2. Fork the repository, create a branch, and make one focused change.
3. Sign off your commits (`git commit -s`), then open the PR.
4. Complete [CLA Assistant](https://cla-assistant.io/okproof/okproof) when prompted,
   satisfy the existing first-contribution comment check when requested, and
   address failing checks or review feedback.
5. The maintainer reviews and merges when the acceptance checklist below is met.

## Before you start

- For anything bigger than a typo, open an issue first. Larger changes (new
  commands, file formats, anything touching the principles in [WHY.md](WHY.md))
  need a short written proposal open for at least 5 days. If there is no
  agreement, the maintainers make a decision and record the reason. See the
  [maintainer and review policy](docs/maintainers.md) for roles and decisions.
- Good first contributions: a tagging recipe for a runner you use, a real-world
  JUnit or CTRF fixture (in `test/fixtures`), a clearer error message, or a docs
  fix.
- Find current starter tasks and how to claim them in [Good first issues](docs/good-first-issues.md).
- Security problems: don't open a public issue. See [SECURITY.md](SECURITY.md).

## Development setup

Requirements: Node 20 or later for the core, **Node 22 or later** for the browser
driver, the verifier and the probes. Browser tests need a local Chrome, Chromium,
or Edge; they skip when no browser candidate is found. A discovered launcher is
not proof that the browser can start.

If a browser test reports that the launcher exited early, check the browser
installation and its runtime dependencies. If needed, set `OKPROOF_CHROME`
to the absolute path of a trusted installed browser. After building the
checkout, run `node dist/src/cli.js doctor --no-network`. Doctor checks the
configured path without starting the program. Doctor leaves symbolic links,
junctions, paths containing `..`, and paths ending with a directory separator
or `/.` unverified. Use a direct path to the installed executable. A candidate
can still fail to launch;
this diagnostic does not skip tests or replace required CI checks.

Replace `YOUR-USERNAME` with your GitHub username after forking the repository.

```bash
git clone https://github.com/YOUR-USERNAME/okproof.git
cd okproof
npm ci --ignore-scripts
npm test       # builds, then runs the test suite
npm run smoke  # checks the published package layout
```

Useful while working (run a focused compiled test while iterating, then run the full `npm test` before review):

```bash
npm run test:fast                         # named non-release core subset, no retries
npm run build
node --test dist/test/cli-help.test.js       # an example focused test
node dist/src/cli.js check                  # the CLI from your build
node dist/src/cli.js lint --tests test/     # okproof lints its own tests
npm run demo                                # the end-to-end demo (needs Chrome, Node 22)
```

The fast subset is for local iteration only; it excludes browser, timing and large-stream suites. It does not replace `npm test`, coverage or required CI.

Windows is supported and tested in CI. The repo uses LF line endings
(`.gitattributes` enforces this), so you don't need to change any git setting.

## What a good change looks like

- **One focused change per pull request.** Keep the scope small enough to review and test.
- **A test for every behaviour change.** Write the failing test first when you
  can. Tests run the real CLI where it makes sense.
- **Zero runtime dependencies.** okproof ships with none, on purpose. Dev
  dependencies (TypeScript, the test tools) are fine; anything that ends up in
  `dependencies` needs a very good reason and an issue first.
- **Linear-time parsing.** Never build a `RegExp` from user input, and avoid
  nested quantifiers and lazy wildcards next to optional runs. CodeQL flags
  these, and so will the reviewer.
- **Keep the principle intact:** untested, flaky, skipped or known-zero results
  do not supply proof. Unknown assertion counts can qualify under the CLI’s
  compatibility default; strict assertions require a positive count or eligible
  source lint. Static lint is not a runtime count. See [assertion evidence](docs/assertion-proof.md).
- Describe okproof by what it does. Name supported tools where relevant; avoid unrelated promotion.

## Commits and sign-off

Every non-merge commit must carry a `Signed-off-by` trailer, which certifies the
[Developer Certificate of Origin](https://developercertificate.org/):

```bash
git commit -s -m "Fix JUnit names that contain >"
```

You sign off **as yourself**, for work you wrote or have the right to submit.
This declaration is not a cryptographic commit signature (`git commit -S` is
separate). The `DCO` check fails the PR if a non-merge commit has no matching
author or committer sign-off in its Git trailer block; a matching line in the
message body does not count. To repair your own commits,
verify the PR target branch and commit range first. Sign only commits you can certify:

```bash
git rebase --signoff <target-ref> # only your own certified commits
git push --force-with-lease      # only your own PR branch
```

Use the email you are happy to have public, or your GitHub `noreply` address
(Settings, Emails, "Keep my email addresses private").

## Contributor License Agreement

Review the [project-approved CLA](CLA.md). Open your pull request and follow
the [CLA Assistant](https://cla-assistant.io/okproof/okproof) signing prompt
using your own GitHub account. The app records electronic consent for the
agreement and reports `license/cla`, a required status check on `main`.
If the app asks you to sign again, review the current agreement first.

The existing first-contribution comment check is separate and advisory.
When it requests a signature, comment exactly:

> I have read the okproof CLA and I agree to it.

After commenting, ask a maintainer to rerun the CLA check. No new commit
is needed. The Actions summary links the matching comment where available;
an exempt result has not verified a consent comment. A comment is an
electronic expression of consent, not a cryptographic commit signature or
the app's versioned agreement record. It does not replace `license/cla`.
DCO commit sign-off also remains required and separate. Pull requests without
the applicable CLA acceptance can't be merged.

## Acceptance checklist

A pull request is ready to merge when all of these are true. The PR template
repeats this list.

- [ ] It does one thing, and the description says what and why.
- [ ] Behaviour changes have a test that fails without the change and passes with it.
      For documentation-only changes, verify the updated links, commands, and examples.
- [ ] `npm test` passes locally (Chrome-dependent tests may skip on your machine).
- [ ] `npm run smoke` passes if you touched `package.json`, the CLI entry points,
      or package exports.
- [ ] Every non-merge commit is signed off, `license/cla` is green, and the
      existing first-contribution comment check is addressed when requested.
- [ ] No new runtime dependency, no `RegExp` built from input, no secrets or
      tokens in code, tests or logs.
- [ ] Update the README or `docs/` for user-visible changes. Add a fragment in
      [changelog.d/](changelog.d/README.md), using `none` when no user-facing
      behaviour changes. Do not edit `CHANGELOG.md` directly.
- [ ] If `node scripts/make-llms.mjs --check` reports stale generated docs, run
      `node scripts/make-llms.mjs` and include the regenerated `llms-full.txt`.
- [ ] The required checks are green (below) and every review conversation is
      resolved.

### CI checks

`main` is protected. Review the workflows below and address failures before asking
for a merge. GitHub enforces the subset configured in the live branch ruleset;
that subset can differ from the checks run in CI or the defaults in
[scripts/apply-rulesets.ps1](scripts/apply-rulesets.ps1). Maintainers should keep
workflow job names and required status-check contexts in sync.

| Check (as GitHub shows it) | Workflow | What it does |
| --- | --- | --- |
| `test (ubuntu-latest, 20)`, `test (ubuntu-latest, 22)`, `test (ubuntu-latest, 24)` | CI | Builds and tests with Node 20, 22 and 24; the Node 22 job also checks generated docs, checks for a new changelog fragment, and runs the package smoke test |
| `test (windows-latest, 20)`, `test (windows-latest, 22)` | CI | Builds and tests on Windows |
| `test (macos-latest, 22)` | CI | Builds and tests on macOS |
| `launchers` | CI | Builds the Rust, Docker and Python launchers |
| `Analyze (javascript-typescript)` | CodeQL | Static security analysis |
| `signoff` | DCO | Every non-merge commit has a Git `Signed-off-by` trailer matching its author or committer |
| `license/cla` | CLA Assistant | Required on `main`; app reports agreement acceptance |
| `review` | Dependency review | No vulnerable dependency (moderate or worse) and no denied licence ([docs/sbom-and-licences.md](docs/sbom-and-licences.md)) |
| `action` | Action self-test | The GitHub Action proves its own fixture |

The repository's separate `cla` workflow is advisory; a comment does not
re-trigger it. After commenting, ask a maintainer to rerun the CLA check.
The [CLA Assistant agreement](#contributor-license-agreement) and required
`license/cla` status remain applicable. Other workflows run on their own triggers.

If CodeQL reports an alert on your change, fix it in code first. If the code
does exactly what it is meant to (for example, `sync` writing the issue checklist
into the proof file), explain that in the PR and the maintainer will dismiss it
with a recorded reason.

### Workflow syntax pilot

Pull requests changing `.github/workflows/` or the actionlint configuration run a
separate, read-only **Workflow lint** job. It checks all GitHub Actions workflow
files with [actionlint v1.7.12](https://github.com/rhysd/actionlint/releases/tag/v1.7.12);
the workflow pins the Linux archive and checks the published SHA-256 before
extracting or running it. This pilot is not a new required status check and does
not change the existing CI matrix or protection rules.

To reproduce locally with that verified release binary, run `actionlint -shellcheck= -pyflakes= -no-color`
from the repository root. This is workflow structural and expression validation,
not shell or Python script lint: optional ShellCheck and Pyflakes checks are
explicitly disabled so the run does not depend on runner-installed tools. Review
any reported error instead of adding a blanket ignore. Measure hosted execution
time and findings before deciding whether to require this job.

## Pull request flow

1. Fork the repository and create a branch from `main`
   (`fix/<short-name>` or `feat/<short-name>`).
2. Push to your fork and open a pull request against `main`.
3. Pull requests from forks get a read-only token, so the PR comment and check run
   are skipped for you; the job summary still shows the result. That is expected.
4. Respond to review comments by pushing new commits (no need to squash; the
   maintainer squash-merges).
5. Once merged, your branch can be deleted.

## Using okproof on okproof

Changes that add or alter behaviour should be provable with okproof itself:
add a criterion to `.okproof/` in your PR, tag your test `[okproof:<id>]`, and
run `npx okproof lint --tests test/` to check that your tests really assert
something related to the criterion.

See the [evidence and agent contract checks](docs/maintainers/evidence-and-agent-contracts.md) for the offline acceptance corpus and packaged discovery regression.

## Maintainers

okproof is maintained by [@hexrkp](https://github.com/hexrkp), through the [@okproof](https://github.com/okproof) account.
Independent technical reviews from other people are welcome.

## Contributors

Thanks to [@devshivammm](https://github.com/devshivammm) for QA and product improvements, including [responsive proof reports](https://github.com/okproof/okproof/pull/346), [MCP evidence diagnostics](https://github.com/okproof/okproof/pull/412), and [native SARIF regression coverage](https://github.com/okproof/okproof/pull/416). See the [project contributors](https://github.com/okproof/okproof/graphs/contributors).

## Reviews and decisions

Maintainers review every PR. Outside reviewers are welcome to share what
they checked, raise concerns, and suggest improvements. Their feedback does
not replace the eligible maintainer code-owner approval required to merge.
See the [maintainer and review policy](docs/maintainers.md#who-may-approve-a-merge).

Want to review? See [docs/reviewers-wanted.md](docs/reviewers-wanted.md) for what helps most and a
checklist, and [docs/maintainers.md](docs/maintainers.md) for the current review policy.
Questions: [SUPPORT.md](SUPPORT.md).

Be respectful: see the [Code of Conduct](CODE_OF_CONDUCT.md).

## Trademark

The code is Apache-2.0. The name "okproof" and its logo are not covered by that
license. See [NOTICE](NOTICE) and [TRADEMARK.md](TRADEMARK.md).
