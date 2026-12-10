// Streamable HTTP Remote Headless MCP endpoint (`POST /mcp`, JSON-RPC 2.0)
// implementing `docs/design/37-mcp-webmcp-and-shared-worlds.md`:
//   - `GET  /mcp` -> server capabilities & endpoint discovery metadata
//   - `POST /mcp` -> JSON-RPC 2.0 `initialize`, `notifications/initialized`, `ping`,
//                    `tools/list`, `tools/call`,
//                    `resources/list`, `resources/templates/list`, `resources/read`,
//                    `prompts/list`, `prompts/get`
// Enforces scoped `agent:<provider>:<slug>` identity, optional Bearer API token allowlist
// (`env.MCP_API_TOKENS`), per-agent read/write rate limits, and 100% MP2 closed vocabularies.
import { listWorldGenerators } from '@arcward/worldgen';
import type { Env } from '../env.ts';
import { json, methodNotAllowed, readLimited, TooLarge } from '../lib/body.ts';
import { PUBLIC_HEALTH_ENDPOINT, resolveBuildMetadata } from '../routes/health.ts';
import {
  CURATED_MCP_GENERATOR_PROFILES,
  hasCuratedMcpGeneratorProfile,
  resolveMcpGeneratorProfile,
} from './catalog.ts';
import {
  getMcpPrompt,
  MCP_PROMPTS,
  MCP_RESOURCE_TEMPLATES,
  MCP_RESOURCES,
  readMcpResource,
} from './resources-prompts.ts';
import { executeMcpTool, isMcpToolName, MCP_TOOLS, type McpExecutionOptions } from './tools.ts';
import {
  JSONRPC_FORBIDDEN,
  JSONRPC_INTERNAL_ERROR,
  JSONRPC_INVALID_PARAMS,
  JSONRPC_INVALID_REQUEST,
  JSONRPC_METHOD_NOT_FOUND,
  JSONRPC_PARSE_ERROR,
  JSONRPC_RATE_LIMITED,
  JSONRPC_UNAUTHORIZED,
  type JsonRpcId,
  type JsonRpcResponse,
  MCP_ENDPOINT,
  MCP_MAX_BODY_BYTES,
  MCP_PROTOCOL_VERSION,
  MCP_SERVER_NAME,
  MCP_SERVER_VERSION,
  type McpAgentIdentity,
  parseMcpAgentIdentity,
} from './types.ts';

export { MCP_ENDPOINT };

function noStoreJson(body: unknown, status = 200): Response {
  const res = json(body, status);
  res.headers.set('Cache-Control', 'no-store');
  res.headers.set('MCP-Protocol-Version', MCP_PROTOCOL_VERSION);
  return res;
}

function rpcOk(id: JsonRpcId, result: unknown): Response {
  const body: JsonRpcResponse = { jsonrpc: '2.0', id, result };
  return noStoreJson(body, 200);
}

function rpcErr(
  id: JsonRpcId,
  code: number,
  message: string,
  httpStatus = 200,
  data?: unknown,
): Response {
  const body: JsonRpcResponse = {
    jsonrpc: '2.0',
    id,
    error: data !== undefined ? { code, message, data } : { code, message },
  };
  return noStoreJson(body, httpStatus);
}

function parseJsonRpcId(raw: unknown): JsonRpcId | undefined {
  if (raw === undefined) return undefined;
  if (raw === null || typeof raw === 'string') return raw;
  if (typeof raw === 'number' && Number.isFinite(raw)) return raw;
  return undefined;
}

function constantTimeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

function authorizeBearer(request: Request, env: Env): boolean {
  const configured = env.MCP_API_TOKENS?.trim();
  if (!configured) return true;
  const auth = request.headers.get('authorization')?.trim() ?? '';
  if (!auth.toLowerCase().startsWith('bearer ')) return false;
  const presented = auth.slice(7).trim();
  if (!presented) return false;
  const tokens = configured
    .split(',')
    .map((t) => t.trim())
    .filter((t) => t.length > 0);
  if (tokens.length === 0) return false;
  for (const token of tokens) {
    if (constantTimeEqual(presented, token)) return true;
  }
  return false;
}

