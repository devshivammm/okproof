// Which CI system is running okproof, and the identity of the run. The evidence code asks this module instead of reading
// a provider's variables itself, so supporting another CI system means adding a provider here, not editing the domain.
// Only GitHub Actions currently has current-run evidence binding. Alternate provider metadata is explicitly
// claim-only (docs/trust.md); do not use it to authenticate a test run.

/** The run that is reading or writing evidence. */
export interface CiRun {
  provider: string;
  runId: string;
  runAttempt: string;
  /** owner/name, or the provider's project path. */
  repository: string;
  /** The commit the run is for. */
  sha: string;
}

export interface CiProvider {
  name: string;
  /** True when `env` is this provider's job environment. */
  detect(env: NodeJS.ProcessEnv): boolean;
  /** The run identity from `env`; fields the environment does not set are empty strings. */
  run(env: NodeJS.ProcessEnv): CiRun;
}

export const githubActions: CiProvider = {
  name: 'github-actions',
  detect: (env) => env.GITHUB_ACTIONS === 'true',
  run: (env) => ({
    provider: 'github-actions',
    runId: env.GITHUB_RUN_ID ?? '',
    runAttempt: env.GITHUB_RUN_ATTEMPT ?? '',
    repository: env.GITHUB_REPOSITORY ?? '',
    sha: env.GITHUB_SHA ?? '',
  }),
};

export const CI_PROVIDERS: readonly CiProvider[] = [githubActions];

/** The run identity when okproof runs in a recognised CI job, else undefined. */
export function detectCi(env: NodeJS.ProcessEnv = process.env): CiRun | undefined {
  const p = CI_PROVIDERS.find((c) => c.detect(env));
  return p?.run(env);
}

/** Alternate CI identities are environment claims, not authenticated evidence. */
export interface CiIdentityClaim {
  provider: 'gitlab-ci' | 'azure-pipelines' | 'circleci' | 'bitbucket-pipelines' | 'unknown';
  state: 'ready' | 'incomplete' | 'opt-in-required' | 'ambiguous';
  source: 'environment';
  runId?: string;
  runAttempt?: string;
  repository?: string;
  jobId?: string;
  workflowId?: string;
  commit?: string;
  triggerCommit?: string;
  kind?: string;
}
type AlternateProvider = Exclude<CiIdentityClaim['provider'], 'unknown'>;
const markers: Record<AlternateProvider, (env: NodeJS.ProcessEnv) => boolean> = {
  'gitlab-ci': e => e.GITLAB_CI === 'true',
  'azure-pipelines': e => e.TF_BUILD?.toLowerCase() === 'true',
  circleci: e => e.CIRCLECI === 'true',
  'bitbucket-pipelines': e => Boolean(e.BITBUCKET_PIPELINE_UUID || e.BITBUCKET_STEP_UUID),
};
const number = (v: string | undefined) => v && /^[1-9][0-9]{0,19}$/.test(v) ? v : undefined;
const sha = (v: string | undefined) => v && /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/i.test(v) ? v.toLowerCase() : undefined;
const uuid = (v: string | undefined) => {
  if (!v) return undefined;
  const s = v.startsWith('{') && v.endsWith('}') ? v.slice(1,-1) : v;
  return /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(s) ? s.toLowerCase() : undefined;
};
const host = (v: string | undefined) => v && /^[a-z0-9](?:[a-z0-9.-]{0,252}[a-z0-9])?$/i.test(v) ? v.toLowerCase() : undefined;
const repoId = (v: string | undefined) => v && /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,199}$/.test(v) ? v : undefined;

