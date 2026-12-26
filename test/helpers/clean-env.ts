// Hermetic environment for spawned CLIs: nothing the CI runner (or a developer shell) exports under
// GITHUB_*, OKPROOF_*, GH_TOKEN, ANTHROPIC_API_KEY or CI may leak into a test, except the developer-selected
// OKPROOF_CHROME executable needed by browser tests. `extra` is applied last;
// an `undefined` value removes the key.
export function cleanEnv(extra: Record<string, string | undefined> = {}): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const [k, v] of Object.entries(process.env)) {
    if (k.startsWith('GITLAB_') || k.startsWith('CIRCLE_') || k === 'CIRCLECI' || k.startsWith('BITBUCKET_') || k.startsWith('CI_') || k.startsWith('BUILD_') || k.startsWith('SYSTEM_') || k === 'TF_BUILD' || k.startsWith('GITHUB_') || (k.startsWith('OKPROOF_') && k !== 'OKPROOF_CHROME') || k === 'GH_TOKEN' || k === 'ANTHROPIC_API_KEY' || k === 'CI' || k === 'RUNNER_TEMP') continue;
    env[k] = v;
  }
  // The CLI writes stable ids by default; the older tests assert positional ones. Tests of the default override this.
  env.OKPROOF_POSITIONAL_IDS = '1';
  for (const [k, v] of Object.entries(extra)) {
    if (v === undefined) delete env[k];
    else env[k] = v;
  }
  return env;
}
