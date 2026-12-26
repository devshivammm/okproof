// A process environment without the variables whose names look like secrets. Used for commands that run code the
// operator did not write (a repro command from a findings file, the test command of a pull request in diff,
// revert-check and mutate), so a token exported to the job is not handed to it.

const SECRET_PARTS = ['TOKEN', 'SECRET', 'PASSWORD', 'PASSWD', 'CREDENTIAL', 'PRIVATE_KEY', 'API_KEY', 'APIKEY', 'ACCESS_KEY', 'AUTH', 'COOKIE', 'SESSION'];
const SECRET_PREFIXES = ['GITHUB_TOKEN', 'NPM_', 'AWS_', 'AZURE_', 'GOOGLE_', 'ANTHROPIC', 'OPENAI', 'OKPROOF_ANTHROPIC'];

const SECRET_ALIAS = /(?:^|_)(?:KEY|PAT|DSN|PASS)$/;

/** A URL with user information can contain a credential even if its variable name looks ordinary. */
function credentialUrl(name: string, value: string | undefined): boolean {
  if (!(name === 'URL' || name.endsWith('_URL')) || value === undefined) return false;
  try {
    const url = new URL(value);
    return url.username !== '' || url.password !== '';
  } catch {
    return false;
  }
}

/** A best-effort filter by name and credential-bearing URL; not an environment sandbox. */
export function scrubEnv(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const out: NodeJS.ProcessEnv = {};
  for (const [k, v] of Object.entries(env)) {
    const name = k.toUpperCase();
    if (SECRET_PARTS.some((p) => name.includes(p)) || SECRET_PREFIXES.some((p) => name.startsWith(p)) || SECRET_ALIAS.test(name) || credentialUrl(name, v)) continue;
    out[k] = v;
  }
  return out;
}

// Opt-in strict mode forwards only these portable shell/runtime settings plus
// exact names selected by the operator. The child shell may create its own
// environment; this is not isolation of the command, filesystem or network.
const PORTABLE_ENV = ['PATH', 'Path', 'SystemRoot', 'WINDIR', 'COMSPEC', 'PATHEXT', 'TEMP', 'TMP', 'TMPDIR', 'LANG', 'LC_ALL', 'LC_CTYPE'];
const MAX_ALLOW_NAMES = 128;
const MAX_ALLOW_CHARS = 4096;

interface CommandEnvOptions {
  /** Worktree commands alone retain the existing explicit full-environment escape hatch. */
  allowInherit?: boolean;
  /** Defaults to the actual platform; tests can exercise Windows name semantics on other hosts. */
  windows?: boolean;
}

export function commandEnv(env: NodeJS.ProcessEnv, options: CommandEnvOptions = {}): NodeJS.ProcessEnv {
  const windows = options.windows ?? process.platform === 'win32';
  const compare = (key: string): string => windows ? key.toUpperCase() : key;
  const entries = Object.entries(env);
  const value = (name: string): string | undefined => {
    const matching = entries.filter(([key]) => compare(key) === compare(name));
    if (matching.length > 1) throw new Error('Ambiguous command environment policy variable names.');
    return matching[0]?.[1];
  };
  const mode = value('OKPROOF_COMMAND_ENV');
  const raw = value('OKPROOF_COMMAND_ENV_ALLOW') ?? '';
  const inherit = value('OKPROOF_INHERIT_ENV') === '1';
  if (mode !== undefined && mode !== '' && mode !== 'scrub' && mode !== 'strict') {
    throw new Error('OKPROOF_COMMAND_ENV must be scrub or strict.');
  }
  if (mode !== 'strict') {
    if (raw !== '') throw new Error('OKPROOF_COMMAND_ENV_ALLOW requires OKPROOF_COMMAND_ENV=strict.');
    return options.allowInherit && inherit ? env : scrubEnv(env);
  }
  if (inherit) throw new Error('strict command environment conflicts with OKPROOF_INHERIT_ENV=1 (--inherit-env).');
  if (raw.length > MAX_ALLOW_CHARS) throw new Error('OKPROOF_COMMAND_ENV_ALLOW is too long.');
  const names = raw === '' ? [] : raw.split(',').map((name) => name.trim());
  if (names.length > MAX_ALLOW_NAMES || names.some((name) => !/^[A-Za-z_][A-Za-z0-9_]*$/.test(name) || compare(name) === compare('OKPROOF_SIDE'))) {
    throw new Error('OKPROOF_COMMAND_ENV_ALLOW must contain exact comma-separated environment names; OKPROOF_SIDE is set by okproof.');
  }
  const allowed = new Set([...PORTABLE_ENV, ...names].map(compare));
  const seen = new Set<string>();
  const out: NodeJS.ProcessEnv = Object.create(null);
  for (const [key, v] of entries) {
    const folded = compare(key);
    if (!allowed.has(folded)) continue;
    if (seen.has(folded)) throw new Error('Ambiguous case aliases in the allowed command environment.');
    seen.add(folded);
    if (v !== undefined) out[key] = v;
  }
  return out;
}
