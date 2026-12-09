// Deterministic volumetric crepuscular light-shaft & god-ray GPU data packing
// (`?flags=arch-sunbeams`, order 342, Refs #736). Zero GPU API dependencies.
// Hot wrapping, cylindrical distance culling, and uniform/storage packing run in the
// zero-import WebAssembly kernel (`./wasm/sunbeams-kernel.wat`) with pure-TS fallback.
import { deltaPosS, PASS_ORDER, type RingPos, type RingSpec, TILE_BASE_M } from '@arcward/core';
import { cylinderCamRelPos } from '../wgsl/cylinder.ts';
import {
  getSunbeamsKernel,
  MAX_SUNBEAMS_CHUNK_SHAFTS,
  SUNBEAMS_SHAFT_IN_STRIDE,
  SUNBEAMS_TRIG_FAST_RANGE,
} from './wasm/runtime.ts';

export const ARCH_SUNBEAMS_FLAG = 'arch-sunbeams';
export const ARCH_SUNBEAMS_PASS_ORDER = PASS_ORDER.clouds + 32; // 342, < PASS_ORDER.resolve (800)
export const MAX_SUNBEAM_SHAFTS = 16;
export const ARCH_SUNBEAMS_WCAG_MAX_DRIFT_HZ = 0.25;
export const ARCH_SUNBEAMS_UNIFORM_FLOATS = 12; // 48 bytes (info, sunDir, tint)
export const ARCH_SUNBEAMS_UNIFORM_BYTES = ARCH_SUNBEAMS_UNIFORM_FLOATS * 4;
export const ARCH_SUNBEAMS_FLOATS_PER_SHAFT = 8; // 32 bytes (2 x vec4f)
export const ARCH_SUNBEAMS_STORAGE_FLOATS = MAX_SUNBEAM_SHAFTS * ARCH_SUNBEAMS_FLOATS_PER_SHAFT;
export const ARCH_SUNBEAMS_STORAGE_BYTES = ARCH_SUNBEAMS_STORAGE_FLOATS * 4;

export type SunbeamPaletteId = 'amber-gold' | 'zenith-crisp';

export interface SunbeamShaftRenderInput {
  readonly pos: RingPos;
  readonly radiusM: number;
  readonly lengthM: number;
  readonly intensity: number;
  readonly palette: SunbeamPaletteId;
  readonly phaseOffset?: number;
}

export interface SunbeamLightingInput {
  readonly skyLight: number;
  readonly sunVisible: boolean;
  readonly sunDirLocal: readonly [number, number, number];
  readonly penumbraFactor: number;
}

const PALETTE_ID_MAP: Readonly<Record<SunbeamPaletteId, number>> = {
  'amber-gold': 0,
  'zenith-crisp': 1,
};

function cleanFinite(value: number, fallback: number): number {
  if (!Number.isFinite(value)) return fallback;
  return value === 0 ? 0 : value;
}

function clamp(value: number, lo: number, hi: number): number {
  if (!Number.isFinite(value)) return lo;
  const clamped = Math.min(Math.max(value, lo), hi);
  return clamped === 0 ? 0 : clamped;
}

export function sunbeamPaletteToId(palette: unknown): number {
  if (typeof palette === 'string' && Object.hasOwn(PALETTE_ID_MAP, palette)) {
    return PALETTE_ID_MAP[palette as SunbeamPaletteId];
  }
  return 0;
}

export type SunbeamPackSkipReason = 'ok' | 'empty' | 'vacuum' | 'full-eclipse' | 'invalid';

export interface SunbeamPackResult {
  readonly instances: number;
  readonly reason: SunbeamPackSkipReason;
}

function numOrNaN(v: number | undefined): number {
  return typeof v === 'number' ? v : Number.NaN;
}

