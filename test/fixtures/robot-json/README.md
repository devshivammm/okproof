# Native Robot Framework JSON

Robot Framework 7.3.2, Python 3.12.16, Linux x64. Copy labels.robot to
suites/nested/labels.robot. Run these commands with the pinned Robot install.

- Native full run, exit 0. `robot --output native.json --log NONE --report NONE suites`
- Failed run, exit 2. Change the first comparison from alpha/alpha to beta/alpha
  and the second comparison from 1/1 to 2/1. Run with `--output failed.json`.
- Stopped run, exit 2. With the same changes, add `--exitonfailure` and write
  stopped.json. The unexecuted row has the producer's `robot:exit` tag.
- Skipped run, exit 0. Restore the source and run with
  `--skip okproof:41.beta --output skipped.json`.
- Filtered run, exit 0. Use `--test '*Unique' --output filtered.json`.
- Setup failure, exit 1. Add `[Setup]    Fail    Neutral setup failed` below
  the second test's tag declaration. Run with `--output setup.json` and restore.
- Retry, exit 0. With the restored source, run
  `robot --rerunfailed failed.json --output retry.json --log NONE --report NONE suites`.
- Rebot merge, exit 0.
  `rebot --merge --output merged.json --log NONE --report NONE failed.json retry.json`.
  The merged output gives final passes and messages about prior failed results.
  Messages do not establish an observed attempt sequence.

Only workspace prefixes in suite sources were normalized. The filtered run
changes the positional ID of the selected test. The reader uses source and suite
for descriptive identity and reserves the positional ID for within-report
validation. Exact test tags in the form `okproof:41.alpha` claim criteria.
Keyword counts and ordinary native or Rebot messages supply no assertion
count or attempt sequence. A count baseline can detect a smaller selection.
