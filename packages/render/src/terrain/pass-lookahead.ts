// Floating-origin velocity tracking and predictive look-ahead + craft corridor tile prefetch.
import {
  type CraftTelemetry,
  type FrameContext,
  floorMod,
  type RingPos,
  TILE_BASE_M,
  tileEdgeM,
  tilesAround,
  wrapTs,
} from '@arcward/core';
import {
  CRAFT_LOOKAHEAD_MAX_TILES,
  type CraftPrefetchSlot,
  computeCraftLookaheadInto,
  createCraftLookaheadVector,
  planCraftPrefetchTilesInto,
  resetCraftLookaheadVector,
} from '../craft/lookahead.ts';
import {
  copyCraftTelemetry,
  defaultCraftTelemetry,
  type MutableCraftTelemetry,
} from '../craft/telemetry.ts';
import type { HifiFrameContext } from '../frame/hifi-hooks.ts';
import { deltaAlong } from '../frame/view.ts';
import type { GpuTileCache } from './cache.ts';
import {
  createSelectScratch,
  maxTerrainLevelForCircumference,
  type SelectedTile,
} from './select.ts';
import type { CraftTileBiasContext } from './stream.ts';

const LOOKAHEAD_MIN_SPEED_MPS = 50;
const LOOKAHEAD_HORIZON_S = 3.5;
const LOOKAHEAD_MAX_PARENTS = 6;
const TELEPORT_JUMP_M = 50_000;
const TELEPORT_SPEED_MPS = 250_000;

export interface TerrainLookaheadState {
  readonly prevCamPos: RingPos;
  readonly lookAheadScratch: ReturnType<typeof createSelectScratch>;
  readonly imminentParents: (SelectedTile | null)[];
  readonly imminentDists: Float64Array;
  hasPrevCam: boolean;
  prevCamTimeS: number;
  velS: number;
  velU: number;
  velH: number;
  velSpeedMps: number;
  coherentVelFrames: number;
  readonly craftTelemetry: MutableCraftTelemetry;
  craftLookaheadEnabled: boolean;
  readonly craftLookahead: ReturnType<typeof createCraftLookaheadVector>;
  readonly craftPrefetchSlots: CraftPrefetchSlot[];
  readonly craftPrefetchSeen: Set<string>;
  readonly craftBiasCtx: CraftTileBiasContext;
}

/** Allocates long-lived velocity and craft lookahead scratch containers owned by TerrainPass. */
export function createTerrainLookaheadState(camPos: RingPos): TerrainLookaheadState {
  const craftLookahead = createCraftLookaheadVector();
  return {
    prevCamPos: { ts0: 0, s: 0, u: 0, h: 0 },
    lookAheadScratch: createSelectScratch(64),
    imminentParents: new Array(LOOKAHEAD_MAX_PARENTS).fill(null),
    imminentDists: new Float64Array(LOOKAHEAD_MAX_PARENTS),
    hasPrevCam: false,
    prevCamTimeS: 0,
    velS: 0,
    velU: 0,
    velH: 0,
    velSpeedMps: 0,
    coherentVelFrames: 0,
    craftTelemetry: defaultCraftTelemetry(),
    craftLookaheadEnabled: false,
    craftLookahead,
    craftPrefetchSlots: Array.from({ length: CRAFT_LOOKAHEAD_MAX_TILES }, () => ({
      level: 0,
      ts: 0,
      tu: 0,
      forwardM: 0,
    })),
    craftPrefetchSeen: new Set<string>(),
    craftBiasCtx: { lookahead: craftLookahead, viewPos: camPos },
  };
}

/** Resets camera velocity history after teleports or ring transitions. */
export function resetTerrainVelocity(state: TerrainLookaheadState): void {
  state.hasPrevCam = false;
  state.prevCamTimeS = 0;
  state.velS = 0;
  state.velU = 0;
  state.velH = 0;
  state.velSpeedMps = 0;
  state.coherentVelFrames = 0;
}

