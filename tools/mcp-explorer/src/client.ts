// Zero-dependency typed Streamable HTTP JSON-RPC 2.0 client for Arcward's Remote Headless MCP
// server (`POST /mcp`, `GET /mcp`). Runs natively on Node 22+ with zero third-party packages.

export const DEFAULT_MCP_URL = 'https://arcward.app/mcp';
export const DEFAULT_AGENT_ID = 'agent:cli:mcp-explorer';
export const DEFAULT_TIMEOUT_MS = 15_000;
export const MAX_TIMEOUT_MS = 2_147_483_647;
export const MAX_MCP_RESPONSE_BYTES = 8 * 1024 * 1024;

const AGENT_ID_RE = /^agent:[a-z0-9][a-z0-9_-]{0,23}:[a-zA-Z0-9][a-zA-Z0-9._-]{0,31}$/;

export interface RingPos {
  readonly ts0: number;
  readonly s: number;
  readonly u: number;
  readonly h: number;
}

export interface McpClientOptions {
  readonly url?: string;
  readonly agentId?: string;
  readonly bearerToken?: string;
  readonly timeoutMs?: number;
  readonly fetchFn?: typeof fetch;
}

export interface McpBuildMetadata {
  readonly commit: string | null;
  readonly shortCommit: string | null;
  readonly commitUrl: string | null;
  readonly branch: string | null;
  readonly builtAt: string | null;
}

export interface McpWorldgenSummary {
  readonly registeredGeneratorsCount: number;
  readonly curatedProfileCount: number;
  readonly allRegisteredCurated: boolean;
  readonly wasmAcceleratedCount: number;
}

export interface McpServerInfo {
  readonly name: string;
  readonly version: string;
  readonly build?: McpBuildMetadata;
}

export interface McpInitializeResult {
  readonly protocolVersion: string;
  readonly capabilities: Record<string, unknown>;
  readonly serverInfo: McpServerInfo;
}

export interface McpToolDescriptor {
  readonly name: string;
  readonly description: string;
  readonly inputSchema: Record<string, unknown>;
}

export interface McpResourceDescriptor {
  readonly uri: string;
  readonly name: string;
  readonly description: string;
  readonly mimeType: string;
}

export interface McpResourceTemplateDescriptor {
  readonly uriTemplate: string;
  readonly name: string;
  readonly description: string;
  readonly mimeType: string;
}

export interface McpResourceContent {
  readonly uri: string;
  readonly mimeType: string;
  readonly text: string;
}

export interface McpPromptArgument {
  readonly name: string;
  readonly description: string;
  readonly required?: boolean;
}

export interface McpPromptDescriptor {
  readonly name: string;
  readonly description: string;
  readonly arguments?: readonly McpPromptArgument[];
}

export interface McpPromptMessage {
  readonly role: 'user' | 'assistant';
  readonly content: {
    readonly type: 'text';
    readonly text: string;
  };
}

export interface McpPromptResult {
  readonly description: string;
  readonly messages: readonly McpPromptMessage[];
}

export interface McpToolResult<T extends Record<string, unknown> = Record<string, unknown>> {
  readonly text: string;
  readonly structuredContent: T;
  readonly isError: boolean;
}

export interface McpDiscoveryInfo {
  readonly name: string;
  readonly version: string;
  readonly protocolVersion: string;
  readonly transport: string;
  readonly endpoint: string;
  readonly healthEndpoint?: string;
  readonly build?: McpBuildMetadata;
  readonly worldgen?: McpWorldgenSummary;
  readonly tools: readonly string[];
}

export class McpClientError extends Error {
  readonly code: number;
  readonly httpStatus: number;
  readonly data: unknown;

  constructor(message: string, code: number, httpStatus: number, data?: unknown) {
    super(message);
    this.name = 'McpClientError';
    this.code = code;
    this.httpStatus = httpStatus;
    this.data = data;
  }
}

export function isValidAgentId(raw: string): boolean {
  return typeof raw === 'string' && raw.length <= 64 && AGENT_ID_RE.test(raw.trim());
}

function isPlainObject(raw: unknown): raw is Record<string, unknown> {
  return typeof raw === 'object' && raw !== null && !Array.isArray(raw);
}

function own(obj: Record<string, unknown>, key: string): unknown {
  return Object.hasOwn(obj, key) ? obj[key] : undefined;
}

