// Fast pure-TS local grid sampler for `@arcward/collector/mcp` (#6137).
// Reuses module-level scratch buffers, avoids redundant `materialAt` center/neighbor
// evaluations on ocean/slope-invariant bands, and eliminates per-cell object allocations
// while maintaining strict parity with `@arcward/sim`'s `sampleLocalGrid`.
import {
  type Feature,
  floorMod,
  type Ground,
  type RingPos,
  TILE_BASE_M,
  WATER_KIND_IDS,
} from '@arcward/core';
import {
  AGENT_API_VERSION,
  type AgentGridOverlay,
  type AgentLocalGrid,
  type AgentLocalGridOptions,
  DEFAULT_LOCAL_GRID_SIZE,
  EYE_HEIGHT_M,
  getCraftState,
  MAX_LOCAL_GRID_SIZE,
  MIN_LOCAL_GRID_SIZE,
  resolveAgentOptionBBandPairs,
  sampleLocalGrid,
  type World,
  wrapAgentAbsS,
  wrapAgentDeltaS,
} from '@arcward/sim';
import {
  classifyMaterialAtSnowLine,
  emptyWaterInfo,
  featuresNear,
  groundAndWaterAt,
  groundAndWaterBatchInto,
  heightAt,
  materialAt,
  type RingContext,
  resolveGeneratorIdForSpec,
  snowLineForUAbs,
  type WaterInfo,
} from '@arcward/worldgen';

const RAD_TO_DEG = 180 / Math.PI;
const DEFAULT_WALKABLE_SLOPE_DEG = 42;
const RIM_MARGIN_M = 50;
const MIN_STEP_M = 0.5;
const MAX_STEP_M = 2_000;
const MAX_OVERLAYS = 24;
const MAX_CELLS = MAX_LOCAL_GRID_SIZE * MAX_LOCAL_GRID_SIZE;
const SLOPE_ROCK_CUTOFF = 0.55;
const SLOPE_SNOW_MAX = 1.15;
const INV_POINT_BLOCK_M = 1 / 64;
const BLOCK_HASH_SIZE = 2048;
const BLOCK_HASH_MASK = BLOCK_HASH_SIZE - 1;
const [CODE_W, CODE_S, CODE_G, CODE_R, CODE_I, CODE_F, CODE_B, CODE_Q, CODE_ZERO, CODE_ONE] = [
  87, 83, 71, 82, 73, 70, 66, 63, 48, 49,
];

// Transient per-call scratch typed arrays (never exposed directly to callers).
const heightsBuf = new Float64Array(MAX_CELLS);
const snowLineBuf = new Float64Array(MAX_CELLS);
const ts0Buf = new Float64Array(MAX_CELLS);
const sBuf = new Float64Array(MAX_CELLS);
const uBuf = new Float64Array(MAX_CELLS);
const inBoundsBuf = new Uint8Array(MAX_CELLS);
const deferredSlopeBuf = new Uint8Array(MAX_CELLS);
const surfCodeBuf = new Uint8Array(MAX_CELLS);
const walkCodeBuf = new Uint8Array(MAX_CELLS);
const asciiDecoder = new TextDecoder();
const emptyWalkableBySize = new Map<number, string>();
const blockHashSlots = new Int16Array(BLOCK_HASH_SIZE).fill(-1);
const usedHashSlots = new Uint16Array(MAX_CELLS);
const groupTs0Buf = new Float64Array(MAX_CELLS);
const groupUbBuf = new Float64Array(MAX_CELLS);
const groupHeadBuf = new Int16Array(MAX_CELLS);
const cellNextBuf = new Int16Array(MAX_CELLS);
const batchTs0Buf = new Float64Array(MAX_CELLS);
const batchSBuf = new Float64Array(MAX_CELLS);
const batchUBuf = new Float64Array(MAX_CELLS);
const batchHeightsBuf = new Float64Array(MAX_CELLS);
const batchWaterKindBuf = new Uint8Array(MAX_CELLS);
const batchWaterSurfBuf = new Float64Array(MAX_CELLS);
const optionBProbePos: RingPos = { ts0: 0, s: 0, u: 0, h: 0 };
const originWaterInfo: WaterInfo = emptyWaterInfo();

const defaultRingV1ByCtx = new WeakMap<RingContext, boolean>();

