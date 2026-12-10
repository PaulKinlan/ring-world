// W3C WebMCP tool implementations for `?flags=webmcp` (Lens 4 Phase 1B).
// Enforces rate limits, closed schemas, human pause/take-over sovereignty, and real sim physics.
import {
  fromAbsS,
  type PathKeyframe,
  PROTOCOL_VERSION,
  type RingEnds,
  type RingPos,
  type ShaderDebugProbe,
} from '@arcward/core';
import { obs } from '@arcward/obs';
import {
  type AgentNavMode,
  type AgentNavTarget,
  type AgentScoutGoal,
  type CraftTier,
  DEFAULT_LOCAL_GRID_SIZE,
  DEFAULT_RADAR_MAX_ITEMS,
  DEFAULT_RADAR_RADIUS_M,
  MAX_LOCAL_GRID_SIZE,
  MAX_RADAR_ITEMS,
  MIN_LOCAL_GRID_SIZE,
  observeSurroundings,
  sampleLocalGrid,
  scoutCandidates,
} from '@arcward/sim';
import { heightAt } from '@arcward/worldgen';
import type { App } from '../app.ts';
import {
  createWorkerFrameCapture,
  type WorkerFrameCaptureHandle,
} from '../postcard/worker-capture.ts';
import { inspectWebMcpSessionCapabilities } from './capabilities.ts';
import {
  buildWebMcpExpeditionBrief,
  compareWebMcpGenerators,
  WEBMCP_MAX_COMPARE_GENERATORS,
} from './compare-brief.ts';
import { buildWebMcpWorldCatalog, describeWebMcpHabitat } from './habitat.ts';
import { buildWebMcpDetailedWorldCatalog, planWebMcpHabitatNavigation } from './navigation-v4.ts';
import {
  planWebMcpOrbitalLaunch,
  queryWebMcpTransitAndCaves,
  WEBMCP_MAX_CAVES,
  WEBMCP_MAX_HUBS,
  WEBMCP_MAX_TRANSIT_RADIUS_M,
  WEBMCP_MIN_TRANSIT_RADIUS_M,
} from './orbital-transit-caves.ts';
import { planWebMcpRoute, type WebMcpPlanRouteTarget } from './route-planner.ts';
import {
  planWebMcpScenicCircuit,
  WEBMCP_MAX_CIRCUIT_STOPS,
  WEBMCP_MIN_CIRCUIT_STOPS,
} from './scenic-circuit.ts';
import { planAutopilotTrajectory, type ShadowWorldCache } from './shadow-world.ts';
import { buildWebMcpEnvironmentTelemetry, previewWebMcpWorldGenerator } from './telemetry.ts';
import {
  WEBMCP_CAPTURE_DEFAULT_DIM,
  WEBMCP_CAPTURE_MAX_DIM,
  WEBMCP_CAPTURE_MIN_DIM,
  WEBMCP_CAPTURE_MIN_INTERVAL_MS,
  WEBMCP_MOVE_MAX_DURATION_S,
  WEBMCP_OBSERVE_MIN_INTERVAL_MS,
  WEBMCP_PROBE_TIMEOUT_MS,
  type WebMcpCapturePayload,
  type WebMcpLiveActivitySnapshot,
  type WebMcpLocomotionResponse,
  type WebMcpMoveResponse,
  type WebMcpObserveSurroundingsResponse,
  type WebMcpProbeResponse,
  type WebMcpScoutResponse,
  type WebMcpToolDefinition,
  type WebMcpToolResult,
  type WebMcpWeatherTelemetry,
} from './types.ts';
import {
  buildWebMcpTerrainProfile,
  findWebMcpLandmarkVista,
  WEBMCP_MAX_VISTA_COUNT,
  WEBMCP_MIN_VISTA_COUNT,
  WEBMCP_VISTA_FEATURES,
} from './vista-profile.ts';

const DEG_TO_RAD = Math.PI / 180;
const VALID_SCOUT_GOALS = new Set<AgentScoutGoal>([
  'overlook',
  'waterfall',
  'ruin',
  'transit',
  'rim_cascade',
  'nearest_explorer',
]);
const VALID_NAV_MODES = new Set<AgentNavMode>(['walk', 'glide', 'flycycle', 'ship']);
const VALID_CRAFT_TIERS = new Set<CraftTier>(['none', 'suit', 'flycycle', 'ship']);

function okResult(structuredContent: unknown): WebMcpToolResult {
  return {
    content: [{ type: 'text', text: JSON.stringify(structuredContent) }],
    structuredContent,
  };
}

