// Pure-CPU ego-oriented local terrain/biome/walkability grid (`sampleLocalGrid`, Phase 1A).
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
import { isAgentPosOnOptionBWindow, wrapAgentDeltaS } from './option-b.ts';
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

const RAD_TO_DEG = 180 / Math.PI;
const DEFAULT_WALKABLE_SLOPE_DEG = 42;
const WATER_SURFACE_THRESHOLD_M = 0.15;
const MIN_STEP_M = 0.5;
const MAX_STEP_M = 2_000;
const MAX_OVERLAYS = 24;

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
  pos: Readonly<RingPos>,
): number {
  if (ground && typeof ground.heightAt === 'function') {
    try {
      const h = ground.heightAt(pos.ts0, pos.s, pos.u);
      if (Number.isFinite(h)) return h;
    } catch {
      // Fall back to worldgen heightAt below.
    }
  }
  if (ctx) {
    try {
      const h = heightAt(ctx, pos.ts0, pos.s, pos.u);
      if (Number.isFinite(h)) return h;
    } catch {
      return 0;
    }
  }
  return 0;
}

function safeWaterDepth(water: Water | null | undefined, pos: Readonly<RingPos>): number {
  if (!water || typeof water.waterAt !== 'function') return 0;
  try {
    const sample = water.waterAt(pos.ts0, pos.s, pos.u);
    if (sample != null && isSurfaceWater(sample.kind) && Number.isFinite(sample.depthM)) {
      return Math.max(0, sample.depthM);
    }
  } catch {
    return 0;
  }
  return 0;
}

function surfaceCodeFromMaterial(
  ctx: RingContext | null | undefined,
  pos: Readonly<RingPos>,
  slopeTan: number,
  waterDepthM: number,
): AgentSurfaceCode {
  if (waterDepthM >= WATER_SURFACE_THRESHOLD_M) return 'W';
  if (ctx) {
    try {
      const matId = materialAt(ctx, pos.ts0, pos.s, pos.u);
      const ids = ctx.materialIds;
      if (matId === ids.water) return 'W';
      if (matId === ids.sand) return 'S';
      if (matId === ids.grass) return 'G';
      if (matId === ids.rock) return 'R';
      if (matId === ids.snow) return 'I';
      if (matId === ids.foundation) return 'F';
      return '?';
    } catch {
      // Fall through to slope-based fallback below.
    }
  }
  return slopeTan > 0.75 ? 'R' : 'G';
}

function projectToCell(
  ds: number,
  du: number,
  cy: number,
  sy: number,
  stepM: number,
  half: number,
  size: number,
): { row: number; col: number } | null {
  if (!Number.isFinite(ds) || !Number.isFinite(du)) return null;
  const fwd = ds * cy + du * sy;
  const right = -ds * sy + du * cy;
  const row = Math.round(half - fwd / stepM);
  const col = Math.round(half + right / stepM);
  if (row < 0 || row >= size || col < 0 || col >= size) return null;
  return { row, col };
}

/**
 * Samples an ego-oriented `N×N` quantized terrain, surface-material, and walkability grid
 * rotated to `world.view.yaw` (`row 0` = farthest ahead, `col 0` = port/left, center = ego).
 */