function writeUniformsTs(
  uniformOut: Float32Array,
  count: number,
  ring: Readonly<RingSpec>,
  lighting: Readonly<SunbeamLightingInput>,
  airDensity: number,
  skyLight: number,
  penumbraFactor: number,
  timeS: number,
  reducedMotion: boolean,
): void {
  const rawDir = lighting?.sunDirLocal;
  let sx = cleanFinite(rawDir?.[0] ?? 0.2, 0.2);
  let sy = cleanFinite(rawDir?.[1] ?? 0.08, 0.08);
  let sz = cleanFinite(rawDir?.[2] ?? 0.96, 0.96);
  if (sz < 0.12) sz = 0.12;
  const sLen = Math.hypot(sx, sy, sz);
  if (Number.isFinite(sLen) && sLen > 1e-4) {
    sx /= sLen;
    sy /= sLen;
    sz /= sLen;
  } else {
    sx = 0.2;
    sy = 0.08;
    sz = 0.976;
  }

  const safeTime = cleanFinite(timeS, 0);
  const starRgb = ring.star?.colorRGB;
  const starR = Number.isFinite(starRgb?.[0]) ? clamp(starRgb?.[0] ?? 1, 0.2, 2) : 1;
  const starG = Number.isFinite(starRgb?.[1]) ? clamp(starRgb?.[1] ?? 1, 0.2, 2) : 1;
  const starB = Number.isFinite(starRgb?.[2]) ? clamp(starRgb?.[2] ?? 1, 0.2, 2) : 1;

  // vec4[0]: info (count, timeS, reducedMotion, driftHz <= 0.25 Hz)
  uniformOut[0] = count;
  uniformOut[1] = safeTime;
  uniformOut[2] = reducedMotion ? 1 : 0;
  uniformOut[3] = reducedMotion ? 0 : ARCH_SUNBEAMS_WCAG_MAX_DRIFT_HZ;

  // vec4[1]: sunDir (normalized xyz pointing toward star, w: penumbraFactor)
  uniformOut[4] = cleanFinite(sx, 0.2);
  uniformOut[5] = cleanFinite(sy, 0.08);
  uniformOut[6] = cleanFinite(sz, 0.976);
  uniformOut[7] = penumbraFactor;

  // vec4[2]: tint (starR, starG, starB, density * daylightScale)
  uniformOut[8] = starR;
  uniformOut[9] = starG;
  uniformOut[10] = starB;
  uniformOut[11] = cleanFinite(Math.min(airDensity, 1.5) * (0.25 + 0.75 * skyLight), 0.5);
}

