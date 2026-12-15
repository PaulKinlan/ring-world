// Main-thread deterministic shadow-World sync & real-physics autopilot planner for `?flags=webmcp`.
// Reuses `@arcward/worldgen` (`ringContext`, `groundFor`, `createWater`) + `@arcward/sim`
// (`agent-api`, `stepWorld`) without requiring new `packages/core` worker messages or teleports.
import type { Ground, PathKeyframe, RingPos, RingSpec, Water } from '@arcward/core';
import {
  type AgentAutopilotConfig,
  type AgentAutopilotRunResult,
  type AgentNavMode,
  createAutopilotState,
  createWorld,
  discoverCoreSystems,
  EYE_HEIGHT_M,
  observeSurroundings,
  type System,
  setCraftGround,
  setCraftTier,
  setMode,
  setPlayerGround,
  setRing,
  sortSystems,
  stepAutopilot,
  stepWorld,
  TICK_S,
  thermalsSystem,
  type World,
} from '@arcward/sim';
import { createWater, groundFor, type RingContext, ringContext } from '@arcward/worldgen';
import type { App } from '../app.ts';
import { WEBMCP_MOVE_MAX_DURATION_S } from './types.ts';

/** Keyframe sampling interval (seconds) when streaming real autopilot steps to `followPath`. */
const PATH_SAMPLE_STEP_S = 0.25;
/** Maximum keyframes emitted per `move_to` call to keep MessagePort payloads compact. */
const MAX_PATH_KEYFRAMES = 240;
/** Core synchronous autopilot systems already bundled in bare `/` (`#6309`). */
const CORE_AUTOPILOT_SYSTEM_NAMES = new Set(['player', 'fly', 'craft', 'water', 'clock']);

export interface SyncedShadowWorld {
  readonly spec: RingSpec;
  readonly world: World;
  readonly ctx: RingContext;
  readonly ground: Ground;
  readonly water: Water;
  readonly systems: readonly System[];
}

export interface ShadowWorldCache {
  sync(app: App, extraFlags?: readonly string[]): SyncedShadowWorld | null;
  invalidate(): void;
}

function defaultAutopilotSystems(): System[] {
  const core = discoverCoreSystems().filter((s) => CORE_AUTOPILOT_SYSTEM_NAMES.has(s.name));
  return sortSystems([...core, thermalsSystem]);
}

function collectFlags(app: App, extraFlags: readonly string[] = []): Set<string> {
  const flags = new Set<string>(Array.isArray(app?.flags) ? app.flags : []);
  for (const f of extraFlags) flags.add(f);
  return flags;
}

function clampDurationS(raw: number | undefined): number {
  if (raw === undefined || !Number.isFinite(raw) || raw <= 0) {
    return WEBMCP_MOVE_MAX_DURATION_S;
  }
  return Math.max(0.5, Math.min(WEBMCP_MOVE_MAX_DURATION_S, raw));
}

function specCacheKey(spec: RingSpec): string {
  return `${spec.seed}:${spec.ringClass}:${spec.circumferenceM}:${spec.widthM}:${spec.ends ?? 'rim'}:${spec.bands ?? 1}:${spec.generator ?? 'ring-v1'}`;
}

function clonePos(pos: RingPos): RingPos {
  return { ts0: pos.ts0, s: pos.s, u: pos.u, h: pos.h };
}

/**
 * Maintains a lazily cached `RingContext` + `Ground` + `Water` per active ring spec
 * and synthesizes a synced `@arcward/sim` `World` snapshot from `app.readLiveView()` /
 * `app.readCurrentView()` on demand.
 */
export function createShadowWorldCache(
  opts: {
    readonly buildContext?: (spec: RingSpec) => RingContext;
    readonly buildGround?: (ctx: RingContext) => Ground;
    readonly buildWater?: (ctx: RingContext) => Water;
    readonly systems?: readonly System[];
  } = {},
): ShadowWorldCache {
  let cachedKey: string | null = null;
  let cachedCtx: RingContext | null = null;
  let cachedGround: Ground | null = null;
  let cachedWater: Water | null = null;
  const systems = opts.systems ? sortSystems(opts.systems) : defaultAutopilotSystems();

  const buildContext = opts.buildContext ?? ((spec: RingSpec) => ringContext(spec));
  const buildGround = opts.buildGround ?? ((ctx: RingContext) => groundFor(ctx));
  const buildWater = opts.buildWater ?? ((ctx: RingContext) => createWater(ctx));

  return {
    invalidate() {
      cachedKey = null;
      cachedCtx = null;
      cachedGround = null;
      cachedWater = null;
    },

    sync(app: App, extraFlags: readonly string[] = []): SyncedShadowWorld | null {
      const spec = app?.spec;
      if (!spec) return null;

      const key = specCacheKey(spec);
      if (cachedKey !== key || !cachedCtx || !cachedGround || !cachedWater) {
        cachedCtx = buildContext(spec);
        cachedGround = buildGround(cachedCtx);
        cachedWater = buildWater(cachedCtx);
        cachedKey = key;
      }

      const live = typeof app.readLiveView === 'function' ? app.readLiveView() : null;
      const cur = typeof app.readCurrentView === 'function' ? app.readCurrentView() : null;
      const pos: RingPos = live?.pos
        ? clonePos(live.pos)
        : cur?.pos
          ? clonePos(cur.pos)
          : { ts0: 0, s: 0, u: 0, h: EYE_HEIGHT_M };
      const look: readonly [number, number] = live?.look ?? cur?.look ?? [0, 0];
      const mode: 'walk' | 'fly' = cur?.mode === 'fly' ? 'fly' : 'walk';
      const timeS =
        cur && typeof cur.timeS === 'number' && Number.isFinite(cur.timeS) ? cur.timeS : 0;

      const flags = collectFlags(app, extraFlags);
      const world = createWorld(flags);
      setRing(world, spec, pos, [look[0], look[1]]);
      world.view.pos = clonePos(pos);
      world.view.yaw = Number.isFinite(look[0]) ? look[0] : 0;
      world.view.pitch = Number.isFinite(look[1]) ? look[1] : 0;
      world.clock.timeS = timeS;
      world.tick =
        live && typeof live.tick === 'number' && Number.isFinite(live.tick) ? live.tick : 0;
      setMode(world, mode);
      setPlayerGround(world, cachedGround);
      setCraftGround(world, cachedGround);

      return {
        spec,
        world,
        ctx: cachedCtx,
        ground: cachedGround,
        water: cachedWater,
        systems,
      };
    },
  };
}

