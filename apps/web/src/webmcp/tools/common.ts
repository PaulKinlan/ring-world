// Shared runtime types, session guards, rate-limiting, probe/capture handles, and result builders for `webmcp/tools.ts`.
import type { InputSchema } from '@arcward/capabilities';
import { PROTOCOL_VERSION, type RingPos, type ShaderDebugProbe } from '@arcward/core';
import { obs } from '@arcward/obs';
import type { App } from '../../app.ts';
import {
  createWorkerFrameCapture,
  type WorkerFrameCaptureHandle,
} from '../../postcard/worker-capture.ts';
import type { ShadowWorldCache } from '../shadow-world.ts';
import {
  WEBMCP_CAPTURE_MIN_INTERVAL_MS,
  WEBMCP_OBSERVE_MIN_INTERVAL_MS,
  WEBMCP_PROBE_TIMEOUT_MS,
  type WebMcpLiveActivitySnapshot,
  type WebMcpToolDefinition,
  type WebMcpToolResult,
  type WebMcpWeatherTelemetry,
} from '../types.ts';

export interface WebMcpToolsRuntime {
  readonly app: App;
  readonly shadow: ShadowWorldCache;
  readonly now: () => number;
  readonly isPaused: () => boolean;
  readonly isStopped: () => boolean;
  readonly onActivity: (toolName: string | null) => void;
  readonly getLatestWeather?: () => WebMcpWeatherTelemetry | null;
  readonly getLiveActivity?: () => WebMcpLiveActivitySnapshot | null;
  readonly doc?: Document | null;
  readonly win?: Window | null;
  readonly fetchFn?: typeof fetch | null;
  readonly capture?: WorkerFrameCaptureHandle | null;
  readonly encodeCapture?: (
    rgba: ArrayBuffer,
    width: number,
    height: number,
  ) => Promise<{ mimeType: string; dataUrl?: string }>;
}

export interface WebMcpToolBundle {
  readonly tools: readonly WebMcpToolDefinition[];
  abortActiveMove(): void;
  dispose(): void;
}

export interface WebMcpToolBindingEntry {
  inputSchema: InputSchema;
  execute: WebMcpToolDefinition['execute'];
}

export interface WebMcpSessionHelpers {
  readonly rt: WebMcpToolsRuntime;
  readonly captureHandle: WorkerFrameCaptureHandle | null;
  readonly encodeCapture: (
    rgba: ArrayBuffer,
    width: number,
    height: number,
  ) => Promise<{ mimeType: string; dataUrl?: string }>;
  guardObserveRate(toolName: string): WebMcpToolResult | null;
  guardCaptureRate(): WebMcpToolResult | null;
  runTool(
    toolName: string,
    fn: () => Promise<WebMcpToolResult> | WebMcpToolResult,
  ): Promise<WebMcpToolResult>;
  isMoveInProgress(): boolean;
  setMoveAbort(abort: (() => void) | null): void;
  abortActiveMove(): void;
  teleportSim(
    mode: 'walk' | 'fly',
    pos: RingPos,
    look: readonly [number, number],
  ): WebMcpToolResult | null;
  requestProbe(normX: number, normY: number): Promise<ShaderDebugProbe>;
  dispose(): void;
}

export function okResult(structuredContent: unknown): WebMcpToolResult {
  return {
    content: [{ type: 'text', text: JSON.stringify(structuredContent) }],
    structuredContent,
  };
}

export function errResult(message: string): WebMcpToolResult {
  return {
    content: [{ type: 'text', text: message }],
    structuredContent: { error: message },
    isError: true,
  };
}

function safeObsEvent(name: string, data: Record<string, string | number | boolean>): void {
  try {
    obs.event(name, data);
  } catch {
    // Isolate telemetry errors from agent tool responses.
  }
}

export function readFiniteNumber(obj: Record<string, unknown>, key: string): number | undefined {
  const v = obj[key];
  return typeof v === 'number' && Number.isFinite(v) ? v : undefined;
}

