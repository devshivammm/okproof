// okproof verify-findings.
import { cleanEnv } from './helpers/clean-env.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, readdir, symlink, writeFile } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { findQuote, parseFindings, parseFindingsMarkdown, verifyFindings, isBlocking, renderFindingsMarkdown, renderFindingsJson, scrubEnv } from '../src/verify-findings.js';
import { tools, runTool } from '../src/mcp/tools.js';

const cli = fileURLToPath(new URL('../src/cli.js', import.meta.url));

function git(cwd: string, ...args: string[]): string {
  const r = spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', ...args], { cwd, encoding: 'utf8' });
  assert.equal(r.status, 0, `${args.join(' ')}: ${r.stderr}`);
  return r.stdout.trim();
}

const A1 = ['export function total(items: number[]) {', '  let sum = 0;', '  for (const i of items) sum += i;', '  return sum;', '}'].join('\n');

/** main has src/a.ts (with a TODO) and src/b.ts. feature removes the TODO and edits src/b.ts. */
async function repo() {
  const root = await mkdtemp(join(tmpdir(), 'okproof-findings-'));
  git(root, 'init', '-q', '-b', 'main');
  await mkdir(join(root, 'src'));
  await writeFile(join(root, 'src/a.ts'), `${A1}\n// TODO: handle NaN\n`);
  await writeFile(join(root, 'src/b.ts'), 'export const b = 1;\n');
  git(root, 'add', '-A');
  git(root, 'commit', '-q', '-m', 'init');
  git(root, 'checkout', '-q', '-b', 'feature');
  await writeFile(join(root, 'src/a.ts'), `${A1}\n`);
  await writeFile(join(root, 'src/b.ts'), 'export const b = 2;\n');
  git(root, 'add', '-A');
  git(root, 'commit', '-q', '-m', 'change');
  return root;
}

const f = (o: Record<string, unknown>) => ({ id: 'F1', title: 'T', claim: 'C', ...o });

test('findQuote: whitespace-insensitive, multi-line, prefers the cited line', () => {
  const content = `a\n  let   sum = 0;\n\n  for (const i of items) sum += i;\nb\nlet sum = 0;\n`;
  assert.equal(findQuote(content, 'let sum = 0;\nfor (const i of items) sum += i;').at, 2);
  assert.equal(findQuote(content, 'let sum = 0;', 6, 0).at, 6);
  assert.equal(findQuote(content, 'let sum = 0;', 6, 0).nearLine, true);
  assert.equal(findQuote(content, 'not there').at, undefined);
  assert.equal(findQuote(content, '   ').at, undefined);
});

test('parsing: JSON array, {findings}, markdown sections, and bad input', () => {
  assert.equal(parseFindings(JSON.stringify([f({})])).length, 1);
  assert.equal(parseFindings(JSON.stringify({ findings: [f({ severity: 'HIGH', line: '12' })] }))[0]!.severity, 'high');
  const md = '## F1: Off by one\n- claim: loop skips the last item\n- file: src/a.ts\n- line: 3\n- quote: `for (const i of items) sum += i;`\n- severity: high\n- test: npm test\n\n## F2: Another\n- claim: x\n';
  const parsed = parseFindings(md);
  assert.equal(parsed.length, 2);
  assert.equal(parsed[0]!.quote, 'for (const i of items) sum += i;');
  assert.deepEqual(parsed[0]!.repro, { command: 'npm test' });
  assert.equal(parseFindingsMarkdown(md).length, 2);
  assert.throws(() => parseFindings('[{"id":"x"}]'), /needs a "title" and a "claim"/);
  assert.throws(() => parseFindings('[{"id":"x","title":"t","claim":"c","severity":"urgent"}]'), /severity/);
  assert.throws(() => parseFindings(JSON.stringify([f({}), f({})])), /twice/);
  assert.throws(() => parseFindings('{not json'), /valid JSON|expected a list/);
});