export interface PlannedTrajectory {
  readonly run: AgentAutopilotRunResult;
  readonly keyframes: readonly PathKeyframe[];
}

/**
 * Executes `@arcward/sim`'s real-physics `stepAutopilot` + `stepWorld` loop on the synced
 * shadow `World` (zero teleports, full slope/water/stuck-recovery physics) and samples
 * compact `PathKeyframe[]` for smooth `MainToSim` `followPath` playback in the live tab.
 */
export function planAutopilotTrajectory(
  synced: SyncedShadowWorld,
  config: AgentAutopilotConfig,
  dtS: number = TICK_S,
): PlannedTrajectory {
  const safeDt = Number.isFinite(dtS) && dtS > 0 ? dtS : TICK_S;
  const maxDurationS = clampDurationS(config.maxDurationS);
  const mode: AgentNavMode = config.mode ?? 'walk';
  const { world, ground, water, systems } = synced;

  if (mode === 'flycycle' || mode === 'ship') {
    setMode(world, 'walk');
    setCraftTier(world, mode);
  } else {
    setMode(world, 'walk');
  }

  const effectiveConfig: AgentAutopilotConfig = {
    ...config,
    mode,
    maxDurationS,
    ground: config.ground ?? ground,
    water: config.water ?? water,
  };

  const state = createAutopilotState(world, effectiveConfig);
  const consumed = { x: 0, y: 0 };
  const keyframes: PathKeyframe[] = [
    {
      atS: 0,
      pos: clonePos(world.view.pos),
      look: [world.view.yaw, world.view.pitch],
    },
  ];
  const sampleEveryTicks = Math.max(1, Math.round(PATH_SAMPLE_STEP_S / safeDt));

  let lastResult = stepAutopilot(
    world,
    state,
    safeDt,
    effectiveConfig.ground,
    effectiveConfig.water,
  );
  let ticksRun = 0;

  while (lastResult.status === 'moving') {
    world.view.yaw = lastResult.lookYawRad;
    world.view.pitch = lastResult.lookPitchRad;
    stepWorld(world, systems, lastResult.input, consumed, safeDt);
    ticksRun++;
    if (ticksRun % sampleEveryTicks === 0 && keyframes.length < MAX_PATH_KEYFRAMES - 1) {
      keyframes.push({
        atS: Math.round(ticksRun * safeDt * 1_000) / 1_000,
        pos: clonePos(world.view.pos),
        look: [world.view.yaw, world.view.pitch],
      });
    }
    lastResult = stepAutopilot(world, state, safeDt, effectiveConfig.ground, effectiveConfig.water);
  }

  const elapsedSimS = Math.round(ticksRun * safeDt * 1_000) / 1_000;
  const lastKf = keyframes[keyframes.length - 1];
  if (ticksRun > 0 && (!lastKf || lastKf.atS < elapsedSimS)) {
    keyframes.push({
      atS: elapsedSimS,
      pos: clonePos(world.view.pos),
      look: [world.view.yaw, world.view.pitch],
    });
  }

  if (keyframes.length === 1 && ticksRun === 0) {
    const start = keyframes[0] ?? {
      atS: 0,
      pos: { ts0: 0, s: 0, u: 0, h: EYE_HEIGHT_M },
      look: [0, 0] as [number, number],
    };
    keyframes.push({
      atS: 0.05,
      pos: clonePos(start.pos),
      look: [start.look[0], start.look[1]],
    });
  }

  const surroundings = observeSurroundings(world, {
    ground: effectiveConfig.ground,
    water: effectiveConfig.water,
    ctx: synced.ctx,
    walkableMaxSlopeDeg: state.walkableMaxSlopeDeg,
  });

  return {
    keyframes,
    run: {
      status: lastResult.status,
      ticksRun,
      elapsedSimS,
      distanceRemainingM: lastResult.distanceRemainingM,
      finalPos: surroundings.pose.pos,
      recoveryAttempts: state.recoveryAttempts,
      surroundings,
    },
  };
}