function resolveAgentIdentity(request: Request): McpAgentIdentity | null {
  const headerId = request.headers.get('x-arcward-agent-id');
  return parseMcpAgentIdentity(headerId);
}

/** Handles `GET /mcp` and `POST /mcp` Streamable HTTP MCP requests. */
export async function handleMcp(
  request: Request,
  env: Env,
  opts: McpExecutionOptions = {},
): Promise<Response> {
  if (request.method === 'GET') {
    const build = await resolveBuildMetadata(request, env);
    const registered = listWorldGenerators();
    return noStoreJson({
      name: MCP_SERVER_NAME,
      version: MCP_SERVER_VERSION,
      protocolVersion: MCP_PROTOCOL_VERSION,
      transport: 'streamable-http',
      endpoint: MCP_ENDPOINT,
      healthEndpoint: PUBLIC_HEALTH_ENDPOINT,
      build,
      worldgen: {
        registeredGeneratorsCount: registered.length,
        curatedProfileCount: Object.keys(CURATED_MCP_GENERATOR_PROFILES).length,
        allRegisteredCurated: registered.every((g) => hasCuratedMcpGeneratorProfile(g.id)),
        wasmAcceleratedCount: registered.filter(
          (g) => resolveMcpGeneratorProfile(g.id).wasmAccelerated,
        ).length,
      },
      auth: {
        agentIdHeader: 'X-Arcward-Agent-Id',
        agentIdFormat: 'agent:<provider>:<slug>',
        bearerRequired: Boolean(env.MCP_API_TOKENS?.trim()),
      },
      tools: MCP_TOOLS.map((t) => t.name),
      resources: MCP_RESOURCES.map((r) => r.uri),
      resourceTemplates: MCP_RESOURCE_TEMPLATES.map((t) => t.uriTemplate),
      prompts: MCP_PROMPTS.map((p) => p.name),
    });
  }

  if (request.method !== 'POST') {
    return methodNotAllowed('GET, POST');
  }

  const ct = (request.headers.get('content-type') ?? '').toLowerCase();
  if (!ct.includes('application/json')) {
    return rpcErr(null, JSONRPC_INVALID_REQUEST, 'Content-Type must be application/json', 415);
  }

  let rawBody: string;
  try {
    rawBody = await readLimited(request, MCP_MAX_BODY_BYTES);
  } catch (err) {
    if (err instanceof TooLarge) {
      return rpcErr(null, JSONRPC_INVALID_REQUEST, 'request body too large', 413);
    }
    return rpcErr(null, JSONRPC_PARSE_ERROR, 'failed to read request body', 400);
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(rawBody);
  } catch {
    return rpcErr(null, JSONRPC_PARSE_ERROR, 'invalid JSON', 400);
  }

  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    return rpcErr(null, JSONRPC_INVALID_REQUEST, 'JSON-RPC request must be an object', 400);
  }
  const req = parsed as Record<string, unknown>;
  const id = parseJsonRpcId(req.id);
  const replyId: JsonRpcId = id ?? null;
  if (req.jsonrpc !== '2.0' || typeof req.method !== 'string' || !req.method) {
    return rpcErr(replyId, JSONRPC_INVALID_REQUEST, 'invalid JSON-RPC 2.0 envelope', 400);
  }

  // Notifications have no `id` and expect `202 Accepted` with empty body.
  if (req.method === 'notifications/initialized' && id === undefined) {
    const res = new Response(null, { status: 202 });
    res.headers.set('Cache-Control', 'no-store');
    res.headers.set('MCP-Protocol-Version', MCP_PROTOCOL_VERSION);
    return res;
  }

  if (req.method === 'initialize') {
    const build = await resolveBuildMetadata(request, env);
    return rpcOk(replyId, {
      protocolVersion: MCP_PROTOCOL_VERSION,
      capabilities: {
        tools: { listChanged: false },
        resources: { listChanged: false },
        prompts: { listChanged: false },
      },
      serverInfo: {
        name: MCP_SERVER_NAME,
        version: MCP_SERVER_VERSION,
        build,
      },
    });
  }

  if (req.method === 'ping') {
    return rpcOk(replyId, {});
  }

  if (req.method === 'tools/list') {
    return rpcOk(replyId, { tools: MCP_TOOLS });
  }

  if (req.method === 'resources/list') {
    return rpcOk(replyId, { resources: MCP_RESOURCES });
  }

  if (req.method === 'resources/templates/list') {
    return rpcOk(replyId, { resourceTemplates: MCP_RESOURCE_TEMPLATES });
  }

  if (req.method === 'resources/read') {
    if (!authorizeBearer(request, env)) {
      return rpcErr(replyId, JSONRPC_UNAUTHORIZED, 'missing or invalid MCP bearer token', 401);
    }
    const params =
      typeof req.params === 'object' && req.params !== null && !Array.isArray(req.params)
        ? (req.params as Record<string, unknown>)
        : null;
    const uri = typeof params?.uri === 'string' ? params.uri : '';
    const outcome = await readMcpResource(uri, env);
    if (!outcome.ok) {
      return rpcErr(replyId, JSONRPC_INVALID_PARAMS, outcome.message, 400);
    }
    return rpcOk(replyId, outcome.result);
  }

  if (req.method === 'prompts/list') {
    return rpcOk(replyId, { prompts: MCP_PROMPTS });
  }

  if (req.method === 'prompts/get') {
    if (!authorizeBearer(request, env)) {
      return rpcErr(replyId, JSONRPC_UNAUTHORIZED, 'missing or invalid MCP bearer token', 401);
    }
    const params =
      typeof req.params === 'object' && req.params !== null && !Array.isArray(req.params)
        ? (req.params as Record<string, unknown>)
        : null;
    const name = typeof params?.name === 'string' ? params.name : '';
    const rawArgs =
      typeof params?.arguments === 'object' &&
      params.arguments !== null &&
      !Array.isArray(params.arguments)
        ? (params.arguments as Record<string, unknown>)
        : {};
    const outcome = getMcpPrompt(name, rawArgs);
    if (!outcome.ok) {
      return rpcErr(replyId, JSONRPC_INVALID_PARAMS, outcome.message, 400);
    }
    return rpcOk(replyId, outcome.result);
  }

  if (req.method === 'tools/call') {
    if (!authorizeBearer(request, env)) {
      return rpcErr(replyId, JSONRPC_UNAUTHORIZED, 'missing or invalid MCP bearer token', 401);
    }
    const identity = resolveAgentIdentity(request);
    if (!identity) {
      return rpcErr(
        replyId,
        JSONRPC_UNAUTHORIZED,
        'missing or invalid X-Arcward-Agent-Id header (must match agent:<provider>:<slug>)',
        401,
      );
    }
    const params =
      typeof req.params === 'object' && req.params !== null && !Array.isArray(req.params)
        ? (req.params as Record<string, unknown>)
        : null;
    const toolName = typeof params?.name === 'string' ? params.name : '';
    if (!toolName || !isMcpToolName(toolName)) {
      return rpcErr(replyId, JSONRPC_INVALID_PARAMS, `unknown tool: ${toolName || '(empty)'}`, 400);
    }
    try {
      const outcome = await executeMcpTool(toolName, params?.arguments ?? {}, identity, env, opts);
      if (!outcome.ok) {
        if (outcome.error.kind === 'rate_limited') {
          return rpcErr(replyId, JSONRPC_RATE_LIMITED, outcome.error.message, 429);
        }
        if (outcome.error.kind === 'forbidden') {
          return rpcErr(replyId, JSONRPC_FORBIDDEN, outcome.error.message, 403);
        }
        if (outcome.error.kind === 'conflict') {
          return rpcErr(replyId, JSONRPC_INVALID_PARAMS, outcome.error.message, 409);
        }
        if (outcome.error.kind === 'invalid_params') {
          return rpcErr(replyId, JSONRPC_INVALID_PARAMS, outcome.error.message, 400);
        }
        return rpcErr(replyId, JSONRPC_INTERNAL_ERROR, outcome.error.message, 500);
      }
      return rpcOk(replyId, outcome.result);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'tool execution failed';
      return rpcErr(replyId, JSONRPC_INTERNAL_ERROR, msg, 500);
    }
  }

  return rpcErr(replyId, JSONRPC_METHOD_NOT_FOUND, `method not found: ${req.method}`, 404);
}
