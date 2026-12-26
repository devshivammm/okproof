import { CliUsageError } from './args.js';
import { errorMessage } from './errors.js';

export type CliErrorCode = 'usage_error' | 'read_error' | 'execution_error';

export function printCliError(command: string, json: boolean, code: CliErrorCode, message: string): 2 {
  if (json) console.log(JSON.stringify({ schemaVersion: 1, command, ok: false, error: { code, message } }));
  else console.error(message);
  return 2;
}

export function cliException(command: string, json: boolean, error: unknown): 2 {
  if (error instanceof CliUsageError) return printCliError(command, json, 'usage_error', error.message);
  const code = (error as NodeJS.ErrnoException | undefined)?.code;
  return printCliError(command, json, code && ['ENOENT', 'EACCES', 'EISDIR', 'ENOTDIR', 'EPERM'].includes(code)
    ? 'read_error' : 'execution_error', errorMessage(error));
}
