# Releasing okproof

The [release workflow](.github/workflows/release.yml) is the only path for
publishing an official version. It checks that the GitHub release tag matches
`package.json` and points to a commit on `main`, then tests, attests, and publishes
the package to npm. The GitHub release receives the tarball, its attestation
bundle, and the SBOM. For a `v0.x.y` release, the workflow then updates `v0`.

Do not run `npm publish` by hand for okproof. Use the release workflow so the
published tarball is the one built, tested, and attested by CI.

## Check release setup

1. **npm package.** `npm view okproof version` shows the current published version.
   The package already exists; no name reservation or first publish is needed.
   The package maintainer should keep two-factor authentication enabled.
2. **Trusted publisher.** Verify the existing [npm trusted publisher](https://docs.npmjs.com/trusted-publishers/)
   for package `okproof`: GitHub owner `okproof`, repository `okproof`, workflow
   `release.yml`, environment `npm`. The workflow uses a short-lived OIDC credential,
   not an `NPM_TOKEN` secret.
3. **GitHub environment.** Check that the `npm` environment has the intended
   deployment reviewers and allows the release tags. The workflow also checks
   that the tag's commit is on `main`.
4. **Tag rules and workflow permissions.** The release workflow must be allowed
   to update `v0` after publishing. The repository's default Actions permissions
   can stay read-only; the workflow grants each job the permissions it needs.

## Release version decision (reviewed once per release)

Keep the working branch's package version unchanged while integrating individual
PRs. Group reviewed changes and decide the next release version from the
changes since the last published stable release, not the number of merged PRs:

| Classification | Next release |
| --- | --- |
| Compatible fixes only | 0.6.1, then 0.6.2 for the next fix batch |
| New features or a breaking change before 1.0 | 0.7.0 |
| Compatible fixes after 1.0 | Next patch version |
| Compatible new functionality after 1.0 | Next minor version |
| Breaking changes from 1.0 onward | Next major version |

Classify the complete release delta during review. Changelog fragments are
inputs, not a substitute for reviewing the public CLI, formats, API, Action
inputs, and migration needs. Do not automatically infer compatibility from
labels, filenames, or test results. Document breaking changes and migrations
under the deprecation policy below. A mixed batch uses the highest applicable
release classification.

The package version is canonical stable `X.Y.Z` (no leading zeros), the
GitHub release tag is exactly `vX.Y.Z`, and the release workflow rejects
prerelease/build suffixes. The moving `v0` tag is not a package version. Only a published GitHub release
with an explicit boolean false prerelease flag enters the publish job; an
unknown or malformed flag is refused. Prerelease publishing would require a separately reviewed release policy.

Until a release decision is approved, do not bump versions, assemble release
notes, create a tag or publish. A branch named `release/<version>` is only
a preparation branch, not evidence that the version exists on npm.

## Every release

1. Approve the version classification above based on the reviewed delta and
   recorded migration needs.
2. On a release-preparation branch (`release/<version>`), bump `version` in `package.json` (and run
   `npm install --package-lock-only --ignore-scripts` so `package-lock.json`
   matches). Synchronize the package metadata, launcher versions, MCP server
   manifest, citation and changelog for the selected version; verify the existing
   release-hygiene and version-sync tests. Keep advertised install instructions
   tied to a registry-verified published version. CI and CodeQL run on pushes to these branches before the PR is
   opened. Publishing still requires a release tag on `main`; these branch
   filters do not configure protection rules or publish releases.
3. On the release-preparation branch, run `node scripts/changelog.mjs --release`
   to assemble fragments into `[Unreleased]` and remove the assembled files.
   Move those entries under the new `## [x.y.z] - YYYY-MM-DD` heading and update
   any compare links. Add a fresh `.none.md` fragment for the preparation pull
   request after assembling the release notes, so CI's added-fragment check still passes.
4. Run `npm test` and `npm run smoke` locally. Both must pass.
5. Open a PR, wait for CI (which also runs the pack smoke test on Node 22),
   merge to `main`.
6. Create a GitHub release for the approved release commit on `main`. Use a new
   tag equal to `v` plus the package version. Replace `RELEASE_COMMIT_SHA` and
   `X.Y.Z` in this example:

   ```bash
   gh release create vX.Y.Z --target RELEASE_COMMIT_SHA --title "vX.Y.Z" --notes "See CHANGELOG.md"
   ```

   In GitHub's release editor, select the equivalent tag and release commit,
   paste the changelog entry, and publish a normal release, not a pre-release.
   The workflow updates `v0` only for tags matching `v0.X.Y`.
7. Approve the `npm` environment deployment when GitHub asks. The workflow then:
   - fails fast if the tag differs from `package.json`'s version;
   - runs `npm ci --ignore-scripts` and `npm test` on the unstamped source, as CI did;
   - then stamps the released commit into `src/release-info.ts` (`scripts/stamp-release.mjs`) and
     rebuilds, so the published package can write `uses: okproof/okproof@<sha> # vX.Y.Z` from
     `okproof init --workflow`;
   - runs the tests again against the stamped build and smoke-tests the packed CLI;
   - packs, writes the SBOM (`scripts/make-sbom.mjs`, SPDX JSON), attests the tarball
     (`actions/attest-build-provenance`), and runs
     `npm publish --provenance --access public --ignore-scripts`;
   - moves `v0` to the released commit.

   The Action's default runtime installs and verifies the published package of the exact version
   in `package.json` at the pinned commit, so a tag is only usable by consumers after step 7's
   publish has finished. Do not point `v0` (or tell anyone to pin) at a commit whose version is
   not on npm.

## Verify the release

```bash
npm view okproof@X.Y.Z version dist.tarball     # inspect this exact release
npm view okproof@X.Y.Z dist.attestations        # attestation metadata for this release

# In a scratch project (not this repo):
mkdir /tmp/verify && cd /tmp/verify && npm init -y
npm i -D okproof@X.Y.Z
npm audit signatures                         # "verified registry signatures" and "verified attestations"
npx okproof nonsense; echo "exit $?"           # prints usage, exit 2: the CLI starts

# Tarball provenance, from a downloaded tarball:
npm pack okproof@X.Y.Z
gh attestation verify okproof-X.Y.Z.tgz --repo okproof/okproof

# The moving tag:
git ls-remote --tags https://github.com/okproof/okproof v0 vX.Y.Z   # compares current v0 with the release tag
```

### Update the public installation pin

The site uses the reviewed stable version in `site/published-version.txt` for both
its install command and its structured software-version metadata. A development
version bump must not advance that marker. After the publish succeeds, confirm
that `npm view okproof@X.Y.Z version dist.tarball` resolves the exact released
version and run the first-proof quick start in a clean project using that exact
package. Then update the marker, README installation pins (including the exact
agent snippet), stable release link and version-tagged README documentation and
media URLs, Docker pin and Action example version annotations in
`docs/github-action.md` together through a reviewed follow-up on main. Verify
that each updated URL exists at the published tag. Keep immutable historical
walkthrough/media commits pinned unless a new recording is independently verified. The
generated `init --agents` guidance always uses its installed package version;
the README copy remains on the reviewed published version until that follow-up.
Do not relabel a concrete Action SHA as the new version unless it refers to that
published release. Review the immutable SHA in `docs/workflows/split-trust.yml`
separately. Check `node scripts/build-site.mjs` and verify the deployed homepage
shows the same version in both places. The Pages build is offline and never
queries npm.

## If something fails

- **Tag/version mismatch.** Nothing was published. Delete the release and tag,
  fix `package.json`, and create the release again.
- **Publish failed.** First check whether the exact version exists on npm. If it
  does not, look at the workflow error. For an authentication failure, check the
  trusted publisher's owner, repository, workflow filename, and environment, and
  confirm the job is using a supported npm version. Do not add an npm token as a
  workaround. Once the cause is fixed and the version is still absent, re-run
  the failed job for the same release.
- **Published, but `v0` did not move.** First verify the exact registry version, integrity and
  provenance. If `publish` succeeded and only `release-assets` or `move-major-tag` failed,
  rerun the failed downstream job while its verified artifacts remain available. If npm accepted
  the version but the publish job failed, do not rerun publication or publish manually. Keep
  `v0` on the previous verified release. Recover the exact tested tarball, matching SBOM and
  attestation from the retained workflow artifacts for the verified publishing attempt,
  using a separately reviewed recovery. New retained artifacts include a canonical
  release-manifest.json binding the exact producer run and attempt, tagged commit and
  three file digests. The normal downstream job checks that manifest before attaching
  the same three public assets; the manifest stays in the retained artifact. Older
  three-member artifacts did not include a manifest: never manufacture one for recovery.
  If any original asset cannot be recovered and
  verified, stop and prepare a reviewed patch release
  through the normal workflow. Do not repoint `v0` to an unverified release.
- **Rolling back `v0`.** Run the **Repoint major tag** workflow from the Actions tab with the
  release tag `v0` should point at (for example the previous release). It accepts only an existing `v0.X.Y`
  tag on main, and runs in the `npm` environment, so it needs the same approval as a publish.
- **A bad version is live.** Do not unpublish. Run
  `npm deprecate okproof@x.y.z "reason"`, then release a fixed patch.

## Deprecation policy

What is public: the CLI commands and flags, the exit codes, the proof file format, the ledger and other JSON output (each carries a `schemaVersion`), the GitHub Action inputs and outputs, the environment variables in [docs/environment.md](docs/environment.md), and the exports of the package entry points (`okproof`, `okproof/driver`, `okproof/verify`, `okproof/playwright`). Anything else is internal.

Before 1.0 (the current state):

- A change that can break a working setup goes in the changelog under **Breaking**, with the migration step, and is never in a patch release.
- Where it is practical, a feature is first marked **Deprecated** in a minor release (the changelog names the version that removes it, the CLI prints a one-line warning that names the replacement), and removed no sooner than the **second minor release after** the one that deprecated it. Example: deprecated in 0.6.0, removed in 0.8.0 at the earliest.
- A security fix may break something without a window; the changelog says so under **Security**.
- A file format change raises its `schemaVersion`. Readers keep accepting the previous version for at least one minor release and refuse a newer one with "upgrade okproof".

From 1.0: removal needs a major release, a deprecation in a minor release at least 6 months before, and a migration command or note.

Per-format stability: the proof file format and the ledger JSON are public from 0.x and follow the rules above; the verifier's `verify-<n>.json`, `diff-<n>.json`, `revert-<n>.json` and `repro/<id>.json` files and the attestation predicate are draft (they may change in any minor release, with a changelog entry); the experimental surface is listed in [docs/ROADMAP.md](docs/ROADMAP.md).

## Node versions

`engines.node` is `>=20` for the core (proof files, ledger, gate, ingest, MCP
server, Playwright reporter). The Chrome driver and the verifier use Node's
built-in WebSocket and need Node 22 or later; `src/driver/cdp.ts` fails with
"The okproof browser driver needs Node 22 or later" otherwise. CI tests Node 20,
22 and 24. The release job builds, tests and publishes on Node 24, whose bundled npm
supports trusted publishing.

## After the publish: the Docker pin

`packaging/docker/Dockerfile` installs the published tarball and checks it against `OKPROOF_SHA512`. That hash can only be
known once the version is on npm. During release preparation, keep both Docker
arguments and the header examples on the reviewed published version recorded in
`site/published-version.txt`. After publication and exact registry verification,
update the Docker version and SHA-512 (hex from `npm view okproof@<version> dist.integrity`,
using the command in the Dockerfile header) alongside the published marker in
the reviewed follow-up. CI tests the current published image; an unpublished
source version does not require inventing a registry hash.
