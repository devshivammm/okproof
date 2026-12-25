# Proof page

`okproof page` writes one static HTML file for a repository: for each issue, its criteria as rows and the runs as
columns, so the history of every criterion's verdict across pull requests reads at a glance.

Use `okproof page --help` or `okproof help page` to see the options without running the command.

```sh
npx okproof page --out proof.html --title "acme/shop proof" runs/1/ledger-142.json runs/2/ledger-142.json
npx okproof page .okproof          # every ledger-*.json in a folder, by name
```

Pass ledgers oldest first if you want chronological history. Both the page and report display runs in supplied order (a folder contributes its files sorted by name); neither sorts by timestamps. Each issue status is from its last supplied run. Run labels include parent-folder suffixes when short labels collide. A cell labeled “Not in this run” means the criterion was absent.
Verdicts are copied from the ledgers, never re-judged. Both views show recorded incomplete-run advisories, including
when all criteria are met and for affected historical runs. They are not a new gate decision. In both `okproof page` and `okproof report`, use Tab and Enter to
jump to a section, and Tab again to focus its table for horizontal scrolling with the arrow keys.

A verdict cell labeled “Recorded wording differs” also shows the criterion text stored in that run, when it differs
from the displayed row text. This preserves the original verdict without treating changed wording as the same claim.

## No hosting

The output is a single file with inline CSS, no script and no external asset, under a Content-Security-Policy that allows
nothing else. Keep it as a CI artifact, commit it, or copy it to any static host (GitHub Pages, an object store). History
is whatever ledgers you feed in: keep earlier ledgers as CI artifacts or on a branch and pass them in order.

## Verifying

The page ends with the sha256 of every ledger file it was built from. Check a file with `sha256sum ledger-142.json`, and a
ledger signed by the Action with `gh attestation verify ledger-142.json --repo owner/name`. The page itself is not signed.

## Private repositories

The page shows criterion text and test titles. Treat it like the repository: publish it only where the repository's
readers are allowed to see it.

## Not built

A hosted service, and a history store beyond the ledger files you keep.
