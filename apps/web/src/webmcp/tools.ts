// W3C WebMCP tool implementations for `?flags=webmcp` (Lens 4 Phase 1B).
// Enforces rate limits, closed schemas, human pause/take-over sovereignty, and real sim physics.
import { defineCapability, type InputSchema, toWebMcpTools } from '@arcward/capabilities';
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
import { SCOUT_GOALS, webMcpCatalog } from './catalog.ts';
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
  type WebMcpToolName,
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
const VALID_SCOUT_GOALS = new Set<AgentScoutGoal>(SCOUT_GOALS);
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

  // Keep the sim-dependent schema bounds and session closures out of the connect panel.
  const bindings: Record<
    WebMcpToolName,
    {
      inputSchema: InputSchema;
      execute: WebMcpToolDefinition['execute'];
    }
  > = {
    arcward_observe_surroundings: {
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
          if (!synced) return errResult('World is not initialized yet.');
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
    arcward_sample_local_grid: {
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
          if (!synced) return errResult('World is not initialized yet.');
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
    arcward_scout_for: {
      inputSchema: {
        type: 'object',
        properties: {
          goal: {
            type: 'string',
            enum: SCOUT_GOALS,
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
          if (!synced) return errResult('World is not initialized yet.');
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
    arcward_move_to: {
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
          if (!synced) return errResult('World is not initialized yet.');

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
    arcward_set_locomotion: {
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
    arcward_capture_view: {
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
    arcward_probe_reticle: {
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
    arcward_list_world_generators: {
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
    arcward_plan_route: {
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
          if (!synced) return errResult('World is not initialized yet.');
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
    arcward_get_environment_telemetry: {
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
          if (!telemetry) return errResult('World is not initialized yet.');
          return okResult(telemetry);
        }),
    },
    arcward_preview_world_generator: {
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
    arcward_get_world_catalog: {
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
    arcward_navigate_habitat: {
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
          if (!sim || !spec) return errResult('World or sim channel is not initialized yet.');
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
    arcward_compare_generators: {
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
    arcward_get_expedition_brief: {
      inputSchema: {
        type: 'object',
        properties: {},
        additionalProperties: false,
      },
      execute: () =>
        runTool('arcward_get_expedition_brief', () => {
          const limited = guardObserveRate('arcward_get_expedition_brief');
          if (limited) return limited;
          if (!rt.app?.spec) return errResult('World is not initialized yet.');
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
    arcward_plan_scenic_circuit: {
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
          if (!spec) return errResult('World is not initialized yet.');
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
    arcward_find_landmark_vista: {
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
          if (!spec) return errResult('World is not initialized yet.');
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
    arcward_get_terrain_profile: {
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
          if (!spec) return errResult('World is not initialized yet.');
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
    arcward_plan_orbital_launch: {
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
          if (!spec) return errResult('World is not initialized yet.');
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
    arcward_get_transit_and_caves: {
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
          if (!spec) return errResult('World is not initialized yet.');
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
    arcward_get_session_capabilities: {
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
  };

  const capabilities = webMcpCatalog.map(({ wireName, ...metadata }) => {
    const binding = bindings[wireName];
    return defineCapability<undefined, Promise<WebMcpToolResult> | WebMcpToolResult>({
      ...metadata,
      input: binding.inputSchema,
      run: binding.execute,
    });
  });
  const tools: WebMcpToolDefinition[] = toWebMcpTools(capabilities).map((tool, index) => {
    const entry = webMcpCatalog[index];
    const capability = capabilities[index];
    if (!entry || !capability || entry.wireName !== tool.name) {
      throw new Error(`Unexpected WebMCP alias: ${tool.name}`);
    }
    // The generic executor clamps input and throws on validation failure. The existing
    // browser contract checks pause/rate limits first and returns structured errors.
    return {
      ...tool,
      title: entry.title,
      annotations: entry.annotations,
      execute: capability.run,
    };
  });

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
