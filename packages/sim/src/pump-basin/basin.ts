// Deterministic bounded basin geometry, single authoritative water solver, Ground wrapper,
// bounded O(1) hydraulic catch-up, and TileData patcher for `#5988` (`?flags=pump-basin`).
import {
  floorMod,
  type Ground,
  quantiseWaterFlow,
  type RingKey,
  type RingPos,
  type RingSpec,
  TILE_BASE_M,
  TILE_HEIGHT_SAMPLES,
  TILE_MATERIAL_SAMPLES,
  type TileData,
  tileEdgeM,
  WATER_KIND_IDS,
  type Water,
  type WaterSample,
} from '@arcward/core';
import {
  createFlatGround,
  createHeightFieldGround,
  isValidCircumference,
} from '../player/capsule.ts';
import {
  isSimWaterPosInOneillWindow,
  isSimWaterVacuumRing,
  wrapSimWaterAbsS,
} from '../water/state.ts';
import {
  PUBLISHED_PUMP_PROTOTYPE,
  PUMP_BASIN_BOWL_FLOOR_OFFSET_M,
  PUMP_BASIN_FAULT_ID,
  PUMP_BASIN_FILL_DURATION_S,
  PUMP_BASIN_HALF_S_M,
  PUMP_BASIN_HALF_U_M,
  PUMP_BASIN_HEAD_FLOOR_OFFSET_M,
  PUMP_BASIN_HEADWORKS_FLOW_MPS,
  PUMP_BASIN_MAX_CATCHUP_DELTA_S,
  PUMP_BASIN_OUTLET_SILL_OFFSET_M,
  PUMP_BASIN_PAD_HEIGHT_M,
  PUMP_BASIN_POOL_START_FRAC,
  PUMP_BASIN_RIDGE_HEIGHT_M,
  PUMP_BASIN_SITE_RADIUS_M,
  PUMP_BASIN_TONGUE_PHASE_FRAC,
  type PumpBasinDynamicState,
  type PumpBasinSite,
} from './types.ts';

const LOCAL_CANDIDATE_OFFSETS_M = [0, 512, 2_048, 8_192] as const;
const RING_FRACTION_PROBES = 12;
const CANDIDATE_U_OFFSETS_M = [0, 240, -240] as const;
const BOUNDARY_BLEND_M = 16;

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : Math.min(v, hi);
}

function smooth01(t: number): number {
  const x = clamp(t, 0, 1);
  return x * x * (3 - 2 * x);
}

/** Signed shortest circumferential delta `a - b` in `[-C/2, C/2)`. */
export function shortestSignedDeltaS(absA: number, absB: number, circumferenceM: number): number {
  const half = circumferenceM * 0.5;
  return floorMod(absA - absB + half, circumferenceM) - half;
}

/** Canonical `(ts0, s)` split inside `[0, circumferenceM)`. */
export function ringPosFromAbsS(
  absS: number,
  u: number,
  h: number,
  circumferenceM: number,
): RingPos {
  const wrapped = floorMod(absS, circumferenceM);
  const ts0 = Math.floor(wrapped / TILE_BASE_M);
  const s = wrapped - ts0 * TILE_BASE_M;
  return { ts0, s, u, h };
}

function unsupportedSite(ringKey: RingKey, reason: PumpBasinSite['reason']): PumpBasinSite {
  const zero: RingPos = { ts0: 0, s: 0, u: 0, h: 0 };
  return {
    supported: false,
    reason,
    ringKey,
    faultId: PUMP_BASIN_FAULT_ID,
    centerAbsS: 0,
    centerU: 0,
    sMinM: 0,
    sMaxM: 0,
    uMinM: 0,
    uMaxM: 0,
    refDatumH: 0,
    bedMinM: 0,
    maxLevelM: 0,
    headS: 0,
    bowlCenterS: 0,
    workSitePos: zero,
    workSiteRadiusM: PUMP_BASIN_SITE_RADIUS_M,
    ridgeCamPos: zero,
    ridgeCamLook: [0, -0.18],
  };
}

function isDryBaseSample(water: Water | null | undefined, pos: RingPos): boolean {
  if (!water) return true;
  try {
    const sample = water.waterAt(pos.ts0, pos.s, pos.u);
    return sample.kind === 'none' || sample.kind === 'groundwater' || !(sample.depthM > 0);
  } catch {
    return true;
  }
}

