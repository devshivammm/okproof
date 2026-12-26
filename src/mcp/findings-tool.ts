// Logic behind the MCP tool okproof_verify_findings (the tool definition lives in tools.ts).
import { readFile } from 'node:fs/promises';
import { DEFAULT_BLOCKING, isBlocking, isSeverityName, mdSafe, parseFindings, renderFindingsMarkdown, verifyFindings, type Severity } from '../verify-findings.js';

export const FINDINGS_SCHEMA = {
  type: 'object',
  properties: {
    findings: { anyOf: [{ type: 'string' }, { type: 'array', items: { type: 'object' } }], description: 'Either a path (inside the working directory) to a findings file (JSON or markdown, see docs/review-findings.md), or the findings themselves as an array of {id, title, claim, file?, line?, quote?, severity?, repro?}.' },
    base: { type: 'string', description: 'Pull request base ref. Findings about files outside `git diff base...HEAD` are outside-scope.' },
    blocking_severity: { type: 'string', enum: ['low', 'medium', 'high', 'critical'], description: 'low, medium, high or critical. A confirmed finding at or above this blocks. Default high.' },
    allow_commands: { type: 'boolean', description: 'Ask to run repro commands found in the findings. Default false: a findings file is untrusted. Honoured only when the MCP server was started with `okproof mcp --allow-commands`; otherwise those findings stay unverified.' },
  },
  required: ['findings'],
  additionalProperties: false,
};

/** Runs the checks and returns the report. `resolvePath` maps a findings path to a safe absolute path (throws when outside the working directory). */
export async function runFindingsTool(args: Record<string, unknown>, cwd: string, resolvePath: (p: string) => string, serverAllowsCommands = false): Promise<string> {
  const raw = args.findings;
  let text: string;
  if (typeof raw === 'string') text = await readFile(resolvePath(raw), 'utf8').catch(() => { throw new Error(`Cannot read the findings file ${raw}.`); });
  else if (Array.isArray(raw)) text = JSON.stringify(raw);
  else throw new Error('"findings" must be a path to a findings file or an array of findings.');
  const sev = args.blocking_severity === undefined ? DEFAULT_BLOCKING : String(args.blocking_severity);
  if (!isSeverityName(sev)) throw new Error('"blocking_severity" must be low, medium, high or critical.');
  const results = await verifyFindings(parseFindings(text), {
    cwd,
    base: typeof args.base === 'string' ? args.base : undefined,
    allowCommands: args.allow_commands === true && serverAllowsCommands,
    blockingSeverity: sev as Severity,
  });
  const blocking = results.filter((r) => isBlocking(r, sev as Severity));
  const head = blocking.length > 0 ? `Blocked: ${blocking.length} confirmed finding${blocking.length === 1 ? '' : 's'} at ${sev} or above (${blocking.map((r) => mdSafe(r.id)).join(', ')}). Fix them before calling the task done.` : `No confirmed finding at ${sev} or above.`;
  const refused = args.allow_commands === true && !serverAllowsCommands ? '\n\nNote: allow_commands was ignored. Repro commands run only when the server operator starts `okproof mcp --allow-commands`.' : '';
  return `${head}\n\n${renderFindingsMarkdown(results, sev as Severity)}${refused}`;
}
