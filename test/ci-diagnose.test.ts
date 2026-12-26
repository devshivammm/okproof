import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import { diagnose } from '../src/ci-diagnose.js';
import { cleanEnv } from './helpers/clean-env.js';

const id = { repo: 'example/project', run: '123', head: 'a'.repeat(40), attempt: 2, job: '456' };
const expected = { schemaVersion: 1, identity: id };
const base = 'https://api.github.com/repos/example/project';
const rawJob = { id: id.job, run_id: id.run, run_attempt: id.attempt, head_sha: id.head,
  url: base + '/actions/jobs/' + id.job, run_url: base + '/actions/runs/' + id.run };
const missing = { schemaVersion: 1, identity: id, job: null };
const queued = { ...missing, job: { ...rawJob, status: 'queued', conclusion: null } };
const cancel = { ...missing, job: { ...rawJob, status: 'completed', conclusion: 'cancelled', runner_id: '0', steps: [] } };
const content = JSON.stringify({ results: { summary: { tests: 1, passed: 0, failed: 1, skipped: 0, pending: 0, other: 0 }, tests: [{ name: 'neutral test', status: 'failed' }] } });
const digest = (value: string) => createHash('sha256').update(value).digest('hex');
const failedStep = { number: 2, status: 'completed', conclusion: 'failure', started_at: '2026-01-01T00:00:00Z' };
const source = base + '/actions/artifacts/789';
const evidence = { identity: id, step: 2, artifactId: '789', source, format: 'ctrf', content, sha256: digest(content),
  artifact: { id: '789', url: source, workflow_run: { id: id.run, head_sha: id.head } } };