function sampleHeightSafe(ground: Ground, pos: RingPos): number {
  try {
    return ground.heightAt(pos.ts0, pos.s, pos.u);
  } catch {
    return Number.NaN;
  }
}

/**
 * Resolves one deterministic bounded basin site without any global ring scan
 * (`<= 8` local probes max). Safely detects invalid/vacuum/flooded/Option-B-glass rings.
 */
export function resolvePumpBasinSite(
  spec: RingSpec | null | undefined,
  key: RingKey,
  baseGround?: Ground | null,
  baseWater?: Water | null,
): PumpBasinSite {
  if (
    !spec ||
    typeof spec !== 'object' ||
    !isValidCircumference(spec.circumferenceM) ||
    !Number.isFinite(spec.widthM) ||
    !(spec.widthM > 0)
  ) {
    return unsupportedSite(key, 'invalid-ring');
  }
  if (isSimWaterVacuumRing(spec)) {
    return unsupportedSite(key, 'vacuum-ring');
  }
  const C = spec.circumferenceM;
  const halfWidth = spec.widthM * 0.5;
  if (halfWidth < PUMP_BASIN_HALF_U_M + 8) {
    return unsupportedSite(key, 'no-dry-basin');
  }

  const ground = baseGround ?? createFlatGround(C, 0);
  const baseAbsS = floorMod(
    PUBLISHED_PUMP_PROTOTYPE.anchorTs0 * TILE_BASE_M + PUBLISHED_PUMP_PROTOTYPE.anchorS,
    C,
  );
  const maxCenterU = Math.max(0, halfWidth - PUMP_BASIN_HALF_U_M - 8);

  const candidateAbsSList: number[] = [];
  for (const offM of LOCAL_CANDIDATE_OFFSETS_M) {
    candidateAbsSList.push(floorMod(baseAbsS + offM, C));
  }
  for (let k = 1; k < RING_FRACTION_PROBES; k++) {
    // Align proportional probes to 64 m tile centers so repeated resolves never drift.
    const rawS = floorMod(baseAbsS + (C * k) / RING_FRACTION_PROBES, C);
    const alignedS = floorMod(Math.floor(rawS / TILE_BASE_M) * TILE_BASE_M + 32, C);
    candidateAbsSList.push(alignedS);
  }

  for (let iu = 0; iu < CANDIDATE_U_OFFSETS_M.length; iu++) {
    const rawU = (CANDIDATE_U_OFFSETS_M[iu] ?? 0) + PUBLISHED_PUMP_PROTOTYPE.anchorU;
    if (iu > 0 && Math.abs(rawU) > maxCenterU) continue;
    const centerU = clamp(rawU, -maxCenterU, maxCenterU);
    for (let is = 0; is < candidateAbsSList.length; is++) {
      const centerAbsS = candidateAbsSList[is] ?? baseAbsS;
      const centerPos = ringPosFromAbsS(centerAbsS, centerU, 0, C);
      const headPos = ringPosFromAbsS(centerAbsS - 64, centerU, 0, C);
      const bowlPos = ringPosFromAbsS(centerAbsS + 36, centerU, 0, C);
      const padPos = ringPosFromAbsS(centerAbsS - 64, centerU + 22, 0, C);
      const ridgePos = ringPosFromAbsS(centerAbsS - 84, centerU + 28, 0, C);

      if (
        isSimWaterPosInOneillWindow(spec, centerPos) ||
        isSimWaterPosInOneillWindow(spec, headPos) ||
        isSimWaterPosInOneillWindow(spec, bowlPos) ||
        isSimWaterPosInOneillWindow(spec, padPos) ||
        isSimWaterPosInOneillWindow(spec, ridgePos)
      ) {
        continue;
      }

      if (
        !isDryBaseSample(baseWater, centerPos) ||
        !isDryBaseSample(baseWater, headPos) ||
        !isDryBaseSample(baseWater, bowlPos) ||
        !isDryBaseSample(baseWater, padPos)
      ) {
        continue;
      }

      const centerH = sampleHeightSafe(ground, centerPos);
      const headH = sampleHeightSafe(ground, headPos);
      const bowlH = sampleHeightSafe(ground, bowlPos);
      if (!Number.isFinite(centerH) || !Number.isFinite(headH) || !Number.isFinite(bowlH)) {
        return unsupportedSite(key, 'non-finite-ground');
      }

      const refDatumH = (centerH + headH + bowlH) / 3;
      const bedMinM = refDatumH + PUMP_BASIN_BOWL_FLOOR_OFFSET_M;
      const maxLevelM = refDatumH + PUMP_BASIN_OUTLET_SILL_OFFSET_M;
      const padH = refDatumH + PUMP_BASIN_PAD_HEIGHT_M;
      const ridgeH = refDatumH + PUMP_BASIN_RIDGE_HEIGHT_M;

      const workSitePos = ringPosFromAbsS(centerAbsS - 64, centerU + 22, padH, C);
      const ridgeCamPos = ringPosFromAbsS(centerAbsS - 84, centerU + 28, ridgeH + 1.65, C);
      // Aim down from the ridge overlook across the dry headworks & sloped channel into the bowl center.
      const aimTargetRelS = 16;
      const aimTargetRelU = 0;
      const dx = aimTargetRelS - -84; // +100 m along +s
      const dy = aimTargetRelU - 28; // -28 m toward centerline
      const dz = refDatumH - 2.0 - (ridgeH + 1.65);
      const yaw = floorMod(Math.atan2(dy, dx), 2 * Math.PI);
      const pitch = clamp(Math.atan2(dz, Math.hypot(dx, dy)), -1.2, 1.2);

      return {
        supported: true,
        reason: 'ok',
        ringKey: key,
        faultId: PUMP_BASIN_FAULT_ID,
        centerAbsS,
        centerU,
        sMinM: centerAbsS - PUMP_BASIN_HALF_S_M,
        sMaxM: centerAbsS + PUMP_BASIN_HALF_S_M,
        uMinM: centerU - PUMP_BASIN_HALF_U_M,
        uMaxM: centerU + PUMP_BASIN_HALF_U_M,
        refDatumH,
        bedMinM,
        maxLevelM,
        headS: centerAbsS - 62,
        bowlCenterS: centerAbsS + 36,
        workSitePos,
        workSiteRadiusM: PUMP_BASIN_SITE_RADIUS_M,
        ridgeCamPos,
        ridgeCamLook: [yaw, pitch],
      };
    }
  }

  return unsupportedSite(key, 'no-dry-basin');
}

