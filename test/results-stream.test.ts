import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { mkdtemp, rm, writeFile, stat, readFile } from 'node:fs/promises';
import { closeSync, openSync, writeSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseJUnit, MAX_RESULTS_BYTES } from '../src/junit.js';
import { parseCTRF } from '../src/ctrf.js';
import { inspectCtrf, inspectJUnit } from '../src/results-meta.js';
import { readResultsFile } from '../src/results-file.js';
import { loadResults } from '../src/results-merge.js';
import { CtrfScanner, JUnitReducer, streamKind, streamResultsFile, streamResultsIfLarge } from '../src/results-stream.js';

const JUNIT_DOCS: string[] = [
  `<testsuite tests="1"><testcase assertions="1" name="business metadata"><properties><property name="partial" value="true"/></properties></testcase></testsuite>`,
  `<testsuite tests="1"><properties><property name="aborted" value="true"/></properties><testcase name="run marker"/></testsuite>`,
  `<?xml version="1.0" encoding="UTF-8"?><testsuites tests="3"><testsuite name="s" tests="3" file="a/b.spec.ts"><testcase name="a [okproof:1.1]" classname="C" time="1.5"/><testcase name="b [okproof:1.2]"><failure message="x > y">stack &lt;trace&gt;</failure><system-out><![CDATA[<failure/> <testcase name="fake"/> ]] ]]></system-out></testcase><testcase name="c" assertions="4"><skipped/></testcase></testsuite></testsuites>`,
  `<?xml version="1.0"?><!DOCTYPE testsuites [<!ENTITY x "<testcase name='bad'/>">]><?pi <testcase name="pi"/> ?><!-- <testcase name="ghost"/> --><ns:testsuites xmlns:ns="u"><ns:testsuite name='q "x"'><ns:testcase name="one > two / three" classname="x/y>z"><flakyFailure message="m"/></ns:testcase><testcase name="é ✓ 😀 [okproof:2.1]"><error/></testcase></ns:testsuite></ns:testsuites>`,
  `<testsuite name="outer"><properties><property name="okproof.commit" value="abc1234"/><property name="okproof.url" value="http://x"/></properties><testsuite name="inner" aborted="true"><testcase name="t1"><properties><property name="rerun" value="2"/></properties></testcase><testcase name="t1"><failure/></testcase><testcase name="t1"/><testcase name="open one"><system-out>text with a < b and c > d</system-out>`,
  `<testsuites><testsuite name="a"><testcase name="x"/><testcase name="y"></testsuite><testsuite name="b" tests="1"><testcase name="z" time="2"><rerunFailure/><failure/></testcase></testsuite></testsuites>`,
  `<testsuite name="odd"><testcase name="m<n" /><testcase name="a" b="1"><system-err><![CDATA[x]]></system-err></testcase><testcase name="q"/></testsuite><!-- unterminated comment <testcase name="no"/>`,
  `<testsuite name="trail"><testcase name="a"/><testcase name="b" extra="unterminated `,
];

const sameJUnit = (xml: string, cuts: number[]): void => {
  const r = new JUnitReducer();
  let from = 0;
  for (const c of cuts) {
    r.feed(xml.slice(from, c), false);
    from = c;
  }
  r.feed(xml.slice(from), true);
  const reduced = r.text();
  assert.deepEqual(parseJUnit(reduced), parseJUnit(xml), `outcomes differ for cuts ${cuts.join(',')}`);
  assert.deepEqual(inspectJUnit(reduced), inspectJUnit(xml), `meta differs for cuts ${cuts.join(',')}`);
};

test('junit reducer: same outcomes and meta as the whole document, split at every position', () => {
  for (const xml of JUNIT_DOCS) {
    sameJUnit(xml, []);
    for (let c = 1; c < xml.length; c++) sameJUnit(xml, [c]);
    // One character at a time.
    sameJUnit(xml, Array.from({ length: xml.length - 1 }, (_, k) => k + 1));
  }
});

test('junit reducer: random multi-way splits agree too', () => {
  let seed = 7;
  const rnd = (): number => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff;
  for (const xml of JUNIT_DOCS) {
    for (let k = 0; k < 40; k++) {
      const cuts = new Set<number>();
      const parts = 1 + Math.floor(rnd() * 8);
      for (let p = 0; p < parts; p++) cuts.add(1 + Math.floor(rnd() * (xml.length - 1)));
      sameJUnit(xml, [...cuts].sort((a, b) => a - b));
    }
  }
});

