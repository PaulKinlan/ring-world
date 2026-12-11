// Streamable HTTP Remote Headless MCP endpoint (`POST /mcp`, JSON-RPC 2.0)
// implementing `docs/design/37-mcp-webmcp-and-shared-worlds.md`:
//   - `GET  /mcp` -> server capabilities & endpoint discovery metadata
//   - `POST /mcp` -> JSON-RPC 2.0 `initialize`, `notifications/initialized`, `ping`,
//                    `tools/list`, `tools/call`,
//                    `resources/list`, `resources/templates/list`, `resources/read`,
//                    `prompts/list`, `prompts/get`
// Enforces scoped `agent:<provider>:<slug>` identity, optional Bearer API token allowlist
// (`env.MCP_API_TOKENS`), per-agent read/write rate limits, and 100% MP2 closed vocabularies.
import { lineageKeys, listWorldGenerators } from '@arcward/worldgen';
import type { Env } from '../env.ts';
import { json, methodNotAllowed, readLimited, TooLarge } from '../lib/body.ts';
import {
  checkDualRateLimit,
  clientIpRateKey,
  RateLimiter,
  tokenBucketQuota,
} from '../lib/rate-limit.ts';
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
  res.headers.set('X-Content-Type-Options', 'nosniff');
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

const MAX_JSONRPC_ID_LEN = 256;
const MAX_ECHO_LABEL_LEN = 64;

function isPlainObject(raw: unknown): raw is Record<string, unknown> {
  return typeof raw === 'object' && raw !== null && !Array.isArray(raw);
}

function own(obj: Record<string, unknown>, key: string): unknown {
  return Object.hasOwn(obj, key) ? obj[key] : undefined;
}

function sanitizeControlText(raw: string, maxLen: number): string {
  let out = '';
  for (let i = 0; i < raw.length && out.length < maxLen; i++) {
    const code = raw.charCodeAt(i);
    if (code >= 0x20 && code !== 0x7f) {
      out += raw[i];
    }
  }
  return out.trim();
}

function hasControlChar(raw: string): boolean {
  for (let i = 0; i < raw.length; i++) {
    const code = raw.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f) return true;
  }
  return false;
}

function parseJsonRpcId(raw: unknown): JsonRpcId | undefined {
  if (raw === undefined) return undefined;
  if (raw === null) return null;
  if (typeof raw === 'string') {
    if (raw.length > MAX_JSONRPC_ID_LEN || hasControlChar(raw)) return undefined;
    return raw;
  }
  if (typeof raw === 'number' && Number.isFinite(raw)) return raw;
  return undefined;
}

function constantTimeEqual(a: string, b: string): boolean {
  let diff = a.length ^ b.length;
  const maxLen = Math.max(a.length, b.length);
  for (let i = 0; i < maxLen; i++) {
    const ca = i < a.length ? a.charCodeAt(i) : 0;
    const cb = i < b.length ? b.charCodeAt(i) : 0;
    diff |= ca ^ cb;
  }
  return diff === 0;
}

function bearerMatches(request: Request, configured: string): boolean {
  const auth = request.headers.get('authorization')?.trim() ?? '';
  if (!auth.toLowerCase().startsWith('bearer ')) return false;
  const presented = auth.slice(7).trim();
  if (!presented) return false;
  const tokens = configured
    .split(',')
    .map((t) => t.trim())
    .filter((t) => t.length > 0);
  if (tokens.length === 0) return false;
  let matched = 0;
  for (const token of tokens) {
    matched |= constantTimeEqual(presented, token) ? 1 : 0;
  }
  return matched === 1;
}

function authorizeBearer(request: Request, env: Env): boolean {
  const configured = typeof env?.MCP_API_TOKENS === 'string' ? env.MCP_API_TOKENS.trim() : '';
  if (!configured) return true;
  return bearerMatches(request, configured);
}

/** Remote MCP tools that write to shared worlds. */
export const MCP_WRITE_TOOL_NAMES: ReadonlySet<string> = new Set([
  'place_cairn',
  'place_echo_stone',
  'submit_shared_edit',
]);

/**
 * Per-IP buckets for MCP write & read endpoints, paired with per-agent buckets in `tools.ts`
 * and Workers Rate Limiting bindings across isolates (threat model 40, rule S2).
 */
const defaultWriteIpLimiter = new RateLimiter(8, 0.05);
const defaultReadIpLimiter = new RateLimiter(60, 10);

/**
 * Write tools need a token from `MCP_WRITE_TOKENS` (or `MCP_API_TOKENS`, which already
 * gates everything when set). With neither configured they are refused outside `ENV=dev`:
 * there is no server-issued identity yet (#4859), so anonymous writes are not allowed.
 */
