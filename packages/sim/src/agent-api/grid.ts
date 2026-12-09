// Ego-oriented local terrain/biome/walkability grid (`sampleLocalGrid`, Phase 1A),
// backed by our zero-import WAT/WASM spatial grid & projection kernel with automatic TS fallback.
import type { Ground, RingPos, Water } from '@arcward/core';
import { featuresNear, heightAt, materialAt, type RingContext } from '@arcward/worldgen';
import { wrapPos } from '../core/pos.ts';
import type { World } from '../core/types.ts';
import { getCraftState } from '../craft/state.ts';
import { RIM_MARGIN_M } from '../craft/tuning.ts';
import { EYE_HEIGHT_M, isFiniteRingPos } from '../player/capsule.ts';
import { defaultGroundForRing } from '../player/system.ts';
import { SWIM_DEPTH_M } from '../water/controller.ts';
import { activeWater, isSurfaceWater, sharedRingContext, waterEnabled } from '../water/state.ts';
import {
  AGENT_API_VERSION,
  type AgentGridOverlay,
  type AgentLocalGrid,
  type AgentLocalGridOptions,
  type AgentSurfaceCode,
  DEFAULT_LOCAL_GRID_SIZE,
  MAX_LOCAL_GRID_SIZE,
  MIN_LOCAL_GRID_SIZE,
} from './types.ts';
import {
  evaluateGridCellsKernel,
  prepareGridCoordsKernel,
  projectOverlaysKernel,
} from './wasm/runtime.ts';

const RAD_TO_DEG = 180 / Math.PI;
const DEFAULT_WALKABLE_SLOPE_DEG = 42;
const MIN_STEP_M = 0.5;
const MAX_STEP_M = 2_000;
const MAX_OVERLAYS = 24;
const OV_BATCH_CAP = 64;

const ovTs0Buf = new Float64Array(OV_BATCH_CAP);
const ovSBuf = new Float64Array(OV_BATCH_CAP);
const ovUBuf = new Float64Array(OV_BATCH_CAP);
const ovRowBuf = new Int32Array(OV_BATCH_CAP);
const ovColBuf = new Int32Array(OV_BATCH_CAP);
const ovIdxBuf = new Int32Array(OV_BATCH_CAP);

function clampGridSize(raw: number | undefined): number {
  if (raw === undefined || !Number.isFinite(raw)) return DEFAULT_LOCAL_GRID_SIZE;
  const rounded = Math.max(MIN_LOCAL_GRID_SIZE, Math.min(MAX_LOCAL_GRID_SIZE, Math.round(raw)));
  return rounded % 2 === 1 ? rounded : rounded < MAX_LOCAL_GRID_SIZE ? rounded + 1 : rounded - 1;
}

function defaultStepForWorld(world: World): number {
  const craft = getCraftState(world);
  if (craft?.mounted) {
    return craft.tier === 'ship' ? 400 : 40;
  }
  return 4;
}

function clampStepM(raw: number | undefined, fallback: number): number {
  if (raw === undefined || !Number.isFinite(raw) || raw <= 0) return fallback;
  return Math.max(MIN_STEP_M, Math.min(MAX_STEP_M, raw));
}

function safeGroundHeight(
  ground: Ground | null | undefined,
  ctx: RingContext | null | undefined,
  ts0: number,
  s: number,
  u: number,
): number {
  if (ground && typeof ground.heightAt === 'function') {
    try {
      const h = ground.heightAt(ts0, s, u);
      if (Number.isFinite(h)) return h;
    } catch {
      // Fall back to worldgen heightAt below.
    }
  }
  if (ctx) {
    try {
      const h = heightAt(ctx, ts0, s, u);
      if (Number.isFinite(h)) return h;
    } catch {
      return 0;
    }
  }
  return 0;
}

function safeWaterDepth(
  water: Water | null | undefined,
  ts0: number,
  s: number,
  u: number,
): number {
  if (!water || typeof water.waterAt !== 'function') return 0;
  try {
    const sample = water.waterAt(ts0, s, u);
    if (sample != null && isSurfaceWater(sample.kind) && Number.isFinite(sample.depthM)) {
      return Math.max(0, sample.depthM);
    }
  } catch {
    return 0;
  }
  return 0;
}

function surfaceCodeFromCtx(
  ctx: RingContext,
  ts0: number,
  s: number,
  u: number,
  fallbackCode: number,
): AgentSurfaceCode {
  try {
    const matId = materialAt(ctx, ts0, s, u);
    const ids = ctx.materialIds;
    if (matId === ids.water) return 'W';
    if (matId === ids.sand) return 'S';
    if (matId === ids.grass) return 'G';
    if (matId === ids.rock) return 'R';
    if (matId === ids.snow) return 'I';
    if (matId === ids.foundation) return 'F';
    return '?';
  } catch {
    return fallbackCode === 2 ? 'R' : 'G';
  }
}

