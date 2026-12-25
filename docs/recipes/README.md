# Recipes: bring your results to okproof

okproof does not run tests. It reads the results your runner already writes and judges each acceptance criterion. These recipes are the shortest working path from a runner to a gate, and say what each one can and cannot guarantee. For how the "made an assertion" rule works per input, see [What counts as an assertion](../assertion-proof.md), which is the compatibility matrix for Playwright, CTRF and generic JUnit XML.

| You have | Recipe |
| --- | --- |
| Playwright Test | [playwright.md](playwright.md) |
| Native Node test runner (JUnit) | [node-junit.md](node-junit.md) |
| Standalone Mocha (native xUnit) | [mocha-xunit.md](mocha-xunit.md) |
| Robot Framework (native xUnit) | [robot-xunit.md](robot-xunit.md) |
| Lua/Busted (native JUnit) | [busted-junit.md](busted-junit.md) |
| Bats (native TAP or JUnit) | [Bats native TAP and JUnit](../results-and-runners.md#bats-native-tap-and-junit) |
| A CTRF JSON report (any CTRF reporter) | [ctrf.md](ctrf.md) |
| An end-to-end tool or any runner that writes JUnit XML | [e2e-junit.md](e2e-junit.md) |

Every recipe has the same three parts: write the results, tag the tests, gate. Tagging a test means putting `[okproof:<issue>.<n>]` in the title the runner reports; see [proof files and the gate](../proof-files-and-gate.md). Writing good criteria in the first place is covered in [criterion quality](../criterion-quality.md).