/** Updates velocity-predictive craft LOD look-ahead telemetry (`#1101`, `?flags=craft`). */
export function setTerrainCraftLookaheadState(
  state: TerrainLookaheadState,
  telemetry: CraftTelemetry,
  enabled: boolean,
): void {
  copyCraftTelemetry(state.craftTelemetry, telemetry);
  state.craftLookaheadEnabled = enabled;
  if (!enabled) {
    resetCraftLookaheadVector(state.craftLookahead);
  }
}

function emitCraftLookahead(
  state: TerrainLookaheadState,
  ctx: FrameContext,
  cam: RingPos,
  cache: GpuTileCache,
  selectedCount: number,
  outCount: number,
): number {
  if (!state.craftLookahead.active || cache.capacity <= selectedCount) {
    return outCount;
  }
  const out = state.lookAheadScratch.tiles;
  const room = Math.min(
    CRAFT_LOOKAHEAD_MAX_TILES,
    out.length - outCount,
    cache.capacity - selectedCount - outCount,
  );
  if (room <= 0) return outCount;
  const planned = planCraftPrefetchTilesInto(
    cam,
    state.craftLookahead,
    ctx.ring,
    state.craftPrefetchSlots,
    room,
    state.craftPrefetchSeen,
  );
  for (let i = 0; i < planned; i++) {
    const pSlot = state.craftPrefetchSlots[i] as CraftPrefetchSlot;
    const slot = out[outCount] as SelectedTile;
    slot.key.level = pSlot.level;
    slot.key.ts = pSlot.ts;
    slot.key.tu = pSlot.tu;
    slot.distanceM = Math.max(10, pSlot.forwardM);
    slot.screenPx = 400;
    slot.viewDot = 1;
    outCount++;
  }
  return outCount;
}

/**
 * Tracks floating-origin camera velocity in float64 across frames (rejecting teleports)
 * and populates zero-alloc look-ahead prefetch tiles when moving faster than 50 m/s.
 */