function hasControlChar(raw: string): boolean {
  for (let i = 0; i < raw.length; i++) {
    const code = raw.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f) return true;
  }
  return false;
}

function sanitizeControlText(raw: string, maxLen = 512): string {
  let out = '';
  for (let i = 0; i < raw.length && out.length < maxLen; i++) {
    const code = raw.charCodeAt(i);
    if (code >= 0x20 && code !== 0x7f) {
      out += raw[i];
    }
  }
  return out.trim();
}

async function cancelResponseBody(res: Response): Promise<void> {
  if (!res.body) return;
  try {
    await res.body.cancel();
  } catch {
    // Best-effort cleanup so HTTP keep-alive sockets are not leaked.
  }
}

async function readBoundedJson(
  res: Response,
  maxBytes: number,
  nonJsonMessage: string,
): Promise<unknown> {
  const rawContentLength = res.headers?.get('content-length');
  if (rawContentLength !== null && rawContentLength !== undefined) {
    const trimmedLength = rawContentLength.trim();
    if (/^\d+$/.test(trimmedLength)) {
      const declaredBytes = Number(trimmedLength);
      if (Number.isFinite(declaredBytes) && declaredBytes > maxBytes) {
        await cancelResponseBody(res);
        throw new McpClientError(
          `MCP response exceeded maximum allowed size (${maxBytes} bytes)`,
          -32004,
          res.status,
        );
      }
    }
  }

  let text: string;
  if (res.body && typeof res.body.getReader === 'function') {
    const reader = res.body.getReader();
    const chunks: Uint8Array[] = [];
    let totalBytes = 0;
    let completed = false;
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) {
          completed = true;
          break;
        }
        if (value) {
          totalBytes += value.byteLength;
          if (totalBytes > maxBytes) {
            try {
              await reader.cancel();
            } catch {
              // Ignore cancel errors during overflow abort.
            }
            throw new McpClientError(
              `MCP response exceeded maximum allowed size (${maxBytes} bytes)`,
              -32004,
              res.status,
            );
          }
          chunks.push(value);
        }
      }
    } finally {
      if (!completed) {
        try {
          await reader.cancel();
        } catch {
          // Best-effort reader cancellation on error/abort.
        }
      }
      try {
        reader.releaseLock();
      } catch {
        // Ignore if lock was already released.
      }
    }
    const combined = new Uint8Array(totalBytes);
    let offset = 0;
    for (const chunk of chunks) {
      combined.set(chunk, offset);
      offset += chunk.byteLength;
    }
    text = new TextDecoder().decode(combined);
  } else {
    text = await res.text();
    if (new TextEncoder().encode(text).byteLength > maxBytes) {
      throw new McpClientError(
        `MCP response exceeded maximum allowed size (${maxBytes} bytes)`,
        -32004,
        res.status,
      );
    }
  }

  try {
    return JSON.parse(text);
  } catch {
    throw new McpClientError(nonJsonMessage, -32700, res.status);
  }
}

function validateUrl(raw: string): string {
  if (typeof raw !== 'string' || hasControlChar(raw)) {
    throw new RangeError(`invalid MCP endpoint URL: ${String(raw)}`);
  }
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    throw new RangeError(`invalid MCP endpoint URL: ${raw}`);
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new RangeError(`MCP endpoint URL must use http or https: ${raw}`);
  }
  return parsed.toString();
}

export class ArcwardMcpClient {
  readonly url: string;
  readonly agentId: string;
  readonly #bearerToken: string | null;
  readonly #timeoutMs: number;
  readonly #fetchFn: typeof fetch;
  #nextId = 1;