/** Pure-TS reference implementation of {@link packSunbeamShaftsInto} used as fallback and parity oracle. */
export function packSunbeamShaftsIntoTs(
  uniformOut: Float32Array,
  storageOut: Float32Array,
  shafts: readonly SunbeamShaftRenderInput[],
  ring: Readonly<RingSpec>,
  viewPos: Readonly<RingPos>,
  lighting: Readonly<SunbeamLightingInput>,
  timeS: number,
  reducedMotion: boolean,
): SunbeamPackResult {
  if (
    !uniformOut ||
    uniformOut.length < ARCH_SUNBEAMS_UNIFORM_FLOATS ||
    !storageOut ||
    storageOut.length < ARCH_SUNBEAMS_STORAGE_FLOATS
  ) {
    return { instances: 0, reason: 'invalid' };
  }

  const airDensity = Number.isFinite(ring?.atmosphere?.density)
    ? Math.max(0, ring.atmosphere.density)
    : 0;
  if (airDensity <= 0.005) {
    return { instances: 0, reason: 'vacuum' };
  }

  const skyLight = clamp(lighting?.skyLight ?? 0.6, 0, 1);
  const sunVisible = Boolean(lighting?.sunVisible);
  const penumbraFactor = clamp(lighting?.penumbraFactor ?? 0.5, 0, 1.5);
  if (!sunVisible && skyLight <= 0.03) {
    return { instances: 0, reason: 'full-eclipse' };
  }

  if (!Array.isArray(shafts) || shafts.length === 0) {
    return { instances: 0, reason: 'empty' };
  }

  const circM =
    Number.isFinite(ring.circumferenceM) && ring.circumferenceM > 0 ? ring.circumferenceM : 0;
  const radiusM = Number.isFinite(ring.radiusM) && ring.radiusM > 1000 ? ring.radiusM : 0;
  if (
    circM <= 0 ||
    radiusM <= 0 ||
    !viewPos ||
    !Number.isFinite(viewPos.ts0) ||
    !Number.isFinite(viewPos.s) ||
    !Number.isFinite(viewPos.u) ||
    !Number.isFinite(viewPos.h)
  ) {
    return { instances: 0, reason: 'invalid' };
  }

  const camH = cleanFinite(viewPos.h, 0);
  const maxViewDistM = 8500;

  let count = 0;
  for (let i = 0; i < shafts.length && count < MAX_SUNBEAM_SHAFTS; i++) {
    const item = shafts[i];
    if (!item?.pos) continue;
    const p = item.pos;
    if (
      !Number.isFinite(p.ts0) ||
      !Number.isFinite(p.s) ||
      !Number.isFinite(p.u) ||
      !Number.isFinite(p.h)
    ) {
      continue;
    }

    const ds = deltaPosS(viewPos, p, circM);
    const du = p.u - viewPos.u;
    if (!Number.isFinite(ds) || !Number.isFinite(du)) continue;

    const beamRadiusM = clamp(item.radiusM, 6, 480);
    const lengthM = clamp(item.lengthM, 40, 6000);
    const intensity = clamp(item.intensity, 0, 1.5);
    if (intensity <= 0.02) continue;

    const h = cleanFinite(p.h, 0);
    const rel = cylinderCamRelPos(ds, du, h, camH, radiusM);
    const dist = Math.hypot(rel[0], rel[1], rel[2]);
    if (!Number.isFinite(dist) || dist > maxViewDistM) continue;

    const paletteId = sunbeamPaletteToId(item.palette);
    const phaseOffset = clamp(item.phaseOffset ?? (i * 0.6180339887) % 1, 0, 1);

    const base = count * ARCH_SUNBEAMS_FLOATS_PER_SHAFT;
    storageOut[base] = cleanFinite(ds, 0);
    storageOut[base + 1] = cleanFinite(du, 0);
    storageOut[base + 2] = h;
    storageOut[base + 3] = beamRadiusM;
    storageOut[base + 4] = lengthM;
    storageOut[base + 5] = intensity;
    storageOut[base + 6] = paletteId;
    storageOut[base + 7] = phaseOffset;
    count++;
  }

  if (count === 0) {
    return { instances: 0, reason: 'empty' };
  }

  writeUniformsTs(
    uniformOut,
    count,
    ring,
    lighting,
    airDensity,
    skyLight,
    penumbraFactor,
    timeS,
    reducedMotion,
  );
  return { instances: count, reason: 'ok' };
}

/**
 * Wraps and packs up to `MAX_SUNBEAM_SHAFTS` volumetric crepuscular shafts using `deltaPosS`
 * and `cylinderCamRelPos` without allocating any per-frame heap objects.
 */