/** True when local offsets `(relS, relU)` sit inside the single modified basin footprint. */
export function isInsidePumpBasinBounds(relS: number, relU: number): boolean {
  return Math.abs(relS) < PUMP_BASIN_HALF_S_M && Math.abs(relU) < PUMP_BASIN_HALF_U_M;
}

function channelFloorAtRelS(refDatumH: number, relS: number): number {
  const t = clamp((relS - -64) / (20 - -64), 0, 1);
  return (
    refDatumH +
    PUMP_BASIN_HEAD_FLOOR_OFFSET_M +
    t * (PUMP_BASIN_BOWL_FLOOR_OFFSET_M - PUMP_BASIN_HEAD_FLOOR_OFFSET_M)
  );
}

/**
 * Deterministic sculpted bed elevation inside `[centerAbsS ± 96, centerU ± 64]`,
 * blending smoothly back into unmodified `baseGroundH` near basin edges (`0` outside).
 */
export function computePumpBasinTerrainHeight(
  site: PumpBasinSite,
  baseGroundH: number,
  relS: number,
  relU: number,
): number {
  if (!site.supported || !Number.isFinite(baseGroundH) || !isInsidePumpBasinBounds(relS, relU)) {
    return baseGroundH;
  }
  const edgeS = smooth01((PUMP_BASIN_HALF_S_M - Math.abs(relS)) / BOUNDARY_BLEND_M);
  const edgeU = smooth01((PUMP_BASIN_HALF_U_M - Math.abs(relU)) / BOUNDARY_BLEND_M);
  const env = edgeS * edgeU;
  if (env <= 0) return baseGroundH;

  let sculpted = site.refDatumH;

  // 1. Sloped dry channel (`relS in [-64, +24]`, cross-section `|relU| <= 18`).
  if (relS >= -70 && relS <= 30 && Math.abs(relU) <= 22) {
    const sMask = smooth01((relS - -70) / 10) * smooth01((30 - relS) / 12);
    const uMask = 1 - smooth01(Math.abs(relU) / 20);
    const chDepth = channelFloorAtRelS(site.refDatumH, relS);
    const chWeight = sMask * uMask;
    sculpted = sculpted * (1 - chWeight) + Math.min(sculpted, chDepth) * chWeight;
  }

  // 2. Lower catchment bowl (`center (36, 0)`, radius `36m x 36m`).
  const bowlDx = (relS - 36) / 36;
  const bowlDy = relU / 36;
  const bowlR = Math.hypot(bowlDx, bowlDy);
  if (bowlR < 1) {
    const bMask = 1 - smooth01(bowlR);
    const bowlFloor = site.refDatumH + PUMP_BASIN_BOWL_FLOOR_OFFSET_M;
    sculpted = sculpted * (1 - bMask) + Math.min(sculpted, bowlFloor) * bMask;
  }

  // 3. Elevated safe pump station work pad (`center (-64, +22)`, radius `14m`) and ridge overlook (`(-84, +28)`, `16m`).
  const padR = Math.hypot((relS - -64) / 14, (relU - 22) / 14);
  if (padR < 1) {
    const pMask = 1 - smooth01(padR);
    const padTarget = site.refDatumH + PUMP_BASIN_PAD_HEIGHT_M;
    sculpted = Math.max(sculpted, sculpted * (1 - pMask) + padTarget * pMask);
  }
  const ridgeR = Math.hypot((relS - -84) / 16, (relU - 28) / 16);
  if (ridgeR < 1) {
    const rMask = 1 - smooth01(ridgeR);
    const ridgeTarget = site.refDatumH + PUMP_BASIN_RIDGE_HEIGHT_M;
    sculpted = Math.max(sculpted, sculpted * (1 - rMask) + ridgeTarget * rMask);
  }

  return baseGroundH * (1 - env) + sculpted * env;
}