  constructor(opts: McpClientOptions = {}) {
    const safeOpts = isPlainObject(opts) ? opts : {};
    const rawUrl = own(safeOpts, 'url');
    this.url = validateUrl(rawUrl === undefined ? DEFAULT_MCP_URL : (rawUrl as string));
    const rawAgentId = own(safeOpts, 'agentId');
    if (rawAgentId !== undefined && typeof rawAgentId !== 'string') {
      throw new RangeError('invalid agentId (must be a string matching agent:<provider>:<slug>)');
    }
    const agentId = (rawAgentId ?? DEFAULT_AGENT_ID).trim();
    if (!isValidAgentId(agentId)) {
      throw new RangeError(`invalid agentId "${agentId}" (must match agent:<provider>:<slug>)`);
    }
    this.agentId = agentId;
    const rawToken = own(safeOpts, 'bearerToken');
    if (rawToken !== undefined && typeof rawToken !== 'string') {
      throw new RangeError('bearerToken must be a string');
    }
    const token = rawToken ? rawToken.trim() : '';
    if (token.length > 0 && hasControlChar(token)) {
      throw new RangeError('bearerToken must not contain control characters');
    }
    this.#bearerToken = token.length > 0 ? token : null;
    const rawTimeout = own(safeOpts, 'timeoutMs');
    this.#timeoutMs =
      typeof rawTimeout === 'number' && Number.isFinite(rawTimeout) && rawTimeout > 0
        ? Math.max(1, Math.min(MAX_TIMEOUT_MS, Math.floor(rawTimeout)))
        : DEFAULT_TIMEOUT_MS;
    const rawFetch = own(safeOpts, 'fetchFn');
    this.#fetchFn = (rawFetch ?? globalThis.fetch) as typeof fetch;
    if (typeof this.#fetchFn !== 'function') {
      throw new Error('fetch is unavailable in this runtime');
    }
  }

  #headers(includeJson = true): Record<string, string> {
    const out: Record<string, string> = {
      'X-Arcward-Agent-Id': this.agentId,
    };
    if (includeJson) out['Content-Type'] = 'application/json';
    if (this.#bearerToken) out.Authorization = `Bearer ${this.#bearerToken}`;
    return out;
  }

