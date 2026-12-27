# Repeatable ingestion and source-scan benchmarks

Use the optional benchmark when investigating changes to proof parsing, result
ingestion, mapping, or source lint. It runs locally, makes no network requests,
does not change a proof verdict, and is not a pull-request timing gate.

From a Git checkout with Node 20 or newer:

~~~sh
npm ci
npm run build
node scripts/benchmark.mjs > benchmark.json
~~~

The harness creates a temporary project from deterministic synthetic data and
cleans it up afterwards. There are two profiles:

| Profile | Criteria | JUnit cases | CTRF tests | Mapping entries | Source files | Tagged source tests |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Small | 12 | 120 | 120 | 120 | 6 | 60 |
| Large | 200 | 12,000 | 12,000 | 12,000 | 120 | 6,000 |

Workloads: proof parsing, JUnit/CTRF ingestion, mapping, and TypeScript/Python
source discovery and lint. No browser, pipeline, or above-cap streaming.
Reports record fixture sizes and fingerprint, Git revision/build-input
cleanliness, Node, OS, CPU, parallelism and memory. Each workload runs in a
separate Node process without `NODE_OPTIONS`; the first iteration warms up.
Semantic fixture checks are outside timing; peak RSS includes startup,
warm-up, samples and validation. Cache, host load and hardware affect timings.

## Record a baseline and compare

Build a baseline and candidate checkout on the **same machine** using the same
Node version. Run the same copy of the harness against both; this keeps the
fixtures and measurement code fixed even when the baseline predates the script.
Use only trusted checkouts, since the harness loads their compiled JavaScript.
For example, with this repository as the candidate:

~~~sh
git worktree add --detach ../okproof-baseline origin/main
(cd ../okproof-baseline && npm ci && npm run build)
npm run build
node scripts/benchmark.mjs --checkout ../okproof-baseline > /tmp/okproof-baseline.json
node scripts/benchmark.mjs > /tmp/okproof-candidate.json
node scripts/benchmark.mjs --compare /tmp/okproof-baseline.json /tmp/okproof-candidate.json
~~~

Keep the baseline report. Mismatched environments, fixtures, sample counts
or validation contracts are refused. The legacy comparison flags elapsed median or peak RSS increases
of at least 50% **and** 5 ms or 16 MiB, respectively. Findings are advisory;
invalid reports fail. Repeat on a quiet host before drawing conclusions.

Defaults: both profiles, five measured samples. Use `--profile small --samples 1`
for a quick smoke; `--samples` accepts 1–15.

## Paired CTRF comparison

In both clean, trusted checkouts run `npm ci && npm run build` with the same
Node version, then compare on a quiet host (no concurrent builds/tests):

~~~sh
node scripts/benchmark.mjs --paired ../okproof-baseline . > /tmp/paired.json
~~~

One fresh process per side per pair, one warm-up then one timed ingestion.
Alternating AB/BA order, 16–24 even pairs (`--pairs`, default 16), small or
large fixture (`--profile`, default small); both sides share fixture and
runtime. Both sides must match TypeScript version, tsconfig, build command and
locked dependency entries. JSON records revisions, configuration and compiled
fingerprints, and samples. Freshness checks can miss copied output; the HEAD
label and compiled fingerprint do not attest build provenance.
Predeclare `--effect-percent` (1–100, default 50); score each difference against
the greater of that relative bound or the existing 5 ms/16 MiB floors. If all
scores meet +1 the result is stable regression, at most -1 stable improvement;
strictly inside is no material effect observed; otherwise inconclusive.
Order-specific observed ranges are descriptive, not confidence intervals.
Findings exit 0; invalid inputs or measurement errors exit 2.
