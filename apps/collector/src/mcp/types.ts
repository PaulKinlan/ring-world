// Streamable HTTP Remote Headless MCP server contracts (`docs/design/37-mcp-webmcp-and-shared-worlds.md`).
// JSON-RPC 2.0 protocol types, scoped `agent:` identity enforcement, and closed tool schemas.
import type { RingPos } from '@arcward/core';

/** Public Streamable HTTP endpoint for Remote Headless MCP explorers. */
export const MCP_ENDPOINT = '/mcp';

/** Supported MCP protocol revision negotiated during `initialize`. */
export const MCP_PROTOCOL_VERSION = '2025-03-26';

export const MCP_SERVER_NAME = 'arcward-remote-mcp';
export const MCP_SERVER_VERSION = '0.1.0';

/** Maximum JSON-RPC request body size accepted on `POST /mcp` (64 KiB). */
export const MCP_MAX_BODY_BYTES = 65_536;

/** Hard cap on stateless `move_to` simulation duration per Worker request slice (seconds). */
export const MCP_MAX_MOVE_DURATION_S = 20;

/** Default and bounds for pure-CPU SVG topographic/horizon cards. */
export const MCP_TOPO_DEFAULT_SIZE_PX = 320;
export const MCP_TOPO_MIN_SIZE_PX = 160;
export const MCP_TOPO_MAX_SIZE_PX = 512;

export const JSONRPC_PARSE_ERROR = -32700;
export const JSONRPC_INVALID_REQUEST = -32600;
export const JSONRPC_METHOD_NOT_FOUND = -32601;
export const JSONRPC_INVALID_PARAMS = -32602;
export const JSONRPC_INTERNAL_ERROR = -32603;
export const JSONRPC_UNAUTHORIZED = -32001;
export const JSONRPC_FORBIDDEN = -32003;
export const JSONRPC_RATE_LIMITED = -32029;

export type JsonRpcId = string | number | null;

export interface JsonRpcRequest {
  readonly jsonrpc: '2.0';
  readonly id?: JsonRpcId;
  readonly method: string;
  readonly params?: Record<string, unknown>;
}

export interface JsonRpcErrorBody {
  readonly code: number;
  readonly message: string;
  readonly data?: unknown;
}

export interface JsonRpcResponse {
  readonly jsonrpc: '2.0';
  readonly id: JsonRpcId;
  readonly result?: unknown;
  readonly error?: JsonRpcErrorBody;
}

export interface McpToolAnnotations {
  readonly readOnlyHint?: boolean;
  readonly idempotentHint?: boolean;
  readonly openWorldHint?: boolean;
}

export interface McpToolDefinition {
  readonly name: McpToolName;
  readonly description: string;
  readonly inputSchema: Record<string, unknown>;
  readonly annotations?: McpToolAnnotations;
}

export const MCP_TOOL_NAMES = [
  'observe_surroundings',
  'sample_local_grid',
  'move_to',
  'scout_for',
  'place_cairn',
  'place_echo_stone',
  'render_topo_card',
  'list_nearby_landmarks',
  'plan_route',
  'get_shared_world_activity',
  'list_world_generators',
  'submit_shared_edit',
  'preview_world_generator',
  'get_habitat_profile',
  'list_world_activity',
  'compare_world_generators',
  'plan_scenic_circuit',
  'find_landmark_vista',
  'plan_orbital_launch',
  'list_active_shared_worlds',
] as const;

export type McpToolName = (typeof MCP_TOOL_NAMES)[number];

/** Authenticated scoped AI explorer identity (`agent:<provider>:<slug>`). */
export interface McpAgentIdentity {
  readonly authorId: string;
  readonly provider: string;
  readonly agentSlug: string;
}

export interface McpToolTextContent {
  readonly type: 'text';
  readonly text: string;
}

export interface McpToolCallResult {
  readonly content: readonly McpToolTextContent[];
  readonly structuredContent?: Record<string, unknown>;
  readonly isError?: boolean;
}

const AGENT_ID_RE = /^agent:([a-z0-9][a-z0-9_-]{0,23}):([a-zA-Z0-9][a-zA-Z0-9._-]{0,31})$/;

/**
 * Parses and enforces mandatory unmistakable `agent:<provider>:<slug>` identity.
 * Rejects human IDs, missing prefixes, control characters, and malformed slugs.
 */
export function parseMcpAgentIdentity(raw: string | null | undefined): McpAgentIdentity | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (trimmed.length === 0 || trimmed.length > 64) return null;
  const m = AGENT_ID_RE.exec(trimmed);
  if (!m) return null;
  const provider = m[1];
  const agentSlug = m[2];
  if (!provider || !agentSlug) return null;
  return {
    authorId: trimmed,
    provider,
    agentSlug,
  };
}

/** Validates an optional finite `RingPos` object supplied by an MCP client. */
export function parseOptionalRingPos(raw: unknown): RingPos | null | undefined {
  if (raw === undefined || raw === null) return undefined;
  if (typeof raw !== 'object' || Array.isArray(raw)) return null;
  const p = raw as Record<string, unknown>;
  if (
    typeof p.ts0 !== 'number' ||
    !Number.isSafeInteger(p.ts0) ||
    typeof p.s !== 'number' ||
    !Number.isFinite(p.s) ||
    typeof p.u !== 'number' ||
    !Number.isFinite(p.u) ||
    typeof p.h !== 'number' ||
    !Number.isFinite(p.h)
  ) {
    return null;
  }
  return { ts0: p.ts0, s: p.s, u: p.u, h: p.h };
}