function isFiniteRingPos(pos: RingPos | null | undefined): boolean {
  return (
    pos != null &&
    typeof pos === 'object' &&
    !Array.isArray(pos) &&
    Number.isFinite(pos.ts0) &&
    Number.isFinite(pos.s) &&
    Number.isFinite(pos.u) &&
    Number.isFinite(pos.h)
  );
}
function clampGridSize(raw: number | undefined): number {
  if (raw === undefined || !Number.isFinite(raw)) return DEFAULT_LOCAL_GRID_SIZE;
  const r = Math.max(MIN_LOCAL_GRID_SIZE, Math.min(MAX_LOCAL_GRID_SIZE, Math.round(raw)));
  return r % 2 === 1 ? r : r < MAX_LOCAL_GRID_SIZE ? r + 1 : r - 1;
}
function defaultStepForWorld(world: World): number {
  const craft = getCraftState(world);
  return craft?.mounted ? (craft.tier === 'ship' ? 400 : 40) : 4;
}
function clampStepM(raw: number | undefined, fallback: number): number {
  return raw === undefined || !Number.isFinite(raw) || raw <= 0
    ? fallback
    : Math.max(MIN_STEP_M, Math.min(MAX_STEP_M, raw));
}
function isDefaultRingV1Context(ctx: RingContext): boolean {
  let isDefault = defaultRingV1ByCtx.get(ctx);
  if (isDefault === undefined) {
    isDefault = resolveGeneratorIdForSpec(ctx.spec) === null;
    defaultRingV1ByCtx.set(ctx, isDefault);
  }
  return isDefault;
}

function wrapCoords(
  rawTs0: number,
  rawS: number,
  circumferenceM: number,
  tilesAround: number,
  outIdx: number,
): void {
  let ts0 = rawTs0;
  let s = rawS;
  if (!(s >= 0 && s < TILE_BASE_M && Number.isInteger(ts0) && ts0 >= 0 && ts0 < tilesAround)) {
    if (!Number.isInteger(ts0)) {
      const whole = Math.floor(ts0);
      s += (ts0 - whole) * TILE_BASE_M;
      ts0 = whole;
    }
    if (ts0 < 0 || ts0 >= tilesAround) ts0 = floorMod(ts0, tilesAround);
    if (!(s >= 0 && s < TILE_BASE_M)) {
      if (!Number.isFinite(s) || Math.abs(s) >= circumferenceM) s = floorMod(s, circumferenceM);
      let carry = Math.floor(s / TILE_BASE_M);
      let sNorm = s - carry * TILE_BASE_M;
      if (sNorm >= TILE_BASE_M) {
        sNorm = 0;
        carry += 1;
      } else if (sNorm < 0) sNorm = 0;
      const nextTs0 = floorMod(ts0 + carry, tilesAround);
      if (Number.isFinite(nextTs0) && Number.isFinite(sNorm)) {
        ts0 = nextTs0;
        s = sNorm === 0 ? 0 : sNorm;
      }
    }
  }
  ts0Buf[outIdx] = ts0;
  sBuf[outIdx] = s;
}

function safeEvalGroundHeight(
  ground: Ground,
  ctx: RingContext,
  ts0: number,
  s: number,
  u: number,
): number {
  try {
    const h = ground.heightAt(ts0, s, u);
    if (Number.isFinite(h)) return h;
  } catch {
    // Fall back to worldgen heightAt below.
  }
  try {
    const h = heightAt(ctx, ts0, s, u);
    return Number.isFinite(h) ? h : 0;
  } catch {
    return 0;
  }
}

function getEmptyWalkable(total: number): string {
  let s = emptyWalkableBySize.get(total);
  if (s === undefined) {
    s = '0'.repeat(total);
    emptyWalkableBySize.set(total, s);
  }
  return s;
}