export function authorizeWriteBearer(request: Request, env: Env): boolean {
  const writeTokens = typeof env?.MCP_WRITE_TOKENS === 'string' ? env.MCP_WRITE_TOKENS.trim() : '';
  const apiTokens = typeof env?.MCP_API_TOKENS === 'string' ? env.MCP_API_TOKENS.trim() : '';
  const configured = [writeTokens, apiTokens].filter((t) => t.length > 0).join(',');
  if (!configured) return env?.ENV === 'dev';
  return bearerMatches(request, configured);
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
        curatedProfileCount: lineageKeys(CURATED_MCP_GENERATOR_PROFILES).length,
        allRegisteredCurated: registered.every((g) => hasCuratedMcpGeneratorProfile(g.id)),
        wasmAcceleratedCount: registered.filter(
          (g) => resolveMcpGeneratorProfile(g.id).wasmAccelerated,
        ).length,
      },
      auth: {
        agentIdHeader: 'X-Arcward-Agent-Id',
        agentIdFormat: 'agent:<provider>:<slug>',
        bearerRequired: Boolean(env.MCP_API_TOKENS?.trim()),
        writeBearerRequired: env.ENV !== 'dev' || Boolean(env.MCP_WRITE_TOKENS?.trim()),
        writeTools: [...MCP_WRITE_TOOL_NAMES],
      },
      tools: MCP_TOOLS.map((t) => t.name),
      resources: MCP_RESOURCES.map((r) => r.uri),
      resourceTemplates: MCP_RESOURCE_TEMPLATES.map((t) => t.uriTemplate),
      prompts: MCP_PROMPTS.map((p) => p.name),
    });
  }

  if (request.method !== 'POST') {
    const res = methodNotAllowed('GET, POST');
    res.headers.set('Cache-Control', 'no-store');
    res.headers.set('MCP-Protocol-Version', MCP_PROTOCOL_VERSION);
    res.headers.set('X-Content-Type-Options', 'nosniff');
    return res;
  }

  const mediaType =
    (request.headers.get('content-type') ?? '').split(';')[0]?.trim().toLowerCase() ?? '';
  if (mediaType !== 'application/json') {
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

  if (!isPlainObject(parsed)) {
    return rpcErr(null, JSONRPC_INVALID_REQUEST, 'JSON-RPC request must be an object', 400);
  }
  const req = parsed;
  const hasId = Object.hasOwn(req, 'id');
  const id = hasId ? parseJsonRpcId(own(req, 'id')) : undefined;
  if (hasId && id === undefined) {
    return rpcErr(null, JSONRPC_INVALID_REQUEST, 'invalid JSON-RPC id', 400);
  }
  const replyId: JsonRpcId = id ?? null;
  const jsonrpc = own(req, 'jsonrpc');
  const method = own(req, 'method');
  if (jsonrpc !== '2.0' || typeof method !== 'string' || !method) {
    return rpcErr(replyId, JSONRPC_INVALID_REQUEST, 'invalid JSON-RPC 2.0 envelope', 400);
  }

  // Notifications have no `id` and expect `202 Accepted` with empty body.
  if (method === 'notifications/initialized' && !hasId) {
    const res = new Response(null, { status: 202 });
    res.headers.set('Cache-Control', 'no-store');
    res.headers.set('MCP-Protocol-Version', MCP_PROTOCOL_VERSION);
    res.headers.set('X-Content-Type-Options', 'nosniff');
    return res;
  }

  if (method === 'initialize') {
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

  if (method === 'ping') {
    return rpcOk(replyId, {});
  }

  if (method === 'tools/list') {
    return rpcOk(replyId, { tools: MCP_TOOLS });
  }

  if (method === 'resources/list') {
    return rpcOk(replyId, { resources: MCP_RESOURCES });
  }

  if (method === 'resources/templates/list') {
    return rpcOk(replyId, { resourceTemplates: MCP_RESOURCE_TEMPLATES });
  }

  if (method === 'resources/read') {
    if (!authorizeBearer(request, env)) {
      return rpcErr(replyId, JSONRPC_UNAUTHORIZED, 'missing or invalid MCP bearer token', 401);
    }
    const ipKey = clientIpRateKey(request);
    const readIpLim = opts.readIpLimiter ?? (env.ENV === 'dev' ? null : defaultReadIpLimiter);
    const nowMs = (opts.now ?? Date.now)();
    const rl = await checkDualRateLimit({
      ...(readIpLim ? { ipMemory: tokenBucketQuota(readIpLim, `${ipKey}:mcp-r`, nowMs) } : {}),
      identityBinding: { binding: env.RL_MCP_READ_ID, key: `mcp-r:res:${ipKey}` },
      ipBinding: { binding: env.RL_MCP_READ_IP, key: `mcp-r:ip:${ipKey}` },
    });
    if (!rl.allowed) {
      return rpcErr(
        replyId,
        JSONRPC_RATE_LIMITED,
        'read rate limit exceeded for this address',
        429,
      );
    }
    const rawParams = own(req, 'params');
    const params = isPlainObject(rawParams) ? rawParams : null;
    const rawUri = params ? own(params, 'uri') : undefined;
    const uri = typeof rawUri === 'string' ? rawUri : '';
    const outcome = await readMcpResource(uri, env);
    if (!outcome.ok) {
      return rpcErr(replyId, JSONRPC_INVALID_PARAMS, outcome.message, 400);
    }
    return rpcOk(replyId, outcome.result);
  }

  if (method === 'prompts/list') {
    return rpcOk(replyId, { prompts: MCP_PROMPTS });
  }

  if (method === 'prompts/get') {
    if (!authorizeBearer(request, env)) {
      return rpcErr(replyId, JSONRPC_UNAUTHORIZED, 'missing or invalid MCP bearer token', 401);
    }
    const rawParams = own(req, 'params');
    const params = isPlainObject(rawParams) ? rawParams : null;
    const rawName = params ? own(params, 'name') : undefined;
    const name = typeof rawName === 'string' ? rawName : '';
    const rawArgsCandidate = params ? own(params, 'arguments') : undefined;
    if (rawArgsCandidate !== undefined && !isPlainObject(rawArgsCandidate)) {
      return rpcErr(replyId, JSONRPC_INVALID_PARAMS, 'prompt arguments must be an object', 400);
    }
    const rawArgs: Record<string, unknown> = isPlainObject(rawArgsCandidate)
      ? rawArgsCandidate
      : {};
    const outcome = getMcpPrompt(name, rawArgs);
    if (!outcome.ok) {
      return rpcErr(replyId, JSONRPC_INVALID_PARAMS, outcome.message, 400);
    }
    return rpcOk(replyId, outcome.result);
  }

  if (method === 'tools/call') {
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
    const rawParams = own(req, 'params');
    const params = isPlainObject(rawParams) ? rawParams : null;
    const rawToolName = params ? own(params, 'name') : undefined;
    const toolName = typeof rawToolName === 'string' ? rawToolName : '';
    if (!toolName || !isMcpToolName(toolName)) {
      const safeToolName = sanitizeControlText(toolName, MAX_ECHO_LABEL_LEN);
      return rpcErr(
        replyId,
        JSONRPC_INVALID_PARAMS,
        `unknown tool: ${safeToolName || '(empty)'}`,
        400,
      );
    }
    const ipKey = clientIpRateKey(request);
    const nowMs = (opts.now ?? Date.now)();
    if (MCP_WRITE_TOOL_NAMES.has(toolName)) {
      if (!authorizeWriteBearer(request, env)) {
        return rpcErr(
          replyId,
          JSONRPC_UNAUTHORIZED,
          'write tools need an MCP write token (Authorization: Bearer); read tools stay open',
          401,
        );
      }
      // Local dev keeps lenient in-memory limits unless overridden; Workers RL bindings always run when bound.
      const ipLimiter = opts.writeIpLimiter ?? (env.ENV === 'dev' ? null : defaultWriteIpLimiter);
      const rl = await checkDualRateLimit({
        ...(ipLimiter ? { ipMemory: tokenBucketQuota(ipLimiter, `${ipKey}:mcp-w`, nowMs) } : {}),
        ipBinding: { binding: env.RL_WORLD_WRITE_IP, key: `mcp-w:ip:${ipKey}` },
      });
      if (!rl.allowed) {
        return rpcErr(
          replyId,
          JSONRPC_RATE_LIMITED,
          'write rate limit exceeded for this address',
          429,
        );
      }
    } else {
      const readIpLim = opts.readIpLimiter ?? (env.ENV === 'dev' ? null : defaultReadIpLimiter);
      const rl = await checkDualRateLimit({
        ...(readIpLim ? { ipMemory: tokenBucketQuota(readIpLim, `${ipKey}:mcp-r`, nowMs) } : {}),
        ipBinding: { binding: env.RL_MCP_READ_IP, key: `mcp-r:ip:${ipKey}` },
      });
      if (!rl.allowed) {
        return rpcErr(
          replyId,
          JSONRPC_RATE_LIMITED,
          'read rate limit exceeded for this address',
          429,
        );
      }
    }
    const rawToolArgs = params ? own(params, 'arguments') : undefined;
    if (rawToolArgs !== undefined && !isPlainObject(rawToolArgs)) {
      return rpcErr(replyId, JSONRPC_INVALID_PARAMS, 'tool arguments must be an object', 400);
    }
    const toolArgs: Record<string, unknown> = isPlainObject(rawToolArgs) ? rawToolArgs : {};
    try {
      const outcome = await executeMcpTool(toolName, toolArgs, identity, env, {
        ...opts,
        clientIpKey: ipKey,
        skipHandlerIpLimit: true,
      });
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
      const rawMsg = err instanceof Error ? err.message : 'tool execution failed';
      const msg = sanitizeControlText(rawMsg, 256) || 'tool execution failed';
      return rpcErr(replyId, JSONRPC_INTERNAL_ERROR, msg, 500);
    }
  }

  const safeMethod = sanitizeControlText(method, MAX_ECHO_LABEL_LEN);
  return rpcErr(
    replyId,
    JSONRPC_METHOD_NOT_FOUND,
    `method not found: ${safeMethod || '(empty)'}`,
    404,
  );
}
