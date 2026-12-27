# Experimental TestNG OTR: title mapping and invocation identity

Use `--format testng-otr` for exactly one event or hierarchy XML report using the experimental `https://testng.org/otr/experimental/0.1.0` extension; it is not a general OTR reader. TestNG's legacy JUnit export can lose case identity, assertions, and retry history. Retain the native runner exit separately from the okproof gate exit, and use a numeric or same-format baseline when needed. Incomplete or unavailable producer history blocks the reader.

## Title mappings are not individual row references

An explicit title mapping may match more than one visible logical invocation. In v0.6.2, an all-clean same-title group could be met in compatibility mode; a mixed passing/failing group remained failed in either order. Starting in v0.6.3, if a title selector matches multiple distinct visible TestNG OTR logical invocations, the criterion is unproven when all pass, and an actual failure or recovered/flaky outcome still blocks. An ambiguity diagnostic explains why. This tightening can turn an existing v0.6.2 passing check non-passing. Other input formats' group mapping behavior is unchanged.

Use distinct reported titles if you need individually mapped rows. Do not assume invocation digests are durable references across run reordering, data insertion or rediscovery. A filtered report with only one passing row may look unique even if other expected rows did not run: without an independently supplied expected-row set, a report-only guard cannot determine that. Do not interpret a title match as completeness or stable row identity across runs.

## Retries are not separate rows

The experimental producer records attempts under one logical invocation when history is complete. A single recovered invocation keeps its failed and passed attempts and remains flaky (not met), rather than being considered two ambiguous rows. If a separate logical row shares its display title, the title ambiguity diagnostic applies, without collapsing the rows or losing recorded failures. Unknown attempt histories and unknown assertion counts remain unknown. Strict assertion mode cannot infer an assertion from a pass.

The conservative reader is experimental. Keep these distinctions separate from any TestNG-side tolerance or runner exit policy; they do not claim general OTR interoperability or replace expected-test/run completeness evidence.