  async #fetchUrlWithTimeout(targetUrl: string, init: RequestInit): Promise<Response> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.#timeoutMs);
    try {
      return await this.#fetchFn(targetUrl, { ...init, signal: controller.signal });
    } catch (err) {
      if (err instanceof Error && err.name === 'AbortError') {
        throw new McpClientError(`MCP request timed out after ${this.#timeoutMs} ms`, -32000, 408);
      }
      throw err;
    } finally {
      clearTimeout(timer);
    }
  }

  async #fetchWithTimeout(init: RequestInit): Promise<Response> {
    return this.#fetchUrlWithTimeout(this.url, init);
  }

  async #rpc<T>(method: string, params?: Record<string, unknown>): Promise<T> {
    const id = this.#nextId++;
    const payload =
      params !== undefined
        ? { jsonrpc: '2.0', id, method, params }
        : { jsonrpc: '2.0', id, method };
    const res = await this.#fetchWithTimeout({
      method: 'POST',
      headers: this.#headers(true),
      body: JSON.stringify(payload),
    });

    const body = await readBoundedJson(
      res,
      MAX_MCP_RESPONSE_BYTES,
      `MCP server returned non-JSON response (HTTP ${res.status})`,
    );

    if (!isPlainObject(body)) {
      throw new McpClientError('invalid JSON-RPC response envelope', -32600, res.status);
    }
    const rawError = own(body, 'error');
    if (rawError !== undefined && rawError !== null) {
      const errObj = isPlainObject(rawError) ? rawError : null;
      const rawCode = errObj ? own(errObj, 'code') : undefined;
      const code = typeof rawCode === 'number' && Number.isFinite(rawCode) ? rawCode : -32603;
      const rawMsg = errObj ? own(errObj, 'message') : undefined;
      const cleanMsg = typeof rawMsg === 'string' ? sanitizeControlText(rawMsg, 512) : '';
      const msg = cleanMsg || `MCP RPC error (HTTP ${res.status})`;
      const data = errObj ? own(errObj, 'data') : undefined;
      throw new McpClientError(msg, code, res.status, data);
    }
    if (!res.ok) {
      throw new McpClientError(`MCP HTTP error ${res.status}`, -32603, res.status, body);
    }
    if (!Object.hasOwn(body, 'result')) {
      throw new McpClientError('invalid JSON-RPC response: missing result', -32600, res.status);
    }
    return own(body, 'result') as T;
  }

  /** Queries `GET /mcp` server capability discovery metadata. */
  async discover(): Promise<McpDiscoveryInfo> {
    const res = await this.#fetchWithTimeout({
      method: 'GET',
      headers: this.#headers(false),
    });
    if (!res.ok) {
      await cancelResponseBody(res);
      throw new McpClientError(`GET /mcp failed (HTTP ${res.status})`, -32603, res.status);
    }
    const body = await readBoundedJson(
      res,
      MAX_MCP_RESPONSE_BYTES,
      `GET /mcp returned non-JSON response (HTTP ${res.status})`,
    );
    if (!isPlainObject(body)) {
      throw new McpClientError('GET /mcp returned invalid metadata envelope', -32600, res.status);
    }
    return body as unknown as McpDiscoveryInfo;
  }

  /** Queries same-origin `GET /health` hosted build/commit metadata (`#3699`). */
  async health(): Promise<Record<string, unknown>> {
    const healthUrl = new URL('/health', this.url).toString();
    const res = await this.#fetchUrlWithTimeout(healthUrl, {
      method: 'GET',
      headers: { Accept: 'application/json' },
    });
    if (!res.ok) {
      await cancelResponseBody(res);
      throw new McpClientError(`GET /health failed (HTTP ${res.status})`, -32603, res.status);
    }
    const body = await readBoundedJson(
      res,
      MAX_MCP_RESPONSE_BYTES,
      `GET /health returned non-JSON response (HTTP ${res.status})`,
    );
    if (!isPlainObject(body)) {
      throw new McpClientError(
        'GET /health returned invalid metadata envelope',
        -32600,
        res.status,
      );
    }
    return body;
  }

  /** Performs JSON-RPC `initialize` followed by `notifications/initialized`. */
  async initialize(): Promise<McpInitializeResult> {
    const init = await this.#rpc<McpInitializeResult>('initialize', {});
    try {
      const notifyRes = await this.#fetchWithTimeout({
        method: 'POST',
        headers: this.#headers(true),
        body: JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }),
      });
      await cancelResponseBody(notifyRes);
    } catch {
      // Best-effort notification.
    }
    return init;
  }

  async ping(): Promise<Record<string, unknown>> {
    return this.#rpc<Record<string, unknown>>('ping');
  }

  async listTools(): Promise<readonly McpToolDescriptor[]> {
    const res = await this.#rpc<unknown>('tools/list');
    const tools = isPlainObject(res) ? own(res, 'tools') : undefined;
    return Array.isArray(tools) ? (tools as McpToolDescriptor[]) : [];
  }

  async listResources(): Promise<readonly McpResourceDescriptor[]> {
    const res = await this.#rpc<unknown>('resources/list');
    const resources = isPlainObject(res) ? own(res, 'resources') : undefined;
    return Array.isArray(resources) ? (resources as McpResourceDescriptor[]) : [];
  }

  async listResourceTemplates(): Promise<readonly McpResourceTemplateDescriptor[]> {
    const res = await this.#rpc<unknown>('resources/templates/list');
    const templates = isPlainObject(res) ? own(res, 'resourceTemplates') : undefined;
    return Array.isArray(templates) ? (templates as McpResourceTemplateDescriptor[]) : [];
  }

  async readResource(uri: string): Promise<readonly McpResourceContent[]> {
    const trimmed = typeof uri === 'string' ? uri.trim() : '';
    if (!trimmed) throw new RangeError('readResource requires a non-empty URI');
    const res = await this.#rpc<unknown>('resources/read', {
      uri: trimmed,
    });
    const contents = isPlainObject(res) ? own(res, 'contents') : undefined;
    return Array.isArray(contents) ? (contents as McpResourceContent[]) : [];
  }

  async listPrompts(): Promise<readonly McpPromptDescriptor[]> {
    const res = await this.#rpc<unknown>('prompts/list');
    const prompts = isPlainObject(res) ? own(res, 'prompts') : undefined;
    return Array.isArray(prompts) ? (prompts as McpPromptDescriptor[]) : [];
  }

  async getPrompt(name: string, args?: Record<string, string>): Promise<McpPromptResult> {
    const trimmed = typeof name === 'string' ? name.trim() : '';
    if (!trimmed) throw new RangeError('getPrompt requires a non-empty prompt name');
    const safeArgs = isPlainObject(args) ? args : undefined;
    const params: Record<string, unknown> = {
      name: trimmed,
      ...(safeArgs && Object.keys(safeArgs).length > 0 ? { arguments: safeArgs } : {}),
    };
    const res = await this.#rpc<unknown>('prompts/get', params);
    const description = isPlainObject(res) ? own(res, 'description') : undefined;
    const messages = isPlainObject(res) ? own(res, 'messages') : undefined;
    return {
      description: typeof description === 'string' ? description : '',
      messages: Array.isArray(messages) ? (messages as McpPromptMessage[]) : [],
    };
  }

  async callTool<T extends Record<string, unknown> = Record<string, unknown>>(
    name: string,
    args: Record<string, unknown> = {},
  ): Promise<McpToolResult<T>> {
    const trimmed = typeof name === 'string' ? name.trim() : '';
    if (!trimmed) throw new RangeError('callTool requires a non-empty tool name');
    const safeArgs = isPlainObject(args) ? args : {};
    const raw = await this.#rpc<unknown>('tools/call', { name: trimmed, arguments: safeArgs });
    const rawObj = isPlainObject(raw) ? raw : null;
    const rawContent = rawObj ? own(rawObj, 'content') : undefined;
    const firstContent = Array.isArray(rawContent) ? rawContent[0] : undefined;
    const firstText = isPlainObject(firstContent) ? own(firstContent, 'text') : undefined;
    const text = typeof firstText === 'string' ? firstText : '';
    const rawStructured = rawObj ? own(rawObj, 'structuredContent') : undefined;
    const structuredContent = (isPlainObject(rawStructured) ? rawStructured : {}) as T;
    const rawIsError = rawObj ? own(rawObj, 'isError') : undefined;
    return { text, structuredContent, isError: Boolean(rawIsError) };
  }
}

