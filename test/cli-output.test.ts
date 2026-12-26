import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Readable } from 'node:stream';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';

const cli = fileURLToPath(new URL('../src/cli.js', import.meta.url));
const count = 1200;
const criteria = Array.from({ length: count }, (_, i) => `Criterion ${i + 1} ${'detail '.repeat(132).trimEnd()}`);

async function collect(stream: Readable, slow: boolean): Promise<string> {
  if (slow) {
    // Wait for the first bytes, then let the producer fill the actual OS pipe.
    // Keep the stream in readable (not flowing) mode until collection starts,
    // including when the unpatched CLI exits while the pipe is backed up.
    let unhold = () => {};
    await new Promise<void>((resolve) => {
      const ready = () => resolve();
      stream.on('readable', ready);
      unhold = () => stream.off('readable', ready);
    });
    await delay(80);
    unhold();
  }
  const chunks: Buffer[] = [];
  for await (const chunk of stream) chunks.push(chunk as Buffer);
  return Buffer.concat(chunks).toString('utf8');
}

async function run(cwd: string, args: string[], slow?: 'out' | 'err', nodeArgs: string[] = []) {
  const child = spawn(process.execPath, [...nodeArgs, cli, ...args], { cwd, stdio: ['ignore', 'pipe', 'pipe'], timeout: 30_000 });
  const [[code, signal], stdout, stderr] = await Promise.all([
    once(child, 'close') as Promise<[number | null, NodeJS.Signals | null]>,
    collect(child.stdout, slow === 'out'),
    collect(child.stderr, slow === 'err'),
  ]);
  assert.equal(signal, null, stderr.slice(0, 1000));
  return { code, stdout, stderr };
}

test('check --json retains every record under stdout backpressure, with success and findings exits', { timeout: 60_000 }, async (t) => {
  const cwd = await mkdtemp(join(tmpdir(), 'okproof-cli-output-'));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  await mkdir(join(cwd, '.okproof'));
  await writeFile(join(cwd, '.okproof', '7.md'), `## #7 Pipe fixture\n${criteria.map((text) => `- [ ] ${text}`).join('\n')}\n`);
  await writeFile(join(cwd, 'issue.md'), '- [ ] Additional criterion\n');

  for (const code of [0, 1]) {
    const args = code === 1 ? ['--issue-body', 'issue.md'] : [];
    const r = await run(cwd, ['check', '--json', ...args], 'out');
    assert.equal(r.code, code, r.stderr);
    assert.equal(r.stderr, '');
    assert.ok(r.stdout.length > 1_000_000, `expected >1 MB of JSON, received ${r.stdout.length} bytes`);
    assert.ok(r.stdout.endsWith('}\n'), 'the complete JSON document ends with a newline');
    const doc = JSON.parse(r.stdout);
    assert.equal(doc.ok, code === 0);
    assert.deepEqual(doc.dirs[0].proofs[0].criteria.map((item: { text: string }) => item.text), criteria);
    if (code === 1) assert.deepEqual(doc.drift.onlyInProof, criteria);
  }
});

test('JSON commands retain stderr findings and distinguish structured usage and read errors [okproof:124.1]', { timeout: 60_000 }, async (t) => {
  const cwd = await mkdtemp(join(tmpdir(), 'okproof-cli-errors-'));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  await mkdir(join(cwd, '.okproof'));
  await writeFile(join(cwd, '.okproof', '7.md'), `## #7 Pipe fixture\n${criteria.map((text) => `- [ ] ${text}`).join('\n')}\n`);
  await writeFile(join(cwd, 'issue.md'), '- [ ] Additional criterion\n');

  const findings = await run(cwd, ['check', '--issue-body', 'issue.md'], 'err');
  assert.equal(findings.code, 1);
  const prefix = '  in the proof file, missing from the issue: ';
  const reported = findings.stderr.split('\n').filter((line) => line.startsWith(prefix)).map((line) => line.slice(prefix.length));
  assert.equal(reported.length, count, `expected ${count} stderr findings, received ${reported.length}`);
  assert.deepEqual(reported, criteria);

  const usage = await run(cwd, ['check', '--json', '--unknown-flag']);
  assert.equal(usage.code, 2);
  assert.equal(usage.stderr, '');
  const usagePacket = JSON.parse(usage.stdout);
  assert.equal(usagePacket.error.code, 'usage_error');
  assert.match(usagePacket.error.message, /Unknown option --unknown-flag/);
  const failure = await run(cwd, ['check', '--json', '--issue-body', 'not-a-file.md']);
  assert.equal(failure.code, 2);
  assert.equal(failure.stderr, '');
  const failurePacket = JSON.parse(failure.stdout);
  assert.equal(failurePacket.error.code, 'read_error');
  assert.match(failurePacket.error.message, /ENOENT.*not-a-file\.md/);
  const gate = await run(cwd, ['gate', '--results', 'missing.xml', '--json']);
  assert.equal(gate.code, 2);
  assert.equal(gate.stderr, '');
  assert.equal(JSON.parse(gate.stdout).error.code, 'read_error');
  const notFound = await run(cwd, ['explain', 'missing.1', '--json']);
  assert.equal(notFound.code, 2);
  assert.equal(notFound.stderr, '');
  assert.equal(JSON.parse(notFound.stdout).error.code, 'usage_error');
});

