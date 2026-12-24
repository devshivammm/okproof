// Manual tester evidence (WP-14): record format, digest binding, optional ssh signature, ledger levels and the gate.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { cleanEnv } from './helpers/clean-env.js';
import { addManualRecord, readManualEvidence, recordDigest, type ManualFile } from '../src/manual-evidence.js';
import { gradeEvidence } from '../src/evidence.js';
import { buildLedger, parseLedgerText } from '../src/ledger.js';
import { evaluateGate } from '../src/gate.js';
import { parseProof } from '../src/proof.js';
import { policyFromEnv } from '../src/policy.js';
import { parseGateArgs } from '../src/trust.js';
import { criteriaHash } from '../src/verify/ledger.js';
import type { TestOutcome } from '../src/ledger.js';

const cli = fileURLToPath(new URL('../src/cli.js', import.meta.url));
const PROOF = '## #9 Manual\n- [ ] {#look} The blue swatch is visible\n- [ ] {#api} The API answers\n';
const BUILD = 'a'.repeat(40);
const haveSsh = spawnSync('ssh-keygen', ['-Y', 'sign'], { encoding: 'utf8' }).error === undefined;
const skipSsh = haveSsh ? false : 'ssh-keygen is not installed';

async function setup(): Promise<{ dir: string; proof: ReturnType<typeof parseProof> }> {
  const dir = await mkdtemp(join(tmpdir(), 'okproof-manual-'));
  await writeFile(join(dir, '9.md'), PROOF);
  return { dir, proof: parseProof(PROOF) };
}

