# Native Go JSON fixture receipt

Go 1.25.1 linux/amd64, official archive checksum verified. Captured from the
neutral module in native/ with no external dependencies. Files are actual
stdout JSON streams; only the isolated workspace prefix was normalized to
/neutral-fixture. The original native process exit remains separate.

| file | invocation (go test) | runner exit | events |
| --- | --- | ---: | ---: |
| complete.json | -json -count=1 -p 2 -parallel 2 -run '^Test(Shared\|Nested)$' ./alpha ./beta | 0 | 53 |
| mixed.json | NEUTRAL_FAIL=yes; same flags as complete | 1 | 54 |
| timeout.json | NEUTRAL_INTERRUPT=yes; -json -count=1 -timeout 100ms -run '^TestInterrupted$' ./alpha | 1 | 38 |
| count.json | -json -count=2 -run '^TestShared$' ./alpha | 0 | 20 |
| cpu.json | -json -cpu=1,2 -count=1 -run '^TestShared$' ./alpha | 0 | 20 |
| compile.json | -json -count=1 -p 2 -run '^TestShared$' ./alpha ./beta; temporary beta/compile.go containing undefined missingName() call | 1 | 18 |
| empty.json | -json -count=1 ./empty | 0 | 3 |
| sigterm.json | NEUTRAL_INTERRUPT=yes; -json -count=1 -run '^TestInterrupted$' ./alpha; terminate process group on named run event | -15 | 2 |
| attr.json | -json -count=1 ./attribute | 0 | 20 |
| benchmark.json | -json -count=1 -benchtime=1x -bench '^BenchmarkWork$' ./benchmark | 0 | 16 |
| pausedattr.json | -json -count=1 ./pausedattr | 0 | 18 |

The complete run has a skipped subtest and seven named terminal events.
The mixed run actually interleaves packages and fails only beta/TestShared.
Repeated identities are intentionally rejected, not inferred to be retries.