/**
 * Wraps `baseGround` with the single bounded basin carve so sim capsule collision and
 * rendered `TileData.heights` share identical ground geometry with zero neighbor edits.
 */
export function createPumpBasinGround(
  site: PumpBasinSite,
  baseGround: Ground,
  circumferenceM: number,
): Ground {
  if (!site.supported || !isValidCircumference(circumferenceM)) {
    return baseGround;
  }
  const groundAtLocal = (ts0: number, s: number, u: number): number => {
    const baseH = baseGround.heightAt(ts0, s, u);
    if (!Number.isFinite(baseH)) return baseH;
    const absS = wrapSimWaterAbsS({ ts0, s, u, h: 0 }, circumferenceM);
    if (!Number.isFinite(absS)) return baseH;
    const relS = shortestSignedDeltaS(absS, site.centerAbsS, circumferenceM);
    const relU = u - site.centerU;
    return computePumpBasinTerrainHeight(site, baseH, relS, relU);
  };
  const helper = createHeightFieldGround(groundAtLocal, circumferenceM);
  return {
    heightAt: groundAtLocal,
    sweepCapsule: helper.sweepCapsule,
  };
}

/**
 * Advances `state.fillProgress` in strict O(1) bounded catch-up arithmetic using `ringNowS`.
 * Safe against pause (`scale=0`), speed-up, real-time jumps, 10-year absences, and `#5052`
 * backward free-clock resets (monotonic fill never drains or doubles inflow).
 */
export function advancePumpBasinState(state: PumpBasinDynamicState, nowS: number): void {
  if (!state.completed || state.completedAtS === null || !Number.isFinite(nowS)) {
    return;
  }
  if (state.lastUpdatedAtS === null) {
    state.lastUpdatedAtS = Math.min(state.completedAtS, nowS);
  }
  if (nowS <= state.lastUpdatedAtS) {
    // Re-anchor monotonically on backward `#5052` free-clock reset without losing existing water.
    state.lastUpdatedAtS = nowS;
    return;
  }
  const rawDt = nowS - state.lastUpdatedAtS;
  const boundedDt = Math.min(rawDt, PUMP_BASIN_MAX_CATCHUP_DELTA_S);
  const deltaFill = boundedDt / PUMP_BASIN_FILL_DURATION_S;
  state.fillProgress = clamp(state.fillProgress + deltaFill, 0, 1);
  state.lastUpdatedAtS = nowS;
}