test('verdicts: confirmed, moved, fixed, false-positive-suspect, unverified', async () => {
  const root = await repo();
  const r = await verifyFindings(
    [
      f({ id: 'present', file: 'src/a.ts', line: 3, quote: 'for (const i of items) sum += i;' }),
      f({ id: 'moved', file: 'src/a.ts', line: 40, quote: 'for (const i of items) sum += i;' }),
      f({ id: 'fixed', file: 'src/a.ts', line: 6, quote: '// TODO: handle NaN' }),
      f({ id: 'invented', file: 'src/a.ts', line: 2, quote: 'if (items === null) throw new Error("boom")' }),
      f({ id: 'nothing' }),
      f({ id: 'nofile', quote: 'x' }),
      f({ id: 'escape', file: '../outside.ts', quote: 'x' }),
    ],
    { cwd: root },
  );
  const by = Object.fromEntries(r.map((x) => [x.id, x]));
  assert.equal(by.present!.verdict, 'confirmed');
  assert.match(by.present!.reason, /src\/a\.ts:3/);
  assert.equal(by.moved!.verdict, 'confirmed');
  assert.match(by.moved!.reason, /said line 40/);
  assert.equal(by.fixed!.verdict, 'fixed');
  assert.equal(by.invented!.verdict, 'false-positive-suspect');
  assert.equal(by.nothing!.verdict, 'unverified');
  assert.equal(by.nofile!.verdict, 'unverified');
  assert.equal(by.escape!.verdict, 'unverified');
  assert.match(by.escape!.reason, /outside the repository/);
});

test('rev: a quote is judged at the revision the review named', async () => {
  const root = await repo();
  const first = git(root, 'rev-list', '--max-parents=0', 'HEAD');
  const r = await verifyFindings(
    [
      f({ id: 'atInit', file: 'src/a.ts', quote: '// TODO: handle NaN', rev: first }),
      f({ id: 'atHead', file: 'src/a.ts', quote: 'return sum;', rev: git(root, 'rev-parse', 'HEAD') }),
      f({ id: 'wrongRev', file: 'src/b.ts', quote: 'export const b = 2;', rev: first }),
    ],
    { cwd: root },
  );
  assert.equal(r[0]!.verdict, 'fixed', 'it existed at that revision and is gone now');
  assert.equal(r[1]!.verdict, 'confirmed');
  assert.equal(r[2]!.verdict, 'false-positive-suspect', 'b.ts never said that at the first commit');
});

test('--base: findings about files outside the diff are outside-scope', async () => {
  const root = await repo();
  const r = await verifyFindings(
    [f({ id: 'in', file: 'src/b.ts', quote: 'export const b = 2;' }), f({ id: 'out', file: 'src/untouched.ts', quote: 'x' })],
    { cwd: root, base: 'main' },
  );
  assert.equal(r[0]!.verdict, 'confirmed');
  assert.equal(r[1]!.verdict, 'outside-scope');
});

test('repro commands run only when allowed; a failing command confirms, a passing one means fixed', async () => {
  const root = await repo();
  const findings = [
    f({ id: 'fails', file: 'src/b.ts', quote: 'export const b = 2;', repro: { command: 'exit 1' } }),
    f({ id: 'passes', file: 'src/b.ts', quote: 'export const b = 2;', repro: { command: 'exit 0' } }),
    f({ id: 'cmdOnly', repro: { command: 'exit 1' } }),
  ];
  const denied = await verifyFindings(findings, { cwd: root });
  assert.deepEqual(denied.map((x) => x.verdict), ['unverified', 'unverified', 'unverified']);
  assert.match(denied[0]!.reason, /--allow-commands/);
  const ran = await verifyFindings(findings, { cwd: root, allowCommands: true });
  assert.deepEqual(ran.map((x) => x.verdict), ['confirmed', 'fixed', 'confirmed']);
  assert.match(ran[0]!.reason, /still fails \(exit 1\)/);
});

