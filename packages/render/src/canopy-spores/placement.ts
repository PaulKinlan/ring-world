// Deterministic wrap-safe woodland cell grid & zero-allocation instance packing for
// Sunlit Woodland Golden Pollen & Dusk Forest Spores (`?flags=canopy-spores`, order 399 =
// PASS_ORDER.clouds + 89). Generator-gated (`'lush-rich'` on `cloud-forest-v1`/
// `terraced-garden-v1`/`karst-towers-v1`/`braided-delta-v1`, `'woodland'` on `ring-v1`/
// `oneill-banded-v1`/`archipelago-v1`/`alpine-fjord-v1`, strict 0-draw `'barren-skip'` on
// `desert-dunes-v1`/`salt-flats-v1`/`glacial-icecap-v1`/`volcanic-caldera-v1`), warm-frame
// 0-probe cell & AGL cache, strict pre-probe O'Neill Option B glass window-strip exclusion
// (even `6` & odd `3` bands, 1.5% margin), WCAG-calm 0.38 HDR cap, and exact 0-byte
// `reducedMotion` freeze.
import { floorMod, type RingSpec } from '@arcward/core';
import { frameLightAtInto } from '../sky/light-compat.ts';
import { windowBandPairCount } from '../sky/oneill.ts';
import { syntheticHeightAt } from '../terrain/synthetic.ts';
import {
  CANOPY_SPORES_CELL_M,
  CANOPY_SPORES_FLAG,
  CANOPY_SPORES_GRID_RADIUS,
  CANOPY_SPORES_INSTANCE_BYTES,
  CANOPY_SPORES_INSTANCE_FLOATS,
  CANOPY_SPORES_MAX_AGL_M,
  CANOPY_SPORES_MAX_HDR_CAP,
  CANOPY_SPORES_MAX_HIGH,
  CANOPY_SPORES_MAX_LOW,
  CANOPY_SPORES_MAX_RANGE_M,
  CANOPY_SPORES_MAX_WOODLAND_H_M,
  CANOPY_SPORES_MIN_AIR_DENSITY,
  CANOPY_SPORES_MIN_SUN_ELEV_RAD,
  CANOPY_SPORES_MIN_WOODLAND_H_M,
  CANOPY_SPORES_ONEILL_MARGIN_FRAC,
  CANOPY_SPORES_PASS_ORDER,
  CANOPY_SPORES_STORAGE_BYTES,
  CANOPY_SPORES_STORAGE_FLOATS,
  CANOPY_SPORES_UNIFORM_BYTES,
  CANOPY_SPORES_UNIFORM_FLOATS,
  type CanopySporesBiomeMode,
  type CanopySporesDebugOverride,
  type CanopySporesHeightSampler,
  type CanopySporesPackResult,
  type CanopySporesScratch,
  type CanopySporesSkipReason,
  type CanopySporesViewInput,
  CONCENTRIC_OFFSETS,
  clamp,
  classifyCanopySporesBiome,
  createCanopySporesScratch,
  hash2u,
  isCanopySporesInOneillWindow,
  isWreckedRing,
  probeHeight,
  resolveCanopySporesGeneratorId,
  smoothstep,
  wrapCanopySporesAbsS,
} from './placement-types.ts';
import {
  clearSporeWasmBacking,
  packSporeInstancesViaWasmOrFallback,
  populateSporesViaWasm,
} from './placement-wasm-backing.ts';
import { CANOPY_SPORES_MAX_WASM_CELLS, getCanopySporesWasmKernel } from './wasm/index.ts';