const failure = { ...missing, job: { ...rawJob, status: 'completed', conclusion: 'failure', runner_id: '10', steps: [failedStep] }, report: evidence };
const reportWith = (value: string) => ({ ...evidence, content: value, sha256: digest(value) });
const noFailed = content.replace('"passed":0,"failed":1', '"passed":1,"failed":0').replace('"status":"failed"', '"status":"passed"');
const conflict = content.replace('"tests":1', '"tests":2');
const cases: Array<[string, unknown, string]> = [
  ['missing', missing, 'unknown'],
  ['queued', queued, 'queued'],
  ['canceled explicit empty', cancel, 'canceled-before-execution'],
  ['canceled omitted steps', { ...cancel, job: { ...cancel.job, steps: undefined } }, 'unknown'],
  ['canceled partial listing missing exact source', { ...cancel, job: { ...cancel.job, url: base + '/actions/runs/123/attempts/2/jobs' } }, 'unknown'],
  ['canceled missing allocation', { ...cancel, job: { ...cancel.job, runner_id: undefined } }, 'unknown'],
  ['canceled allocated', { ...cancel, job: { ...cancel.job, runner_id: '10' } }, 'unknown'],
  ['canceled setup started', { ...cancel, job: { ...cancel.job, steps: [failedStep] } }, 'unknown'],
  ['coherent native report is not independent job attribution', failure, 'unknown'],
  ['failed job no report', { ...failure, report: undefined }, 'unknown'],
  ['report without failed row', { ...failure, report: reportWith(noFailed) }, 'unknown'],
  ['truncated report', { ...failure, report: reportWith(content.slice(0, -1)) }, 'unknown'],
  ['unparsed report', { ...failure, report: { ...evidence, format: 'junit' } }, 'unknown'],
  ['wrong step', { ...failure, report: { ...evidence, step: 1 } }, 'unknown'],
  ['nonunique step', { ...failure, job: { ...failure.job, steps: [failedStep, failedStep] } }, 'unknown'],
  ['provider success not proof', { ...missing, job: { ...rawJob, status: 'completed', conclusion: 'success' } }, 'completed-success'],
];
for (const key of Object.keys(id) as Array<keyof typeof id>) {
  const other = { ...id, [key]: key === 'attempt' ? 1 : key === 'head' ? 'b'.repeat(40) : key === 'repo' ? 'other/project' : '999' };
  cases.push(['wrong job receipt ' + key, { ...failure, identity: other }, 'unknown']);
  cases.push(['wrong report identity ' + key, { ...failure, report: { ...evidence, identity: other } }, 'unknown']);
}
assert.equal(cases.length, 26);
for (const [name, receipt, wanted] of cases) test('prototype parity: ' + name, () => {
  const out = diagnose(expected, receipt); assert.equal(out.classification, wanted);
  assert.equal(out.advisory, true); assert.equal(out.authenticityVerified, false);
});
const negatives: Array<[string, unknown]> = [
  ['wrong raw run', { ...failure, job: { ...failure.job, run_id: '999' } }],
  ['wrong raw head', { ...failure, job: { ...failure.job, head_sha: 'b'.repeat(40) } }],
  ['retained earlier attempt', { ...failure, job: { ...failure.job, run_attempt: 1 } }],
  ['unknown raw attempt', { ...failure, job: { ...failure.job, run_attempt: undefined } }],
  ['wrong raw job', { ...failure, job: { ...failure.job, id: '999' } }],
  ['mismatched raw URL', { ...failure, job: { ...failure.job, url: 'https://api.github.com/repos/other/project/actions/jobs/456' } }],
  ['mismatched artifact source', { ...failure, report: { ...evidence, source: base + '/actions/artifacts/777' } }],
  ['missing raw artifact', { ...failure, report: { ...evidence, artifact: undefined } }],
  ['artifact from another run', { ...failure, report: { ...evidence, artifact: { ...evidence.artifact, workflow_run: { ...evidence.artifact.workflow_run, id: '999' } } } }],
  ['artifact from prior attempt', { ...failure, report: { ...evidence, artifact: { ...evidence.artifact, workflow_run: { ...evidence.artifact.workflow_run, run_attempt: 1 } } } }],
  ['artifact from another job', { ...failure, report: { ...evidence, artifact: { ...evidence.artifact, workflow_run: { ...evidence.artifact.workflow_run, job_id: '987' } } } }],
  ['artifact from another head', { ...failure, report: { ...evidence, artifact: { ...evidence.artifact, workflow_run: { ...evidence.artifact.workflow_run, head_sha: 'b'.repeat(40) } } } }],
  ['mismatched digest', { ...failure, report: { ...evidence, sha256: 'b'.repeat(64) } }],
  ['incoherent summary', { ...failure, report: reportWith(conflict) }],
  ['self-attested evidence with no actual byte match', { ...failure, report: { ...evidence, sha256: 'b'.repeat(64), verified: true, complete: true } }],
  ['step success', { ...failure, job: { ...failure.job, steps: [{ ...failedStep, conclusion: 'success' }] } }],
  ['step did not start', { ...failure, job: { ...failure.job, steps: [{ ...failedStep, started_at: null }] } }],
  ['contradictory queued completed step', { ...queued, job: { ...queued.job, steps: [{ ...failedStep, started_at: null }] } }],
  ['contradictory queued runner allocated', { ...queued, job: { ...queued.job, runner_id: '10' } }],
];
for (const [name, receipt] of negatives) test('provenance refusal: ' + name, () => {
  const out = diagnose(expected, receipt);
  assert.equal(out.classification, 'unknown'); assert.equal(out.nativeReportObservation, null);
});
test('exact provider annotation source is advisory, mismatches suppressed', () => {
  const check = base + '/check-runs/456';
  const rec = { ...cancel, job: { ...cancel.job, check_run_url: check }, annotation: { identity: id, source: check + '/annotations', message: 'Neutral provider observation' } };
  assert.equal(diagnose(expected, rec).suppliedAnnotation?.message, 'Neutral provider observation');
  assert.equal(diagnose(expected, rec).cause, 'unknown');
  assert.equal(diagnose(expected, { ...rec, annotation: { ...rec.annotation, source: base + '/check-runs/789/annotations' } }).suppliedAnnotation, null);
  assert.equal(diagnose(expected, { ...rec, annotation: { ...rec.annotation, identity: { ...id, attempt: 1 } } }).suppliedAnnotation, null);
});
test('actual CLI uses local files, exposes coherent supplied report only, emits stable JSON and exit 0 for unknown', () => {
  const dir = mkdtempSync(join(tmpdir(), 'ci-diagnose-'));
  try {
    const e = join(dir, 'expected.json'), r = join(dir, 'receipt.json');
    writeFileSync(e, JSON.stringify(expected));
    const cli = resolve('dist/src/cli.js');
    const run = (...extra: string[]) => spawnSync(process.execPath, [cli, 'ci-diagnose', '--expected', e, '--receipt', r, '--json', ...extra],
      { encoding: 'utf8', cwd: dir, env: cleanEnv({ GITHUB_API_URL: 'https://invalid.invalid' }), timeout: 15000 });
    for (const [name, input, outcome] of [...cases, ...negatives.map(([n, v]): [string, unknown, string] => [n, v, 'unknown'])]) {
      writeFileSync(r, JSON.stringify(input));
      const result = run();
      assert.equal(result.status, 0, name + result.stderr);
      const parsed = JSON.parse(result.stdout);
      assert.equal(parsed.classification, outcome, name);
      assert.equal(parsed.advisory, true);
    }
    writeFileSync(r, JSON.stringify(failure));
    const good = run();
    assert.equal(good.stdout, run().stdout);
    const observation = JSON.parse(good.stdout);
    assert.equal(observation.nativeReportObservation.failedCases, 1);
    assert.equal(observation.nativeReportObservation.attributionVerified, false);
    assert.equal(observation.classification, 'unknown');
    const offset = { ...failure, job: { ...failure.job, steps: [{ ...failedStep, started_at: '2026-01-01T00:00:00.000-08:00' }] } };
    writeFileSync(r, JSON.stringify(offset));
    const validOffset = run();
    assert.equal(validOffset.status, 0);
    assert.equal(JSON.parse(validOffset.stdout).nativeReportObservation.failedCases, 1);
    const claimedBinding = { ...failure, report: { ...evidence, artifact: { ...evidence.artifact, workflow_run: { ...evidence.artifact.workflow_run, run_attempt: 2, job_id: '456' } } } };
    writeFileSync(r, JSON.stringify(claimedBinding));
    const stillUnknown = JSON.parse(run().stdout);
    assert.equal(stillUnknown.classification, 'unknown');
    assert.equal(stillUnknown.nativeReportObservation.attributionVerified, false);
    assert.equal(run('--bogus').status, 2);
    assert.equal(run('--expected', e).status, 2);
    for (const invalid of ['{', '{"schemaVersion":1,"schemaVersion":1}', '{"schemaVersion":1,"\\u0073chemaVersion":1}', JSON.stringify({ ...failure, schemaVersion: 2 }),
      JSON.stringify({ ...failure, identity: { ...id, attempt: 0 } }),
      JSON.stringify({ ...failure, job: { ...failure.job, steps: [{ ...failedStep, started_at: '2026-02-30T00:00:00Z' }] } }), ' '.repeat(2 * 1024 * 1024 + 1)]) {
      writeFileSync(r, invalid);
      const result = run(); assert.equal(result.status, 2); assert.equal(result.stdout, '');
    }
    // JavaScript '$' can match before a trailing newline and Date.parse
    // accepts 24:00 rollover; neither is valid normalized receipt shape.
    writeFileSync(e, JSON.stringify({ ...expected, identity: { ...id, job: id.job + '\n' } }));
    writeFileSync(r, JSON.stringify(queued));
    assert.equal(run().status, 2);
    writeFileSync(e, JSON.stringify(expected));
    writeFileSync(r, JSON.stringify({ ...queued, identity: { ...id, job: id.job + '\n' } }));
    assert.equal(run().status, 2);
    writeFileSync(r, JSON.stringify({ ...failure, job: { ...failure.job, steps: [{ ...failedStep, started_at: '2026-01-01T24:00:00Z' }] } }));
    assert.equal(run().status, 2);
    rmSync(r);
    assert.equal(run().status, 2);
    const help = spawnSync(process.execPath, [cli, 'help', 'ci-diagnose'], { encoding: 'utf8', env: cleanEnv(), timeout: 15000 });
    assert.equal(help.status, 0); assert.match(help.stdout, /ci-diagnose --expected/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