test('check --json distinguishes skipped proof files from structured errors on exit 2', async (t) => {
  const cwd = await mkdtemp(join(tmpdir(), 'okproof-skipped-proof-json-'));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  await mkdir(join(cwd, '.okproof'));
  await writeFile(join(cwd, '.okproof', '7.md'), '## #7 Proof fixture\n- [ ] One criterion\n');
  const success = await run(cwd, ['check', '--json']);
  assert.equal(success.code, 0);
  assert.equal(success.stderr, '');
  assert.equal(JSON.parse(success.stdout).dirs[0].proofs.length, 1);

  // An ordinary directory with a proof filename is skipped on every platform.
  await mkdir(join(cwd, '.okproof', '8.md'));
  const skipped = await run(cwd, ['check', '--json']);
  assert.equal(skipped.code, 2);
  assert.equal(skipped.stdout, '', 'a skipped proof must not emit a partial or structured document');
  assert.match(skipped.stderr, /8\.md": not read, it is not a regular file\./);

  const usage = await run(cwd, ['check', '--json', '--unknown-flag']);
  assert.equal(usage.code, 2);
  assert.equal(usage.stderr, '');
  assert.equal(JSON.parse(usage.stdout).error.code, 'usage_error');
});

test('explicit command-first JSON and the default check keep their invocation boundaries', async (t) => {
  const cwd = await mkdtemp(join(tmpdir(), 'okproof-command-forms-'));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  await mkdir(join(cwd, '.okproof'));
  await writeFile(join(cwd, '.okproof', '7.md'), '## #7 Command fixture\n- [ ] One criterion\n');
  const implicit = await run(cwd, []);
  const explicit = await run(cwd, ['check']);
  assert.equal(implicit.code, 0);
  assert.deepEqual(implicit, explicit);
  const json = await run(cwd, ['check', '--json']);
  assert.equal(json.code, 0);
  assert.equal(json.stderr, '');
  assert.equal(JSON.parse(json.stdout).command, 'check');
  for (const args of [['--json'], ['--json', 'check']]) {
    const invalid = await run(cwd, args);
    assert.equal(invalid.code, 2);
    assert.equal(invalid.stdout, '');
    assert.match(invalid.stderr, /Unknown command "--json"/);
  }
});

test('early help, version and usage errors wait for queued output', { timeout: 60_000 }, async (t) => {
  const cwd = await mkdtemp(join(tmpdir(), 'okproof-cli-early-output-'));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  const preload = join(cwd, 'queue-output.mjs');
  const prefix = 'x'.repeat(1_000_000);
  const cases: { args: string[]; code: number; stream: 'out' | 'err' }[] = [
    { args: ['--help'], code: 0, stream: 'out' },
    { args: ['help', 'gate'], code: 0, stream: 'out' },
    { args: ['--version'], code: 0, stream: 'out' },
    { args: ['lint', '--max-claims=0'], code: 2, stream: 'err' },
  ];
  for (const { args, code, stream } of cases) {
    const original = await run(cwd, args);
    const name = stream === 'out' ? 'stdout' : 'stderr';
    await writeFile(preload, `process.${name}.write('x'.repeat(1_000_000));\n`);
    const buffered = await run(cwd, args, stream, ['--import', pathToFileURL(preload).href]);
    assert.equal(buffered.code, code, buffered.stderr.slice(-1000));
    assert.equal(buffered[name].length, prefix.length + original[name].length);
    assert.ok(buffered[name].startsWith(prefix));
    assert.equal(buffered[name].slice(prefix.length), original[name]);
  }
});

test('closed stdout with no pending bytes cannot produce a successful exit', async (t) => {
  const cwd = await mkdtemp(join(tmpdir(), 'okproof-cli-closed-output-'));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  const preload = join(cwd, 'closed-output.mjs');
  await writeFile(preload, "import { PassThrough } from 'node:stream'; const failed = new PassThrough(); failed.on('error', () => {}); failed.destroy(new Error('injected output failure')); Object.defineProperty(process, 'stdout', { value: failed });\n");
  const result = await run(cwd, ['--version'], undefined, ['--import', pathToFileURL(preload).href]);
  assert.equal(result.code, 2, result.stderr);
  assert.match(result.stderr, /could not finish writing command output/);
});