export {
  CANOPY_SPORES_CELL_M,
  CANOPY_SPORES_FLAG,
  CANOPY_SPORES_GRID_RADIUS,
  CANOPY_SPORES_INSTANCE_BYTES,
  CANOPY_SPORES_INSTANCE_FLOATS,
  CANOPY_SPORES_MAX_AGL_M,
  CANOPY_SPORES_MAX_HDR_CAP,
  CANOPY_SPORES_MAX_HIGH,
  CANOPY_SPORES_MAX_LOW,
  CANOPY_SPORES_MAX_RANGE_M,
  CANOPY_SPORES_MAX_WOODLAND_H_M,
  CANOPY_SPORES_MIN_AIR_DENSITY,
  CANOPY_SPORES_MIN_SUN_ELEV_RAD,
  CANOPY_SPORES_MIN_WOODLAND_H_M,
  CANOPY_SPORES_ONEILL_MARGIN_FRAC,
  CANOPY_SPORES_PASS_ORDER,
  CANOPY_SPORES_STORAGE_BYTES,
  CANOPY_SPORES_STORAGE_FLOATS,
  CANOPY_SPORES_UNIFORM_BYTES,
  CANOPY_SPORES_UNIFORM_FLOATS,
  type CanopySporesBiomeMode,
  type CanopySporesDebugOverride,
  type CanopySporesHeightSampler,
  type CanopySporesPackResult,
  type CanopySporesScratch,
  type CanopySporesSkipReason,
  type CanopySporesViewInput,
  classifyCanopySporesBiome,
  createCanopySporesScratch,
  isCanopySporesInOneillWindow,
  resolveCanopySporesGeneratorId,
  wrapCanopySporesAbsS,
};

function populateSporesViaTs(
  ring: Readonly<RingSpec>,
  mutableRing: RingSpec,
  sampler: CanopySporesHeightSampler,
  scratch: CanopySporesScratch,
  cellS: number,
  cellU: number,
  totalCellsS: number,
  halfW: number,
  circ: number,
  seedLow: number,
  selectChance: number,
  perCellMax: number,
  bands: number,
  cap: number,
): number {
  let count = 0;
  let probesAdded = 0;
  for (let i = 0; i < CONCENTRIC_OFFSETS.length && count < cap; i++) {
    const off = CONCENTRIC_OFFSETS[i];
    if (!off) continue;
    const gS = floorMod(cellS + off.ds, totalCellsS);
    const gU = cellU + off.du;

    const uCenter = (gU + 0.5) * CANOPY_SPORES_CELL_M;
    if (Math.abs(uCenter) > halfW) continue;

    const h0 = hash2u(gS, gU, seedLow);
    if (h0 > selectChance) continue;

    const cellWorldS = floorMod((gS + 0.5) * CANOPY_SPORES_CELL_M, circ);
    const driftPadM = 20;

    // Strict pre-probe O'Neill Option B glass window-strip exclusion (even 6 & odd 3 bands, 1.5% margin).
    if (bands > 0 && isCanopySporesInOneillWindow(ring, cellWorldS, driftPadM)) {
      continue;
    }

    const hC = probeHeight(sampler, mutableRing, cellWorldS, uCenter);
    probesAdded++;
    if (
      !Number.isFinite(hC) ||
      hC < CANOPY_SPORES_MIN_WOODLAND_H_M ||
      hC > CANOPY_SPORES_MAX_WOODLAND_H_M
    ) {
      continue;
    }

    const nMotes = 1 + Math.floor(hash2u(gS + 13, gU - 27, seedLow ^ 0x9e3779b9) * perCellMax);
    for (let m = 0; m < nMotes && count < cap; m++) {
      const jS = (hash2u(gS + m * 31 + 7, gU - m * 17 + 3, seedLow ^ 0x7f4a7c15) - 0.5) * 0.84;
      const jU = (hash2u(gS - m * 19 + 11, gU + m * 29 + 5, seedLow ^ 0x243f6a88) - 0.5) * 0.84;
      const worldS = floorMod((gS + 0.5 + jS) * CANOPY_SPORES_CELL_M, circ);
      const worldU = clamp(uCenter + jU * CANOPY_SPORES_CELL_M, -halfW, halfW);

      if (bands > 0 && isCanopySporesInOneillWindow(ring, worldS, 4)) {
        continue;
      }

      const sp = scratch.spores[count];
      if (!sp) break;
      const hLift = hash2u(gS + m * 43, gU + m * 61, seedLow ^ 0x85ebca6b);
      const hSize = hash2u(gS - m * 53, gU - m * 37, seedLow ^ 0xc2b2ae35);
      sp.worldS = worldS;
      sp.worldU = worldU;
      // Hover 0.8..24 m above woodland meadows & forest canopies.
      sp.baseH = hC + 0.8 + hLift * 23.2;
      sp.radiusM = 0.28 + hSize * 0.42;
      sp.driftAmpM = 1.2 + hSize * 2.4;
      sp.phase = hash2u(gS + m * 79, gU - m * 83, seedLow ^ 0x517cc1b7) * Math.PI * 2;
      sp.driftHz = 0.08 + hLift * 0.14;
      sp.speciesMix = hSize;
      count++;
    }
  }
  scratch.sporeCount = count;
  clearSporeWasmBacking(scratch);
  return probesAdded;
}