export function parseRingPos(raw: unknown): RingPos | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  const ts0 = readFiniteNumber(r, 'ts0');
  const s = readFiniteNumber(r, 's');
  const u = readFiniteNumber(r, 'u');
  const h = readFiniteNumber(r, 'h');
  if (ts0 === undefined || s === undefined || u === undefined || h === undefined) return null;
  return { ts0: Math.trunc(ts0), s, u, h };
}

async function encodeRgbaToDataUrl(
  rgba: ArrayBuffer,
  width: number,
  height: number,
): Promise<{ mimeType: string; dataUrl?: string }> {
  if (typeof OffscreenCanvas === 'function' && typeof ImageData === 'function') {
    try {
      const canvas = new OffscreenCanvas(width, height);
      const ctx = canvas.getContext('2d');
      if (ctx) {
        ctx.putImageData(new ImageData(new Uint8ClampedArray(rgba), width, height), 0, 0);
        const blob = await canvas.convertToBlob({ type: 'image/webp', quality: 0.82 });
        const bytes = new Uint8Array(await blob.arrayBuffer());
        let binary = '';
        for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i] as number);
        return {
          mimeType: blob.type || 'image/webp',
          dataUrl: `data:${blob.type || 'image/webp'};base64,${btoa(binary)}`,
        };
      }
    } catch {
      // Fall through to raw metadata fallback when canvas encoding is unavailable (e.g. Node).
    }
  }
  return { mimeType: 'application/octet-stream' };
}