function collectOverlays(
  ctx: RingContext,
  originPos: RingPos,
  C: number,
  cy: number,
  sy: number,
  stepM: number,
  half: number,
  size: number,
  safeOpts: AgentLocalGridOptions,
): AgentGridOverlay[] {
  const overlays: AgentGridOverlay[] = [];
  const addOverlay = (
    targetPos: RingPos,
    kind: 'landmark' | 'explorer',
    id: string,
    label: string,
  ): void => {
    const ds = wrapAgentDeltaS(originPos, targetPos, C);
    const du = targetPos.u - originPos.u;
    if (!Number.isFinite(ds) || !Number.isFinite(du)) return;
    const row = Math.round(half - (ds * cy + du * sy) / stepM);
    const col = Math.round(half + (-ds * sy + du * cy) / stepM);
    if (row >= 0 && row < size && col >= 0 && col < size) {
      overlays.push({ row, col, kind, id, label });
    }
  };
  let features: readonly Feature[] | null = Array.isArray(safeOpts.featuresOverride)
    ? safeOpts.featuresOverride
    : null;
  if (features === null) {
    try {
      const queried = featuresNear(ctx, originPos, (half + 0.5) * stepM * Math.SQRT2);
      features = Array.isArray(queried) ? queried : null;
    } catch {
      features = null;
    }
  }
  if (features) {
    for (let i = 0; i < features.length && overlays.length < MAX_OVERLAYS; i++) {
      const f = features[i];
      if (f && isFiniteRingPos(f.pos)) {
        addOverlay(f.pos, 'landmark', `feature:${f.kind}:${f.id}`, f.kind);
      }
    }
  }
  if (Array.isArray(safeOpts.presenceClusters)) {
    for (let i = 0; i < safeOpts.presenceClusters.length && overlays.length < MAX_OVERLAYS; i++) {
      const cl = safeOpts.presenceClusters[i];
      if (cl && typeof cl.id === 'string' && isFiniteRingPos(cl.repPos)) {
        const label = cl.actorKind === 'agent' ? 'agent' : cl.primaryActivity;
        addOverlay(cl.repPos, 'explorer', cl.id, label);
      }
    }
  }
  return overlays;
}

function mapMaterialAscii(ctx: RingContext, matId: number): number {
  const ids = ctx.materialIds;
  if (matId === ids.water) return CODE_W;
  if (matId === ids.sand) return CODE_S;
  if (matId === ids.grass) return CODE_G;
  if (matId === ids.rock) return CODE_R;
  if (matId === ids.snow) return CODE_I;
  if (matId === ids.foundation) return CODE_F;
  return CODE_Q;
}

function surfaceCodeRingV1Land(
  ctx: RingContext,
  ts0: number,
  s: number,
  u: number,
  h: number,
  idx: number,
  approximateSlopeFromGrid: boolean,
): number {
  const snowLineM = snowLineForUAbs(Math.abs(u * ctx.invHalfWidthM));
  const hasFoundationCheck = ctx.foundationBandM > 0 && h <= ctx.foundationBandM;
  if (!hasFoundationCheck) {
    const m0 = classifyMaterialAtSnowLine(ctx, h, 0, snowLineM);
    const mMax = classifyMaterialAtSnowLine(ctx, h, SLOPE_SNOW_MAX, snowLineM);
    if (m0 === mMax) return mapMaterialAscii(ctx, m0);
  }
  if (approximateSlopeFromGrid) {
    snowLineBuf[idx] = snowLineM;
    deferredSlopeBuf[idx] = 1;
    return 0;
  }
  try {
    const dhds = (heightAt(ctx, ts0, s + 1, u) - heightAt(ctx, ts0, s - 1, u)) * 0.5;
    const absDhds = Math.abs(dhds);
    if (
      !hasFoundationCheck &&
      absDhds < 1e100 &&
      (absDhds >= SLOPE_SNOW_MAX || (h < snowLineM && absDhds >= SLOPE_ROCK_CUTOFF))
    ) {
      return CODE_R;
    }
    const dhdu = (heightAt(ctx, ts0, s, u + 1) - heightAt(ctx, ts0, s, u - 1)) * 0.5;
    const sq = dhds * dhds + dhdu * dhdu;
    const slope = Number.isFinite(sq) ? Math.sqrt(sq) : Math.hypot(dhds, dhdu);
    return mapMaterialAscii(ctx, classifyMaterialAtSnowLine(ctx, h, slope, snowLineM));
  } catch {
    return 0;
  }
}

function safeMaterialCodeAt(ctx: RingContext, ts0: number, s: number, u: number): number {
  try {
    return mapMaterialAscii(ctx, materialAt(ctx, ts0, s, u));
  } catch {
    return 0;
  }
}

