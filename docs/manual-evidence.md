# Manual tester evidence

Some criteria cannot be automated ("the chart’s colors remain distinguishable by eye"). A named person tests them and leaves a record
that okproof can bind to the criterion, the criteria text, the commit and the person.

```sh
npx okproof manual add --issue 142 --criterion look --tester alice@example.com --result pass \
  --build "$(git rev-parse HEAD)" --notes "viewed on screen" --sign-key ~/.ssh/okproof_ed25519
npx okproof manual check
npx okproof gate --results junit.xml --accept-manual
```

## The record

`.okproof/manual-<issue>.json`:

```json
{ "schemaVersion": 1, "issue": "142", "criteriaHash": "<sha256 of the proof file's criteria>",
  "records": [ { "criterion": "142.look", "tester": "alice@example.com", "date": "2026-12-01",
                 "build": "<commit sha>", "result": "pass", "notes": "...", "expires": "2027-03-01",
                 "sha256": "<digest>", "signature": "-----BEGIN SSH SIGNATURE-----..." } ] }
```

- `sha256` is computed over the criteria hash, criterion, tester, date, build, result, notes and expiry. Edit any field
  and the record no longer matches: the gate fails and names the record. `okproof manual add` writes the digest for you.
- `criteriaHash` binds the file to the proof file. Reword a criterion and the file counts for nothing (with a note);
  test again and re-record.
- `build` is the commit tested. When the commit under test is known (`--expect-commit`, `OKPROOF_EXPECT_COMMIT`, which
  the Action sets) a record for another commit is ignored.
- `expires` (optional) is the last UTC calendar day on which the record can count. After that day it is ignored.
- The tester is an id or an email (letters, digits, `. _ @ + -`).
- The latest record for a criterion counts; on the same day a `fail` beats a `pass`.

## History limit

Each issue's manual evidence file can hold up to 1,000 records for the current criteria. At the
limit, `manual add` can replace a record with the same criterion, tester and date, but it cannot
append a new record. A rejected append leaves the file unchanged.

If the history for the current criteria has more than 1,000 records, `manual check` and gates that
accept manual evidence report a validation error rather than use a partial history. To make room or
recover an oversized history, archive older records separately and remove them from the active file
before retrying. Do not edit the contents of records you keep.

A file tied to earlier criteria is ignored regardless of record count. After retesting updated
criteria, `manual add` starts a new history for them.

## Renewal reminders

`okproof manual check` lists the expiry date of each selected record or says it has no expiry.
Manual histories without a matching readable proof file are listed as ignored, not treated as evidence.
Use `manual check --issue <id>` to limit both active and ignored histories to one issue.
Expired records are still reported as ignored. A selected record expiring within 14 UTC calendar
days gets an advisory note naming its criterion and exact expiry date. When manual evidence is
accepted, the gate prints the same notes and includes them in its existing JSON `notes`.

Set `OKPROOF_MANUAL_WARN_DAYS` to a whole number from 0 to 3650 to change the look-ahead
window (0 limits reminders to records expiring today). Invalid values use the default.
A reminder never changes an evidence level, verdict or exit status; renew by testing again and
recording the new result before the old record expires.

## Signatures

A signature is an SSH signature over the digest (`ssh-keygen -Y sign`, namespace `okproof-manual`), checked with the
platform's own `ssh-keygen -Y verify`, so okproof adds no dependency. The keys that may sign are listed in
`.okproof/testers.json`, which a CODEOWNERS rule should protect (a pull request that changes it fails `criteria-diff` and
the gate unless a reviewer adds the override label):

```json
{ "testers": [ { "name": "alice@example.com", "publicKey": "ssh-ed25519 AAAA... alice" } ] }
```

Create a key with `ssh-keygen -t ed25519 -f okproof_ed25519` and sign with `--sign-key <private key file>` (an
unencrypted key file). Relative key paths are resolved from the directory where you invoke okproof.

GnuPG signatures are not supported; only SSH.

## What a record is worth

| Record | Evidence level |
| --- | --- |
| Signature verified against `testers.json` | E2 |
| No signature, or one that cannot be checked (no `ssh-keygen`, tester not listed, no `testers.json`) | E1 |
| A signature that is checked and does not verify | refused, and the gate fails |
| `result: fail` | the criterion is failed |

Nothing manual reaches E3 or E4, so a manual criterion can never satisfy `{E3}`. With the default minimum of E2, an
unsigned record leaves the criterion below its level (`insufficient`) unless its proof line says `{E1}`. A record is
read only for a criterion with no tagged test; a criterion that has tests is judged by them. The ledger entry carries
`manual: { tester, date, result, signed, notes }`, so reports show which criteria rest on a person.

## Policy

Records are ignored unless the policy accepts them: `okproof gate --accept-manual`, or `OKPROOF_ACCEPT_MANUAL=1` (the
MCP tools read it too). Without it the gate adds a note that `manual-<issue>.json` was ignored.

## Not covered

A tester who signs without testing. The record only moves the claim from an agent to a named person, and a signature
proves who, not what they did.