export function packSunbeamShaftsInto(
  uniformOut: Float32Array,
  storageOut: Float32Array,
  shafts: readonly SunbeamShaftRenderInput[],
  ring: Readonly<RingSpec>,
  viewPos: Readonly<RingPos>,
  lighting: Readonly<SunbeamLightingInput>,
  timeS: number,
  reducedMotion: boolean,
): SunbeamPackResult {
  const kernel = getSunbeamsKernel();
  if (kernel === null) {
    return packSunbeamShaftsIntoTs(
      uniformOut,
      storageOut,
      shafts,
      ring,
      viewPos,
      lighting,
      timeS,
      reducedMotion,
    );
  }
  if (
    !uniformOut ||
    uniformOut.length < ARCH_SUNBEAMS_UNIFORM_FLOATS ||
    !storageOut ||
    storageOut.length < ARCH_SUNBEAMS_STORAGE_FLOATS
  ) {
    return { instances: 0, reason: 'invalid' };
  }

  const airDensity = Number.isFinite(ring?.atmosphere?.density)
    ? Math.max(0, ring.atmosphere.density)
    : 0;
  if (airDensity <= 0.005) {
    return { instances: 0, reason: 'vacuum' };
  }

  const skyLight = clamp(lighting?.skyLight ?? 0.6, 0, 1);
  const sunVisible = Boolean(lighting?.sunVisible);
  const penumbraFactor = clamp(lighting?.penumbraFactor ?? 0.5, 0, 1.5);
  if (!sunVisible && skyLight <= 0.03) {
    return { instances: 0, reason: 'full-eclipse' };
  }

  if (!Array.isArray(shafts) || shafts.length === 0) {
    return { instances: 0, reason: 'empty' };
  }

  const circM =
    Number.isFinite(ring.circumferenceM) && ring.circumferenceM > 0 ? ring.circumferenceM : 0;
  const radiusM = Number.isFinite(ring.radiusM) && ring.radiusM > 1000 ? ring.radiusM : 0;
  if (
    circM <= 0 ||
    radiusM <= 0 ||
    !viewPos ||
    !Number.isFinite(viewPos.ts0) ||
    !Number.isFinite(viewPos.s) ||
    !Number.isFinite(viewPos.u) ||
    !Number.isFinite(viewPos.h)
  ) {
    return { instances: 0, reason: 'invalid' };
  }

  if (circM / (2 * radiusM) > SUNBEAMS_TRIG_FAST_RANGE) {
    return packSunbeamShaftsIntoTs(
      uniformOut,
      storageOut,
      shafts,
      ring,
      viewPos,
      lighting,
      timeS,
      reducedMotion,
    );
  }

  const camH = cleanFinite(viewPos.h, 0);
  const inBuf = kernel.shaftsInF64;
  let count = 0;
  let i = 0;
  while (i < shafts.length && count < MAX_SUNBEAM_SHAFTS) {
    let slot = 0;
    while (i < shafts.length && slot < MAX_SUNBEAMS_CHUNK_SHAFTS) {
      const item = shafts[i];
      if (item?.pos) {
        const p = item.pos;
        const off = slot * SUNBEAMS_SHAFT_IN_STRIDE;
        inBuf[off] = numOrNaN(p.ts0);
        inBuf[off + 1] = numOrNaN(p.s);
        inBuf[off + 2] = numOrNaN(p.u);
        inBuf[off + 3] = numOrNaN(p.h);
        inBuf[off + 4] = numOrNaN(item.radiusM);
        inBuf[off + 5] = numOrNaN(item.lengthM);
        inBuf[off + 6] = numOrNaN(item.intensity);
        inBuf[off + 7] = sunbeamPaletteToId(item.palette);
        if (item.phaseOffset === undefined || item.phaseOffset === null) {
          inBuf[off + 8] = 0;
          inBuf[off + 9] = i;
        } else {
          inBuf[off + 8] = numOrNaN(item.phaseOffset);
          inBuf[off + 9] = -1;
        }
        slot++;
      }
      i++;
    }
    if (slot > 0) {
      count = kernel.exports.pack_sunbeams_chunk(
        slot,
        count,
        MAX_SUNBEAM_SHAFTS,
        viewPos.ts0,
        viewPos.s,
        viewPos.u,
        camH,
        circM,
        radiusM,
        TILE_BASE_M,
      );
    }
  }

  if (count === 0) {
    return { instances: 0, reason: 'empty' };
  }

  const rawDir = lighting?.sunDirLocal;
  const starRgb = ring.star?.colorRGB;
  kernel.exports.pack_sunbeams_uniforms(
    count,
    numOrNaN(timeS),
    reducedMotion ? 1 : 0,
    numOrNaN(rawDir?.[0]),
    numOrNaN(rawDir?.[1]),
    numOrNaN(rawDir?.[2]),
    penumbraFactor,
    numOrNaN(starRgb?.[0]),
    numOrNaN(starRgb?.[1]),
    numOrNaN(starRgb?.[2]),
    airDensity,
    skyLight,
  );

  const storageFloats = count * ARCH_SUNBEAMS_FLOATS_PER_SHAFT;
  for (let k = 0; k < storageFloats; k++) storageOut[k] = kernel.storageOutF32[k] ?? 0;
  if (uniformOut.length === ARCH_SUNBEAMS_UNIFORM_FLOATS) {
    uniformOut.set(kernel.uniformOutF32);
  } else {
    for (let k = 0; k < ARCH_SUNBEAMS_UNIFORM_FLOATS; k++) {
      uniformOut[k] = kernel.uniformOutF32[k] ?? 0;
    }
  }
  return { instances: count, reason: 'ok' };
}