function fields(provider: AlternateProvider, e: NodeJS.ProcessEnv): Omit<CiIdentityClaim,'provider'|'source'|'state'> {
  switch (provider) {
    case 'gitlab-ci': {
      const instance = host(e.CI_SERVER_HOST);
      const project = number(e.CI_PROJECT_ID);
      const event = e.CI_MERGE_REQUEST_EVENT_TYPE;
      const kind = event === 'detached' || event === 'merged_result' || event === 'merge_train' ? event : undefined;
      return {
        runId: number(e.CI_PIPELINE_ID), jobId: number(e.CI_JOB_ID),
        repository: instance && project ? instance+'/'+project : undefined,
        commit: sha(e.CI_COMMIT_SHA),
        triggerCommit: kind === 'merged_result' || kind === 'merge_train' ? sha(e.CI_MERGE_REQUEST_SOURCE_BRANCH_SHA) : undefined,
        kind,
      };
    }
    case 'azure-pipelines': {
      const collection = uuid(e.SYSTEM_COLLECTIONID);
      const repository = repoId(e.BUILD_REPOSITORY_ID);
      const git = ['TfsGit', 'Git', 'GitHub'].includes(e.BUILD_REPOSITORY_PROVIDER ?? '');
      const pr = e.BUILD_REASON === 'PullRequest' || Boolean(e.BUILD_SOURCEBRANCH?.startsWith('refs/pull/'));
      return {
        runId: number(e.BUILD_BUILDID), jobId: uuid(e.SYSTEM_JOBID), runAttempt: number(e.SYSTEM_JOBATTEMPT),
        repository: git && collection && repository ? collection+'/'+repository : undefined,
        commit: git ? sha(e.BUILD_SOURCEVERSION) : undefined,
        triggerCommit: pr ? sha(e.SYSTEM_PULLREQUEST_SOURCECOMMITID) : undefined,
        kind: pr ? 'pull-request-merge' : undefined,
      };
    }
    case 'circleci':
      return { runId: uuid(e.CIRCLE_PIPELINE_ID), workflowId: uuid(e.CIRCLE_WORKFLOW_ID), jobId: uuid(e.CIRCLE_WORKFLOW_JOB_ID), repository: uuid(e.CIRCLE_PROJECT_ID), commit: sha(e.CIRCLE_SHA1) };
    case 'bitbucket-pipelines': {
      const pr = Boolean(e.BITBUCKET_PR_ID || e.BITBUCKET_PR_DESTINATION_COMMIT || e.BITBUCKET_MERGE_QUEUE_PR_IDS || e.BITBUCKET_BRANCH?.startsWith('bitbucket-merge-queue-'));
      return { runId: uuid(e.BITBUCKET_PIPELINE_UUID), jobId: uuid(e.BITBUCKET_STEP_UUID), repository: uuid(e.BITBUCKET_REPO_UUID), runAttempt: number(e.BITBUCKET_STEP_RUN_NUMBER),
        commit: pr ? undefined : sha(e.BITBUCKET_COMMIT), triggerCommit: pr ? sha(e.BITBUCKET_COMMIT) : undefined, kind: pr ? 'merge-checkout-unknown' : undefined };
    }
  }
}

/** Recognize named providers even before opt-in, so a CI job cannot accidentally fall through to local evidence. */
export function alternateCiClaim(env: NodeJS.ProcessEnv = process.env): CiIdentityClaim | undefined {
  const selected = env.OKPROOF_CI_PROVIDER;
  const found = (Object.keys(markers) as AlternateProvider[]).filter(p => markers[p](env));
  // Preserve the existing GitHub contract unless an alternate adapter was explicitly selected.
  if (githubActions.detect(env) && !selected) return undefined;
  if (!selected && found.length === 0) return undefined;
  const valid = selected && Object.prototype.hasOwnProperty.call(markers, selected) ? selected as AlternateProvider : undefined;
  const provider: CiIdentityClaim['provider'] = valid ?? (found.length === 1 ? found[0]! : 'unknown');
  const base = { provider, source: 'environment' as const };
  if (found.length > 1 || (githubActions.detect(env) && selected) || (valid && found.length === 1 && found[0] !== valid)) return { ...base, state: 'ambiguous' };
  if (!selected) return { ...base, state: 'opt-in-required' };
  if (!valid || !markers[valid](env)) return { ...base, state: 'incomplete' };
  const data = fields(valid, env);
  const ready = Boolean(data.runId && data.repository && data.jobId && data.commit &&
    (valid !== 'circleci' || data.workflowId) &&
    (valid !== 'azure-pipelines' && valid !== 'bitbucket-pipelines' || data.runAttempt));
  // Omit missing fields rather than synthesizing defaults; no credential-bearing URLs are read.
  return { ...base, state: ready ? 'ready' : 'incomplete', ...Object.fromEntries(Object.entries(data).filter(([,v]) => v !== undefined)) };
}