test('junit reducer drops text and system-out, so its output stays small', () => {
  const noise = 'x'.repeat(100_000);
  const xml = `<testsuite name="s"><testcase name="a"><system-out><![CDATA[${noise}]]></system-out><failure message="m">${noise}</failure></testcase></testsuite>`;
  const r = new JUnitReducer();
  for (let i = 0; i < xml.length; i += 4096) r.feed(xml.slice(i, i + 4096), i + 4096 >= xml.length);
  assert.ok(r.text().length < 200, String(r.text().length));
  assert.equal(parseJUnit(r.text())[0]!.status, 'failed');
});

const CTRF_DOCS: string[] = [
  JSON.stringify({ reportFormat: 'CTRF', specVersion: '0.0.0', results: { tool: { name: 'x', version: '1' }, summary: { tests: 4, passed: 2 }, tests: [{ name: 'a [okproof:1.1]', status: 'passed', duration: 120, filePath: 'a.spec.ts', suite: ['A', 'B'], extra: { assertions: 3 } }, { name: 'b "quoted" \\ [okproof:1.2]', status: 'failed', stdout: ['{"x":[1,2,{"y":"]}"}]', '}}]]'] }, { name: 'c', status: 'skipped', suite: 'S' }, { name: 'd\nnewline', status: 'passed', retries: 1, attachments: [{ name: 'trace', path: 'a/t.zip' }] }], environment: { commit: 'abcdef1', appUrl: 'http://x' }, extra: { partial: true } }, extra: { note: 'top' } }),
  `{"results":{"tests":[],"summary":{"tests":0}}}`,
  `\n  {\n "results" : {\n "summary":{"tests":2},\n "tests" : [ {"name":"é ✓ 😀","status":"passed"} , {"name":"two","status":"failed"} ] } }\n`,
  `{"other":{"tests":[{"name":"not mine"}]},"results":{"tests":[{"name":"mine","status":"passed"}]}}`,
];

const sameCtrf = (text: string, cuts: number[]): void => {
  const s = new CtrfScanner();
  let from = 0;
  for (const c of cuts) {
    s.feed(text.slice(from, c), false);
    from = c;
  }
  s.feed(text.slice(from), true);
  assert.deepEqual(s.outcomes, parseCTRF(text), `outcomes differ for cuts ${cuts.join(',')}`);
  assert.deepEqual(s.meta(), inspectCtrf(text), `meta differs for cuts ${cuts.join(',')}`);
};

test('ctrf scanner: same outcomes and meta as the whole document, split at every position', () => {
  for (const text of CTRF_DOCS) {
    sameCtrf(text, []);
    for (let c = 1; c < text.length; c++) sameCtrf(text, [c]);
    sameCtrf(text, Array.from({ length: text.length - 1 }, (_, k) => k + 1));
  }
});

test('ctrf scanner: refuses what is not a CTRF report or is cut off', () => {
  const feed = (t: string): void => {
    const s = new CtrfScanner();
    s.feed(t, true);
  };
  assert.throws(() => feed('[1,2]'), /Not a CTRF report/);
  assert.throws(() => feed('{"results":{"tests":{}}}'), /expected results.tests to be an array/);
  assert.throws(() => feed('{"results":{}}'), /expected results.tests to be an array/);
  assert.throws(() => feed('{"results":{"tests":[{"name":"a"'), /unexpected end of input/);
  assert.throws(() => feed('{"results":{"tests":[{"name":"a",}]}}'), /Not valid CTRF JSON/);
  assert.throws(() => feed('{"results":{"tests":[]},"results2":"x"'), /unexpected end of input/);
});

test('streamed CTRF rejects non-object direct test entries at their index', () => {
  const valid = { name: 'palette [okproof:77.one]', status: 'passed', extra: { assertions: 1, neutral: [null, false, 'text'] } };
  for (const bad of [null, false, 123, 'text', []]) {
    const text = JSON.stringify({ results: { tests: [valid, bad] } });
    const expected = /results\.tests\[1\] is not a test object/;
    assert.throws(() => parseCTRF(text), expected);
    for (const auto of [false, true]) {
      for (const step of [1, 13, text.length]) {
        assert.throws(() => {
          const scanner = new CtrfScanner(auto);
          for (let i = 0; i < text.length; i += step) scanner.feed(text.slice(i, i + step), false);
          scanner.feed('', true);
        }, expected);
      }
    }
  }
  const good = JSON.stringify({ results: { tests: [valid, valid] } });
  sameCtrf(good, []);
  sameCtrf(good, Array.from({ length: good.length - 1 }, (_, i) => i + 1));
});