/** Pure TypeScript reference implementation of `packCanopySporesInto` (fallback & parity testing). */
export function packCanopySporesIntoTs(
  ring: Readonly<RingSpec>,
  view: CanopySporesViewInput,
  timeS: number,
  viewportW: number,
  viewportH: number,
  activeFlag: boolean,
  reducedMotion: boolean,
  qualityHigh: boolean,
  heightSampler: CanopySporesHeightSampler | null,
  override: CanopySporesDebugOverride | null,
  scratch: CanopySporesScratch,
  cylinderSources: boolean,
): CanopySporesPackResult {
  return packCanopySporesImpl(
    ring,
    view,
    timeS,
    viewportW,
    viewportH,
    activeFlag,
    reducedMotion,
    qualityHigh,
    heightSampler,
    override,
    scratch,
    true,
    cylinderSources,
  );
}

/**
 * Packs sunlit woodland golden pollen & dusk forest spore uniforms + visible mote instances
 * into `scratch.uniforms` and `scratch.instances` with zero per-frame heap allocations.
 */
export function packCanopySporesInto(
  ring: Readonly<RingSpec>,
  view: CanopySporesViewInput,
  timeS: number,
  viewportW: number,
  viewportH: number,
  activeFlag: boolean,
  reducedMotion: boolean,
  qualityHigh: boolean,
  heightSampler: CanopySporesHeightSampler | null,
  override: CanopySporesDebugOverride | null,
  scratch: CanopySporesScratch,
  cylinderSources: boolean,
): CanopySporesPackResult {
  return packCanopySporesImpl(
    ring,
    view,
    timeS,
    viewportW,
    viewportH,
    activeFlag,
    reducedMotion,
    qualityHigh,
    heightSampler,
    override,
    scratch,
    false,
    cylinderSources,
  );
}