test('repro actions: replayed through the injected replayer; no assertion proves nothing; no url is unverified', async () => {
  const root = await repo();
  const actions = [{ type: 'goto', url: '/' }, { type: 'assertText', text: 'x', present: true }];
  const mk = (id: string) => f({ id, repro: { actions } });
  const still = await verifyFindings([mk('a')] as never, { cwd: root, url: 'http://x.test', replayActions: async () => ({ assertions: 2, failed: 1 }) });
  assert.equal(still[0]!.verdict, 'confirmed');
  const gone = await verifyFindings([mk('a')] as never, { cwd: root, url: 'http://x.test', replayActions: async () => ({ assertions: 2, failed: 0 }) });
  assert.equal(gone[0]!.verdict, 'fixed');
  const none = await verifyFindings([mk('a')] as never, { cwd: root, url: 'http://x.test', replayActions: async () => ({ assertions: 0, failed: 0 }) });
  assert.equal(none[0]!.verdict, 'unverified');
  const noUrl = await verifyFindings([mk('a')] as never, { cwd: root, replayActions: async () => ({ assertions: 2, failed: 1 }) });
  assert.equal(noUrl[0]!.verdict, 'unverified');
});

test('blocking: only confirmed findings at or above the threshold; default high', async () => {
  const root = await repo();
  const r = await verifyFindings(
    [
      f({ id: 'hi', file: 'src/b.ts', quote: 'export const b = 2;', severity: 'high' }),
      f({ id: 'lo', file: 'src/b.ts', quote: 'export const b = 2;', severity: 'low' }),
      f({ id: 'hiFixed', file: 'src/a.ts', quote: '// TODO: handle NaN', severity: 'critical' }),
    ],
    { cwd: root },
  );
  assert.deepEqual(r.filter((x) => isBlocking(x)).map((x) => x.id), ['hi']);
  assert.deepEqual(r.filter((x) => isBlocking(x, 'low')).map((x) => x.id), ['hi', 'lo']);
  assert.match(renderFindingsMarkdown(r), /\*\*1 blocking\*\*/);
  assert.deepEqual(JSON.parse(renderFindingsJson(r)).blocking, ['hi']);
});

test('CLI: exit 1 on a confirmed blocking finding, 0 otherwise, 2 on a bad file; writes JSON and markdown', async () => {
  const root = await repo();
  const file = join(root, 'findings.json');
  await writeFile(file, JSON.stringify([f({ id: 'hi', file: 'src/b.ts', quote: 'export const b = 2;', severity: 'high' })]));
  const run = (...a: string[]) => spawnSync(process.execPath, [cli, 'verify-findings', file, ...a], { cwd: root, encoding: 'utf8', env: cleanEnv() });
  const blocked = run('--json-out', join(root, 'out.json'), '--md-out', join(root, 'out.md'));
  assert.equal(blocked.status, 1, blocked.stdout + blocked.stderr);
  assert.match(blocked.stdout, /1 blocking/);
  assert.equal(JSON.parse(await readFile(join(root, 'out.json'), 'utf8')).results[0].verdict, 'confirmed');
  assert.match(await readFile(join(root, 'out.md'), 'utf8'), /review findings/);
  assert.equal(run('--blocking-severity', 'critical').status, 0);
  assert.equal(run('--blocking-severity', 'bogus').status, 2);
  assert.equal(run('--json').stdout.trimStart()[0], '{');
  await writeFile(file, '{oops');
  assert.equal(run().status, 2);
});