export interface ExploreLoopOptions {
  /** Ring key or preset name (`amber-hollow`, `island-three`, `island-three-banded`, `rama`). */
  readonly ringKey: string;
  readonly steps?: number;
  readonly bearingDeg?: number;
  readonly stepDistM?: number;
  readonly mode?: 'walk' | 'glide' | 'flycycle' | 'ship';
  readonly worldMode?: 'private' | 'shared';
  readonly ends?: 'rim' | 'caps';
  readonly bands?: number;
  readonly generator?: string;
  readonly renderCard?: boolean;
  readonly cardView?: 'horizon' | 'topdown';
}

export interface ExploreStepLog {
  readonly step: number;
  readonly status: string;
  readonly elapsedSimS: number;
  readonly distanceRemainingM: number;
  readonly finalPos: RingPos;
}

export interface ExploreLoopResult {
  readonly ringKey: string;
  readonly worldMode: 'private' | 'shared';
  readonly serverInfo: McpServerInfo;
  readonly toolNames: readonly string[];
  readonly generators: readonly Record<string, unknown>[];
  readonly presets: readonly Record<string, unknown>[];
  readonly initialHabitat: Record<string, unknown> | null;
  readonly initialPos: RingPos | null;
  readonly landmarksCount: number;
  readonly plannedRoute: Record<string, unknown> | null;
  readonly stepsTaken: readonly ExploreStepLog[];
  readonly finalPos: RingPos | null;
  readonly topoCardSvg: string | null;
}

/**
 * Runs a complete headless explorer expedition against an Arcward Remote MCP server:
 * `initialize` -> `tools/list` -> `list_world_generators` -> `observe_surroundings` ->
 * `list_nearby_landmarks` -> `plan_route` -> multi-step `move_to` -> optional `render_topo_card`.
 */
