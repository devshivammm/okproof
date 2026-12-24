import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import test from 'node:test';

const helper = new URL('./helpers/clean-env.js', import.meta.url).href;
const browser = '/test/approved-browser';

function probe(extra: Record<string, string | undefined> = {}): NodeJS.ProcessEnv {
  const input = Object.entries(extra).map(([k, v]) => [k, v ?? null]);
  const script = `import { cleanEnv } from ${JSON.stringify(helper)};
const input = ${JSON.stringify(input)};
const env = cleanEnv(Object.fromEntries(input.map(([k, v]) => [k, v ?? undefined])));
const keys = ['OKPROOF_CHROME', 'OKPROOF_EXPECT_COMMIT', 'OKPROOF_ANTHROPIC_API_KEY', 'GITHUB_SHA', 'GH_TOKEN', 'ANTHROPIC_API_KEY', 'CI', 'RUNNER_TEMP', 'OKPROOF_POSITIONAL_IDS'];
process.stdout.write(JSON.stringify(Object.fromEntries(keys.map(k => [k, env[k]]))));`;
  const r = spawnSync(process.execPath, ['--input-type=module', '-e', script], {
    encoding: 'utf8', env: {
      ...process.env,
      OKPROOF_CHROME: browser,
      OKPROOF_EXPECT_COMMIT: 'other-build',
      OKPROOF_ANTHROPIC_API_KEY: 'sentinel',
      GITHUB_SHA: 'other-build',
      GH_TOKEN: 'sentinel',
      ANTHROPIC_API_KEY: 'sentinel',
      CI: 'true',
      RUNNER_TEMP: '/test/runner-temp',
    },
  });
  assert.equal(r.status, 0, r.stderr);
  return JSON.parse(r.stdout) as NodeJS.ProcessEnv;
}

test('CLI test environment keeps the configured browser but strips evidence and credentials', () => {
  const env = probe();
  assert.equal(env.OKPROOF_CHROME, browser);
  for (const key of ['OKPROOF_EXPECT_COMMIT', 'OKPROOF_ANTHROPIC_API_KEY', 'GITHUB_SHA', 'GH_TOKEN', 'ANTHROPIC_API_KEY', 'CI', 'RUNNER_TEMP']) {
    assert.equal(env[key], undefined, `${key} should not be inherited`);
  }
  assert.equal(env.OKPROOF_POSITIONAL_IDS, '1');
});

test('explicit CLI test browser overrides and deletion take precedence', () => {
  assert.equal(probe({ OKPROOF_CHROME: '/test/explicit-browser' }).OKPROOF_CHROME, '/test/explicit-browser');
  assert.equal(probe({ OKPROOF_CHROME: undefined }).OKPROOF_CHROME, undefined);
});