export function sampleLocalGrid(world: World, opts: AgentLocalGridOptions = {}): AgentLocalGrid {
  const safeOpts: AgentLocalGridOptions = opts && typeof opts === 'object' ? opts : {};
  const size = clampGridSize(safeOpts.size);
  const half = (size - 1) >> 1;
  const fallbackStep = world && typeof world === 'object' ? defaultStepForWorld(world) : 4;
  const stepM = clampStepM(safeOpts.stepM, fallbackStep);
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

  let ctx: RingContext | null = safeOpts.ctx ?? null;
  if (!ctx) {
    try {
      ctx = sharedRingContext(ring);
    } catch {
      ctx = null;
    }
  }
  let ground: Ground | null = safeOpts.ground ?? null;
  if (!ground) {
    try {
      ground = defaultGroundForRing(ring);
    } catch {
      ground = null;
    }
  }
  const water: Water | null =
    safeOpts.water !== undefined ? safeOpts.water : waterEnabled(world) ? activeWater(world) : null;

  const maxSlopeDeg =
    safeOpts.walkableMaxSlopeDeg !== undefined &&
    Number.isFinite(safeOpts.walkableMaxSlopeDeg) &&
    safeOpts.walkableMaxSlopeDeg > 0 &&
    safeOpts.walkableMaxSlopeDeg < 89
      ? safeOpts.walkableMaxSlopeDeg
      : DEFAULT_WALKABLE_SLOPE_DEG;
  const maxSlopeTan = Math.tan((maxSlopeDeg * Math.PI) / 180);

  const originHeightM = safeGroundHeight(ground, ctx, originPos);
  const heights = new Float64Array(total);
  const waterDepths = new Float64Array(total);
  const inBounds = new Uint8Array(total);
  const samplePos: RingPos = { ts0: 0, s: 0, u: 0, h: 0 };

  for (let r = 0; r < size; r++) {
    const fwdM = (half - r) * stepM;
    for (let c = 0; c < size; c++) {
      const idx = r * size + c;
      const rightM = (c - half) * stepM;
      const ds = fwdM * cy - rightM * sy;
      const du = fwdM * sy + rightM * cy;
      const targetU = originPos.u + du;
      if (!Number.isFinite(targetU) || Math.abs(targetU) > maxU) {
        inBounds[idx] = 0;
        heights[idx] = originHeightM;
        waterDepths[idx] = 0;
        continue;
      }
      samplePos.ts0 = originPos.ts0;
      samplePos.s = originPos.s + ds;
      samplePos.u = targetU;
      samplePos.h = 0;
      wrapPos(samplePos, C);
      if (isAgentPosOnOptionBWindow(ring, samplePos)) {
        inBounds[idx] = 0;
        heights[idx] = originHeightM;
        waterDepths[idx] = 0;
        continue;
      }
      inBounds[idx] = 1;
      heights[idx] = safeGroundHeight(ground, ctx, samplePos);
      waterDepths[idx] = safeWaterDepth(water, samplePos);
    }
  }

  const elevDeltaDm = new Array<number>(total);
  const surfaceChars = new Array<string>(total);
  const walkableChars = new Array<string>(total);

  for (let r = 0; r < size; r++) {
    const fwdM = (half - r) * stepM;
    for (let c = 0; c < size; c++) {
      const idx = r * size + c;
      if (!inBounds[idx]) {
        elevDeltaDm[idx] = 0;
        surfaceChars[idx] = 'B';
        walkableChars[idx] = '0';
        continue;
      }
      const h = heights[idx] ?? originHeightM;
      const dhDm = Math.round((h - originHeightM) * 10);
      elevDeltaDm[idx] = Number.isFinite(dhDm) ? Math.max(-32_767, Math.min(32_767, dhDm)) : 0;

      // Central-difference slope across neighbouring grid cells.
      const cPrev = c > 0 && inBounds[r * size + (c - 1)] ? c - 1 : c;
      const cNext = c < size - 1 && inBounds[r * size + (c + 1)] ? c + 1 : c;
      const rPrev = r > 0 && inBounds[(r - 1) * size + c] ? r - 1 : r;
      const rNext = r < size - 1 && inBounds[(r + 1) * size + c] ? r + 1 : r;
      const dcSpan = Math.max(1, cNext - cPrev) * stepM;
      const drSpan = Math.max(1, rNext - rPrev) * stepM;
      const gx = ((heights[r * size + cNext] ?? h) - (heights[r * size + cPrev] ?? h)) / dcSpan;
      const gy = ((heights[rNext * size + c] ?? h) - (heights[rPrev * size + c] ?? h)) / drSpan;
      const slopeSq = gx * gx + gy * gy;
      const slopeTan = Number.isFinite(slopeSq) ? Math.sqrt(slopeSq) : Number.POSITIVE_INFINITY;

      const wd = waterDepths[idx] ?? 0;
      const rightM = (c - half) * stepM;
      samplePos.ts0 = originPos.ts0;
      samplePos.s = originPos.s + (fwdM * cy - rightM * sy);
      samplePos.u = originPos.u + (fwdM * sy + rightM * cy);
      samplePos.h = h;
      wrapPos(samplePos, C);

      surfaceChars[idx] = surfaceCodeFromMaterial(ctx, samplePos, slopeTan, wd);
      const canWalk = slopeTan <= maxSlopeTan && wd <= SWIM_DEPTH_M;
      walkableChars[idx] = canWalk ? '1' : '0';
    }
  }

  const overlays: AgentGridOverlay[] = [];
  const gridRadiusM = (half + 0.5) * stepM * Math.SQRT2;

  let features: readonly import('@arcward/core').Feature[] | null = null;
  if (Array.isArray(safeOpts.featuresOverride)) {
    features = safeOpts.featuresOverride;
  } else if (ctx) {
    try {
      const queried = featuresNear(ctx, originPos, gridRadiusM);
      features = Array.isArray(queried) ? queried : null;
    } catch {
      features = null;
    }
  }
  if (features) {
    for (let i = 0; i < features.length && overlays.length < MAX_OVERLAYS; i++) {
      const f = features[i];
      if (!f || !isFiniteRingPos(f.pos)) continue;
      const ds = wrapAgentDeltaS(originPos, f.pos, C);
      const du = f.pos.u - originPos.u;
      const cell = projectToCell(ds, du, cy, sy, stepM, half, size);
      if (!cell) continue;
      overlays.push({
        row: cell.row,
        col: cell.col,
        kind: 'landmark',
        id: `feature:${f.kind}:${f.id}`,
        label: f.kind,
      });
    }
  }

  if (Array.isArray(safeOpts.presenceClusters)) {
    for (let i = 0; i < safeOpts.presenceClusters.length && overlays.length < MAX_OVERLAYS; i++) {
      const cluster = safeOpts.presenceClusters[i];
      if (!cluster || typeof cluster.id !== 'string' || !isFiniteRingPos(cluster.repPos)) continue;
      const ds = wrapAgentDeltaS(originPos, cluster.repPos, C);
      const du = cluster.repPos.u - originPos.u;
      const cell = projectToCell(ds, du, cy, sy, stepM, half, size);
      if (!cell) continue;
      overlays.push({
        row: cell.row,
        col: cell.col,
        kind: 'explorer',
        id: cluster.id,
        label: cluster.actorKind === 'agent' ? 'agent' : cluster.primaryActivity,
      });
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