export async function exploreLoop(
  client: ArcwardMcpClient,
  opts: ExploreLoopOptions,
): Promise<ExploreLoopResult> {
  if (!isPlainObject(opts)) {
    throw new RangeError('exploreLoop requires an options object');
  }
  const rawRingKey = own(opts, 'ringKey');
  const ringKey = typeof rawRingKey === 'string' ? rawRingKey.trim() : '';
  if (!ringKey) throw new RangeError('exploreLoop requires a non-empty ringKey');
  const steps =
    typeof opts.steps === 'number' && Number.isFinite(opts.steps)
      ? Math.max(0, Math.min(20, Math.floor(opts.steps)))
      : 3;
  const bearingDeg =
    typeof opts.bearingDeg === 'number' && Number.isFinite(opts.bearingDeg) ? opts.bearingDeg : 0;
  const stepDistM =
    typeof opts.stepDistM === 'number' && Number.isFinite(opts.stepDistM) && opts.stepDistM > 0
      ? Math.min(500, opts.stepDistM)
      : 45;
  const mode = opts.mode ?? 'walk';
  const worldMode = opts.worldMode ?? 'private';
  const worldPath = worldMode === 'shared' ? `/w/${ringKey}` : `/r/${ringKey}`;

  const habitatArgs: Record<string, unknown> = {
    ...(opts.ends ? { ends: opts.ends } : {}),
    ...(typeof opts.bands === 'number' && Number.isFinite(opts.bands) ? { bands: opts.bands } : {}),
    ...(opts.generator ? { generator: opts.generator } : {}),
  };

  const init = await client.initialize();
  const tools = await client.listTools();
  const toolNames = tools.map((t) => t.name);
  const hasTool = (name: string) => toolNames.includes(name);

  let generators: Record<string, unknown>[] = [];
  let presets: Record<string, unknown>[] = [];
  if (hasTool('list_world_generators')) {
    const catalogRes = await client.callTool<{
      generators?: Record<string, unknown>[];
      presets?: Record<string, unknown>[];
    }>('list_world_generators', {});
    generators = catalogRes.structuredContent.generators ?? [];
    presets = catalogRes.structuredContent.presets ?? [];
  }

  const obsRes = await client.callTool<{
    habitat?: Record<string, unknown>;
    surroundings?: { pose?: { pos?: RingPos } };
  }>('observe_surroundings', {
    ringKey,
    worldMode,
    worldPath,
    ...habitatArgs,
  });
  const initialHabitat = obsRes.structuredContent.habitat ?? null;
  let currentPos: RingPos | null = obsRes.structuredContent.surroundings?.pose?.pos ?? null;
  const initialPos = currentPos;

  let landmarksCount = 0;
  if (hasTool('list_nearby_landmarks')) {
    const lmRes = await client.callTool<{ landmarks?: unknown[] }>('list_nearby_landmarks', {
      ringKey,
      ...(currentPos ? { pos: currentPos } : {}),
      radiusM: 2_000,
      maxItems: 8,
      ...habitatArgs,
    });
    landmarksCount = Array.isArray(lmRes.structuredContent.landmarks)
      ? lmRes.structuredContent.landmarks.length
      : 0;
  }

  let plannedRoute: Record<string, unknown> | null = null;
  if (hasTool('plan_route') && steps > 0) {
    const routeRes = await client.callTool<{ route?: Record<string, unknown> }>('plan_route', {
      ringKey,
      ...(currentPos ? { pos: currentPos } : {}),
      target: { kind: 'bearing', bearingDeg, distM: Math.min(10_000, stepDistM * steps) },
      steps: Math.max(4, Math.min(24, steps * 2)),
      ...habitatArgs,
    });
    plannedRoute = routeRes.structuredContent.route ?? null;
  }

  const stepsTaken: ExploreStepLog[] = [];
  for (let i = 1; i <= steps; i++) {
    const moveRes = await client.callTool<{
      move?: {
        status?: string;
        elapsedSimS?: number;
        distanceRemainingM?: number;
        finalPos?: RingPos;
      };
    }>('move_to', {
      ringKey,
      worldMode,
      worldPath,
      ...(currentPos ? { pos: currentPos } : {}),
      target: { kind: 'bearing', bearingDeg, distM: stepDistM },
      mode,
      maxDurationS: 10,
    });
    const mv = moveRes.structuredContent.move;
    const nextPos = mv?.finalPos ?? currentPos ?? { ts0: 0, s: 0, u: 0, h: 0 };
    currentPos = nextPos;
    stepsTaken.push({
      step: i,
      status: mv?.status ?? 'unknown',
      elapsedSimS: typeof mv?.elapsedSimS === 'number' ? mv.elapsedSimS : 0,
      distanceRemainingM: typeof mv?.distanceRemainingM === 'number' ? mv.distanceRemainingM : 0,
      finalPos: nextPos,
    });
  }

  let topoCardSvg: string | null = null;
  if (opts.renderCard && hasTool('render_topo_card')) {
    const cardRes = await client.callTool<{ svg?: string }>('render_topo_card', {
      ringKey,
      ...(currentPos ? { pos: currentPos } : {}),
      view: opts.cardView ?? 'horizon',
      ...habitatArgs,
    });
    topoCardSvg =
      typeof cardRes.structuredContent.svg === 'string'
        ? cardRes.structuredContent.svg
        : cardRes.text || null;
  }

  return {
    ringKey,
    worldMode,
    serverInfo: init.serverInfo,
    toolNames,
    generators,
    presets,
    initialHabitat,
    initialPos,
    landmarksCount,
    plannedRoute,
    stepsTaken,
    finalPos: currentPos,
    topoCardSvg,
  };
}