/**
 * Samples an ego-oriented `N×N` quantized terrain, surface-material, and walkability grid
 * rotated to `world.view.yaw` (`row 0` = farthest ahead, `col 0` = port/left, center = ego).
 */
export function sampleLocalGrid(world: World, opts: AgentLocalGridOptions = {}): AgentLocalGrid {
  const size = clampGridSize(opts.size);
  const half = (size - 1) >> 1;
  const fallbackStep = world ? defaultStepForWorld(world) : 4;
  const stepM = clampStepM(opts.stepM, fallbackStep);
  const total = size * size;

  const emptyOrigin: RingPos = { ts0: 0, s: 0, u: 0, h: 0 };
  if (
    !world ||
    typeof world !== 'object' ||
    !world.ring ||
    !world.view?.pos ||
    !isFiniteRingPos(world.view.pos) ||
    !Number.isFinite(world.ring.circumferenceM) ||
    !(world.ring.circumferenceM > 0) ||
    !Number.isFinite(world.ring.widthM) ||
    !(world.ring.widthM > 0)
  ) {
    return {
      version: AGENT_API_VERSION,
      size,
      stepM,
      originPos: emptyOrigin,
      yawDeg: 0,
      originHeightM: 0,
      elevDeltaDm: new Array<number>(total).fill(0),
      surface: '?'.repeat(total),
      walkable: '0'.repeat(total),
      overlays: [],
    };
  }

  const ring = world.ring;
  const C = ring.circumferenceM;
  const maxU = Math.max(0, ring.widthM * 0.5 - RIM_MARGIN_M);
  const yaw = Number.isFinite(world.view.yaw) ? world.view.yaw : 0;
  const cy = Math.cos(yaw);
  const sy = Math.sin(yaw);
  const yawDeg = (((yaw * RAD_TO_DEG) % 360) + 360) % 360;

  const originPos: RingPos = {
    ts0: world.view.pos.ts0,
    s: world.view.pos.s,
    u: world.view.pos.u,
    h: world.view.pos.h - EYE_HEIGHT_M,
  };
  wrapPos(originPos, C);

  let ctx: RingContext | null = opts.ctx ?? null;
  if (!ctx) {
    try {
      ctx = sharedRingContext(ring);
    } catch {
      ctx = null;
    }
  }
  let ground: Ground | null = opts.ground ?? null;
  if (!ground) {
    try {
      ground = defaultGroundForRing(ring);
    } catch {
      ground = null;
    }
  }
  const water: Water | null =
    opts.water !== undefined ? opts.water : waterEnabled(world) ? activeWater(world) : null;

  const maxSlopeDeg =
    opts.walkableMaxSlopeDeg !== undefined &&
    Number.isFinite(opts.walkableMaxSlopeDeg) &&
    opts.walkableMaxSlopeDeg > 0 &&
    opts.walkableMaxSlopeDeg < 89
      ? opts.walkableMaxSlopeDeg
      : DEFAULT_WALKABLE_SLOPE_DEG;
  const maxSlopeTan = Math.tan((maxSlopeDeg * Math.PI) / 180);

  const originHeightM = safeGroundHeight(ground, ctx, originPos.ts0, originPos.s, originPos.u);

  // Pass 1: batched coordinate rotation, rim bounds check, and ring wrapping in WASM.
  const prep = prepareGridCoordsKernel(
    size,
    stepM,
    originPos.ts0,
    originPos.s,
    originPos.u,
    cy,
    sy,
    maxU,
    C,
  );

  for (let idx = 0; idx < total; idx++) {
    if (!prep.cellInBounds[idx]) {
      prep.cellH[idx] = originHeightM;
      prep.cellWd[idx] = 0;
      continue;
    }
    const ts0 = prep.cellTs0[idx] ?? 0;
    const s = prep.cellS[idx] ?? 0;
    const u = prep.cellU[idx] ?? 0;
    prep.cellH[idx] = safeGroundHeight(ground, ctx, ts0, s, u);
    prep.cellWd[idx] = safeWaterDepth(water, ts0, s, u);
  }

  // Pass 2: fused central-difference slope, elevDeltaDm, walkability, fallback codes, and stats.
  const evalView = evaluateGridCellsKernel(size, stepM, originHeightM, maxSlopeTan, SWIM_DEPTH_M);

  const elevDeltaDm = new Array<number>(total);
  const surfaceChars = new Array<string>(total);
  const walkableChars = new Array<string>(total);

  for (let idx = 0; idx < total; idx++) {
    const code = evalView.surfCode[idx] ?? 0;
    if (code === 0) {
      elevDeltaDm[idx] = 0;
      surfaceChars[idx] = 'B';
      walkableChars[idx] = '0';
      continue;
    }
    elevDeltaDm[idx] = evalView.elevDm[idx] ?? 0;
    walkableChars[idx] = evalView.walkable[idx] ? '1' : '0';
    if (code === 1) {
      surfaceChars[idx] = 'W';
    } else if (ctx) {
      surfaceChars[idx] = surfaceCodeFromCtx(
        ctx,
        prep.cellTs0[idx] ?? 0,
        prep.cellS[idx] ?? 0,
        prep.cellU[idx] ?? 0,
        code,
      );
    } else {
      surfaceChars[idx] = code === 2 ? 'R' : 'G';
    }
  }

  const overlays: AgentGridOverlay[] = [];
  const gridRadiusM = (half + 0.5) * stepM * Math.SQRT2;

  let features: readonly import('@arcward/core').Feature[] | null = null;
  if (Array.isArray(opts.featuresOverride)) {
    features = opts.featuresOverride;
  } else if (ctx) {
    try {
      const queried = featuresNear(ctx, originPos, gridRadiusM);
      features = Array.isArray(queried) ? queried : null;
    } catch {
      features = null;
    }
  }
  if (features && features.length > 0 && overlays.length < MAX_OVERLAYS) {
    let cursor = 0;
    while (cursor < features.length && overlays.length < MAX_OVERLAYS) {
      let batchCount = 0;
      while (cursor < features.length && batchCount < OV_BATCH_CAP) {
        const f = features[cursor];
        if (f && isFiniteRingPos(f.pos)) {
          ovTs0Buf[batchCount] = f.pos.ts0;
          ovSBuf[batchCount] = f.pos.s;
          ovUBuf[batchCount] = f.pos.u;
          ovIdxBuf[batchCount] = cursor;
          batchCount++;
        }
        cursor++;
      }
      if (batchCount === 0) break;
      projectOverlaysKernel(
        ovTs0Buf,
        ovSBuf,
        ovUBuf,
        batchCount,
        originPos.ts0,
        originPos.s,
        originPos.u,
        cy,
        sy,
        stepM,
        half,
        size,
        C,
        ovRowBuf,
        ovColBuf,
      );
      for (let b = 0; b < batchCount && overlays.length < MAX_OVERLAYS; b++) {
        const row = ovRowBuf[b] ?? -1;
        const col = ovColBuf[b] ?? -1;
        if (row < 0 || col < 0) continue;
        const f = features[ovIdxBuf[b] ?? 0];
        if (!f) continue;
        overlays.push({
          row,
          col,
          kind: 'landmark',
          id: `feature:${f.kind}:${f.id}`,
          label: f.kind,
        });
      }
    }
  }

  if (
    Array.isArray(opts.presenceClusters) &&
    opts.presenceClusters.length > 0 &&
    overlays.length < MAX_OVERLAYS
  ) {
    const clusters = opts.presenceClusters;
    let cursor = 0;
    while (cursor < clusters.length && overlays.length < MAX_OVERLAYS) {
      let batchCount = 0;
      while (cursor < clusters.length && batchCount < OV_BATCH_CAP) {
        const cl = clusters[cursor];
        if (cl && isFiniteRingPos(cl.repPos)) {
          ovTs0Buf[batchCount] = cl.repPos.ts0;
          ovSBuf[batchCount] = cl.repPos.s;
          ovUBuf[batchCount] = cl.repPos.u;
          ovIdxBuf[batchCount] = cursor;
          batchCount++;
        }
        cursor++;
      }
      if (batchCount === 0) break;
      projectOverlaysKernel(
        ovTs0Buf,
        ovSBuf,
        ovUBuf,
        batchCount,
        originPos.ts0,
        originPos.s,
        originPos.u,
        cy,
        sy,
        stepM,
        half,
        size,
        C,
        ovRowBuf,
        ovColBuf,
      );
      for (let b = 0; b < batchCount && overlays.length < MAX_OVERLAYS; b++) {
        const row = ovRowBuf[b] ?? -1;
        const col = ovColBuf[b] ?? -1;
        if (row < 0 || col < 0) continue;
        const cl = clusters[ovIdxBuf[b] ?? 0];
        if (!cl) continue;
        overlays.push({
          row,
          col,
          kind: 'explorer',
          id: cl.id,
          label: cl.actorKind === 'agent' ? 'agent' : cl.primaryActivity,
        });
      }
    }
  }

  return {
    version: AGENT_API_VERSION,
    size,
    stepM,
    originPos,
    yawDeg,
    originHeightM,
    elevDeltaDm,
    surface: surfaceChars.join(''),
    walkable: walkableChars.join(''),
    overlays,
  };
}