test('streamKind picks the streamable formats only', () => {
  assert.equal(streamKind('r.xml', '<?xml?><testsuites/>'), 'junit');
  assert.equal(streamKind('r.json', '{"results":{}}'), 'ctrf');
  assert.equal(streamKind('r', '{"results":{}}'), 'ctrf');
  assert.equal(streamKind('r.xml', '<TestRun xmlns="http://microsoft.com/vstest">'), undefined);
  assert.equal(streamKind('r.trx', '<x/>'), undefined);
  assert.equal(streamKind('r.tap', 'ok 1'), undefined);
  assert.equal(streamKind('r.json', '[{"keyword":"Feature"}]'), undefined);
  assert.equal(streamKind('r.json', '{"numTotalTests":3,"testResults":[]}'), undefined);
  assert.equal(streamKind('r.json', '{"config":{},"suites":[]}'), undefined);
  assert.equal(streamKind('r.json', '{"results":{"extra":{"uuid":"neutral","testResults":[]},"tests":[]}}'), 'ctrf');
  assert.equal(streamKind('r.txt', 'x', 'junit'), 'junit');
  assert.equal(streamKind('r.xml', '<x/>', 'jest'), undefined);
});

test('streamResultsFile reads a small file in tiny chunks with the right digest', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'okproof-stream-'));
  try {
    const x = join(dir, 'r.xml');
    const j = join(dir, 'r.json');
    // Exercise every real file, not a positional fixture that changes when examples are inserted.
    for (const [index, xml] of JUNIT_DOCS.entries()) {
      await writeFile(x, xml);
      for (const chunk of [1, 5, 64, 1 << 20]) {
        const a = await streamResultsFile(x, 'junit', chunk);
        assert.deepEqual(a.outcomes, parseJUnit(xml), `JUnit file ${index}, chunk ${chunk}`);
        assert.deepEqual(a.meta, inspectJUnit(xml), `JUnit metadata ${index}, chunk ${chunk}`);
        assert.equal(a.sha256, createHash('sha256').update(await readFile(x)).digest('hex'));
        assert.equal(a.bytes, Buffer.byteLength(xml));
      }
      // Preserve the automatic routing control for every fixture as well.
      assert.equal(await streamResultsIfLarge(x), undefined);
      assert.ok(await streamResultsIfLarge(x, undefined, 10));
    }
    await writeFile(j, CTRF_DOCS[0]!);
    for (const chunk of [1, 5, 64, 1 << 20]) {
      const b = await streamResultsFile(j, 'ctrf', chunk);
      assert.deepEqual(b.outcomes, parseCTRF(CTRF_DOCS[0]!));
      assert.equal(b.bytes, (await stat(j)).size);
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

// ---- A real file above 50 MB, read under a 40 MB heap limit.

function writeBig(path: string, head: string, entry: (i: number) => string, count: number, tail: string): void {
  const fd = openSync(path, 'w');
  try {
    writeSync(fd, head);
    for (let i = 0; i < count; i++) writeSync(fd, (i > 0 && path.endsWith('.json') ? ',' : '') + entry(i));
    writeSync(fd, tail);
  } finally {
    closeSync(fd);
  }
}

test('files over 50 MB: JUnit and CTRF are read as a stream under a 40 MB heap; other formats keep the error', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'okproof-big-'));
  try {
    const noise = 'N'.repeat(250_000);
    const COUNT = 260; // 260 x 250 KB = 65 MB
    const xml = join(dir, 'big.xml');
    writeBig(xml, '<?xml version="1.0"?><testsuites tests="260"><testsuite name="huge" tests="260">', (i) => `<testcase name="case ${i}${i < 3 ? ` [okproof:9.${['a', 'b', 'c'][i]}]` : ''}" classname="K" time="0.1">${i === 1 ? '<failure message="boom"/>' : ''}${i === 2 ? '<skipped/>' : ''}<system-out><![CDATA[${noise} <testcase name="fake"/>]]></system-out></testcase>\n`, COUNT, '</testsuite></testsuites>');
    const json = join(dir, 'big.json');
    writeBig(json, '{"reportFormat":"CTRF","specVersion":"0.0.0","results":{"tool":{"name":"t"},"summary":{"tests":260},"extra":{"uuid":"neutral-run-id","historyId":"neutral-history"},"tests":[', (i) => `{"name":"case ${i}${i < 3 ? ` [okproof:9.${['a', 'b', 'c'][i]}]` : ''}","status":"${i === 1 ? 'failed' : i === 2 ? 'skipped' : 'passed'}","duration":10,"stdout":["${noise}","{\\"x\\":[1]}"]}`, COUNT, '],"environment":{"commit":"abc1234"}}}');
    const trx = join(dir, 'big.trx');
    writeBig(trx, '<TestRun xmlns="http://microsoft.com/schemas/VisualStudio/TeamTest/2010"><Results>', () => `<UnitTestResult testName="x" outcome="Passed"><Output><StdOut>${noise}</StdOut></Output></UnitTestResult>\n`, COUNT, '</Results></TestRun>');
    for (const f of [xml, json, trx]) assert.ok((await stat(f)).size > MAX_RESULTS_BYTES, f);

    // The whole-file reader refuses all of them.
    await assert.rejects(readResultsFile(xml), /larger than the 50 MB limit/);

    const script = join(dir, 'run.mjs');
    const merge = fileURLToPath(new URL('../src/results-merge.js', import.meta.url));
    await writeFile(
      script,
      `import { loadResults } from ${JSON.stringify('file://' + merge.replace(/\\/g, '/').replace(/^([A-Za-z]):/, '/$1:'))};
const out = {};
for (const f of process.argv.slice(2)) {
  try {
    const r = await loadResults([f], { literal: true });
    out[f] = { n: r.outcomes.length, statuses: r.outcomes.map((o) => o.status).slice(0, 3), titles: r.outcomes.slice(0, 3).map((o) => o.title), declared: r.metas[0].declared, testcases: r.metas[0].testcases, commit: r.metas[0].commit, sha: r.files[0].sha256, warnings: r.warnings };
  } catch (e) {
    out[f] = { error: e.message };
  }
}
out.heapMax = process.memoryUsage().heapUsed;
console.log(JSON.stringify(out));
`,
    );
    const run = spawnSync(process.execPath, ['--max-old-space-size=40', script, xml, json, trx], { encoding: 'utf8', maxBuffer: 1 << 24 });
    assert.equal(run.status, 0, run.stderr);
    const got = JSON.parse(run.stdout.trim().split('\n').pop()!);
    const digest = async (f: string): Promise<string> => {
      const h = createHash('sha256');
      const fd = openSync(f, 'r');
      const { readSync } = await import('node:fs');
      const buf = Buffer.alloc(1 << 20);
      for (let n = readSync(fd, buf, 0, buf.length, null); n > 0; n = readSync(fd, buf, 0, buf.length, null)) h.update(buf.subarray(0, n));
      closeSync(fd);
      return h.digest('hex');
    };
    for (const f of [xml, json]) {
      const g = got[f];
      assert.equal(g.error, undefined, g.error);
      assert.equal(g.n, COUNT);
      assert.deepEqual(g.statuses, ['passed', 'failed', 'skipped']);
      assert.deepEqual(g.titles, ['case 0 [okproof:9.a]', 'case 1 [okproof:9.b]', 'case 2 [okproof:9.c]']);
      assert.equal(g.declared, COUNT);
      assert.equal(g.testcases, COUNT);
      assert.equal(g.sha, await digest(f));
      assert.ok(g.warnings.some((w: string) => /read as a stream/.test(w)));
    }
    assert.equal(got[json].commit, 'abc1234');
    assert.match(got[trx].error, /larger than the 50 MB limit/);
    assert.ok(got.heapMax < 40 * 1024 * 1024);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('bounded reader routing agrees on nested CTRF metadata and buffered-only reports with early and late shape fields', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'okproof-format-route-'));
  try {
    const results = { summary: { tests: 1 }, tests: [{ name: 'token [okproof:7.1]', status: 'passed', extra: { assertions: 1 } }], extra: { uuid: 'neutral-id', historyId: 'run-identifier', context: { testResults: [] } } };
    const padding = 'n'.repeat(20_000);
    const cases = [
      { name: 'ctrf-early', doc: { results }, kind: 'ctrf' },
      { name: 'ctrf-late', doc: { metadata: { padding, historyId: 'neutral-id' }, results }, kind: 'ctrf' },
      { name: 'playwright-early', doc: { config: {}, suites: [], stats: {} }, kind: 'playwright-json' },
      { name: 'playwright-late', doc: { config: { metadata: padding }, suites: [], stats: {} }, kind: 'playwright-json' },
      { name: 'jest-late', doc: { metadata: padding, numTotalTests: 0, testResults: [] }, kind: 'jest' },
      { name: 'jest-implicit', doc: { metadata: padding, testResults: [{ assertionResults: [] }] }, kind: 'jest' },
      { name: 'allure-late', doc: { metadata: padding, uuid: 'neutral-id', name: 'token', status: 'passed' }, kind: 'allure' },
    ] as const;
    for (const c of cases) {
      const file = join(dir, c.name + '.json');
      await writeFile(file, JSON.stringify(c.doc));
      const limits = { bufferedFileBytes: 16, bufferedRunBytes: MAX_RESULTS_BYTES, runBytes: MAX_RESULTS_BYTES };
      const buffered = await loadResults([file], { literal: true });
      const explicitBuffered = await loadResults([file], { literal: true, format: c.kind });
      assert.deepEqual(buffered.outcomes, explicitBuffered.outcomes, c.name);
      if (c.kind === 'ctrf') {
        const streamed = await loadResults([file], { literal: true }, limits);
        const explicitStreamed = await loadResults([file], { literal: true, format: 'ctrf' }, limits);
        assert.deepEqual(streamed.outcomes, buffered.outcomes, c.name);
        assert.deepEqual(streamed.metas, buffered.metas, c.name);
        assert.deepEqual(streamed.outcomes, explicitStreamed.outcomes, c.name);
        assert.ok(streamed.warnings.some(w => w.includes('read as a stream')), c.name);
      } else {
        await assert.rejects(loadResults([file], { literal: true }, limits), /larger than the 16 byte limit/, c.name);
        await assert.rejects(loadResults([file], { literal: true, format: c.kind }, limits), /larger than the 16 byte limit/, c.name);
      }
    }
    const limits = { bufferedFileBytes: 16, bufferedRunBytes: MAX_RESULTS_BYTES, runBytes: MAX_RESULTS_BYTES };
    const unknown = join(dir, 'unknown.json');
    await writeFile(unknown, JSON.stringify({ metadata: padding, other: [] }));
    await assert.rejects(loadResults([unknown], { literal: true }, limits), /Not a CTRF report/);
    const truncated = join(dir, 'truncated.json');
    await writeFile(truncated, '{"config":{"metadata":' + JSON.stringify(padding) + '},"suites":[');
    await assert.rejects(loadResults([truncated], { literal: true }, limits), /unexpected end of input/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});


test('bounded scanner defers uncertain metadata size refusal until complete buffered-only shape is known', () => {
  const extra = '{"note":"' + 'n'.repeat(80) + '"}';
  const prefix = '{"extra":' + extra.slice(0, -2);
  const ending = extra.slice(-2) + ',';
  const scan = (tail: string, auto: boolean) => {
    const scanner = new CtrfScanner(auto, 32);
    scanner.feed(prefix, false);
    scanner.feed(ending + tail, true);
  };
  for (const tail of [
    '"uuid":"neutral","status":"passed","name":"token"}',
    '"config":{},"suites":[]}',
    '"numTotalTests":0,"testResults":[]}',
  ]) {
    assert.throws(() => scan(tail, true), (e: unknown) => e instanceof Error && e.constructor.name === 'BufferedOnlyFormat');
    assert.throws(() => scan(tail, false), /summary section.*larger than/);
  }
  assert.throws(() => scan('"results":{"tests":[]}}', true), /summary section.*larger than/);
  assert.throws(() => scan('"other":[]}', true), /summary section.*larger than/);
  assert.throws(() => scan('"uuid":"neutral","status":"passed","name":"token"', true), /unexpected end of input/);
});