/**
 * Pure-TS fast path for MCP `sample_local_grid`, matching
 * `@arcward/sim`'s `sampleLocalGrid(..., { water: null })` bit for bit.
 */
export function sampleLocalGridFast(
  world: World,
  opts: AgentLocalGridOptions = {},
): AgentLocalGrid {
  return sampleLocalGridFastImpl(world, opts, false);
}

/**
 * Pure-TS fast path for `render_topo_card` (`topdown`), using single-pass
 * `groundAndWaterAt` and grid-neighbor central-difference slopes instead of per-cell
 * 1 m material slope probes while keeping `sampleLocalGridFast` bit-exact.
 */
export function sampleLocalGridForTopoCard(
  world: World,
  opts: AgentLocalGridOptions = {},
): AgentLocalGrid {
  return sampleLocalGridFastImpl(world, opts, true);
}

function sampleLocalGridFastImpl(
  world: World,
  opts: AgentLocalGridOptions,
  approximateSlopeFromGrid: boolean,
): AgentLocalGrid {
  const safeOpts: AgentLocalGridOptions = opts && typeof opts === 'object' ? opts : {};
  const pos = world?.view?.pos;
  const ring = world?.ring;
  const C = ring?.circumferenceM ?? 0;
  const tilesAround = C / TILE_BASE_M;
  if (
    !world ||
    typeof world !== 'object' ||
    !ring ||
    !isFiniteRingPos(pos) ||
    !(C > 0) ||
    !(ring.widthM > 0) ||
    !(tilesAround > 0) ||
    !safeOpts.ctx ||
    typeof safeOpts.ground?.heightAt !== 'function' ||
    (safeOpts.water !== undefined && safeOpts.water !== null)
  ) {
    return sampleLocalGrid(world, safeOpts);
  }

  const size = clampGridSize(safeOpts.size);
  const half = (size - 1) >> 1;
  const fallbackStep = defaultStepForWorld(world);
  const stepM = clampStepM(safeOpts.stepM, fallbackStep);
  const total = size * size;
  const maxU = Math.max(0, ring.widthM * 0.5 - RIM_MARGIN_M);
  const yaw = Number.isFinite(world.view.yaw) ? world.view.yaw : 0;
  const cy = Math.cos(yaw);
  const sy = Math.sin(yaw);
  const yawDeg = (((yaw * RAD_TO_DEG) % 360) + 360) % 360;

  // Wrap origin once into clean RingPos matching wrapPosTs.
  wrapCoords(world.view.pos.ts0, world.view.pos.s, C, tilesAround, 0);
  const originPos: RingPos = {
    ts0: ts0Buf[0] as number,
    s: sBuf[0] as number,
    u: world.view.pos.u,
    h: world.view.pos.h - EYE_HEIGHT_M,
  };

  const ctx = safeOpts.ctx;
  const ground = safeOpts.ground;
  const isDefaultRingV1 = isDefaultRingV1Context(ctx);
  const bandPairs = resolveAgentOptionBBandPairs(ring);
  const stripCount = bandPairs * 2;
  const checkOptionB = stripCount > 0;

  const maxSlopeDeg =
    safeOpts.walkableMaxSlopeDeg !== undefined &&
    Number.isFinite(safeOpts.walkableMaxSlopeDeg) &&
    safeOpts.walkableMaxSlopeDeg > 0 &&
    safeOpts.walkableMaxSlopeDeg < 89
      ? safeOpts.walkableMaxSlopeDeg
      : DEFAULT_WALKABLE_SLOPE_DEG;
  const maxSlopeTan = Math.tan((maxSlopeDeg * Math.PI) / 180);
  const originHeightM = safeEvalGroundHeight(ground, ctx, originPos.ts0, originPos.s, originPos.u);
  let canUseSinglePass = false;
  if (isDefaultRingV1) {
    try {
      const dh = groundAndWaterAt(ctx, originPos.ts0, originPos.s, originPos.u, originWaterInfo);
      canUseSinglePass = Number.isFinite(dh) && Object.is(originHeightM, dh);
    } catch {
      canUseSinglePass = false;
    }
  }
  const centerIdx = half * size + half;
  const { ts0: originTs0, s: originS, u: originU } = originPos;
  const waterLevelM = ctx.waterLevelM;
  let groupCount = 0;

  for (let r = 0; r < size; r++) {
    const fwdM = (half - r) * stepM;
    const fwdCy = fwdM * cy;
    const fwdSy = fwdM * sy;
    const rowOffset = r * size;
    for (let c = 0; c < size; c++) {
      const idx = rowOffset + c;
      const rightM = (c - half) * stepM;
      const ds = fwdCy - rightM * sy;
      const du = fwdSy + rightM * cy;
      const targetU = originU + du;
      if (!Number.isFinite(targetU) || Math.abs(targetU) > maxU) {
        inBoundsBuf[idx] = 0;
        heightsBuf[idx] = originHeightM;
        continue;
      }
      wrapCoords(originTs0, originS + ds, C, tilesAround, idx);
      uBuf[idx] = targetU;
      const cellTs0 = ts0Buf[idx] as number;
      if (checkOptionB) {
        optionBProbePos.ts0 = cellTs0;
        optionBProbePos.s = sBuf[idx] as number;
        const sNorm = wrapAgentAbsS(optionBProbePos, C) / C;
        const stripIdx = floorMod(Math.floor(sNorm * stripCount), stripCount);
        if (stripIdx % 2 === 1) {
          inBoundsBuf[idx] = 0;
          heightsBuf[idx] = originHeightM;
          continue;
        }
      }
      inBoundsBuf[idx] = 1;
      // Group cells by `(ts0, floor(u / 64))` block so `carvePoint`'s 4x4 `PointBlockCache`
      // evaluates height, water, and 1 m material slope together without thrashing across rows.
      const ub = Math.floor(targetU * INV_POINT_BLOCK_M);
      let slot = (Math.imul(cellTs0 | 0, 73856093) ^ Math.imul(ub | 0, 19349663)) & BLOCK_HASH_MASK;
      let g = blockHashSlots[slot] as number;
      while (g !== -1 && (groupTs0Buf[g] !== cellTs0 || groupUbBuf[g] !== ub)) {
        slot = (slot + 1) & BLOCK_HASH_MASK;
        g = blockHashSlots[slot] as number;
      }
      if (g === -1) {
        g = groupCount++;
        blockHashSlots[slot] = g;
        usedHashSlots[g] = slot;
        groupTs0Buf[g] = cellTs0;
        groupUbBuf[g] = ub;
        groupHeadBuf[g] = -1;
      }
      cellNextBuf[idx] = groupHeadBuf[g] as number;
      groupHeadBuf[g] = idx;
    }
  }

  for (let g = 0; g < groupCount; g++) blockHashSlots[usedHashSlots[g] as number] = -1;

  let batchCount = 0;
  let batchOk = false;
  if (canUseSinglePass) {
    for (let g = 0; g < groupCount; g++) {
      for (let idx = groupHeadBuf[g] as number; idx !== -1; idx = cellNextBuf[idx] as number) {
        if (idx === centerIdx) continue;
        batchTs0Buf[batchCount] = ts0Buf[idx] as number;
        batchSBuf[batchCount] = sBuf[idx] as number;
        batchUBuf[batchCount] = uBuf[idx] as number;
        batchCount++;
      }
    }
    try {
      groundAndWaterBatchInto(
        ctx,
        batchTs0Buf,
        batchSBuf,
        batchUBuf,
        batchCount,
        batchHeightsBuf,
        batchWaterKindBuf,
        batchWaterSurfBuf,
      );
      batchOk = true;
    } catch {
      batchOk = false;
    }
  }

  let batchPos = 0;
  for (let g = 0; g < groupCount; g++) {
    for (let idx = groupHeadBuf[g] as number; idx !== -1; idx = cellNextBuf[idx] as number) {
      const cellTs0 = ts0Buf[idx] as number;
      const cellS = sBuf[idx] as number;
      const cellU = uBuf[idx] as number;
      deferredSlopeBuf[idx] = 0;
      if (!canUseSinglePass) {
        heightsBuf[idx] =
          idx === centerIdx
            ? originHeightM
            : safeEvalGroundHeight(ground, ctx, cellTs0, cellS, cellU);
        surfCodeBuf[idx] = safeMaterialCodeAt(ctx, cellTs0, cellS, cellU);
        continue;
      }
      let h = originHeightM;
      let infoKind = originWaterInfo.kind;
      let infoSurfM = originWaterInfo.surfaceM;
      if (idx !== centerIdx) {
        if (batchOk) {
          const hRaw = batchHeightsBuf[batchPos] as number;
          h = Number.isFinite(hRaw)
            ? hRaw
            : safeEvalGroundHeight(ground, ctx, cellTs0, cellS, cellU);
          infoKind = batchWaterKindBuf[batchPos] as number;
          infoSurfM = batchWaterSurfBuf[batchPos] as number;
          batchPos++;
        } else {
          h = safeEvalGroundHeight(ground, ctx, cellTs0, cellS, cellU);
          infoKind = WATER_KIND_IDS.none;
          infoSurfM = Number.NaN;
        }
      }
      heightsBuf[idx] = h;
      surfCodeBuf[idx] =
        !Number.isFinite(h) ||
        h <= waterLevelM ||
        (infoKind !== WATER_KIND_IDS.none && Number.isFinite(infoSurfM) && infoSurfM > h)
          ? CODE_W
          : surfaceCodeRingV1Land(ctx, cellTs0, cellS, cellU, h, idx, approximateSlopeFromGrid);
    }
  }

  const elevDeltaDm = new Array<number>(total);
  for (let r = 0; r < size; r++) {
    const rowOffset = r * size;
    for (let c = 0; c < size; c++) {
      const idx = rowOffset + c;
      if (!inBoundsBuf[idx]) {
        elevDeltaDm[idx] = 0;
        surfCodeBuf[idx] = CODE_B;
        walkCodeBuf[idx] = CODE_ZERO;
        continue;
      }
      const h = heightsBuf[idx] as number;
      const dhDm = Math.round((h - originHeightM) * 10);
      elevDeltaDm[idx] = Number.isFinite(dhDm) ? Math.max(-32_767, Math.min(32_767, dhDm)) : 0;

      const deferred = deferredSlopeBuf[idx] !== 0;
      const existingCode = surfCodeBuf[idx] as number;
      if (approximateSlopeFromGrid && !deferred && existingCode !== 0) {
        continue;
      }

      const cPrev = c > 0 && inBoundsBuf[rowOffset + (c - 1)] ? c - 1 : c;
      const cNext = c < size - 1 && inBoundsBuf[rowOffset + (c + 1)] ? c + 1 : c;
      const rPrev = r > 0 && inBoundsBuf[(r - 1) * size + c] ? r - 1 : r;
      const rNext = r < size - 1 && inBoundsBuf[(r + 1) * size + c] ? r + 1 : r;
      const dcSpan = Math.max(1, cNext - cPrev) * stepM;
      const drSpan = Math.max(1, rNext - rPrev) * stepM;
      const gx =
        ((heightsBuf[rowOffset + cNext] as number) - (heightsBuf[rowOffset + cPrev] as number)) /
        dcSpan;
      const gy =
        ((heightsBuf[rNext * size + c] as number) - (heightsBuf[rPrev * size + c] as number)) /
        drSpan;
      const slopeSq = gx * gx + gy * gy;
      const slopeTan = Number.isFinite(slopeSq) ? Math.sqrt(slopeSq) : Number.POSITIVE_INFINITY;

      const code = deferred
        ? mapMaterialAscii(
            ctx,
            classifyMaterialAtSnowLine(ctx, h, slopeTan, snowLineBuf[idx] as number),
          )
        : existingCode;
      surfCodeBuf[idx] = code || (slopeTan > 0.75 ? CODE_R : CODE_G);
      if (!approximateSlopeFromGrid) {
        walkCodeBuf[idx] = slopeTan <= maxSlopeTan ? CODE_ONE : CODE_ZERO;
      }
    }
  }

  const surfaceStr = asciiDecoder.decode(surfCodeBuf.subarray(0, total));
  const walkableStr = approximateSlopeFromGrid
    ? getEmptyWalkable(total)
    : asciiDecoder.decode(walkCodeBuf.subarray(0, total));
  const overlays = collectOverlays(ctx, originPos, C, cy, sy, stepM, half, size, safeOpts);

  return {
    version: AGENT_API_VERSION,
    size,
    stepM,
    originPos,
    yawDeg,
    originHeightM,
    elevDeltaDm,
    surface: surfaceStr,
    walkable: walkableStr,
    overlays,
  };
}