export function updateTerrainLookAhead(
  state: TerrainLookaheadState,
  selTiles: readonly SelectedTile[],
  ctx: FrameContext,
  cam: RingPos,
  cache: GpuTileCache,
  selectedCount: number,
): number {
  computeCraftLookaheadInto(
    state.craftTelemetry,
    ctx.ring,
    state.craftLookaheadEnabled,
    state.craftLookahead,
  );
  if (
    !Number.isFinite(cam.ts0) ||
    !Number.isFinite(cam.s) ||
    !Number.isFinite(cam.u) ||
    !Number.isFinite(cam.h)
  ) {
    resetTerrainVelocity(state);
    return 0;
  }
  const timeS = Number.isFinite(ctx.timeS) ? ctx.timeS : state.prevCamTimeS;
  const prev = state.prevCamPos;
  if (!state.hasPrevCam) {
    prev.ts0 = cam.ts0;
    prev.s = cam.s;
    prev.u = cam.u;
    prev.h = cam.h;
    state.prevCamTimeS = Number.isFinite(ctx.timeS) ? ctx.timeS : 0;
    state.hasPrevCam = true;
    return emitCraftLookahead(state, ctx, cam, cache, selectedCount, 0);
  }

  const simDt = timeS - state.prevCamTimeS;
  const hifiDt = (ctx as HifiFrameContext).dtS;
  const dt =
    simDt > 1e-4 && simDt <= 1.0
      ? simDt
      : Math.abs(simDt) < 1e-9 &&
          hifiDt !== undefined &&
          Number.isFinite(hifiDt) &&
          hifiDt > 1e-4 &&
          hifiDt <= 1.0
        ? hifiDt
        : 0;
  const ds = deltaAlong(prev.ts0, prev.s, cam.ts0, cam.s, ctx.ring.circumferenceM);
  const du = cam.u - prev.u;
  const dh = cam.h - prev.h;
  prev.ts0 = cam.ts0;
  prev.s = cam.s;
  prev.u = cam.u;
  prev.h = cam.h;
  state.prevCamTimeS = timeS;

  const stepDist = Math.hypot(ds, du, dh);
  if (
    dt <= 0 ||
    !Number.isFinite(stepDist) ||
    stepDist > TELEPORT_JUMP_M ||
    stepDist / dt > TELEPORT_SPEED_MPS
  ) {
    state.velS = 0;
    state.velU = 0;
    state.velH = 0;
    state.velSpeedMps = 0;
    state.coherentVelFrames = 0;
    return 0;
  }

  if (stepDist < 1e-4) {
    state.velS = 0;
    state.velU = 0;
    state.velH = 0;
    state.velSpeedMps = 0;
    state.coherentVelFrames = 0;
    return 0;
  }

  const instVs = ds / dt;
  const instVu = du / dt;
  const instVh = dh / dt;
  if (state.coherentVelFrames === 0) {
    state.velS = instVs;
    state.velU = instVu;
    state.velH = instVh;
    state.coherentVelFrames = 1;
  } else {
    const prevSpeed = Math.max(1e-6, state.velSpeedMps);
    const instSpeed = Math.max(1e-6, stepDist / dt);
    const cosDir =
      (state.velS * instVs + state.velU * instVu + state.velH * instVh) / (prevSpeed * instSpeed);
    if (cosDir < 0.2) {
      state.velS = instVs;
      state.velU = instVu;
      state.velH = instVh;
      state.coherentVelFrames = 1;
    } else {
      const alpha = 0.5;
      state.velS += (instVs - state.velS) * alpha;
      state.velU += (instVu - state.velU) * alpha;
      state.velH += (instVh - state.velH) * alpha;
      state.coherentVelFrames++;
    }
  }

  const speed = Math.hypot(state.velS, state.velU, state.velH);
  state.velSpeedMps = speed;
  if (speed <= LOOKAHEAD_MIN_SPEED_MPS || state.coherentVelFrames < 2) {
    return emitCraftLookahead(state, ctx, cam, cache, selectedCount, 0);
  }
  if (cache.capacity <= selectedCount) {
    return 0;
  }

  const out = state.lookAheadScratch.tiles;
  let outCount = 0;
  const emit = (
    level: number,
    ts: number,
    tu: number,
    distanceM: number,
    screenPx: number,
    viewDot: number,
  ): void => {
    if (outCount >= out.length) return;
    const slot = out[outCount] as SelectedTile;
    slot.key.level = level;
    slot.key.ts = ts;
    slot.key.tu = tu;
    slot.distanceM = distanceM;
    slot.screenPx = screenPx;
    slot.viewDot = viewDot;
    outCount++;
  };

  // 1. Pre-seed surrounding root-level tiles so rapid 90/180-deg whips never show holes.
  const C = ctx.ring.circumferenceM;
  const halfW = ctx.ring.widthM * 0.5;
  const rootLevel = maxTerrainLevelForCircumference(C);
  const rootEdge = tileEdgeM(rootLevel);
  const nRootAround = tilesAround(rootLevel, C);
  const camRootTs = wrapTs(
    Math.floor((cam.ts0 + Math.floor(cam.s / TILE_BASE_M)) / (1 << rootLevel)),
    rootLevel,
    C,
  );
  const camRootTu = Math.floor(cam.u / rootEdge);
  const minRimTu = Math.floor(-halfW / rootEdge);
  const maxRimTu = Math.ceil(halfW / rootEdge) - 1;
  const spanTuStart = Math.max(minRimTu, camRootTu - 2);
  const spanTuEnd = Math.min(maxRimTu, camRootTu + 2);
  const spanTs = Math.min(2, Math.floor((nRootAround - 1) * 0.5));
  for (let dts = -spanTs; dts <= spanTs; dts++) {
    const rts = wrapTs(camRootTs + dts, rootLevel, C);
    for (let rtu = spanTuStart; rtu <= spanTuEnd; rtu++) {
      emit(rootLevel, rts, rtu, 1 + Math.abs(dts) * 100, 1_000, 1);
    }
  }

  // 2. Pick the closest forward-corridor parent tiles expected to split within 2-4 s.
  const horizSpeed = Math.hypot(state.velS, state.velU);
  if (horizSpeed <= 1e-3) {
    return emitCraftLookahead(state, ctx, cam, cache, selectedCount, outCount);
  }
  const hDirS = state.velS / horizSpeed;
  const hDirU = state.velU / horizSpeed;
  const aheadHorizonM = speed * LOOKAHEAD_HORIZON_S;
  const parents = state.imminentParents;
  const parentDists = state.imminentDists;
  let pCount = 0;
  for (let i = 0; i < LOOKAHEAD_MAX_PARENTS; i++) {
    parents[i] = null;
    parentDists[i] = Number.POSITIVE_INFINITY;
  }

  for (let i = 0; i < selectedCount; i++) {
    const sel = selTiles[i] as SelectedTile;
    const lvl = sel.key.level;
    if (lvl <= 0 || sel.distanceM > aheadHorizonM + tileEdgeM(lvl)) continue;
    if (Math.max(1, sel.distanceM - aheadHorizonM) > sel.morphEnd * 0.5) continue;

    const edgeM = tileEdgeM(lvl);
    const scale0 = 1 << lvl;
    const centerTs0 = sel.key.ts * scale0 + (scale0 >> 1);
    const dsCenter = deltaAlong(cam.ts0, cam.s, centerTs0, 0, C);
    const duCenter = (sel.key.tu + 0.5) * edgeM - cam.u;
    const fwdDist = dsCenter * hDirS + duCenter * hDirU;
    if (fwdDist <= -edgeM * 0.5 || fwdDist > aheadHorizonM + edgeM) continue;
    const latDist = Math.abs(-dsCenter * hDirU + duCenter * hDirS);
    if (latDist > Math.max(edgeM, speed * 1.5)) continue;

    const scoreDist = Math.max(1, sel.distanceM);
    if (pCount < LOOKAHEAD_MAX_PARENTS || scoreDist < (parentDists[pCount - 1] ?? 0)) {
      let pos = pCount < LOOKAHEAD_MAX_PARENTS ? pCount++ : LOOKAHEAD_MAX_PARENTS - 1;
      while (pos > 0 && scoreDist < (parentDists[pos - 1] as number)) {
        parents[pos] = parents[pos - 1] ?? null;
        parentDists[pos] = parentDists[pos - 1] as number;
        pos--;
      }
      parents[pos] = sel;
      parentDists[pos] = scoreDist;
    }
  }

  const childCountLimit = Math.max(0, cache.capacity - selectedCount - outCount);
  let childrenEmitted = 0;
  for (let i = 0; i < pCount && childrenEmitted + 4 <= childCountLimit; i++) {
    const p = parents[i];
    if (!p) continue;
    const childLevel = p.key.level - 1;
    const childEdge = tileEdgeM(childLevel);
    const nAroundChild = tilesAround(childLevel, C);
    const ctsBase = p.key.ts * 2;
    const ctuBase = p.key.tu * 2;
    const childDist = Math.max(10, p.distanceM - speed * 2.5);
    for (let dts = 0; dts <= 1; dts++) {
      const cts = floorMod(ctsBase + dts, nAroundChild);
      for (let dtu = 0; dtu <= 1; dtu++) {
        const ctu = ctuBase + dtu;
        const cu0 = ctu * childEdge;
        if (cu0 + childEdge <= -halfW || cu0 >= halfW) continue;
        emit(childLevel, cts, ctu, childDist, p.screenPx, p.viewDot ?? 1);
        childrenEmitted++;
      }
    }
  }

  return emitCraftLookahead(state, ctx, cam, cache, selectedCount, outCount);
}