function packCanopySporesImpl(
  ring: Readonly<RingSpec>,
  view: CanopySporesViewInput,
  timeS: number,
  viewportW: number,
  viewportH: number,
  activeFlag: boolean,
  reducedMotion: boolean,
  qualityHigh: boolean,
  heightSampler: CanopySporesHeightSampler | null,
  override: CanopySporesDebugOverride | null,
  scratch: CanopySporesScratch,
  forceTs: boolean,
  cylinderSources: boolean,
): CanopySporesPackResult {
  const res = scratch.result;
  res.active = false;
  res.sporeCount = 0;
  res.duskBlend = 0;
  res.sunElevRad = 0;
  res.camAglM = 0;
  res.cacheHit = false;
  res.probes = 0;

  const genId = ring ? resolveCanopySporesGeneratorId(ring) : 'ring-v1';
  const biomeMode = override?.biomeMode ?? (ring ? classifyCanopySporesBiome(ring) : 'barren-skip');
  res.biomeMode = biomeMode;

  if (!activeFlag) {
    res.reason = 'disabled';
    return res;
  }
  if (
    !(viewportW >= 1 && viewportH >= 1 && Number.isFinite(viewportW) && Number.isFinite(viewportH))
  ) {
    res.reason = 'zero-viewport';
    return res;
  }
  if (
    !ring ||
    !(ring.radiusM > 0) ||
    !(ring.circumferenceM > 0) ||
    !(ring.widthM > 0) ||
    !Number.isFinite(view.ts0) ||
    !Number.isFinite(view.s) ||
    !Number.isFinite(view.u) ||
    !Number.isFinite(view.h) ||
    !Number.isFinite(view.yaw) ||
    !Number.isFinite(view.pitch)
  ) {
    res.reason = 'uninitialized';
    return res;
  }
  if (isWreckedRing(ring)) {
    res.reason = 'wrecked';
    return res;
  }
  const airDensity = ring.atmosphere?.density ?? 0;
  if (!Number.isFinite(airDensity) || airDensity <= CANOPY_SPORES_MIN_AIR_DENSITY) {
    res.reason = 'vacuum';
    return res;
  }
  if (biomeMode === 'barren-skip') {
    res.reason = 'barren-skip';
    return res;
  }

  const safeTime = Number.isFinite(timeS) ? timeS : 0;
  const camS = wrapCanopySporesAbsS(view, ring.circumferenceM);

  // Evaluate solar elevation: deep night (< -0.18 rad) skips cleanly; dusk (-0.18..+0.12)
  // shifts golden sunlit pollen smoothly into luminous emerald-amber forest spores.
  let sunElevRad = 0.35;
  if (override?.sunElevRad !== undefined && Number.isFinite(override.sunElevRad)) {
    sunElevRad = clamp(override.sunElevRad, -Math.PI * 0.5, Math.PI * 0.5);
  } else {
    frameLightAtInto(ring, camS, view.u, safeTime, scratch.light, cylinderSources);
    sunElevRad = Math.asin(clamp(scratch.light.sunDirLocal[2], -1, 1));
  }
  res.sunElevRad = sunElevRad;

  if (sunElevRad < CANOPY_SPORES_MIN_SUN_ELEV_RAD) {
    res.reason = 'deep-night';
    return res;
  }

  const sampler = heightSampler ?? syntheticHeightAt;
  const cap = qualityHigh ? CANOPY_SPORES_MAX_HIGH : CANOPY_SPORES_MAX_LOW;
  const bands = windowBandPairCount(ring);
  const cellS = Math.floor(camS / CANOPY_SPORES_CELL_M);
  const cellU = Math.floor(view.u / CANOPY_SPORES_CELL_M);
  const circ = ring.circumferenceM;
  const totalCellsS = Math.max(1, Math.round(circ / CANOPY_SPORES_CELL_M));
  const halfW = Math.max(CANOPY_SPORES_CELL_M, ring.widthM * 0.5 - CANOPY_SPORES_CELL_M);
  const seedLow =
    typeof ring.seed === 'bigint'
      ? Number(ring.seed & 0xffffffffn)
      : typeof ring.seed === 'number' && Number.isFinite(ring.seed)
        ? Math.floor(ring.seed) >>> 0
        : 0x62a19d47;

  const ringSeed = ring.seed ?? 0n;
  const canReuseAglCache =
    scratch.hasAglCache &&
    scratch.cachedAglRingSeed === ringSeed &&
    scratch.cachedAglCirc === circ &&
    scratch.cachedAglGenerator === genId &&
    scratch.cachedAglSampler === sampler &&
    scratch.cachedAglCellS === cellS &&
    scratch.cachedAglCellU === cellU;

  const canReuseCache =
    scratch.hasCache &&
    scratch.cachedRingSeed === ringSeed &&
    scratch.cachedRingCirc === circ &&
    scratch.cachedRingWidth === ring.widthM &&
    scratch.cachedRingBands === bands &&
    scratch.cachedGenerator === genId &&
    scratch.cachedBiomeMode === biomeMode &&
    scratch.cachedCap === cap &&
    scratch.cachedSampler === sampler &&
    scratch.cachedCellS === cellS &&
    scratch.cachedCellU === cellU;

  let probes = 0;
  let groundH = scratch.cachedGroundH;
  if (!canReuseAglCache) {
    groundH = probeHeight(sampler, ring as RingSpec, camS, view.u);
    probes++;
    if (!Number.isFinite(groundH)) groundH = 0;
    scratch.cachedGroundH = groundH;
    scratch.cachedAglRingSeed = ringSeed;
    scratch.cachedAglCirc = circ;
    scratch.cachedAglGenerator = genId;
    scratch.cachedAglSampler = sampler;
    scratch.cachedAglCellS = cellS;
    scratch.cachedAglCellU = cellU;
    scratch.hasAglCache = true;
  }

  const camAglM = view.h - Math.max(0, groundH);
  res.camAglM = camAglM;
  if (camAglM > CANOPY_SPORES_MAX_AGL_M) {
    res.cacheHit = canReuseAglCache;
    res.probes = probes;
    res.reason = 'high-altitude';
    return res;
  }

  const k = forceTs ? null : getCanopySporesWasmKernel();
  const useWasm =
    k !== null &&
    circ > 0 &&
    circ <= 1e15 &&
    cap <= CANOPY_SPORES_MAX_WASM_CELLS &&
    CONCENTRIC_OFFSETS.length <= CANOPY_SPORES_MAX_WASM_CELLS;

  if (canReuseCache) {
    res.cacheHit = true;
  } else {
    const perCellMax = biomeMode === 'lush-rich' ? 3 : 2;
    const selectChance = biomeMode === 'lush-rich' ? 0.68 : 0.48;
    const mutableRing = ring as RingSpec;

    if (useWasm && k !== null) {
      probes += populateSporesViaWasm(
        k,
        scratch,
        mutableRing,
        sampler,
        cellS,
        cellU,
        totalCellsS,
        halfW,
        circ,
        seedLow,
        selectChance,
        perCellMax,
        bands,
        cap,
      );
    } else {
      probes += populateSporesViaTs(
        ring,
        mutableRing,
        sampler,
        scratch,
        cellS,
        cellU,
        totalCellsS,
        halfW,
        circ,
        seedLow,
        selectChance,
        perCellMax,
        bands,
        cap,
      );
    }

    scratch.cachedRingSeed = ring.seed ?? 0n;
    scratch.cachedRingCirc = circ;
    scratch.cachedRingWidth = ring.widthM;
    scratch.cachedRingBands = bands;
    scratch.cachedGenerator = genId;
    scratch.cachedBiomeMode = biomeMode;
    scratch.cachedCap = cap;
    scratch.cachedSampler = sampler;
    scratch.cachedCellS = cellS;
    scratch.cachedCellU = cellU;
    scratch.hasCache = true;
  }

  res.probes = probes;
  if (scratch.sporeCount <= 0) {
    res.reason = 'no-woodland';
    return res;
  }

  // Exact left-handed Arcward camera billboard basis matching frame/camera.ts.
  const cy = Math.cos(view.yaw);
  const sy = Math.sin(view.yaw);
  const cp = Math.cos(view.pitch);
  const sp = Math.sin(view.pitch);
  const camRightX = -sy;
  const camRightY = cy;
  const camUpX = -sp * cy;
  const camUpY = -sp * sy;
  const camUpZ = cp;

  // Dusk transition: 0 in bright daylight (> +0.14 rad), smoothly 1 in twilight/dusk (<= -0.02 rad).
  const duskBlend = 1 - smoothstep(-0.02, 0.14, sunElevRad);
  res.duskBlend = duskBlend;

  const nightEdgeFade = smoothstep(CANOPY_SPORES_MIN_SUN_ELEV_RAD, -0.06, sunElevRad);
  const airFactor = smoothstep(CANOPY_SPORES_MIN_AIR_DENSITY, 0.45, airDensity);
  const aglFade = 1 - smoothstep(75, CANOPY_SPORES_MAX_AGL_M, Math.max(0, camAglM));
  const biomeScale = biomeMode === 'lush-rich' ? 1.0 : 0.8;
  const glowGain =
    override?.glowGain !== undefined && Number.isFinite(override.glowGain)
      ? clamp(override.glowGain, 0, 1)
      : clamp(nightEdgeFade * airFactor * aglFade * biomeScale, 0, 1);

  const animTimeS = reducedMotion ? 0 : floorMod(safeTime, 3600);
  const motionScale = reducedMotion ? 0 : 1;

  const u = scratch.uniforms;
  // vec4 0: camRight.xy, animTimeS, motionScale
  u[0] = camRightX;
  u[1] = camRightY;
  u[2] = animTimeS;
  u[3] = motionScale;
  // vec4 1: camUp.xyz, glowGain
  u[4] = camUpX;
  u[5] = camUpY;
  u[6] = camUpZ;
  u[7] = glowGain;
  // vec4 2: maxHdr, maxRangeM, duskBlend, sporeCount
  u[8] = CANOPY_SPORES_MAX_HDR_CAP;
  u[9] = CANOPY_SPORES_MAX_RANGE_M;
  u[10] = duskBlend;
  u[11] = scratch.sporeCount;
  // vec4 3: camH, radiusM, sunElevRad, reserved
  u[12] = view.h;
  u[13] = ring.radiusM;
  u[14] = sunElevRad;
  u[15] = 0;
  // vec4 4: pollenDayTint.rgb, reserved
  u[16] = 1.0;
  u[17] = 0.86;
  u[18] = 0.44;
  u[19] = 0;

  packSporeInstancesViaWasmOrFallback(useWasm, k, scratch, camS, view.u, circ);

  res.active = true;
  res.reason = 'active';
  res.sporeCount = scratch.sporeCount;
  return res;
}