test('MCP tool okproof_verify_findings: inline findings, path escape refused, blocking head line', async () => {
  const root = await repo();
  const tool = tools.find((t) => t.name === 'okproof_verify_findings')!;
  assert.ok(tool);
  const ok = await runTool(tool, { findings: [f({ id: 'hi', file: 'src/b.ts', quote: 'export const b = 2;', severity: 'high' })] }, { cwd: root });
  assert.equal(ok.isError, undefined);
  assert.match(ok.content[0]!.text, /^Blocked: 1 confirmed finding/);
  const untrusted = await runTool(tool, { findings: [f({ id: 'GH-123', file: 'src/b.ts', quote: 'export const b = 2;', severity: 'high' })] }, { cwd: root });
  assert.match(untrusted.content[0]!.text.split('\n')[0]!, /\(`GH-123`\)/, 'untrusted MCP blocker ID must be rendered as literal text');

  const bad = await runTool(tool, { findings: '../../etc/passwd' }, { cwd: root });
  assert.equal(bad.isError, true);
  assert.match(bad.content[0]!.text, /outside the working directory/);
  const none = await runTool(tool, { findings: [f({ id: 'x' })] }, { cwd: root });
  assert.match(none.content[0]!.text, /^No confirmed finding/);
});

test('MCP okproof_verify_findings: an agent cannot turn command execution on by itself', async () => {
  const root = await repo();
  const tool = tools.find((t) => t.name === 'okproof_verify_findings')!;
  const findings = [f({ id: 'cmd', file: 'src/b.ts', quote: 'export const b = 2;', repro: { command: 'exit 1' } })];
  const refused = await runTool(tool, { findings, allow_commands: true }, { cwd: root });
  assert.match(refused.content[0]!.text, /allow_commands was ignored/);
  assert.match(refused.content[0]!.text, /unverified|not run/i);
  assert.doesNotMatch(refused.content[0]!.text, /still fails \(exit/);
  const allowed = await runTool(tool, { findings, allow_commands: true }, { cwd: root, allowCommands: true });
  assert.doesNotMatch(allowed.content[0]!.text, /allow_commands was ignored/);
  assert.match(allowed.content[0]!.text, /still fails \(exit 1\)/);
  const notAsked = await runTool(tool, { findings }, { cwd: root, allowCommands: true });
  assert.doesNotMatch(notAsked.content[0]!.text, /still fails \(exit/);
});

test('a base ref that git would read as an option is refused, and nothing is written', async () => {
  const root = await repo();
  const target = join(root, 'pwned');
  await assert.rejects(verifyFindings([f({ id: 'x', file: 'src/b.ts', quote: 'export const b = 2;' })], { cwd: root, base: `--output=${target}` }), /Invalid base ref/);
  assert.equal((await readFile(target, 'utf8').catch(() => 'absent')), 'absent');
  const tool = tools.find((t) => t.name === 'okproof_verify_findings')!;
  const r = await runTool(tool, { findings: [f({ id: 'x' })], base: `--output=${target}` }, { cwd: root });
  assert.equal(r.isError, true);
  assert.match(r.content[0]!.text, /Invalid base ref/);
  assert.equal((await readFile(target, 'utf8').catch(() => 'absent')), 'absent');
});

test('hardening: a rev that git would read as an option never reaches git, and the run does not fail', async () => {
  const root = await repo();
  const before = await readdir(process.cwd());
  const r = await verifyFindings(
    [
      f({ id: 'opt', file: 'src/b.ts', quote: 'export const b = 2;', rev: '--output=PWN' }),
      f({ id: 'ok', file: 'src/b.ts', quote: 'export const b = 2;', rev: 'HEAD' }),
    ],
    { cwd: root },
  );
  assert.equal(r[0]!.verdict, 'unverified');
  assert.equal(r[1]!.verdict, 'confirmed', 'a good rev still works, resolved to a commit id');
  const names = await readdir(root);
  assert.ok(!names.some((n) => n.startsWith('PWN')), 'no PWN file in the repository');
  assert.deepEqual((await readdir(process.cwd())).filter((n) => n.startsWith('PWN')), before.filter((n) => n.startsWith('PWN')));
  // the same, with the unsafe rev given straight to verifyFindings (not through the parser)
  const direct = await verifyFindings([f({ file: 'src/b.ts', quote: 'export const b = 2;', rev: '--output=PWN' })], { cwd: root });
  assert.equal(direct[0]!.verdict, 'unverified');
  // parsing turns an unsafe rev into a problem instead of passing it on
  for (const rev of ['--output=PWN', '-x', 'a\nb', 'a\rb']) {
    const [p] = parseFindings(JSON.stringify([f({ file: 'src/b.ts', quote: 'x', rev })]));
    assert.equal(p!.rev, undefined);
    assert.ok(p!.problem);
  }
  const unresolved = await verifyFindings([f({ file: 'src/b.ts', quote: 'export const b = 2;', rev: 'no-such-rev' })], { cwd: root });
  assert.equal(unresolved[0]!.verdict, 'unverified');
});

test('hardening: a file outside the repository, by path or by symlink, is unverified; an in-repo file still confirms', async (t) => {
  const root = await repo();
  const outside = await mkdtemp(join(tmpdir(), 'okproof-outside-'));
  await writeFile(join(outside, 'secret.ts'), 'export const secret = 1;\n');
  const lexical = await verifyFindings([f({ id: 'lex', file: join(outside, 'secret.ts'), quote: 'export const secret = 1;' })], { cwd: root });
  assert.equal(lexical[0]!.verdict, 'unverified');
  assert.match(lexical[0]!.reason, /outside the repository/);
  const ok = await verifyFindings([f({ id: 'in', file: 'src/b.ts', quote: 'export const b = 2;' })], { cwd: root });
  assert.equal(ok[0]!.verdict, 'confirmed');
  try {
    await symlink(join(outside, 'secret.ts'), join(root, 'link.ts'), 'file');
    await symlink(outside, join(root, 'linkdir'), 'junction');
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code;
    if (code === 'EPERM' || code === 'EACCES') return t.skip('cannot create symlinks here (EPERM)');
    throw e;
  }
  const r = await verifyFindings(
    [
      f({ id: 'leaf', file: 'link.ts', quote: 'export const secret = 1;' }),
      f({ id: 'dir', file: 'linkdir/secret.ts', quote: 'export const secret = 1;' }),
    ],
    { cwd: root },
  );
  for (const x of r) {
    assert.equal(x.verdict, 'unverified');
    assert.match(x.reason, /outside the repository/);
  }
});

test('hardening: markdown output neutralises HTML, links, mentions, code spans and control characters', () => {
  const md = renderFindingsMarkdown([
    { id: 'A\n| x | y | z | w |', title: '<img src=x onerror=1> [l](http://e.com) ![i](http://e.com/i.png) `c` @someone \u001b[31mred', severity: 'high', verdict: 'confirmed', reason: 'see <b>this</b> @team\u0000\u0007' },
  ]);
  assert.doesNotMatch(md, /[\u0000-\u0009\u000b-\u001f\u007f]/);
  assert.doesNotMatch(md, /<img|<b>/);
  assert.doesNotMatch(md, /(^|[^\\])\[l\]\(/);
  assert.doesNotMatch(md, /@someone|@team/);
  assert.doesNotMatch(md, /[^\\]`c`/);
  const rows = md.split('\n').filter((l) => l.startsWith('| ') && !l.startsWith('| Finding') && !l.startsWith('| ---'));
  assert.equal(rows.length, 1, 'a newline in an id cannot start a new table row');
  assert.match(md, /1 blocking/);
  // ordinary text is unchanged
  const plain = renderFindingsMarkdown([{ id: 'F1', title: 'Plain title', severity: 'low', verdict: 'unverified', reason: 'nothing to check' }]);
  assert.match(plain, /\| F1 Plain title \| low \| unverified \| nothing to check \|/);
});

test('hardening: NUL in rev, file, quote or command marks only that finding unverified', async () => {
  const root = await repo();
  const list = parseFindings(
    JSON.stringify([
      f({ id: 'n1', file: 'src/b.ts', quote: 'export const b = 2;', rev: 'HEAD\u0000x' }),
      f({ id: 'n2', file: 'src/b.ts\u0000x', quote: 'export const b = 2;' }),
      f({ id: 'n3', file: 'src/b.ts', quote: 'export\u0000 const b = 2;' }),
      f({ id: 'n4', file: 'src/b.ts', quote: 'export const b = 2;', repro: { command: 'exit 1\u0000' } }),
      f({ id: 'good', file: 'src/b.ts', quote: 'export const b = 2;' }),
    ]),
  );
  const r = await verifyFindings(list, { cwd: root, allowCommands: true });
  assert.deepEqual(r.map((x) => x.verdict), ['unverified', 'unverified', 'unverified', 'unverified', 'confirmed']);
  // a finding built by hand with a NUL does not throw either
  const hand = await verifyFindings([f({ id: 'h', file: 'src/b.ts', quote: 'export const b = 2;', rev: 'a\u0000b' }), f({ id: 'h2', file: 'src/\u0000b.ts', quote: 'x' })], { cwd: root });
  assert.deepEqual(hand.map((x) => x.verdict), ['unverified', 'unverified']);
});

test('scrubEnv removes secret-looking names and keeps ordinary ones', () => {
  const out = scrubEnv({
    PATH: '/bin', HOME: '/h', SystemRoot: 'C:\\Windows', LANG: 'C',
    GITHUB_TOKEN: 'a', gh_token: 'a', NPM_CONFIG_USERCONFIG: 'a', AWS_REGION: 'a', AZURE_X: 'a', GOOGLE_APPLICATION_CREDENTIALS: 'a',
    ANTHROPIC_API_KEY: 'a', OPENAI_BASE_URL: 'a', OKPROOF_ANTHROPIC_MODEL: 'a', MY_SECRET: 'a', DB_PASSWORD: 'a', DB_PASSWD: 'a', SSH_AUTH_SOCK: 'a',
    SESSION_ID: 'a', Cookie_Jar: 'a', STRIPE_PRIVATE_KEY: 'a', X_APIKEY: 'a', S3_ACCESS_KEY: 'a', MY_CREDENTIALS: 'a',
  });
  assert.deepEqual(Object.keys(out).sort(), ['HOME', 'LANG', 'PATH', 'SystemRoot']);
});

test('hardening: a repro command does not see secret-looking variables', async () => {
  const root = await repo();
  process.env.OKPROOF_TEST_API_KEY = 'leak-me';
  try {
    const cmd = 'node -e "process.exit(process.env.OKPROOF_TEST_API_KEY ? 1 : 3)"';
    const r = await verifyFindings([f({ id: 'env', file: 'src/b.ts', quote: 'export const b = 2;', repro: { command: cmd } })], { cwd: root, allowCommands: true });
    assert.match(r[0]!.reason, /exit 3/);
  } finally {
    delete process.env.OKPROOF_TEST_API_KEY;
  }
});

test('hardening: a total time budget stops repro commands; later findings are unverified', async () => {
  const root = await repo();
  let clock = 0;
  const ran: string[] = [];
  const findings = [1, 2, 3].map((n) => f({ id: `c${n}`, file: 'src/b.ts', quote: 'export const b = 2;', repro: { command: `cmd${n}` } }));
  const r = await verifyFindings(findings, {
    cwd: root,
    allowCommands: true,
    commandBudgetMs: 1500,
    now: () => clock,
    runCommand: (c) => {
      ran.push(c);
      clock += 2000; // the stub "takes" two seconds without sleeping
      return { status: 1, output: '' };
    },
  });
  assert.deepEqual(ran, ['cmd1']);
  assert.equal(r[0]!.verdict, 'confirmed');
  for (const x of r.slice(1)) {
    assert.equal(x.verdict, 'unverified');
    assert.match(x.reason, /time budget/);
  }
});