/** Computes the authoritative lower catchment pool water surface elevation (m above datum). */
export function computePumpPoolSurfaceM(site: PumpBasinSite, fillProgress: number): number {
  if (!site.supported || !(fillProgress > 0)) {
    return Number.NaN;
  }
  const poolPhase = clamp(
    (fillProgress - PUMP_BASIN_POOL_START_FRAC) / (1 - PUMP_BASIN_POOL_START_FRAC),
    0,
    1,
  );
  return site.bedMinM + poolPhase * (site.maxLevelM - site.bedMinM);
}

const DRY_SAMPLE: WaterSample = Object.freeze({
  kind: 'none',
  surfaceM: Number.NaN,
  depthM: 0,
  flowS: 0,
  flowU: 0,
});

/**
 * Single authoritative water query used by sim movement (`water/controller.ts`),
 * survey (`surveyView`), and render shoreline tile patching (`WaterPass.upsertTile`).
 */
export function samplePumpBasinWaterAt(
  site: PumpBasinSite,
  ground: Ground,
  fillProgress: number,
  circumferenceM: number,
  ts0: number,
  s: number,
  u: number,
  baseWater?: Water | null,
): WaterSample {
  if (!site.supported || !Number.isFinite(ts0) || !Number.isFinite(s) || !Number.isFinite(u)) {
    return baseWater ? baseWater.waterAt(ts0, s, u) : DRY_SAMPLE;
  }
  const absS = wrapSimWaterAbsS({ ts0, s, u, h: 0 }, circumferenceM);
  if (!Number.isFinite(absS)) {
    return baseWater ? baseWater.waterAt(ts0, s, u) : DRY_SAMPLE;
  }
  const relS = shortestSignedDeltaS(absS, site.centerAbsS, circumferenceM);
  const relU = u - site.centerU;
  if (!isInsidePumpBasinBounds(relS, relU)) {
    return baseWater ? baseWater.waterAt(ts0, s, u) : DRY_SAMPLE;
  }

  if (!(fillProgress > 0)) {
    return DRY_SAMPLE;
  }

  const bedM = ground.heightAt(ts0, s, u);
  if (!Number.isFinite(bedM)) {
    return DRY_SAMPLE;
  }

  // Phase 1 tongue creeping down the sloped channel (`relS: -62 -> +24`).
  const tonguePhase = clamp(fillProgress / PUMP_BASIN_TONGUE_PHASE_FRAC, 0, 1);
  const tongueFrontS = -62 + tonguePhase * 86;
  const inChannelAxis = relS >= -64 && relS <= tongueFrontS && Math.abs(relU) <= 16;
  const channelSurfaceM = inChannelAxis
    ? channelFloorAtRelS(site.refDatumH, relS) + 0.28 * (1 - smooth01(Math.abs(relU) / 14))
    : Number.NEGATIVE_INFINITY;

  // Phase 2 rising catchment pool filling upward to outlet sill equilibrium.
  const poolSurfaceM = computePumpPoolSurfaceM(site, fillProgress);
  const poolSurfaceSafe = Number.isFinite(poolSurfaceM) ? poolSurfaceM : Number.NEGATIVE_INFINITY;

  const surfaceM = Math.max(poolSurfaceSafe, channelSurfaceM);
  if (!Number.isFinite(surfaceM) || surfaceM <= bedM + 1e-4) {
    return DRY_SAMPLE;
  }

  const depthM = surfaceM - bedM;
  const isChannelCurrent = channelSurfaceM >= poolSurfaceSafe - 0.05;
  return {
    kind: isChannelCurrent ? 'river' : 'lake',
    surfaceM,
    depthM,
    flowS: isChannelCurrent ? PUMP_BASIN_HEADWORKS_FLOW_MPS : 0.08,
    flowU: 0,
  };
}

/** Creates the `Water` wrapper combining unmodified ring water outside with the pump basin inside. */
export function createPumpBasinWater(
  site: PumpBasinSite,
  ground: Ground,
  circumferenceM: number,
  getFillProgress: () => number,
  baseWater?: Water | null,
): Water {
  return {
    waterAt(ts0: number, s: number, u: number): WaterSample {
      return samplePumpBasinWaterAt(
        site,
        ground,
        getFillProgress(),
        circumferenceM,
        ts0,
        s,
        u,
        baseWater,
      );
    },
  };
}