export function createWebMcpSessionHelpers(rt: WebMcpToolsRuntime): WebMcpSessionHelpers {
  let lastObserveMs = Number.NEGATIVE_INFINITY;
  let lastCaptureMs = Number.NEGATIVE_INFINITY;
  let activeMoveAbort: (() => void) | null = null;
  let activeProbeCancel: (() => void) | null = null;
  const ownsCapture = rt.capture === undefined && Boolean(rt.app?.render);
  const captureHandle: WorkerFrameCaptureHandle | null =
    rt.capture !== undefined
      ? rt.capture
      : rt.app?.render
        ? createWorkerFrameCapture(rt.app.render)
        : null;
  const encodeCapture = rt.encodeCapture ?? encodeRgbaToDataUrl;

  function guardActive(toolName: string): WebMcpToolResult | null {
    if (rt.isStopped()) return errResult('WebMCP session is stopped.');
    if (rt.isPaused()) {
      safeObsEvent('webmcp.blocked', { tool: toolName, reason: 'paused' });
      return errResult('Agent actions are paused by the human player.');
    }
    return null;
  }

  function guardObserveRate(toolName: string): WebMcpToolResult | null {
    const nowMs = rt.now();
    const waitMs = WEBMCP_OBSERVE_MIN_INTERVAL_MS - (nowMs - lastObserveMs);
    if (waitMs > 0) {
      safeObsEvent('webmcp.ratelimit', { tool: toolName, waitMs: Math.ceil(waitMs) });
      return errResult(`Rate limit exceeded for ${toolName}; retry in ${Math.ceil(waitMs)} ms.`);
    }
    lastObserveMs = nowMs;
    return null;
  }

  function guardCaptureRate(): WebMcpToolResult | null {
    const nowMs = rt.now();
    const waitMs = WEBMCP_CAPTURE_MIN_INTERVAL_MS - (nowMs - lastCaptureMs);
    if (waitMs > 0) {
      safeObsEvent('webmcp.ratelimit', {
        tool: 'arcward_capture_view',
        waitMs: Math.ceil(waitMs),
      });
      return errResult(
        `capture_view is rate-limited (<= 1 req / 3 s); retry in ${Math.ceil(waitMs)} ms.`,
      );
    }
    lastCaptureMs = nowMs;
    return null;
  }

  function abortActiveMove(): void {
    const abort = activeMoveAbort;
    activeMoveAbort = null;
    if (abort) {
      try {
        abort();
      } catch {
        // Ignore abort listener failures.
      }
    }
    try {
      // Clear any active sim path smoothly without teleporting the player.
      const live = rt.app?.readLiveView?.();
      const cur = rt.app?.readCurrentView?.();
      const pos = live?.pos ?? cur?.pos;
      const look = live?.look ?? cur?.look ?? [0, 0];
      if (rt.app?.sim && pos) {
        rt.app.sim.send({
          v: PROTOCOL_VERSION,
          type: 'followPath',
          keyframes: [{ atS: 0, pos, look: [look[0], look[1]] }],
        });
      }
    } catch {
      // Ignore channel send errors during teardown or paused stop.
    }
  }

  function teleportSim(
    mode: 'walk' | 'fly',
    pos: RingPos,
    look: readonly [number, number],
  ): WebMcpToolResult | null {
    const sim = rt.app?.sim;
    if (!sim) return errResult('Sim channel is not initialized yet.');
    abortActiveMove();
    sim.send({ v: PROTOCOL_VERSION, type: 'setMode', mode });
    sim.send({
      v: PROTOCOL_VERSION,
      type: 'teleport',
      pos,
      look: [look[0], look[1]],
    });
    return null;
  }

  function requestProbe(normX: number, normY: number): Promise<ShaderDebugProbe> {
    const render = rt.app?.render;
    if (!render) {
      return Promise.reject(new Error('Render worker channel is not available.'));
    }
    if (activeProbeCancel) {
      activeProbeCancel();
      activeProbeCancel = null;
    }
    return new Promise<ShaderDebugProbe>((resolve, reject) => {
      let settled = false;
      const cleanup = () => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        if (activeProbeCancel === cancel) activeProbeCancel = null;
        try {
          off();
        } catch {
          // Ignore unsubscribe errors.
        }
      };
      const cancel = () => {
        cleanup();
        reject(new Error('Reticle probe cancelled.'));
      };
      const timer = setTimeout(() => {
        cleanup();
        reject(new Error('Timed out waiting for render depth/normal probe.'));
      }, WEBMCP_PROBE_TIMEOUT_MS);
      const off = render.on('shaderDebugProbe', (msg) => {
        cleanup();
        resolve({
          normX: msg.normX,
          normY: msg.normY,
          depth: msg.depth,
          distanceM: msg.distanceM,
          worldPos: msg.worldPos,
          normal: msg.normal,
        });
      });
      activeProbeCancel = cancel;
      try {
        render.send({ v: PROTOCOL_VERSION, type: 'probeShaderDebug', normX, normY });
      } catch (err) {
        cleanup();
        reject(err instanceof Error ? err : new Error(String(err)));
      }
    });
  }

  async function runTool(
    toolName: string,
    fn: () => Promise<WebMcpToolResult> | WebMcpToolResult,
  ): Promise<WebMcpToolResult> {
    const blocked = guardActive(toolName);
    if (blocked) return blocked;
    rt.onActivity(toolName);
    safeObsEvent('webmcp.call', { tool: toolName });
    try {
      return await fn();
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      return errResult(msg);
    } finally {
      rt.onActivity(null);
    }
  }

  return {
    rt,
    captureHandle,
    encodeCapture,
    guardObserveRate,
    guardCaptureRate,
    runTool,
    isMoveInProgress: () => activeMoveAbort !== null,
    setMoveAbort: (abort) => {
      activeMoveAbort = abort;
    },
    abortActiveMove,
    teleportSim,
    requestProbe,
    dispose() {
      abortActiveMove();
      if (activeProbeCancel) {
        activeProbeCancel();
        activeProbeCancel = null;
      }
      if (ownsCapture && captureHandle) {
        captureHandle.dispose();
      }
    },
  };
}
