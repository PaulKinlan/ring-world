// Contracts, rate limits, and W3C WebMCP (`navigator.modelContext`) types for `?flags=webmcp`
// (Lens 4 Phase 1B). Pure types & constants — zero DOM/WebGPU runtime dependencies.
import type { RingPos, ShaderDebugProbe } from '@arcward/core';
import type {
  AgentAutopilotRunResult,
  AgentLocalGrid,
  AgentNavMode,
  AgentScoutCandidate,
  AgentScoutGoal,
  AgentSurroundings,
  CraftTier,
} from '@arcward/sim';

/** CustomEvent name emitted on `document` whenever WebMCP status changes. */
export const WEBMCP_EVENT = 'arcward:webmcp';

/** Minimum interval (ms) between read-only spatial queries (`<= 2 req/s`). */
export const WEBMCP_OBSERVE_MIN_INTERVAL_MS = 500;
/** Minimum interval (ms) between GPU frame captures (`<= 1 req / 3 s`). */
export const WEBMCP_CAPTURE_MIN_INTERVAL_MS = 3_000;
/** Minimum allowed `capture_view` dimension (px). */
export const WEBMCP_CAPTURE_MIN_DIM = 128;
/** Maximum allowed `capture_view` dimension (px). */
export const WEBMCP_CAPTURE_MAX_DIM = 1024;
/** Default `capture_view` dimension (px). */
export const WEBMCP_CAPTURE_DEFAULT_DIM = 768;
/** Maximum simulated seconds permitted per `arcward_move_to` call. */
export const WEBMCP_MOVE_MAX_DURATION_S = 30;
/** Timeout (ms) waiting for `probeShaderDebug` reply from the render worker. */
export const WEBMCP_PROBE_TIMEOUT_MS = 3_000;

export interface WebMcpToolAnnotations {
  readonly readOnlyHint?: boolean;
  readonly destructiveHint?: boolean;
  readonly idempotentHint?: boolean;
  readonly openWorldHint?: boolean;
}

export interface WebMcpJsonSchema {
  readonly type: 'object';
  readonly properties: Readonly<Record<string, Readonly<Record<string, unknown>>>>;
  readonly required?: readonly string[];
  readonly additionalProperties?: boolean;
}

export interface WebMcpContentBlock {
  readonly type: 'text' | 'image';
  readonly text?: string;
  readonly data?: string;
  readonly mimeType?: string;
}

export interface WebMcpToolResult {
  readonly content: readonly WebMcpContentBlock[];
  readonly structuredContent?: unknown;
  readonly isError?: boolean;
}

export interface WebMcpToolDefinition {
  readonly name: string;
  readonly title: string;
  readonly description: string;
  readonly inputSchema: WebMcpJsonSchema;
  readonly annotations?: WebMcpToolAnnotations;
  execute(
    args: Record<string, unknown>,
    client?: unknown,
  ): Promise<WebMcpToolResult> | WebMcpToolResult;
}

/** Structural subset of W3C WebMCP `navigator.modelContext`. */
export interface ModelContextLike {
  registerTool?(tool: WebMcpToolDefinition, options?: { readonly signal?: AbortSignal }): unknown;
  unregisterTool?(name: string): void;
}

export interface WebMcpStatusDetail {
  readonly active: boolean;
  readonly paused: boolean;
  readonly busyTool: string | null;
  readonly registeredWithBrowser: boolean;
  readonly toolCount: number;
  readonly lastTool: string | null;
  readonly ring: string;
}

export interface WebMcpCapturePayload {
  readonly width: number;
  readonly height: number;
  readonly mimeType: string;
  readonly dataUrl?: string;
  readonly byteLength: number;
}

export interface WebMcpMoveResponse {
  readonly status: AgentAutopilotRunResult['status'] | 'aborted';
  readonly mode: AgentNavMode;
  readonly keyframesSent: number;
  readonly elapsedSimS: number;
  readonly distanceRemainingM: number;
  readonly recoveryAttempts: number;
  readonly finalPos: RingPos;
  readonly surroundings: AgentSurroundings;
}

export interface WebMcpLocomotionResponse {
  readonly mode: 'walk' | 'fly';
  readonly craftTier?: CraftTier;
  readonly lookApplied?: readonly [number, number];
}

export interface WebMcpScoutResponse {
  readonly goal: AgentScoutGoal;
  readonly count: number;
  readonly candidates: readonly AgentScoutCandidate[];
}

export interface WebMcpProbeResponse {
  readonly probe: ShaderDebugProbe;
}

export interface WebMcpToolOutcomeMap {
  arcward_observe_surroundings: AgentSurroundings;
  arcward_sample_local_grid: AgentLocalGrid;
  arcward_scout_for: WebMcpScoutResponse;
  arcward_move_to: WebMcpMoveResponse;
  arcward_set_locomotion: WebMcpLocomotionResponse;
  arcward_capture_view: WebMcpCapturePayload;
  arcward_probe_reticle: WebMcpProbeResponse;
}

export type WebMcpToolName = keyof WebMcpToolOutcomeMap;

export interface WebMcpController {
  readonly tools: readonly WebMcpToolDefinition[];
  readonly paused: boolean;
  readonly registeredWithBrowser: boolean;
  setPaused(paused: boolean): void;
  invoke(name: string, args?: Record<string, unknown>): Promise<WebMcpToolResult>;
  status(): WebMcpStatusDetail;
  stop(): void;
}
