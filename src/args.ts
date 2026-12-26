// Small argument helpers shared by the commands that take repeated flags
// (--results, --dir). Nothing here builds a regular expression from input.

export class CliUsageError extends Error {}

/** A present scalar option must have a nonblank value, without consuming another option. */
export function requireScalarValue(flag: string, value: string | undefined, separated: boolean): string {
  if (value === undefined || value.trim() === '' || (separated && value.startsWith('--'))) throw new CliUsageError(`${flag} needs a value.`);
  return value;
}

/** Removes every `--name value` / `--name=value` from `list`. Returns the values (in order) and the rest. Throws when a value is missing. */
export function takeValues(list: string[], name: string): { values: string[]; rest: string[] } {
  const flag = `--${name}`;
  const values: string[] = [];
  const rest: string[] = [];
  for (let i = 0; i < list.length; i++) {
    const a = list[i]!;
    if (a === flag) {
      values.push(requireScalarValue(flag, list[++i], true));
    } else if (a.startsWith(`${flag}=`)) {
      values.push(requireScalarValue(flag, a.slice(flag.length + 1), false));
    } else rest.push(a);
  }
  return { values, rest };
}

/** Removes a bare switch. */
export function takeSwitch(list: string[], name: string): { on: boolean; rest: string[] } {
  const flag = `--${name}`;
  return { on: list.includes(flag), rest: list.filter((a) => a !== flag) };
}

/** `--dir` values (each may hold several folders, one per line), or the positional folder, or the default. Distinct, in order. */
export function proofDirs(dirFlags: string[], positional: string | undefined, fallback = '.okproof'): string[] {
  const out: string[] = [];
  const add = (d: string): void => {
    const t = d.trim();
    if (t !== '' && !out.includes(t)) out.push(t);
  };
  for (const v of dirFlags) for (const line of v.split(/\r?\n/)) add(line);
  if (positional !== undefined) add(positional);
  if (out.length === 0) out.push(fallback);
  return out;
}