function errResult(message: string): WebMcpToolResult {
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

function readFiniteNumber(obj: Record<string, unknown>, key: string): number | undefined {
  const v = obj[key];
  return typeof v === 'number' && Number.isFinite(v) ? v : undefined;
}

function parseRingPos(raw: unknown): RingPos | null {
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

/**
 * Builds the 9 rate-limited, human-sovereignty-gated WebMCP tools wired directly to `app`,
 * `@arcward/sim`'s `agent-api`, `@arcward/worldgen` generators/route-planner, `captureFrame`,
 * `probeShaderDebug`, and `followPath`.
 */
export function createWebMcpTools(rt: WebMcpToolsRuntime): WebMcpToolBundle {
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

  const tools: WebMcpToolDefinition[] = [
    {
      name: 'arcward_observe_surroundings',
      title: 'Observe Surroundings',
      description:
        "Returns structured explorer pose, ring environment (sun/time/weather/thermals), O'Neill cylinder / ring habitat geometry & local effective gravity g(h), sorted nearby radar contacts, and forward obstacle/stuck hints.",
      annotations: { readOnlyHint: true, idempotentHint: true },
      inputSchema: {
        type: 'object',
        properties: {
          radiusM: { type: 'number', minimum: 50, maximum: 50_000 },
          maxItems: { type: 'integer', minimum: 1, maximum: MAX_RADAR_ITEMS },
        },
        additionalProperties: false,
      },
      execute: (args) =>
        runTool('arcward_observe_surroundings', () => {
          const limited = guardObserveRate('arcward_observe_surroundings');
          if (limited) return limited;
          const synced = rt.shadow.sync(rt.app);
          if (!synced) return errResult('Ringworld is not initialized yet.');
          const safeArgs = args && typeof args === 'object' ? args : {};
          const radiusM = readFiniteNumber(safeArgs, 'radiusM') ?? DEFAULT_RADAR_RADIUS_M;
          const maxItems = readFiniteNumber(safeArgs, 'maxItems') ?? DEFAULT_RADAR_MAX_ITEMS;
          const res = observeSurroundings(synced.world, {
            ground: synced.ground,
            water: synced.water,
            ctx: synced.ctx,
            radiusM,
            maxItems,
          });
          const enriched: WebMcpObserveSurroundingsResponse = {
            ...res,
            habitat: describeWebMcpHabitat(synced.spec, res.pose.pos),
          };
          return okResult(enriched);
        }),
    },
    {
      name: 'arcward_sample_local_grid',
      title: 'Sample Local Terrain Grid',
      description:
        'Returns an ego-oriented quantized terrain/water/walkability grid (default 17x17) around the explorer for geometric path planning at ~1% the token cost of screenshots.',
      annotations: { readOnlyHint: true, idempotentHint: true },
      inputSchema: {
        type: 'object',
        properties: {
          size: { type: 'integer', minimum: MIN_LOCAL_GRID_SIZE, maximum: MAX_LOCAL_GRID_SIZE },
          stepM: { type: 'number', minimum: 2, maximum: 500 },
        },
        additionalProperties: false,
      },
      execute: (args) =>
        runTool('arcward_sample_local_grid', () => {
          const limited = guardObserveRate('arcward_sample_local_grid');
          if (limited) return limited;
          const synced = rt.shadow.sync(rt.app);
          if (!synced) return errResult('Ringworld is not initialized yet.');
          const safeArgs = args && typeof args === 'object' ? args : {};
          const size = readFiniteNumber(safeArgs, 'size') ?? DEFAULT_LOCAL_GRID_SIZE;
          const stepM = readFiniteNumber(safeArgs, 'stepM') ?? 4;
          const grid = sampleLocalGrid(synced.world, {
            size,
            stepM,
            ground: synced.ground,
            water: synced.water,
            ctx: synced.ctx,
          });
          return okResult(grid);
        }),
    },
    {
      name: 'arcward_scout_for',
      title: 'Scout Nearby Destinations',
      description:
        'Finds and ranks nearby landmarks or destinations matching a goal (overlook, waterfall, ruin, transit, rim_cascade, nearest_explorer).',
      annotations: { readOnlyHint: true, idempotentHint: true },
      inputSchema: {
        type: 'object',
        properties: {
          goal: {
            type: 'string',
            enum: ['overlook', 'waterfall', 'ruin', 'transit', 'rim_cascade', 'nearest_explorer'],
          },
          radiusM: { type: 'number', minimum: 100, maximum: 50_000 },
          maxItems: { type: 'integer', minimum: 1, maximum: MAX_RADAR_ITEMS },
        },
        required: ['goal'],
        additionalProperties: false,
      },
      execute: (args) =>
        runTool('arcward_scout_for', () => {
          const limited = guardObserveRate('arcward_scout_for');
          if (limited) return limited;
          const synced = rt.shadow.sync(rt.app);
          if (!synced) return errResult('Ringworld is not initialized yet.');
          const safeArgs = args && typeof args === 'object' ? args : {};
          const goal = safeArgs.goal as AgentScoutGoal;
          if (!VALID_SCOUT_GOALS.has(goal)) {
            return errResult(`Unsupported scout goal "${String(safeArgs.goal)}".`);
          }
          const radiusM = readFiniteNumber(safeArgs, 'radiusM') ?? DEFAULT_RADAR_RADIUS_M;
          const maxItems = readFiniteNumber(safeArgs, 'maxItems') ?? 8;
          const candidates = scoutCandidates(synced.world, goal, {
            ground: synced.ground,
            water: synced.water,
            ctx: synced.ctx,
            radiusM,
            maxItems,
          });
          const payload: WebMcpScoutResponse = {
            goal,
            count: candidates.length,
            candidates,
          };
          return okResult(payload);
        }),
    },
    {
      name: 'arcward_move_to',
      title: 'Move via Physics Autopilot',
      description:
        'Navigates toward a RingPos or (bearingDeg, distM) target using real sim physics with automatic stuck recovery (never teleports; <= 30 s per call; immediately abortable by human Pause / Take Over).',
      annotations: { readOnlyHint: false },
      inputSchema: {
        type: 'object',
        properties: {
          pos: {
            type: 'object',
            properties: {
              ts0: { type: 'integer' },
              s: { type: 'number' },
              u: { type: 'number' },
              h: { type: 'number' },
            },
            required: ['ts0', 's', 'u', 'h'],
          },
          bearingDeg: { type: 'number' },
          distM: { type: 'number', minimum: 1, maximum: 50_000 },
          mode: { type: 'string', enum: ['walk', 'glide', 'flycycle', 'ship'] },
          maxDurationS: { type: 'number', minimum: 0.5, maximum: WEBMCP_MOVE_MAX_DURATION_S },
          run: { type: 'boolean' },
        },
        additionalProperties: false,
      },
      execute: (args) =>
        runTool('arcward_move_to', () => {
          if (activeMoveAbort !== null) {
            return errResult('Another move_to navigation is already in progress.');
          }
          const safeArgs = args && typeof args === 'object' ? args : {};
          const rawMode = safeArgs.mode;
          const mode: AgentNavMode =
            typeof rawMode === 'string' && VALID_NAV_MODES.has(rawMode as AgentNavMode)
              ? (rawMode as AgentNavMode)
              : 'walk';
          const synced = rt.shadow.sync(
            rt.app,
            mode === 'flycycle' || mode === 'ship' ? ['craft'] : [],
          );
          if (!synced) return errResult('Ringworld is not initialized yet.');

          let target: AgentNavTarget | null = null;
          const parsedPos = parseRingPos(safeArgs.pos);
          if (parsedPos) {
            target = { kind: 'pos', pos: parsedPos };
          } else {
            const bearingDeg = readFiniteNumber(safeArgs, 'bearingDeg');
            const distM = readFiniteNumber(safeArgs, 'distM');
            if (bearingDeg !== undefined && distM !== undefined && distM > 0) {
              target = { kind: 'bearing', bearingDeg, distM };
            }
          }
          if (!target) {
            return errResult('Provide either { pos: { ts0, s, u, h } } or { bearingDeg, distM }.');
          }

          const maxDurationS =
            readFiniteNumber(safeArgs, 'maxDurationS') ?? WEBMCP_MOVE_MAX_DURATION_S;
          const run = safeArgs.run !== false;

          let aborted = false;
          activeMoveAbort = () => {
            aborted = true;
          };

          try {
            const planned = planAutopilotTrajectory(synced, {
              target,
              mode,
              maxDurationS,
              run,
            });
            if (aborted || rt.isPaused() || rt.isStopped()) {
              const abortedPayload: WebMcpMoveResponse = {
                status: 'aborted',
                mode,
                keyframesSent: 0,
                elapsedSimS: 0,
                distanceRemainingM: planned.run.distanceRemainingM,
                recoveryAttempts: planned.run.recoveryAttempts,
                finalPos: planned.run.finalPos,
                surroundings: planned.run.surroundings,
              };
              return okResult(abortedPayload);
            }

            let keyframesSent = 0;
            if (rt.app.sim && planned.keyframes.length > 0) {
              if (mode === 'flycycle' || mode === 'ship') {
                rt.app.sim.send({ v: PROTOCOL_VERSION, type: 'setCraftTier', tier: mode });
              } else {
                rt.app.sim.send({ v: PROTOCOL_VERSION, type: 'setMode', mode: 'walk' });
              }
              rt.app.sim.send({
                v: PROTOCOL_VERSION,
                type: 'followPath',
                keyframes: planned.keyframes as PathKeyframe[],
              });
              keyframesSent = planned.keyframes.length;
            }

            const payload: WebMcpMoveResponse = {
              status: planned.run.status,
              mode,
              keyframesSent,
              elapsedSimS: planned.run.elapsedSimS,
              distanceRemainingM: planned.run.distanceRemainingM,
              recoveryAttempts: planned.run.recoveryAttempts,
              finalPos: planned.run.finalPos,
              surroundings: planned.run.surroundings,
            };
            return okResult(payload);
          } finally {
            activeMoveAbort = null;
          }
        }),
    },
    {
      name: 'arcward_set_locomotion',
      title: 'Set Locomotion or Look Direction',
      description:
        'Switches walk/fly mode, selects craft tier (none, suit, flycycle, ship), and/or smoothly turns look direction (yawDeg, pitchDeg) without teleporting.',
      annotations: { readOnlyHint: false },
      inputSchema: {
        type: 'object',
        properties: {
          mode: { type: 'string', enum: ['walk', 'fly'] },
          craftTier: { type: 'string', enum: ['none', 'suit', 'flycycle', 'ship'] },
          yawDeg: { type: 'number' },
          pitchDeg: { type: 'number', minimum: -85, maximum: 85 },
        },
        additionalProperties: false,
      },
      execute: (args) =>
        runTool('arcward_set_locomotion', () => {
          const sim = rt.app?.sim;
          if (!sim) return errResult('Sim worker channel is not available.');
          const safeArgs = args && typeof args === 'object' ? args : {};

          const mode: 'walk' | 'fly' = safeArgs.mode === 'fly' ? 'fly' : 'walk';
          if (safeArgs.mode === 'walk' || safeArgs.mode === 'fly') {
            sim.send({ v: PROTOCOL_VERSION, type: 'setMode', mode });
          }

          let craftTier: CraftTier | undefined;
          if (
            typeof safeArgs.craftTier === 'string' &&
            VALID_CRAFT_TIERS.has(safeArgs.craftTier as CraftTier)
          ) {
            craftTier = safeArgs.craftTier as CraftTier;
            sim.send({ v: PROTOCOL_VERSION, type: 'setCraftTier', tier: craftTier });
          }

          const yawDeg = readFiniteNumber(safeArgs, 'yawDeg');
          const pitchDeg = readFiniteNumber(safeArgs, 'pitchDeg');
          let lookApplied: readonly [number, number] | undefined;
          if (yawDeg !== undefined || pitchDeg !== undefined) {
            const live = rt.app.readLiveView?.();
            const cur = rt.app.readCurrentView?.();
            const pos = live?.pos ?? cur?.pos;
            const curLook = live?.look ?? cur?.look ?? [0, 0];
            if (pos) {
              const targetYaw = yawDeg !== undefined ? yawDeg * DEG_TO_RAD : curLook[0];
              const clampedPitchDeg =
                pitchDeg !== undefined ? Math.max(-85, Math.min(85, pitchDeg)) : undefined;
              const targetPitch =
                clampedPitchDeg !== undefined ? clampedPitchDeg * DEG_TO_RAD : curLook[1];
              sim.send({
                v: PROTOCOL_VERSION,
                type: 'followPath',
                keyframes: [
                  { atS: 0, pos, look: [curLook[0], curLook[1]] },
                  { atS: 0.25, pos, look: [targetYaw, targetPitch] },
                ],
              });
              lookApplied = [
                Math.round((targetYaw / DEG_TO_RAD) * 10) / 10,
                Math.round((targetPitch / DEG_TO_RAD) * 10) / 10,
              ];
            }
          }

          const payload: WebMcpLocomotionResponse = {
            mode,
            ...(craftTier !== undefined ? { craftTier } : {}),
            ...(lookApplied !== undefined ? { lookApplied } : {}),
          };
          return okResult(payload);
        }),
    },
    {
      name: 'arcward_capture_view',
      title: 'Capture Current Viewport Snapshot',
      description:
        'Captures a one-shot clean GPU frame from the active render worker (maxDim 128-1024 px, rate-limited to <= 1 request per 3 seconds). Prefer observe_surroundings / sample_local_grid for navigation loops.',
      annotations: { readOnlyHint: true },
      inputSchema: {
        type: 'object',
        properties: {
          maxDim: {
            type: 'integer',
            minimum: WEBMCP_CAPTURE_MIN_DIM,
            maximum: WEBMCP_CAPTURE_MAX_DIM,
          },
        },
        additionalProperties: false,
      },
      execute: (args) =>
        runTool('arcward_capture_view', async () => {
          if (!captureHandle) return errResult('Render worker frame capture is unavailable.');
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

          const safeArgs = args && typeof args === 'object' ? args : {};
          const rawDim = readFiniteNumber(safeArgs, 'maxDim') ?? WEBMCP_CAPTURE_DEFAULT_DIM;
          const maxDim = Math.max(
            WEBMCP_CAPTURE_MIN_DIM,
            Math.min(WEBMCP_CAPTURE_MAX_DIM, Math.round(rawDim)),
          );

          const raw = await captureHandle.requestRaw({ scale: 1, maxDim });
          const encoded = await encodeCapture(raw.rgba, raw.width, raw.height);
          const payload: WebMcpCapturePayload = {
            width: raw.width,
            height: raw.height,
            mimeType: encoded.mimeType,
            ...(encoded.dataUrl !== undefined ? { dataUrl: encoded.dataUrl } : {}),
            byteLength: raw.rgba.byteLength,
          };
          return okResult(payload);
        }),
    },
    {
      name: 'arcward_probe_reticle',
      title: 'Probe Depth & Surface Normal at Viewport Coordinates',
      description:
        'Runs a 1x1 GPU depth/normal raycast at normalized [0, 1] screen coordinates (defaults to center reticle 0.5, 0.5).',
      annotations: { readOnlyHint: true, idempotentHint: true },
      inputSchema: {
        type: 'object',
        properties: {
          normX: { type: 'number', minimum: 0, maximum: 1 },
          normY: { type: 'number', minimum: 0, maximum: 1 },
        },
        additionalProperties: false,
      },
      execute: (args) =>
        runTool('arcward_probe_reticle', async () => {
          const limited = guardObserveRate('arcward_probe_reticle');
          if (limited) return limited;
          const safeArgs = args && typeof args === 'object' ? args : {};
          const normX = Math.max(0, Math.min(1, readFiniteNumber(safeArgs, 'normX') ?? 0.5));
          const normY = Math.max(0, Math.min(1, readFiniteNumber(safeArgs, 'normY') ?? 0.5));
          const probe = await requestProbe(normX, normY);
          const payload: WebMcpProbeResponse = { probe };
          return okResult(payload);
        }),
    },
    {
      name: 'arcward_list_world_generators',
      title: 'List World Generators & Habitat Presets',
      description:
        "Returns all registered pluggable @arcward/worldgen generators, curated Open Ringworld & O'Neill Cylinder Option A/B presets with physical parameters, and the currently loaded world summary.",
      annotations: { readOnlyHint: true, idempotentHint: true },
      inputSchema: {
        type: 'object',
        properties: {},
        additionalProperties: false,
      },
      execute: () =>
        runTool('arcward_list_world_generators', () => {
          const limited = guardObserveRate('arcward_list_world_generators');
          if (limited) return limited;
          return okResult(buildWebMcpWorldCatalog(rt.app?.spec ?? null));
        }),
    },
    {
      name: 'arcward_plan_route',
      title: 'Plan Deterministic Waypoint Route',
      description:
        "Computes a pure-CPU wrap-safe waypoint route over @arcward/worldgen with elevation profile (min/max height), slope/boundary warnings, optional O'Neill Option B window-strip ground avoidance, and recommended locomotion mode.",
      annotations: { readOnlyHint: true, idempotentHint: true },
      inputSchema: {
        type: 'object',
        properties: {
          pos: {
            type: 'object',
            properties: {
              ts0: { type: 'integer' },
              s: { type: 'number' },
              u: { type: 'number' },
              h: { type: 'number' },
            },
            required: ['ts0', 's', 'u', 'h'],
          },
          targetS: { type: 'number' },
          targetU: { type: 'number' },
          bearingDeg: { type: 'number' },
          distM: { type: 'number', minimum: 1, maximum: 10_000 },
          steps: { type: 'integer', minimum: 4, maximum: 24 },
          avoidWindowStrips: { type: 'boolean' },
        },
        additionalProperties: false,
      },
      execute: (args) =>
        runTool('arcward_plan_route', () => {
          const limited = guardObserveRate('arcward_plan_route');
          if (limited) return limited;
          const synced = rt.shadow.sync(rt.app);
          if (!synced) return errResult('Ringworld is not initialized yet.');
          const safeArgs = args && typeof args === 'object' ? args : {};
          let target: WebMcpPlanRouteTarget | null = null;
          const parsedPos = parseRingPos(safeArgs.pos);
          if (parsedPos) {
            target = { kind: 'pos', pos: parsedPos };
          } else {
            const targetS = readFiniteNumber(safeArgs, 'targetS');
            const targetU = readFiniteNumber(safeArgs, 'targetU');
            if (targetS !== undefined && targetU !== undefined) {
              const origin = synced.world.view.pos;
              const circumferenceM = synced.spec.circumferenceM;
              target = {
                kind: 'pos',
                pos:
                  Number.isFinite(circumferenceM) && circumferenceM > 0
                    ? fromAbsS(targetS, circumferenceM, targetU, origin.h)
                    : { ts0: 0, s: targetS, u: targetU, h: origin.h },
              };
            } else {
              const bearingDeg = readFiniteNumber(safeArgs, 'bearingDeg');
              const distM = readFiniteNumber(safeArgs, 'distM');
              if (bearingDeg !== undefined && distM !== undefined && distM > 0) {
                target = { kind: 'bearing', bearingDeg, distM };
              }
            }
          }
          if (!target) {
            return errResult(
              'Provide { pos: { ts0, s, u, h } }, { targetS, targetU }, or { bearingDeg, distM }.',
            );
          }
          const steps = readFiniteNumber(safeArgs, 'steps') ?? 12;
          const avoidWindowStrips = safeArgs.avoidWindowStrips === true;
          return okResult(planWebMcpRoute(synced, target, steps, { avoidWindowStrips }));
        }),
    },
    {
      name: 'arcward_get_environment_telemetry',
      title: 'Get Live Environment & Habitat Telemetry',
      description:
        "Returns structured live context: habitat geometry (ends, bands, generator, radiusM, circumferenceM), exact O'Neill g(h) gravity, land-vs-window strip classification, tAt() daylight & solar phase, latest arcward:weather snapshot, and active feature flags.",
      annotations: { readOnlyHint: true, idempotentHint: true },
      inputSchema: {
        type: 'object',
        properties: {},
        additionalProperties: false,
      },
      execute: () =>
        runTool('arcward_get_environment_telemetry', () => {
          const limited = guardObserveRate('arcward_get_environment_telemetry');
          if (limited) return limited;
          const weather = rt.getLatestWeather?.() ?? null;
          const liveActivity = rt.getLiveActivity?.() ?? null;
          const telemetry = buildWebMcpEnvironmentTelemetry(rt.app, weather, liveActivity);
          if (!telemetry) return errResult('Ringworld is not initialized yet.');
          return okResult(telemetry);
        }),
    },
    {
      name: 'arcward_preview_world_generator',
      title: 'Preview Pluggable World Generator',
      description:
        'Evaluates a registered @arcward/worldgen generator (discovered dynamically via listWorldGenerators) over a compact deterministic terrain grid, returning min/max/mean elevation, ocean fraction, rim/caps compatibility, and a validated shareable launch URL.',
      annotations: { readOnlyHint: true, idempotentHint: true },
      inputSchema: {
        type: 'object',
        properties: {
          generator: { type: 'string' },
          seed: { type: 'string' },
          ends: { type: 'string', enum: ['rim', 'caps'] },
          bands: { type: 'integer', minimum: 1, maximum: 12 },
          samples: { type: 'integer', minimum: 16, maximum: 64 },
        },
        required: ['generator'],
        additionalProperties: false,
      },
      execute: (args) =>
        runTool('arcward_preview_world_generator', () => {
          const limited = guardObserveRate('arcward_preview_world_generator');
          if (limited) return limited;
          const safeArgs = args && typeof args === 'object' ? args : {};
          const generator = typeof safeArgs.generator === 'string' ? safeArgs.generator.trim() : '';
          if (!generator) return errResult('Provide a non-empty generator id.');
          const rawEnds = safeArgs.ends;
          let ends: RingEnds | undefined;
          if (rawEnds !== undefined) {
            if (rawEnds !== 'rim' && rawEnds !== 'caps') {
              return errResult(`Unsupported ends "${String(rawEnds)}". Expected "rim" or "caps".`);
            }
            ends = rawEnds;
          }
          const seed = typeof safeArgs.seed === 'string' ? safeArgs.seed : undefined;
          const bands = readFiniteNumber(safeArgs, 'bands');
          const samples = readFiniteNumber(safeArgs, 'samples');
          const preview = previewWebMcpWorldGenerator({
            generator,
            ...(seed !== undefined ? { seed } : {}),
            ...(ends !== undefined ? { ends } : {}),
            ...(bands !== undefined ? { bands } : {}),
            ...(samples !== undefined ? { samples } : {}),
          });
          if (!preview.ok) return errResult(preview.error);
          return okResult(preview.result);
        }),
    },
    {
      name: 'arcward_get_world_catalog',
      title: 'Get Dynamic World Generator Catalog & Active Habitat',
      description:
        "Dynamically reads @arcward/worldgen's live pluggable generator registry (id, label, summary, rim/caps support) and reports the active world's habitat class (Ringworld / Island Three / Rama), ends, bands, normalized Option B strip counts, and current land-vs-window strip classification.",
      annotations: { readOnlyHint: true, idempotentHint: true },
      inputSchema: {
        type: 'object',
        properties: {},
        additionalProperties: false,
      },
      execute: () =>
        runTool('arcward_get_world_catalog', () => {
          const limited = guardObserveRate('arcward_get_world_catalog');
          if (limited) return limited;
          return okResult(buildWebMcpDetailedWorldCatalog(rt.app));
        }),
    },
    {
      name: 'arcward_navigate_habitat',
      title: 'Navigate Safely Across Ringworld or O’Neill Habitat',
      description:
        'Teleport-safe habitat navigation accepting { s?, u?, altitudeM?, mode?, avoidWindowStrips?, landStripIndex? }. Normalizes even & odd Option B bands (3L+3W), automatically snaps avoidWindowStrips!==false targets off glass window strips onto the nearest Land Strip interior, supports direct landStripIndex jumps, and clamps rim/end-cap/cylinder ceiling bounds.',
      annotations: { readOnlyHint: false },
      inputSchema: {
        type: 'object',
        properties: {
          s: { type: 'number' },
          u: { type: 'number' },
          altitudeM: { type: 'number' },
          mode: { type: 'string', enum: ['walk', 'fly'] },
          avoidWindowStrips: { type: 'boolean' },
          landStripIndex: { type: 'integer', minimum: 0, maximum: 5 },
        },
        additionalProperties: false,
      },
      execute: (args) =>
        runTool('arcward_navigate_habitat', () => {
          const sim = rt.app?.sim;
          const spec = rt.app?.spec;
          if (!sim || !spec) return errResult('Ringworld or sim channel is not initialized yet.');
          const safeArgs = args && typeof args === 'object' ? args : {};

          const s = readFiniteNumber(safeArgs, 's');
          const u = readFiniteNumber(safeArgs, 'u');
          const altitudeM = readFiniteNumber(safeArgs, 'altitudeM');
          const landStripIndex = readFiniteNumber(safeArgs, 'landStripIndex');
          const rawMode = safeArgs.mode;
          if (rawMode !== undefined && rawMode !== 'walk' && rawMode !== 'fly') {
            return errResult(`Unsupported mode "${String(rawMode)}". Expected "walk" or "fly".`);
          }
          const avoidWindowStrips =
            safeArgs.avoidWindowStrips === undefined ? true : Boolean(safeArgs.avoidWindowStrips);

          const live = rt.app.readLiveView?.();
          const cur = rt.app.readCurrentView?.();
          const currentPos = live?.pos ?? cur?.pos ?? { ts0: 0, s: 0, u: 0, h: 0 };
          const curLook = live?.look ?? cur?.look ?? [0, 0];
          const synced = rt.shadow.sync(rt.app);

          const planned = planWebMcpHabitatNavigation(
            spec,
            currentPos,
            {
              ...(s !== undefined ? { s } : {}),
              ...(u !== undefined ? { u } : {}),
              ...(altitudeM !== undefined ? { altitudeM } : {}),
              ...(rawMode !== undefined ? { mode: rawMode } : {}),
              avoidWindowStrips,
              ...(landStripIndex !== undefined ? { landStripIndex } : {}),
            },
            synced
              ? (ts0, localS, targetU) => heightAt(synced.ctx, ts0, localS, targetU)
              : undefined,
          );
          if (!planned.ok) return errResult(planned.error);

          abortActiveMove();
          sim.send({ v: PROTOCOL_VERSION, type: 'setMode', mode: planned.result.mode });
          sim.send({
            v: PROTOCOL_VERSION,
            type: 'teleport',
            pos: planned.result.pos,
            look: [curLook[0], curLook[1]],
          });
          return okResult(planned.result);
        }),
    },
    {
      name: 'arcward_compare_generators',
      title: 'Compare Multiple World Generators Side-by-Side',
      description:
        'Compares up to 6 live @arcward/worldgen generators in one read-only call: returns deterministic elevation range (minH, maxH, reliefM), landFraction/waterFraction, Option B ground-safe safePos, and canonical launchUrl for each biome.',
      annotations: { readOnlyHint: true, idempotentHint: true },
      inputSchema: {
        type: 'object',
        properties: {
          generators: {
            type: 'array',
            minItems: 1,
            maxItems: WEBMCP_MAX_COMPARE_GENERATORS,
            items: { type: 'string' },
          },
          ringKey: { type: 'string' },
          ends: { type: 'string', enum: ['rim', 'caps'] },
          bands: { type: 'integer', minimum: 1, maximum: 12 },
        },
        additionalProperties: false,
      },
      execute: (args) =>
        runTool('arcward_compare_generators', () => {
          const limited = guardObserveRate('arcward_compare_generators');
          if (limited) return limited;
          const safeArgs = args && typeof args === 'object' ? args : {};
          let generators: string[] | undefined;
          if (safeArgs.generators !== undefined) {
            if (
              !Array.isArray(safeArgs.generators) ||
              safeArgs.generators.length === 0 ||
              safeArgs.generators.length > WEBMCP_MAX_COMPARE_GENERATORS ||
              safeArgs.generators.some((g) => typeof g !== 'string' || g.trim().length === 0)
            ) {
              return errResult(
                `generators must be an array of 1..${WEBMCP_MAX_COMPARE_GENERATORS} non-empty generator IDs.`,
              );
            }
            generators = safeArgs.generators as string[];
          }
          const rawEnds = safeArgs.ends;
          if (rawEnds !== undefined && rawEnds !== 'rim' && rawEnds !== 'caps') {
            return errResult(`Unsupported ends "${String(rawEnds)}". Expected "rim" or "caps".`);
          }
          const bands = readFiniteNumber(safeArgs, 'bands');
          if (bands !== undefined && (!Number.isSafeInteger(bands) || bands < 1 || bands > 12)) {
            return errResult('bands must be an integer between 1 and 12.');
          }
          const ringKey =
            typeof safeArgs.ringKey === 'string' && safeArgs.ringKey.trim()
              ? safeArgs.ringKey.trim()
              : undefined;
          const compared = compareWebMcpGenerators(
            {
              ...(generators ? { generators } : {}),
              ...(ringKey ? { ringKey } : {}),
              ...(rawEnds ? { ends: rawEnds } : {}),
              ...(bands !== undefined ? { bands } : {}),
            },
            rt.app?.spec,
            rt.app?.address?.ring,
          );
          if (!compared.ok) return errResult(compared.error);
          return okResult(compared.result);
        }),
    },
    {
      name: 'arcward_get_expedition_brief',
      title: 'Get Active World Expedition Field Briefing',
      description:
        'Synthesizes a concise structured JSON + 1-page Markdown field briefing of the live active world: habitat class (Ringworld / Island Three / Rama), active generator, live coordinates, normalized even/odd Option B Land Strip status & coordinates, and suggested next WebMCP exploration calls.',
      annotations: { readOnlyHint: true, idempotentHint: true },
      inputSchema: {
        type: 'object',
        properties: {},
        additionalProperties: false,
      },
      execute: () =>
        runTool('arcward_get_expedition_brief', () => {
          const limited = guardObserveRate('arcward_get_expedition_brief');
          if (limited) return limited;
          if (!rt.app?.spec) return errResult('Ringworld is not initialized yet.');
          const synced = rt.shadow.sync(rt.app);
          const brief = buildWebMcpExpeditionBrief(
            rt.app.spec,
            rt.app,
            synced
              ? (ts0, localS, targetU) => heightAt(synced.ctx, ts0, localS, targetU)
              : undefined,
          );
          return okResult(brief);
        }),
    },
    {
      name: 'arcward_plan_scenic_circuit',
      title: 'Plan Scenic Expedition Circuit & Optionally Launch Stop 1',
      description:
        "Deterministically builds a wrap-safe multi-waypoint scenic circuit (3..6 stops) on the live loaded Ringworld or O'Neill cylinder (all 18+ built-in generators), guaranteeing Option B land-strip targeting (normalizing even 6 & odd 3 bands -> 3L+3W), ocean-surface floor & <= 0.85 R cylinder ceiling clamping, leg distances, total km, and share URL. Pass startNow: true to smoothly orient and jump to Stop 1.",
      annotations: { readOnlyHint: false },
      inputSchema: {
        type: 'object',
        properties: {
          stops: {
            type: 'integer',
            minimum: WEBMCP_MIN_CIRCUIT_STOPS,
            maximum: WEBMCP_MAX_CIRCUIT_STOPS,
          },
          mode: { type: 'string', enum: ['fly', 'soar', 'walk'] },
          loop: { type: 'boolean' },
          startNow: { type: 'boolean' },
        },
        additionalProperties: false,
      },
      execute: (args) =>
        runTool('arcward_plan_scenic_circuit', () => {
          const spec = rt.app?.spec;
          if (!spec) return errResult('Ringworld is not initialized yet.');
          const safeArgs = args && typeof args === 'object' ? args : {};

          const stops = readFiniteNumber(safeArgs, 'stops');
          if (
            stops !== undefined &&
            (!Number.isSafeInteger(stops) ||
              stops < WEBMCP_MIN_CIRCUIT_STOPS ||
              stops > WEBMCP_MAX_CIRCUIT_STOPS)
          ) {
            return errResult(
              `stops must be an integer between ${WEBMCP_MIN_CIRCUIT_STOPS} and ${WEBMCP_MAX_CIRCUIT_STOPS}.`,
            );
          }

          const rawMode = safeArgs.mode;
          if (
            rawMode !== undefined &&
            rawMode !== 'fly' &&
            rawMode !== 'soar' &&
            rawMode !== 'walk'
          ) {
            return errResult(
              `Unsupported mode "${String(rawMode)}". Expected "fly", "soar", or "walk".`,
            );
          }

          const rawLoop = safeArgs.loop;
          if (rawLoop !== undefined && typeof rawLoop !== 'boolean') {
            return errResult('loop must be a boolean.');
          }
          const rawStartNow = safeArgs.startNow;
          if (rawStartNow !== undefined && typeof rawStartNow !== 'boolean') {
            return errResult('startNow must be a boolean.');
          }
          const startNow = rawStartNow === true;

          if (!startNow) {
            const limited = guardObserveRate('arcward_plan_scenic_circuit');
            if (limited) return limited;
          }

          const synced = rt.shadow.sync(rt.app);
          const ringKey = rt.app?.address?.ring ?? spec.name;
          const outcome = planWebMcpScenicCircuit(
            spec,
            ringKey,
            {
              ...(stops !== undefined ? { stops } : {}),
              ...(rawMode !== undefined ? { mode: rawMode } : {}),
              ...(rawLoop !== undefined ? { loop: rawLoop } : {}),
              startNow,
            },
            synced
              ? (ts0, localS, targetU) => heightAt(synced.ctx, ts0, localS, targetU)
              : undefined,
          );
          if (!outcome.ok) return errResult(outcome.error);

          if (startNow) {
            const sim = rt.app?.sim;
            if (!sim) return errResult('Sim channel is not initialized yet.');
            const stop1 = outcome.planned.response.waypoints[0];
            if (stop1) {
              abortActiveMove();
              const simMode = outcome.planned.response.mode === 'walk' ? 'walk' : 'fly';
              sim.send({ v: PROTOCOL_VERSION, type: 'setMode', mode: simMode });
              sim.send({
                v: PROTOCOL_VERSION,
                type: 'teleport',
                pos: stop1.pos,
                look: [outcome.planned.startLook[0], outcome.planned.startLook[1]],
              });
            }
          }

          return okResult(outcome.planned.response);
        }),
    },
    {
      name: 'arcward_find_landmark_vista',
      title: 'Find Scenic Landmark Vistas & Optionally Jump to Rank',
      description:
        "Deterministically sweeps the live loaded ring's @arcward/worldgen heightfield across all 20+ built-in generators to rank top scenic viewpoints (1..5 vistas: peak, shoreline, valley, ridge, or option-b-seam) with Option B Land-Strip safety (normalizing even 6 & odd 3 bands -> 3L+3W) and <= 0.85 R cylinder altitude clamping. Pass jumpToRank (1..count) to teleport and orient the camera directly to that vista.",
      annotations: { readOnlyHint: false },
      inputSchema: {
        type: 'object',
        properties: {
          feature: { type: 'string', enum: [...WEBMCP_VISTA_FEATURES] },
          count: {
            type: 'integer',
            minimum: WEBMCP_MIN_VISTA_COUNT,
            maximum: WEBMCP_MAX_VISTA_COUNT,
          },
          jumpToRank: {
            type: 'integer',
            minimum: WEBMCP_MIN_VISTA_COUNT,
            maximum: WEBMCP_MAX_VISTA_COUNT,
          },
        },
        additionalProperties: false,
      },
      execute: (args) =>
        runTool('arcward_find_landmark_vista', () => {
          const spec = rt.app?.spec;
          if (!spec) return errResult('Ringworld is not initialized yet.');
          const safeArgs = args && typeof args === 'object' ? args : {};

          const rawFeature = safeArgs.feature;
          if (
            rawFeature !== undefined &&
            (typeof rawFeature !== 'string' ||
              !(WEBMCP_VISTA_FEATURES as readonly string[]).includes(rawFeature))
          ) {
            return errResult(
              `Unsupported feature "${String(rawFeature)}". Expected ${WEBMCP_VISTA_FEATURES.join(', ')}.`,
            );
          }

          const count = readFiniteNumber(safeArgs, 'count');
          if (
            count !== undefined &&
            (!Number.isSafeInteger(count) ||
              count < WEBMCP_MIN_VISTA_COUNT ||
              count > WEBMCP_MAX_VISTA_COUNT)
          ) {
            return errResult(
              `count must be an integer between ${WEBMCP_MIN_VISTA_COUNT} and ${WEBMCP_MAX_VISTA_COUNT}.`,
            );
          }

          const jumpToRank = readFiniteNumber(safeArgs, 'jumpToRank');
          const effectiveCount = count ?? 3;
          if (
            jumpToRank !== undefined &&
            (!Number.isSafeInteger(jumpToRank) || jumpToRank < 1 || jumpToRank > effectiveCount)
          ) {
            return errResult(`jumpToRank must be an integer between 1 and ${effectiveCount}.`);
          }

          if (jumpToRank === undefined) {
            const limited = guardObserveRate('arcward_find_landmark_vista');
            if (limited) return limited;
          }

          const synced = rt.shadow.sync(rt.app);
          const ringKey = rt.app?.address?.ring ?? spec.name;
          const outcome = findWebMcpLandmarkVista(
            spec,
            ringKey,
            {
              ...(rawFeature !== undefined
                ? { feature: rawFeature as (typeof WEBMCP_VISTA_FEATURES)[number] }
                : {}),
              ...(count !== undefined ? { count } : {}),
              ...(jumpToRank !== undefined ? { jumpToRank } : {}),
            },
            synced
              ? (ts0, localS, targetU) => heightAt(synced.ctx, ts0, localS, targetU)
              : undefined,
          );
          if (!outcome.ok) return errResult(outcome.error);

          if (outcome.found.jumpTarget) {
            const sim = rt.app?.sim;
            if (!sim) return errResult('Sim channel is not initialized yet.');
            abortActiveMove();
            sim.send({ v: PROTOCOL_VERSION, type: 'setMode', mode: 'fly' });
            sim.send({
              v: PROTOCOL_VERSION,
              type: 'teleport',
              pos: outcome.found.jumpTarget.pos,
              look: [outcome.found.jumpTarget.look[0], outcome.found.jumpTarget.look[1]],
            });
          }

          return okResult(outcome.found.response);
        }),
    },
    {
      name: 'arcward_get_terrain_profile',
      title: 'Get Geographic Terrain Cross-Section Profile',
      description:
        "Returns a compact geographic cross-section digest of the live loaded Ringworld or O'Neill cylinder: active generator (20+ built-in), habitat class, elevation min/max/mean/relief, ocean %, highest sampled land peak, 12-slice cross-section, Option B strip geometry, and curated live render flags.",
      annotations: { readOnlyHint: true, idempotentHint: true },
      inputSchema: {
        type: 'object',
        properties: {},
        additionalProperties: false,
      },
      execute: () =>
        runTool('arcward_get_terrain_profile', () => {
          const limited = guardObserveRate('arcward_get_terrain_profile');
          if (limited) return limited;
          const spec = rt.app?.spec;
          if (!spec) return errResult('Ringworld is not initialized yet.');
          const synced = rt.shadow.sync(rt.app);
          const ringKey = rt.app?.address?.ring ?? spec.name;
          const profile = buildWebMcpTerrainProfile(
            spec,
            ringKey,
            synced
              ? (ts0, localS, targetU) => heightAt(synced.ctx, ts0, localS, targetU)
              : undefined,
          );
          return okResult(profile);
        }),
    },
    {
      name: 'arcward_plan_orbital_launch',
      title: 'Plan M6 Orbital Launch & Jump Gate Bearing',
      description:
        "Plans an M6 Beyond-the-Ring orbital launch from the live loaded Ringworld or O'Neill cylinder: returns nearest Rim Launch Port or O'Neill Axial Docking Hub (<= 0.85 * R, Option B even 6 / odd 3 -> 3L+3W Land-Strip safe), launch azimuth, solar-mirror geometry, Builders' Jump Gate bearing, and direct share URL (?flags=system-space,builders-gate,rim-launch-plumes,orbital-relays).",
      annotations: { readOnlyHint: true, idempotentHint: true },
      inputSchema: {
        type: 'object',
        properties: {
          targetRingKey: {
            type: 'string',
            description: 'Optional destination ring key for inter-ring Jump Gate alignment.',
          },
        },
        additionalProperties: false,
      },
      execute: (rawArgs) =>
        runTool('arcward_plan_orbital_launch', () => {
          const limited = guardObserveRate('arcward_plan_orbital_launch');
          if (limited) return limited;
          const spec = rt.app?.spec;
          if (!spec) return errResult('Ringworld is not initialized yet.');
          const args = rawArgs && typeof rawArgs === 'object' ? rawArgs : {};
          if (args.targetRingKey !== undefined && typeof args.targetRingKey !== 'string') {
            return errResult('targetRingKey must be a string.');
          }
          const view = rt.app?.readLiveView?.() ?? rt.app?.readCurrentView?.();
          const currentPos = view?.pos ?? { ts0: 0, s: 0, u: 0, h: 0 };
          const ringKey = rt.app?.address?.ring ?? spec.name;
          const outcome = planWebMcpOrbitalLaunch(spec, ringKey, currentPos, {
            ...(typeof args.targetRingKey === 'string'
              ? { targetRingKey: args.targetRingKey }
              : {}),
          });
          if (!outcome.ok) return errResult(outcome.error);
          return okResult(outcome.response);
        }),
    },
    {
      name: 'arcward_get_transit_and_caves',
      title: 'Discover Nearby Option B–Safe Transit Hubs & Caves/Starwells',
      description:
        "Returns nearby Option B–safe Rim/Tube transit hubs and natural cave/starwell entrances on the active ring. Pass optional jumpToHubIndex (1..hubCount) to teleport the camera directly to that transit hub's safe approach perch (respecting Human Pause / Take Over sovereignty).",
      annotations: { readOnlyHint: false, idempotentHint: false },
      inputSchema: {
        type: 'object',
        properties: {
          radiusM: {
            type: 'number',
            minimum: WEBMCP_MIN_TRANSIT_RADIUS_M,
            maximum: WEBMCP_MAX_TRANSIT_RADIUS_M,
            description: 'Horizontal search radius in metres (1,000..60,000, default 40,000).',
          },
          maxHubs: {
            type: 'integer',
            minimum: 1,
            maximum: WEBMCP_MAX_HUBS,
            description: 'Maximum transit hubs to return (1..8, default 8).',
          },
          maxCaves: {
            type: 'integer',
            minimum: 1,
            maximum: WEBMCP_MAX_CAVES,
            description: 'Maximum cave/starwell entrances to return (1..8, default 8).',
          },
          jumpToHubIndex: {
            type: 'integer',
            minimum: 1,
            maximum: WEBMCP_MAX_HUBS,
            description:
              'Optional 1-based transit hub index to jump the camera straight to (respects Human Pause).',
          },
        },
        additionalProperties: false,
      },
      execute: (rawArgs) =>
        runTool('arcward_get_transit_and_caves', () => {
          const args = rawArgs && typeof rawArgs === 'object' ? rawArgs : {};
          const wantsJump = args.jumpToHubIndex !== undefined;
          if (!wantsJump) {
            const limited = guardObserveRate('arcward_get_transit_and_caves');
            if (limited) return limited;
          } else if (rt.isPaused()) {
            return errResult('AI Explorer is paused by the human explorer.');
          }
          const spec = rt.app?.spec;
          if (!spec) return errResult('Ringworld is not initialized yet.');
          const synced = rt.shadow.sync(rt.app);
          if (!synced) return errResult('World context is not initialized yet.');
          if (args.radiusM !== undefined && typeof args.radiusM !== 'number') {
            return errResult('radiusM must be a number.');
          }
          if (args.maxHubs !== undefined && typeof args.maxHubs !== 'number') {
            return errResult('maxHubs must be an integer.');
          }
          if (args.maxCaves !== undefined && typeof args.maxCaves !== 'number') {
            return errResult('maxCaves must be an integer.');
          }
          if (args.jumpToHubIndex !== undefined && typeof args.jumpToHubIndex !== 'number') {
            return errResult('jumpToHubIndex must be an integer.');
          }
          const view = rt.app?.readLiveView?.() ?? rt.app?.readCurrentView?.();
          const currentPos = view?.pos ?? { ts0: 0, s: 0, u: 0, h: 0 };
          const ringKey = rt.app?.address?.ring ?? spec.name;
          const outcome = queryWebMcpTransitAndCaves(spec, synced.ctx, ringKey, currentPos, {
            ...(typeof args.radiusM === 'number' ? { radiusM: args.radiusM } : {}),
            ...(typeof args.maxHubs === 'number' ? { maxHubs: args.maxHubs } : {}),
            ...(typeof args.maxCaves === 'number' ? { maxCaves: args.maxCaves } : {}),
            ...(typeof args.jumpToHubIndex === 'number'
              ? { jumpToHubIndex: args.jumpToHubIndex }
              : {}),
          });
          if (!outcome.ok) return errResult(outcome.error);

          if (outcome.found.jumpTarget) {
            const sim = rt.app?.sim;
            if (!sim) return errResult('Sim channel is not initialized yet.');
            abortActiveMove();
            sim.send({ v: PROTOCOL_VERSION, type: 'setMode', mode: 'fly' });
            sim.send({
              v: PROTOCOL_VERSION,
              type: 'teleport',
              pos: outcome.found.jumpTarget.pos,
              look: [outcome.found.jumpTarget.look[0], outcome.found.jumpTarget.look[1]],
            });
          }

          return okResult(outcome.found.response);
        }),
    },
    {
      name: 'arcward_get_session_capabilities',
      title: 'Inspect Live Session Capabilities & Hosted Health',
      description:
        "Read-only snapshot of live Arcward capabilities: 26/26 curated WASM worldgen generator discovery (+ 27+ fallback), O'Neill Option B 3L+3W safe-strip status, bare-/ traversal/craft/autopilot/share launcher state, and optional hosted GET /health build/commit metadata.",
      annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false },
      inputSchema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          includeHealth: {
            type: 'boolean',
            description:
              'When true, fetches same-origin GET /health for hosted build/commit metadata (bounded timeout, never throws offline). Defaults to false.',
          },
        },
      },
      execute: (args) =>
        runTool('arcward_get_session_capabilities', async () => {
          const rateErr = guardObserveRate('arcward_get_session_capabilities');
          if (rateErr) return rateErr;
          const includeHealth = args.includeHealth === true;
          const res = await inspectWebMcpSessionCapabilities({
            app: rt.app,
            ...(rt.doc !== undefined ? { doc: rt.doc } : {}),
            ...(rt.win !== undefined ? { win: rt.win } : {}),
            liveActivity: rt.getLiveActivity ? rt.getLiveActivity() : null,
            includeHealth,
            ...(rt.fetchFn !== undefined ? { fetchFn: rt.fetchFn } : {}),
          });
          return okResult(res);
        }),
    },
  ];

  return {
    tools,
    abortActiveMove,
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