/** True when `tile` (level 0 only for detailed shoreline) overlaps the bounded basin rectangle. */
export function tileOverlapsPumpBasin(
  tileKey: TileData['key'],
  site: PumpBasinSite,
  circumferenceM: number,
): boolean {
  if (!site.supported || tileKey.level !== 0 || !isValidCircumference(circumferenceM)) {
    return false;
  }
  const edge = tileEdgeM(tileKey.level);
  const tileCenterS = floorMod(tileKey.ts * edge + edge * 0.5, circumferenceM);
  const tileCenterU = tileKey.tu * edge + edge * 0.5;
  const ds = Math.abs(shortestSignedDeltaS(tileCenterS, site.centerAbsS, circumferenceM));
  const du = Math.abs(tileCenterU - site.centerU);
  return ds < PUMP_BASIN_HALF_S_M + edge * 0.5 && du < PUMP_BASIN_HALF_U_M + edge * 0.5;
}

/**
 * Patches ONLY level-0 tiles intersecting the bounded pump basin without mutating neighboring
 * tiles or original `tile` arrays. Returns `null` when the tile sits outside the basin.
 */
export function patchPumpBasinTileData(
  tile: TileData,
  site: PumpBasinSite,
  ground: Ground,
  fillProgress: number,
  circumferenceM: number,
  baseWater?: Water | null,
): TileData | null {
  if (!tileOverlapsPumpBasin(tile.key, site, circumferenceM)) {
    return null;
  }
  const hSamples = TILE_HEIGHT_SAMPLES; // 67
  const mSamples = TILE_MATERIAL_SAMPLES; // 65
  const heights = new Float32Array(tile.heights);
  let minH = Number.POSITIVE_INFINITY;
  let maxH = Number.NEGATIVE_INFINITY;

  for (let row = 0; row < hSamples; row++) {
    const localU = tile.key.tu * TILE_BASE_M + (row - 1);
    const relU = localU - site.centerU;
    for (let col = 0; col < hSamples; col++) {
      const idx = row * hSamples + col;
      const baseH = heights[idx] ?? 0;
      const absS = floorMod(tile.key.ts * TILE_BASE_M + (col - 1), circumferenceM);
      const relS = shortestSignedDeltaS(absS, site.centerAbsS, circumferenceM);
      const nextH = computePumpBasinTerrainHeight(site, baseH, relS, relU);
      heights[idx] = nextH;
      if (nextH < minH) minH = nextH;
      if (nextH > maxH) maxH = nextH;
    }
  }

  const waterSurface = tile.waterSurface
    ? new Float32Array(tile.waterSurface)
    : new Float32Array(mSamples * mSamples).fill(Number.NaN);
  const waterKind = tile.waterKind
    ? new Uint8Array(tile.waterKind)
    : new Uint8Array(mSamples * mSamples);
  const waterFlow = tile.waterFlow
    ? new Int8Array(tile.waterFlow)
    : new Int8Array(mSamples * mSamples * 2);

  let anyWet = false;
  for (let row = 0; row < mSamples; row++) {
    const localU = tile.key.tu * TILE_BASE_M + row;
    for (let col = 0; col < mSamples; col++) {
      const idx = row * mSamples + col;
      const sample = samplePumpBasinWaterAt(
        site,
        ground,
        fillProgress,
        circumferenceM,
        tile.key.ts,
        col,
        localU,
        baseWater,
      );
      if (sample.kind === 'none' || !(sample.depthM > 0) || !Number.isFinite(sample.surfaceM)) {
        waterSurface[idx] = Number.NaN;
        waterKind[idx] = WATER_KIND_IDS.none;
        waterFlow[idx * 2] = 0;
        waterFlow[idx * 2 + 1] = 0;
      } else {
        waterSurface[idx] = sample.surfaceM;
        waterKind[idx] = WATER_KIND_IDS[sample.kind];
        waterFlow[idx * 2] = quantiseWaterFlow(sample.flowS);
        waterFlow[idx * 2 + 1] = quantiseWaterFlow(sample.flowU);
        anyWet = true;
      }
    }
  }

  return {
    key: tile.key,
    ringKey: tile.ringKey,
    heights,
    material: tile.material,
    minH: Number.isFinite(minH) ? minH : tile.minH,
    maxH: Number.isFinite(maxH) ? maxH : tile.maxH,
    ...(anyWet ? { waterSurface, waterKind, waterFlow } : {}),
  };
}
