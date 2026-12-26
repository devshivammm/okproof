import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const source = fileURLToPath(new URL('../scripts/dco-check.mjs', import.meta.url));
const script = existsSync(source) ? source : fileURLToPath(new URL('../../scripts/dco-check.mjs', import.meta.url));
const author = 'Original Author <author@example.org>';
const committer = 'Commit Integrator <integrator@example.org>';

function fixture(t: import('node:test').TestContext, ambient: NodeJS.ProcessEnv = process.env) {
  const scratch = mkdtempSync(join(resolve(tmpdir()), 'okproof-dco-'));
  t.after(() => rmSync(scratch, { recursive: true, force: true }));
  const cwd = join(scratch, 'repo');
  mkdirSync(cwd);
  // Git for Windows does not reliably accept Node's device path as a config file.
  // Use a genuinely empty regular file outside the fixture repository instead.
  const configPath = join(scratch, 'empty-gitconfig');
  writeFileSync(configPath, '', { flag: 'wx' });
  // No Git environment inherited from a developer shell may redirect these writes
  // to another repository or load caller config, hooks, identities or object stores.
  const env: NodeJS.ProcessEnv = Object.fromEntries(Object.entries(ambient)
    .filter(([key]) => !/^GIT_/i.test(key)));
  Object.assign(env, {
    GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: configPath,
    GIT_AUTHOR_NAME: 'Original Author', GIT_AUTHOR_EMAIL: 'author@example.org',
    GIT_COMMITTER_NAME: 'Commit Integrator', GIT_COMMITTER_EMAIL: 'integrator@example.org',
  });
  const globalConfig = statSync(env.GIT_CONFIG_GLOBAL!);
  assert.ok(globalConfig.isFile(), 'the isolated global Git config must be a regular file');
  assert.equal(globalConfig.size, 0, 'the isolated global Git config must be empty');
  const git = (...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8', env }).trim();
  git('init', '-q', '-b', 'main', '--template=');
  git('config', 'commit.gpgsign', 'false');
  git('config', 'user.name', 'Commit Integrator');
  git('config', 'user.email', 'integrator@example.org');
  git('commit', '--allow-empty', '-qm', 'base');
  const base = git('rev-parse', 'HEAD');
  function commit(message: string) {
    execFileSync('git', ['commit', '--allow-empty', '-q', '--cleanup=verbatim', '--author', author, '-F', '-'], { cwd, input: message, env });
    return git('rev-parse', 'HEAD');
  }
  const run = (head: string, from = base) => spawnSync(process.execPath, [script], {
    cwd, encoding: 'utf8', env: { ...env, BASE: from, HEAD: head },
  });
  return { commit, run, base, git };
}

for (const [name, message, expected] of [
  ['author footer', 'Fix\n\nSigned-off-by: ' + author + '\n', 0],
  ['committer footer', 'Fix\n\nSigned-off-by: ' + committer + '\n', 0],
  ['matching body only', 'Fix\n\nSigned-off-by: ' + author + '\n\nQuoted prose follows.\n', 1],
  ['body match plus unrelated footer', 'Fix\n\nSigned-off-by: ' + author + '\n\nProse.\n\nSigned-off-by: Other <other@example.org>\n', 1],
  ['quoted footer', 'Fix\n\n> Signed-off-by: ' + author + '\n', 1],
  ['identity suffix', 'Fix\n\nSigned-off-by: ' + author + ' extra\n', 1],
  ['wrong email', 'Fix\n\nSigned-off-by: Original Author <other@example.org>\n', 1],
  ['mixed trailers with matching identity', 'Fix\n\nReviewed-by: Other <other@example.org>\nSigned-off-by: ' + author + '\n', 0],
  ['Git-normalized token and whitespace', 'Fix\n\nsigned-off-by :   ' + author + '  \n', 0],
  ['Git-normalized continuation', 'Fix\n\nSigned-off-by: Original Author\n <author@example.org>\n', 0],
  ['unrelated trailer continuation', 'Fix\n\nReviewed-by: Other\n Signed-off-by: ' + author + '\n', 1],
] as const) {
  test('DCO: ' + name, (t) => {
    const f = fixture(t);
    const r = f.run(f.commit(message));
    assert.equal(r.status, expected, r.stdout + r.stderr);
  });
}

test('DCO: every non-merge commit is checked and invalid revision fails closed', (t) => {
  const f = fixture(t);
  const missing = f.commit('Unsigned commit\n');
  const head = f.commit('Later fix\n\nSigned-off-by: ' + author + '\n');
  const r = f.run(head);
  assert.equal(r.status, 1, r.stdout + r.stderr);
  assert.match(r.stdout, new RegExp(missing));
  assert.notEqual(f.run('0'.repeat(40)).status, 0);
});

test('DCO: empty range is unchanged', (t) => {
  const f = fixture(t);
  const r = f.run(f.base);
  assert.equal(r.status, 0, r.stdout + r.stderr);
});

test('DCO: fixture ignores caller repository, identity and config overrides', (t) => {
  const isolated = mkdtempSync(join(tmpdir(), 'okproof-dco-ambient-'));
  t.after(() => rmSync(isolated, { recursive: true, force: true }));
  // Never refer to a real caller repository: the poisoned paths are deliberately absent.
  const poisoned = join(isolated, 'absent');
  const f = fixture(t, {
    ...process.env, GIT_DIR: poisoned, GIT_WORK_TREE: poisoned, GIT_INDEX_FILE: join(poisoned, 'index'),
    GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: 'user.name', GIT_CONFIG_VALUE_0: 'Injected name',
    GIT_AUTHOR_NAME: 'Injected author', GIT_AUTHOR_EMAIL: 'injected@example.org',
    GIT_COMMITTER_NAME: 'Injected committer', GIT_COMMITTER_EMAIL: 'injected@example.org',
  });
  const head = f.commit('Fix\n\nSigned-off-by: ' + committer + '\n');
  assert.equal(f.git('log', '-1', '--format=%an <%ae>'), author);
  assert.equal(f.git('log', '-1', '--format=%cn <%ce>'), committer);
  const r = f.run(head);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.equal(existsSync(poisoned), false);
});

test('DCO: genuinely unsigned merge commit is excluded, signed branch commits are checked', (t) => {
  const f = fixture(t);
  f.commit('Main fix\n\nSigned-off-by: ' + author + '\n');
  f.git('checkout', '-q', '-b', 'side', f.base);
  f.commit('Side fix\n\nSigned-off-by: ' + author + '\n');
  f.git('checkout', '-q', 'main');
  f.git('merge', '--no-ff', '-m', 'Unsigned merge commit', 'side');
  const head = f.git('rev-parse', 'HEAD');
  assert.equal(f.git('log', '-1', '--format=%P').split(' ').length, 2);
  assert.doesNotMatch(f.git('log', '-1', '--format=%B'), /Signed-off-by:/);
  const r = f.run(head);
  assert.equal(r.status, 0, r.stdout + r.stderr);
});