/**
 * Zero-object flat-SoA variant of {@link packSunbeamShaftsInto} reading `10`-float64-stride
 * candidate records `[ts0, s, u, h, radiusM, lengthM, intensity, paletteId, phaseOffset, origIdx]`
 * directly into the WASM kernel with automatic pure-TS fallback.
 */
export function packSunbeamShaftsSoAInto(
  uniformOut: Float32Array,
  storageOut: Float32Array,
  shaftsSoA: Float64Array,
  candidateCount: number,
  ring: Readonly<RingSpec>,
  viewPos: Readonly<RingPos>,
  lighting: Readonly<SunbeamLightingInput>,
  timeS: number,
  reducedMotion: boolean,
): SunbeamPackResult {
  if (
    !uniformOut ||
    uniformOut.length < ARCH_SUNBEAMS_UNIFORM_FLOATS ||
    !storageOut ||
    storageOut.length < ARCH_SUNBEAMS_STORAGE_FLOATS
  ) {
    return { instances: 0, reason: 'invalid' };
  }
  const airDensity = Number.isFinite(ring?.atmosphere?.density)
    ? Math.max(0, ring.atmosphere.density)
    : 0;
  if (airDensity <= 0.005) return { instances: 0, reason: 'vacuum' };

  const skyLight = clamp(lighting?.skyLight ?? 0.6, 0, 1);
  const sunVisible = Boolean(lighting?.sunVisible);
  const penumbraFactor = clamp(lighting?.penumbraFactor ?? 0.5, 0, 1.5);
  if (!sunVisible && skyLight <= 0.03) return { instances: 0, reason: 'full-eclipse' };

  const total = Math.max(
    0,
    Math.min(candidateCount | 0, (shaftsSoA.length / SUNBEAMS_SHAFT_IN_STRIDE) | 0),
  );
  if (total === 0) return { instances: 0, reason: 'empty' };

  const circM =
    Number.isFinite(ring.circumferenceM) && ring.circumferenceM > 0 ? ring.circumferenceM : 0;
  const radiusM = Number.isFinite(ring.radiusM) && ring.radiusM > 1000 ? ring.radiusM : 0;
  if (
    circM <= 0 ||
    radiusM <= 0 ||
    !viewPos ||
    !Number.isFinite(viewPos.ts0) ||
    !Number.isFinite(viewPos.s) ||
    !Number.isFinite(viewPos.u) ||
    !Number.isFinite(viewPos.h)
  ) {
    return { instances: 0, reason: 'invalid' };
  }

  const camH = cleanFinite(viewPos.h, 0);
  const kernel = getSunbeamsKernel();
  if (kernel !== null && circM / (2 * radiusM) <= SUNBEAMS_TRIG_FAST_RANGE) {
    const inBuf = kernel.shaftsInF64;
    let count = 0;
    for (
      let base = 0;
      base < total && count < MAX_SUNBEAM_SHAFTS;
      base += MAX_SUNBEAMS_CHUNK_SHAFTS
    ) {
      const chunk = Math.min(MAX_SUNBEAMS_CHUNK_SHAFTS, total - base);
      inBuf.set(
        shaftsSoA.subarray(
          base * SUNBEAMS_SHAFT_IN_STRIDE,
          (base + chunk) * SUNBEAMS_SHAFT_IN_STRIDE,
        ),
      );
      count = kernel.exports.pack_sunbeams_chunk(
        chunk,
        count,
        MAX_SUNBEAM_SHAFTS,
        viewPos.ts0,
        viewPos.s,
        viewPos.u,
        camH,
        circM,
        radiusM,
        TILE_BASE_M,
      );
    }
    if (count === 0) return { instances: 0, reason: 'empty' };

    const rawDir = lighting?.sunDirLocal;
    const starRgb = ring.star?.colorRGB;
    kernel.exports.pack_sunbeams_uniforms(
      count,
      numOrNaN(timeS),
      reducedMotion ? 1 : 0,
      numOrNaN(rawDir?.[0]),
      numOrNaN(rawDir?.[1]),
      numOrNaN(rawDir?.[2]),
      penumbraFactor,
      numOrNaN(starRgb?.[0]),
      numOrNaN(starRgb?.[1]),
      numOrNaN(starRgb?.[2]),
      airDensity,
      skyLight,
    );
    const storageFloats = count * ARCH_SUNBEAMS_FLOATS_PER_SHAFT;
    storageOut.set(kernel.storageOutF32.subarray(0, storageFloats));
    if (uniformOut.length === ARCH_SUNBEAMS_UNIFORM_FLOATS) {
      uniformOut.set(kernel.uniformOutF32);
    } else {
      for (let k = 0; k < ARCH_SUNBEAMS_UNIFORM_FLOATS; k++) {
        uniformOut[k] = kernel.uniformOutF32[k] ?? 0;
      }
    }
    return { instances: count, reason: 'ok' };
  }

  // Pure-TS SoA fallback
  const tmpPos: RingPos = { ts0: 0, s: 0, u: 0, h: 0 };
  let count = 0;
  for (let i = 0; i < total && count < MAX_SUNBEAM_SHAFTS; i++) {
    const off = i * SUNBEAMS_SHAFT_IN_STRIDE;
    const pTs0 = shaftsSoA[off] ?? Number.NaN;
    const pS = shaftsSoA[off + 1] ?? Number.NaN;
    const pU = shaftsSoA[off + 2] ?? Number.NaN;
    const pH = shaftsSoA[off + 3] ?? Number.NaN;
    if (
      !Number.isFinite(pTs0) ||
      !Number.isFinite(pS) ||
      !Number.isFinite(pU) ||
      !Number.isFinite(pH)
    ) {
      continue;
    }
    tmpPos.ts0 = pTs0;
    tmpPos.s = pS;
    tmpPos.u = pU;
    tmpPos.h = pH;
    const ds = deltaPosS(viewPos, tmpPos, circM);
    const du = pU - viewPos.u;
    if (!Number.isFinite(ds) || !Number.isFinite(du)) continue;

    const beamRadiusM = clamp(shaftsSoA[off + 4] ?? Number.NaN, 6, 480);
    const lengthM = clamp(shaftsSoA[off + 5] ?? Number.NaN, 40, 6000);
    const intensity = clamp(shaftsSoA[off + 6] ?? Number.NaN, 0, 1.5);
    if (intensity <= 0.02) continue;

    const h = cleanFinite(pH, 0);
    const rel = cylinderCamRelPos(ds, du, h, camH, radiusM);
    const dist = Math.hypot(rel[0], rel[1], rel[2]);
    if (!Number.isFinite(dist) || dist > 8500) continue;

    const origIdx = shaftsSoA[off + 9] ?? -1;
    const rawPhase =
      origIdx >= 0 ? (origIdx * 0.6180339887) % 1 : (shaftsSoA[off + 8] ?? Number.NaN);
    const phaseOffset = clamp(rawPhase, 0, 1);

    const outOff = count * ARCH_SUNBEAMS_FLOATS_PER_SHAFT;
    storageOut[outOff] = cleanFinite(ds, 0);
    storageOut[outOff + 1] = cleanFinite(du, 0);
    storageOut[outOff + 2] = h;
    storageOut[outOff + 3] = beamRadiusM;
    storageOut[outOff + 4] = lengthM;
    storageOut[outOff + 5] = intensity;
    storageOut[outOff + 6] = shaftsSoA[off + 7] ?? 0;
    storageOut[outOff + 7] = phaseOffset;
    count++;
  }
  if (count === 0) return { instances: 0, reason: 'empty' };

  writeUniformsTs(
    uniformOut,
    count,
    ring,
    lighting,
    airDensity,
    skyLight,
    penumbraFactor,
    timeS,
    reducedMotion,
  );
  return { instances: count, reason: 'ok' };
}