async function keypair(dir: string, name: string): Promise<{ key: string; pub: string }> {
  const key = join(dir, name);
  const r = spawnSync('ssh-keygen', ['-t', 'ed25519', '-N', '', '-q', '-f', key, '-C', name], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  return { key, pub: (await readFile(`${key}.pub`, 'utf8')).trim() };
}

const base = (dir: string, proof: ReturnType<typeof parseProof>) => ({ dir, proof, criterion: '9.look', tester: 'alice@example.com', result: 'pass' as const, build: BUILD, date: '2026-12-01' });
const read = (dir: string, proof: ReturnType<typeof parseProof>, extra: object = {}) => readManualEvidence(dir, proof, { commits: [], now: new Date('2026-12-10T00:00:00Z'), ...extra });

// Use the documented limit rather than the implementation constant so a changed cap cannot
// silently change these contract tests.
const HISTORY_CAPACITY = 1000;

async function writeHistory(dir: string, proof: ReturnType<typeof parseProof>, count: number): Promise<string> {
  const hash = criteriaHash(proof);
  const records = Array.from({ length: count }, (_, i) => {
    const record = { criterion: '9.look', tester: `tester-${i}`, date: '2026-12-01', build: BUILD, result: 'pass' as const };
    return { ...record, sha256: recordDigest(record, hash) };
  });
  const path = join(dir, 'manual-9.json');
  const doc: ManualFile = { schemaVersion: 1, issue: '9', criteriaHash: hash, records };
  await writeFile(path, JSON.stringify(doc, null, 2) + '\n');
  return path;
}

test('manual history accepts an append to capacity and rejects the next append without writing', async () => {
  const { dir, proof } = await setup();
  try {
    const path = await writeHistory(dir, proof, HISTORY_CAPACITY - 1);
    await addManualRecord({ ...base(dir, proof), date: '2026-12-09' });
    const before = await readFile(path);
    assert.equal((JSON.parse(before.toString()) as ManualFile).records.length, HISTORY_CAPACITY);
    const atCapacity = await read(dir, proof);
    assert.deepEqual(atCapacity.problems, []);
    assert.equal(atCapacity.evidence.get('9.look')?.tester, 'alice@example.com');

    await assert.rejects(
      addManualRecord({ ...base(dir, proof), tester: 'another-tester' }),
      /manual-9\.json.*1000.*archive/i,
    );
    assert.deepEqual(await readFile(path), before);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('manual history still permits a replacement and its expiry advisory at capacity', async () => {
  const { dir, proof } = await setup();
  try {
    const path = await writeHistory(dir, proof, HISTORY_CAPACITY);
    await addManualRecord({ ...base(dir, proof), tester: 'tester-0', result: 'fail', expires: '2026-12-11' });
    const doc = JSON.parse(await readFile(path, 'utf8')) as ManualFile;
    assert.equal(doc.records.length, HISTORY_CAPACITY);
    assert.equal(doc.records.filter((r) => r.tester === 'tester-0').length, 1);

    const checked = await read(dir, proof, { warnExpiryDays: 1 });
    assert.deepEqual(checked.problems, []);
    assert.equal(checked.evidence.get('9.look')?.result, 'fail');
    assert.equal(checked.evidence.get('9.look')?.signed, false);
    assert.equal(checked.expiryDates.get('9.look'), '2026-12-11');
    assert.match(checked.notes.join('\n'), /9\.look expires on 2026-12-11 \(in 1 day, UTC\)/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('an oversized legacy manual history is diagnosed without selecting or rewriting records', async () => {
  const { dir, proof } = await setup();
  try {
    const path = await writeHistory(dir, proof, HISTORY_CAPACITY + 1);
    const before = await readFile(path);
    const checked = await read(dir, proof);
    assert.equal(checked.present, true);
    assert.equal(checked.evidence.size, 0);
    assert.equal(checked.expiryDates.size, 0);
    assert.equal(checked.problems.length, 1);
    assert.match(checked.problems[0]!, /manual-9\.json.*1001.*1000.*archive/i);

    const cliCheck = spawnSync(process.execPath, [cli, 'manual', 'check', dir], { encoding: 'utf8', env: cleanEnv({}) });
    assert.equal(cliCheck.status, 1, cliCheck.stderr);
    assert.match(cliCheck.stdout, /PROBLEM: manual-9\.json.*1001.*1000.*archive/i);

    const outcomes: TestOutcome[] = ['look', 'api'].map((id) => ({ title: `passed [okproof:9.${id}]`, status: 'passed', assertions: 2 }));
    const ledgers = [buildLedger(proof, outcomes)];
    assert.equal((await evaluateGate(dir, { ledgers })).ok, true);
    const accepting = await evaluateGate(dir, { ledgers, acceptManual: true });
    assert.equal(accepting.ok, false);
    assert.match(accepting.problems.join('\n'), /manual-9\.json.*1001.*1000.*archive/i);

    await assert.rejects(
      addManualRecord({ ...base(dir, proof), tester: 'tester-0' }),
      /manual-9\.json.*1001.*1000.*archive/i,
    );
    assert.deepEqual(await readFile(path), before);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('a stale oversized history is ignored when a gate accepts manual evidence', async () => {
  const { dir, proof } = await setup();
  try {
    await writeHistory(dir, proof, HISTORY_CAPACITY + 1);
    const current = PROOF.replace('The blue swatch is visible', 'The blue swatch is hidden');
    await writeFile(join(dir, '9.md'), current);
    const changed = parseProof(current);
    assert.notEqual(criteriaHash(changed), criteriaHash(proof), 'the fixture must act on changed criteria');
    const checked = await read(dir, changed);
    assert.equal(checked.present, true);
    assert.equal(checked.evidence.size, 0);
    assert.deepEqual(checked.problems, []);
    assert.match(checked.notes.join('\n'), /criteriaHash does not match/);

    const outcomes: TestOutcome[] = ['look', 'api'].map((id) => ({ title: `passed [okproof:9.${id}]`, status: 'passed', assertions: 2 }));
    const gate = await evaluateGate(dir, { ledgers: [buildLedger(changed, outcomes)], acceptManual: true });
    assert.equal(gate.ok, true, gate.problems.join('\n'));
    assert.match(gate.notes.join('\n'), /criteriaHash does not match/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('adding fresh manual evidence replaces a stale oversized history', async () => {
  const { dir, proof } = await setup();
  try {
    const path = await writeHistory(dir, proof, HISTORY_CAPACITY + 1);
    const changed = parseProof(PROOF.replace('The blue swatch is visible', 'The blue swatch is hidden'));
    assert.notEqual(criteriaHash(changed), criteriaHash(proof), 'the fixture must act on changed criteria');
    const added = await addManualRecord(base(dir, changed));
    const doc = JSON.parse(await readFile(path, 'utf8')) as ManualFile;
    assert.equal(doc.criteriaHash, criteriaHash(changed));
    assert.deepEqual(doc.records, [added]);
    const checked = await read(dir, changed);
    assert.deepEqual(checked.problems, []);
    assert.equal(checked.evidence.get('9.look')?.tester, added.tester);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('an unsigned record is read as E1 evidence bound to the criterion, tester and date', async () => {
  const { dir, proof } = await setup();
  try {
    const rec = await addManualRecord({ ...base(dir, proof), notes: 'viewed on screen' });
    assert.equal(rec.sha256, recordDigest({ criterion: '9.look', tester: 'alice@example.com', date: '2026-12-01', build: BUILD, result: 'pass', notes: 'viewed on screen' }, criteriaHash(proof)));
    const file = JSON.parse(await readFile(join(dir, 'manual-9.json'), 'utf8')) as ManualFile;
    assert.equal(file.criteriaHash, criteriaHash(proof));
    const m = await read(dir, proof);
    assert.deepEqual(m.problems, []);
    assert.deepEqual(m.evidence.get('9.look'), { tester: 'alice@example.com', date: '2026-12-01', result: 'pass', signed: false, notes: 'viewed on screen' });
    assert.equal(gradeEvidence({ id: '9.look', base: 'untested', tests: [], weak: [], adversarial: { manual: m.evidence.get('9.look') } }).level, 1);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('an edited record, stale criteria, an expired record and another build are all refused', async () => {
  const { dir, proof } = await setup();
  try {
    await addManualRecord({ ...base(dir, proof), expires: '2026-12-05' });
    assert.match((await read(dir, proof)).notes.join('\n'), /expired on 2026-12-05/);
    await addManualRecord({ ...base(dir, proof), date: '2026-12-02' });
    // Another build than the commit under test.
    assert.match((await read(dir, proof, { commits: ['b'.repeat(40)] })).notes.join('\n'), /not the commit under test/);
    assert.equal((await read(dir, proof, { commits: [BUILD] })).evidence.size, 1);
    // Edited after it was recorded: fail to pass flips are caught by the sha256.
    const path = join(dir, 'manual-9.json');
    const file = JSON.parse(await readFile(path, 'utf8')) as ManualFile;
    file.records[1]!.tester = 'mallory@example.com';
    await writeFile(path, JSON.stringify(file));
    const edited = await read(dir, proof);
    assert.match(edited.problems.join('\n'), /sha256 does not match/);
    // Criteria text changed: the whole file is void, with a note, not a pass.
    const changed = parseProof(PROOF.replace('is visible', 'is hidden'));
    const stale = await read(dir, changed);
    assert.equal(stale.evidence.size, 0);
    assert.match(stale.notes.join('\n'), /criteriaHash does not match/);
    // Malformed and unknown-criterion records.
    await writeFile(path, JSON.stringify({ schemaVersion: 1, issue: '9', criteriaHash: criteriaHash(proof), records: [{ criterion: '9.look' }, { ...file.records[0], criterion: '9.nope' }] }));
    const bad = await read(dir, proof);
    assert.match(bad.problems.join('\n'), /malformed/);
    assert.match(bad.notes.join('\n'), /not in the proof file/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('the latest record wins, and a failure wins on the same day', async () => {
  const { dir, proof } = await setup();
  try {
    await addManualRecord({ ...base(dir, proof), date: '2026-12-01' });
    await addManualRecord({ ...base(dir, proof), date: '2026-12-03', result: 'fail', tester: 'bob@example.com' });
    assert.equal((await read(dir, proof)).evidence.get('9.look')!.result, 'fail');
    await addManualRecord({ ...base(dir, proof), date: '2026-12-03', result: 'pass', tester: 'carol@example.com' });
    assert.equal((await read(dir, proof)).evidence.get('9.look')!.result, 'fail');
    await addManualRecord({ ...base(dir, proof), date: '2026-12-04', result: 'pass' });
    assert.equal((await read(dir, proof)).evidence.get('9.look')!.result, 'pass');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('a signed record verifies against testers.json and counts as E2; a forged or foreign one does not', { skip: skipSsh }, async () => {
  const { dir, proof } = await setup();
  try {
    const alice = await keypair(dir, 'alice');
    const mallory = await keypair(dir, 'mallory');
    await writeFile(join(dir, 'testers.json'), JSON.stringify({ testers: [{ name: 'alice@example.com', publicKey: alice.pub }] }));
    const rec = await addManualRecord({ ...base(dir, proof), signKey: alice.key });
    assert.match(rec.signature!, /BEGIN SSH SIGNATURE/);
    const ok = await read(dir, proof);
    assert.deepEqual(ok.problems, []);
    assert.equal(ok.evidence.get('9.look')!.signed, true);
    assert.equal(gradeEvidence({ id: '9.look', base: 'untested', tests: [], weak: [], adversarial: { manual: ok.evidence.get('9.look'), verified: true, byChange: true } }).level, 2, 'manual evidence never passes E2');

    // Signed by a key that is not Alice's: refused, not downgraded.
    await rm(join(dir, 'manual-9.json'));
    await addManualRecord({ ...base(dir, proof), signKey: mallory.key });
    const forged = await read(dir, proof);
    assert.equal(forged.evidence.size, 0);
    assert.match(forged.problems.join('\n'), /signature does not verify for alice@example.com/);

    // A tester who is not listed: the signature cannot be checked, so the record is unsigned (E1).
    await rm(join(dir, 'manual-9.json'));
    await addManualRecord({ ...base(dir, proof), tester: 'bob@example.com', signKey: mallory.key });
    const stranger = await read(dir, proof);
    assert.equal(stranger.evidence.get('9.look')!.signed, false);
    assert.match(stranger.notes.join('\n'), /bob@example.com is not listed in testers.json/);

    // A signature copied onto another record's digest does not verify.
    await rm(join(dir, 'manual-9.json'));
    const a = await addManualRecord({ ...base(dir, proof), signKey: alice.key });
    const path = join(dir, 'manual-9.json');
    const file = JSON.parse(await readFile(path, 'utf8')) as ManualFile;
    const other = await addManualRecord({ ...base(dir, proof), criterion: '9.api' });
    const f2 = JSON.parse(await readFile(path, 'utf8')) as ManualFile;
    f2.records = f2.records.map((r) => (r.criterion === '9.api' ? { ...r, signature: a.signature } : r));
    await writeFile(path, JSON.stringify(f2));
    void file;
    void other;
    const moved = await read(dir, proof);
    assert.match(moved.problems.join('\n'), /9\.api.*signature does not verify/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('without ssh-keygen a signed record counts as unsigned, and signing says why it cannot', async () => {
  const { dir, proof } = await setup();
  try {
    await addManualRecord({ ...base(dir, proof) });
    const path = join(dir, 'manual-9.json');
    const file = JSON.parse(await readFile(path, 'utf8')) as ManualFile;
    file.records[0]!.signature = '-----BEGIN SSH SIGNATURE-----\nAAAA\n-----END SSH SIGNATURE-----';
    await writeFile(path, JSON.stringify(file));
    await writeFile(join(dir, 'testers.json'), JSON.stringify({ testers: [{ name: 'alice@example.com', publicKey: 'ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIOnotarealkeyatallxxxxxxxxxxxxxxxxxxxxxxxxxxxxx' }] }));
    const m = await read(dir, proof, { sshKeygen: 'okproof-no-such-ssh-keygen' });
    assert.equal(m.evidence.get('9.look')!.signed, false);
    assert.match(m.notes.join('\n'), /ssh-keygen is not installed/);
    await assert.rejects(addManualRecord({ ...base(dir, proof), signKey: join(dir, 'key'), sshKeygen: 'okproof-no-such-ssh-keygen' }), /not installed/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('ledger: a criterion with no test rests on the record; E1 unsigned, E2 signed, a failure fails it, never E3', () => {
  const proof = parseProof('## #9 M\n- [ ] {#a} manual one\n- [ ] {#b E1} manual two\n- [ ] {#c} has a test\n');
  const outcomes: TestOutcome[] = [{ title: 'c [okproof:9.c]', status: 'passed', assertions: 2 }];
  const unsigned = { tester: 'a@x', date: '2026-12-01', result: 'pass' as const, signed: false };
  const signed = { ...unsigned, signed: true };
  const adv = new Map([['9.a', { manual: unsigned }], ['9.b', { manual: unsigned }], ['9.c', { manual: signed }]]);
  const l = buildLedger(proof, outcomes, { adversarial: adv });
  const by = Object.fromEntries(l.entries.map((e) => [e.id, e]));
  assert.equal(by['9.a']!.verdict, 'insufficient', 'unsigned is E1, below the default E2');
  assert.equal(by['9.a']!.level, 1);
  assert.match(by['9.a']!.gaps![0]!, /sign the manual record/);
  assert.equal(by['9.b']!.verdict, 'met', 'the proof line asked only for E1');
  assert.deepEqual(by['9.b']!.manual, unsigned);
  assert.equal(by['9.c']!.manual, undefined, 'a criterion with a test ignores a manual record');
  const l2 = buildLedger(proof, outcomes, { adversarial: new Map([['9.a', { manual: signed, verified: true }]]), minLevel: 3 });
  assert.equal(l2.entries[0]!.level, 2);
  assert.equal(l2.entries[0]!.verdict, 'insufficient');
  assert.match(l2.entries[0]!.gaps![0]!, /capped at E2/);
  const failed = buildLedger(proof, outcomes, { adversarial: new Map([['9.a', { manual: { ...signed, result: 'fail' as const } }]]) });
  assert.equal(failed.entries[0]!.verdict, 'failed');
  assert.equal(parseLedgerText(JSON.stringify(l)).ok, true);
  const bad = JSON.parse(JSON.stringify(l));
  bad.entries[0].manual = { tester: 'a' };
  assert.equal(parseLedgerText(JSON.stringify(bad)).ok, false);
});

test('gate: records count only under the policy flag, and a forged record fails the gate', async () => {
  const { dir, proof } = await setup();
  try {
    await writeFile(join(dir, '9.md'), '## #9 Manual\n- [ ] {#look E1} The blue swatch is visible\n');
    const p1 = parseProof('## #9 Manual\n- [ ] {#look E1} The blue swatch is visible\n');
    void proof;
    await addManualRecord({ dir, proof: p1, criterion: '9.look', tester: 'alice@example.com', result: 'pass', build: BUILD, date: '2026-12-01' });
    const ledgers = (accept: boolean) => [buildLedger(p1, [], { adversarial: accept ? new Map([['9.look', { manual: { tester: 'alice@example.com', date: '2026-12-01', result: 'pass' as const, signed: false } }]]) : undefined })];
    const off = await evaluateGate(dir, { ledgers: ledgers(false) });
    assert.equal(off.ok, false);
    assert.match(off.notes.join('\n'), /manual evidence is not accepted here/);
    const on = await evaluateGate(dir, { ledgers: ledgers(true), acceptManual: true });
    assert.equal(on.ok, true, on.problems.join('\n'));
    const path = join(dir, 'manual-9.json');
    const file = JSON.parse(await readFile(path, 'utf8')) as ManualFile;
    file.records[0]!.result = 'pass';
    file.records[0]!.date = '2026-12-02';
    await writeFile(path, JSON.stringify(file));
    const forged = await evaluateGate(dir, { ledgers: ledgers(true), acceptManual: true });
    assert.equal(forged.ok, false);
    assert.match(forged.problems.join('\n'), /sha256 does not match/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('the policy and gate arguments know the manual flag', () => {
  assert.equal(policyFromEnv({}).acceptManual, false);
  assert.equal(policyFromEnv({ OKPROOF_ACCEPT_MANUAL: '1' }).acceptManual, true);
  assert.equal(parseGateArgs(['--accept-manual']).acceptManual, true);
});

test('okproof manual add and check, then gate --accept-manual, end to end', async () => {
  const root = await mkdtemp(join(tmpdir(), 'okproof-manual-cli-'));
  const env = cleanEnv({});
  delete env.GITHUB_ACTIONS;
  delete env.OKPROOF_ACCEPT_MANUAL;
  delete env.OKPROOF_EXPECT_COMMIT;
  const run = (...args: string[]) => {
    const r = spawnSync(process.execPath, [cli, ...args], { cwd: root, env, encoding: 'utf8' });
    return { status: r.status, out: `${r.stdout}${r.stderr}` };
  };
  try {
    await writeFile(join(root, 'results.xml'), '<testsuite><testcase name="api [okproof:9.api]"/></testsuite>');
    await mkdir(join(root, '.okproof'));
    await writeFile(join(root, '.okproof', '9.md'), '## #9 Manual\n- [ ] {#look E1} The blue swatch is visible\n- [ ] {#api E1} The API answers\n');
    const before = run('gate', '--results', 'results.xml', '.okproof');
    assert.equal(before.status, 1, before.out);
    assert.match(before.out, /9\.look is untested/);
    const added = run('manual', 'add', '--issue', '9', '--criterion', 'look', '--tester', 'alice@example.com', '--result', 'pass', '--build', BUILD, '--date', '2026-12-01', '.okproof');
    assert.equal(added.status, 0, added.out);
    assert.match(added.out, /unsigned: counts as E1/);
    assert.equal(run('gate', '--results', 'results.xml', '.okproof').status, 1, 'ignored without the policy flag');
    const on = run('gate', '--results', 'results.xml', '--accept-manual', '.okproof');
    assert.equal(on.status, 0, on.out);
    const viaEnv = spawnSync(process.execPath, [cli, 'gate', '--results', 'results.xml', '.okproof'], { cwd: root, env: { ...env, OKPROOF_ACCEPT_MANUAL: '1' }, encoding: 'utf8' });
    assert.equal(viaEnv.status, 0, viaEnv.stdout + viaEnv.stderr);
    const checked = run('manual', 'check', '.okproof');
    assert.equal(checked.status, 0, checked.out);
    assert.match(checked.out, /9\.look {2}pass {2}by alice@example\.com on 2026-12-01 {2}unsigned \(E1\)/);
    const wrong = run('manual', 'add', '--issue', '9', '--criterion', 'nope', '--tester', 'a', '--result', 'pass', '--build', BUILD, '.okproof');
    assert.equal(wrong.status, 2);
    assert.match(wrong.out, /not in the proof file/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('manual signing key paths resolve from the caller and preserve verification', { skip: skipSsh }, async () => {
  const root = await mkdtemp(join(tmpdir(), 'okproof-manual-key-path-'));
  try {
    const dir = join(root, '.okproof');
    const keys = join(root, 'fixture keys');
    const signingTemp = join(root, 'signing temp');
    await mkdir(dir);
    await mkdir(keys);
    await mkdir(signingTemp);
    await writeFile(join(dir, '9.md'), PROOF);
    const { key, pub } = await keypair(keys, 'synthetic');
    await writeFile(join(dir, 'testers.json'), JSON.stringify({ testers: [{ name: 'local-demo', publicKey: pub }] }));
    const env = { ...cleanEnv({}), TMPDIR: signingTemp, TEMP: signingTemp, TMP: signingTemp };
    const args = ['manual', 'add', '--issue', '9', '--criterion', 'look', '--tester', 'local-demo', '--result', 'pass', '--build', BUILD, '--date', '2026-12-01', '--sign-key'];
    const run = (...a: string[]) => spawnSync(process.execPath, [cli, ...a], { cwd: root, env, encoding: 'utf8' });
    const record = join(dir, 'manual-9.json');
    const invalid = run(...args, join('fixture keys', 'missing'));
    assert.equal(invalid.status, 2, invalid.stderr);
    await assert.rejects(readFile(record), { code: 'ENOENT' });
    assert.deepEqual(await readdir(signingTemp), []);
    const relative = run(...args, join('fixture keys', 'synthetic'));
    assert.equal(relative.status, 0, relative.stderr);
    const first = JSON.parse(await readFile(record, 'utf8')) as ManualFile;
    assert.match(first.records[0]!.signature!, /BEGIN SSH SIGNATURE/);
    const checked = run('manual', 'check');
    assert.equal(checked.status, 0, checked.stderr);
    assert.match(checked.stdout, /9\.look .*signed \(E2\)/);
    assert.deepEqual(await readdir(signingTemp), []);
    const absolute = run(...args, key);
    assert.equal(absolute.status, 0, absolute.stderr);
    const second = JSON.parse(await readFile(record, 'utf8')) as ManualFile;
    assert.equal(second.records.length, 1);
    assert.equal(second.records[0]!.sha256, first.records[0]!.sha256);
    const rechecked = run('manual', 'check');
    assert.equal(rechecked.status, 0, rechecked.stderr);
    assert.match(rechecked.stdout, /9\.look .*signed \(E2\)/);
    assert.deepEqual(await readdir(signingTemp), []);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('a pull request that changes testers.json is flagged like quarantine.json', async () => {
  const { diffProofSideFiles } = await import('../src/criteria-diff.js');
  const { gitAvailable } = await import('../src/worktree.js');
  if (!gitAvailable()) return;
  const root = await mkdtemp(join(tmpdir(), 'okproof-testers-'));
  const env = cleanEnv({ GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.com', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.com', GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null' });
  const git = (...a: string[]): string => {
    const r = spawnSync('git', ['-c', 'commit.gpgsign=false', ...a], { cwd: root, encoding: 'utf8', env });
    assert.equal(r.status, 0, r.stderr);
    return r.stdout.trim();
  };
  try {
    await mkdir(join(root, '.okproof'));
    await writeFile(join(root, '.okproof', 'testers.json'), '{"testers":[]}');
    git('init', '-q');
    git('add', '-A');
    git('commit', '-q', '-m', 'base');
    const baseSha = git('rev-parse', 'HEAD');
    assert.deepEqual(await diffProofSideFiles(root, '.okproof', baseSha), []);
    await writeFile(join(root, '.okproof', 'testers.json'), '{"testers":[{"name":"me","publicKey":"ssh-ed25519 AAAA"}]}');
    git('add', '-A');
    git('commit', '-q', '-m', 'head');
    const changes = await diffProofSideFiles(root, '.okproof', baseSha);
    assert.deepEqual(changes.map((c) => c.kind), ['testers-changed']);
    assert.equal(changes[0]!.weakens, true);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
