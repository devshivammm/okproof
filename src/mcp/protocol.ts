// Newline-delimited JSON-RPC 2.0 for MCP, independent of any transport:
// feed it lines, it calls `write` with reply lines (no trailing newline).
import { errorMessage } from '../errors.js';
import { runTool, tools as defaultTools, type ToolDefinition } from './tools.js';

const SUPPORTED = ['2025-06-18', '2025-03-26', '2024-11-05'];
const LATEST = '2025-06-18';

export interface ProtocolOptions {
  write: (line: string) => void | Promise<void>;
  cwd?: string;
  version?: string;
  tools?: ToolDefinition[];
  log?: (message: string) => void;
  /** Let okproof_verify_findings run repro commands when the agent also asks for it. Default false. */
  allowCommands?: boolean;
}

type Id = string | number | null;

export interface Protocol {
  /** Handle one input line. Resolves once any reply has been written. */
  handleLine(line: string): Promise<void>;
  /** Answer a line that was dropped before it reached handleLine (too long). */
  rejectLine(message: string): Promise<void>;
  /** Answer a line the server had no room to queue: JSON-RPC -32000 "server busy" for its id; nothing for a notification or an unparseable line. */
  rejectBusy(line: string): Promise<void>;
}

/** Seconds one tool call may take before it is answered with an error: OKPROOF_MCP_TOOL_TIMEOUT (1 to 86400), else 900. */
export function toolTimeoutMs(env: NodeJS.ProcessEnv = process.env): number {
  const raw = env.OKPROOF_MCP_TOOL_TIMEOUT?.trim() ?? '';
  const n = /^\d{1,5}$/.test(raw) ? Number(raw) : NaN;
  return (n >= 1 && n <= 86_400 ? n : 900) * 1000;
}

export function createProtocol(options: ProtocolOptions): Protocol {
  const tools = options.tools ?? defaultTools;
  const cwd = options.cwd ?? process.cwd();
  const version = options.version ?? '0.0.0';
  const log = options.log ?? (() => {});
  /** The tool whose call timed out but has not ended yet. */
  let stuck: { name: string } | undefined;
  const state = { adds: 0 };
  // Before initialize, retain the legacy text-only compatibility behavior.
  let negotiated: string | undefined;

  const send = async (msg: object) => {
    await options.write(JSON.stringify(msg));
  };
  const reply = (id: Id, result: unknown) => send({ jsonrpc: '2.0', id, result });
  const fail = (id: Id, code: number, message: string) => send({ jsonrpc: '2.0', id, error: { code, message } });

  async function handleRequest(id: Id, method: string, params: unknown): Promise<void> {
    const p = params && typeof params === 'object' && !Array.isArray(params) ? (params as Record<string, unknown>) : undefined;
    switch (method) {
      case 'initialize': {
        const asked = p?.protocolVersion;
        negotiated = typeof asked === 'string' && SUPPORTED.includes(asked) ? asked : LATEST;
        return reply(id, {
          protocolVersion: negotiated,
          capabilities: { tools: {} },
          serverInfo: { name: 'okproof', version },
        });
      }
      case 'ping':
        return reply(id, {});
      case 'tools/list':
        return reply(id, { tools: tools.map((t) => ({ name: t.name, description: t.description, inputSchema: t.inputSchema, ...(negotiated === LATEST && t.outputSchema ? { outputSchema: t.outputSchema } : {}), ...(t.annotations ? { annotations: t.annotations } : {}) })) });
      case 'tools/call': {
        if (!p || typeof p.name !== 'string') return fail(id, -32602, 'tools/call needs params.name (string).');
        const tool = tools.find((t) => t.name === p.name);
        if (!tool) return fail(id, -32602, `Unknown tool "${p.name}". Available: ${tools.map((t) => t.name).join(', ')}.`);
        const args = p.arguments === undefined ? {} : p.arguments;
        if (typeof args !== 'object' || args === null || Array.isArray(args)) {
          return fail(id, -32602, 'params.arguments must be an object.');
        }
        // A call that outlived its timeout may still be writing: never start another tool beside it.
        if (stuck) return fail(id, -32002, `${stuck.name} timed out and is still running, so no other tool runs until it ends. Wait, or restart the okproof MCP server.`);
        // Calls run one at a time, so a tool that never returns would leave every later call waiting; answer instead.
        const limit = toolTimeoutMs();
        let timer: NodeJS.Timeout | undefined;
        const timedOut = new Promise<'timeout'>((resolve) => {
          timer = setTimeout(() => resolve('timeout'), limit);
        });
        const running = runTool(tool, args as Record<string, unknown>, { cwd, state, allowCommands: options.allowCommands === true }, negotiated === LATEST);
        try {
          const result = await Promise.race([running, timedOut]);
          if (result === 'timeout') {
            const entry = { name: tool.name };
            stuck = entry;
            void running.finally(() => {
              if (stuck === entry) stuck = undefined;
            });
            return fail(id, -32001, `${tool.name} did not finish within ${limit / 1000}s (OKPROOF_MCP_TOOL_TIMEOUT).`);
          }
          return reply(id, result);
        } finally {
          clearTimeout(timer);
        }
      }
      default:
        return fail(id, -32601, `Method not found: ${method}`);
    }
  }

  return {
    rejectLine: (message) => fail(null, -32600, `Invalid Request: ${message}`),
    async rejectBusy(line) {
      let id: unknown;
      try {
        id = (JSON.parse(line) as { id?: unknown } | null)?.id;
      } catch {
        return;
      }
      if (typeof id === 'string' || typeof id === 'number') await fail(id, -32000, 'server busy');
    },
    async handleLine(line) {
      const text = line.trim();
      if (text === '') return;
      let msg: unknown;
      try {
        msg = JSON.parse(text);
      } catch {
        return fail(null, -32700, 'Parse error: each line must be one JSON object.');
      }
      if (typeof msg !== 'object' || msg === null || Array.isArray(msg)) {
        return fail(null, -32600, 'Invalid Request: expected a single JSON-RPC object (batches are not supported).');
      }
      const m = msg as Record<string, unknown>;
      const hasId = 'id' in m && m.id !== undefined;
      if (typeof m.method !== 'string') {
        if ('result' in m || 'error' in m) return; // a response to something we never sent
        if (hasId) return fail(m.id as Id, -32600, 'Invalid Request: "method" must be a string.');
        return;
      }
      if (!hasId) {
        log(`notification ${m.method}`);
        return; // notifications never get a reply, known or not
      }
      const id = m.id;
      if (typeof id !== 'string' && typeof id !== 'number') return fail(null, -32600, 'Invalid Request: "id" must be a string or number.');
      try {
        await handleRequest(id, m.method, m.params);
      } catch (e) {
        log(`internal error: ${(e as Error).stack ?? e}`);
        await fail(id, -32603, `Internal error: ${errorMessage(e)}`);
      }
    },
  };
}
