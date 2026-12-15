// Waterfall mist representations (#325):
// - Laptop (and distant fallback / 200+ km rim columns): soft depth-faded spray billboards with
//   continuous periodic sin^2(pi * phase) density lifecycle (zero popping when cycles wrap).
// - Hero (large interior falls & near/mid rim cascades): compact oriented ray-marched mist volume
//   proxy box (`cullMode: 'front'` with outward `'cw'` winding so walking inside never clips it).
import { type VisibleWaterfall, writeCylinderCamRelPos } from './cull.ts';
import type { WaterfallFeature } from './features.ts';
import { tryFillMistBillboardsWasm } from './wasm.ts';

/** Floats per mist billboard instance: centerCamRel(xyz)+radiusM(w), uvScale/opacity/kind/phase, flowDir/seed/softDepthM. */
export const MIST_BILLBOARD_INSTANCE_FLOATS = 12;
export const MIST_BILLBOARD_INSTANCE_BYTES = MIST_BILLBOARD_INSTANCE_FLOATS * 4;
/** Maximum instanced billboards per frame. */
export const MAX_MIST_BILLBOARDS = 768;

/** Floats per ray-marched hero mist volume instance (4 * vec4<f32> = 64 bytes). */
export const MIST_VOLUME_INSTANCE_FLOATS = 16;
export const MIST_VOLUME_INSTANCE_BYTES = MIST_VOLUME_INSTANCE_FLOATS * 4;

export interface QuadMesh {
  readonly vertices: Float32Array;
  readonly indices: Uint16Array;
  readonly indexCount: number;
}

export interface BoxMesh {
  readonly vertices: Float32Array;
  readonly indices: Uint16Array;
  readonly indexCount: number;
}

export interface MistVolumeBounds {
  /** Box center in local offset from lip `(ds, du, h)`. */
  readonly centerOffsetForwardM: number;
  readonly centerH: number;
  /** Half-extents along (across, forward, vertical), metres. */
  readonly halfAcrossM: number;
  readonly halfForwardM: number;
  readonly halfVerticalM: number;
  readonly softDepthM: number;
  readonly density: number;
  readonly steps: number;
}

/** Unit quad in [-1, 1]^2 for camera-facing soft mist billboards. */
export function buildBillboardQuadMesh(): QuadMesh {
  const vertices = new Float32Array([-1, -1, 0, 0, 1, -1, 1, 0, 1, 1, 1, 1, -1, 1, 0, 1]);
  const indices = new Uint16Array([0, 1, 2, 0, 2, 3]);
  return { vertices, indices, indexCount: 6 };
}

/**
 * Unit cube `[-0.5, 0.5]^3` with outward normals under `'cw'` frontFace winding.
 * Rendered with `cullMode: 'front'` so only back faces rasterize and walking inside works seamlessly.
 */
export function buildUnitBoxMesh(): BoxMesh {
  const vertices = new Float32Array([
    // z = -0.5 bottom (0..3)
    -0.5, -0.5, -0.5, 0, 0.5, -0.5, -0.5, 0, 0.5, 0.5, -0.5, 0, -0.5, 0.5, -0.5, 0,
    // z = +0.5 top (4..7)
    -0.5, -0.5, 0.5, 0, 0.5, -0.5, 0.5, 0, 0.5, 0.5, 0.5, 0, -0.5, 0.5, 0.5, 0,
  ]);
  // Every triangle (v0, v1, v2) has `(v1 - v0) x (v2 - v0)` pointing OUTWARD from cube center
  // (matching `frontFace: 'cw'` in `terrain/mesh.ts` under `viewProjection`).
  const indices = new Uint16Array([
    // +Z top: normal (0, 0, +1) -> (4, 5, 6), (4, 6, 7)
    4, 5, 6, 4, 6, 7,
    // -Z bottom: normal (0, 0, -1) -> (0, 2, 1), (0, 3, 2)
    0, 2, 1, 0, 3, 2,
    // +Y (+u) front: normal (0, +1, 0) -> (3, 7, 6), (3, 6, 2)
    3, 7, 6, 3, 6, 2,
    // -Y (-u) back: normal (0, -1, 0) -> (0, 1, 5), (0, 5, 4)
    0, 1, 5, 0, 5, 4,
    // +X (+s) east: normal (+1, 0, 0) -> (1, 2, 6), (1, 6, 5)
    1, 2, 6, 1, 6, 5,
    // -X (-s) west: normal (-1, 0, 0) -> (0, 4, 7), (0, 7, 3)
    0, 4, 7, 0, 7, 3,
  ]);
  return { vertices, indices, indexCount: indices.length };
}

/** Smooth periodic lifecycle density envelope in [0, 1] (`0` at `phase = 0` and `phase = 1`, zero popping). */
export function mistLifecycleAlpha(phase: number): number {
  if (!Number.isFinite(phase)) return 0;
  const f = phase - Math.floor(phase);
  const s = Math.sin(Math.PI * f);
  return s * s;
}

/** Deterministic unit hash in `[0, 1)` from two small integer indices. */
function hash01(a: number, b: number): number {
  let x = (a * 73856093) ^ (b * 19349663) ^ 0x9e3779b9;
  x = Math.imul(x ^ (x >>> 16), 0x85ebca6b);
  x = Math.imul(x ^ (x >>> 13), 0xc2b2ae35);
  return ((x ^ (x >>> 16)) >>> 0) / 4294967296;
}

interface MutableMistVolumeBounds {
  centerOffsetForwardM: number;
  centerH: number;
  halfAcrossM: number;
  halfForwardM: number;
  halfVerticalM: number;
  softDepthM: number;
  density: number;
  steps: number;
}

const scratchBounds: MutableMistVolumeBounds = {
  centerOffsetForwardM: 0,
  centerH: 0,
  halfAcrossM: 0,
  halfForwardM: 0,
  halfVerticalM: 0,
  softDepthM: 0,
  density: 0,
  steps: 0,
};

function writeMistVolumeBoundsInto(feature: WaterfallFeature, out: MutableMistVolumeBounds): void {
  const isRim = feature.kind === 'rimCascade';
  if (isRim) {
    // Rim cascade mist turns the lower 75% of the 2..6 km fall into a wide sunlit column.
    const plumeH = feature.dropM * 0.88;
    out.centerOffsetForwardM = feature.chuteRunM * 0.72;
    out.centerH = feature.lipH - feature.dropM * 0.56;
    out.halfAcrossM = Math.max(feature.widthM * 2.8, feature.dropM * 0.14);
    out.halfForwardM = Math.max(feature.chuteRunM * 0.85, feature.dropM * 0.14);
    out.halfVerticalM = plumeH * 0.5;
    out.softDepthM = Math.min(280, feature.dropM * 0.08);
    out.density = 1.35;
    out.steps = 10;
    return;
  }
  const baseH = feature.lipH - feature.dropM + Math.min(48, Math.max(6, feature.dropM * 0.14));
  const spread = Math.max(feature.widthM * 1.45, Math.min(95, feature.dropM * 0.28 + 10));
  const plumeH = Math.min(feature.dropM * 0.58 + 10, Math.max(12, feature.dropM * 0.36 + 8));
  out.centerOffsetForwardM = feature.chuteRunM * 0.96;
  out.centerH = baseH;
  out.halfAcrossM = spread;
  out.halfForwardM = spread * 0.95;
  out.halfVerticalM = plumeH * 0.5;
  out.softDepthM = Math.min(24, Math.max(3, spread * 0.28));
  out.density = 1.45;
  out.steps = 9;
}

/** Oriented bounds for a ray-marched hero mist volume covering plunge spray + rim mist breakup. */
export function computeMistVolumeBounds(feature: WaterfallFeature): MistVolumeBounds {
  const out: MutableMistVolumeBounds = {
    centerOffsetForwardM: 0,
    centerH: 0,
    halfAcrossM: 0,
    halfForwardM: 0,
    halfVerticalM: 0,
    softDepthM: 0,
    density: 0,
    steps: 0,
  };
  writeMistVolumeBoundsInto(feature, out);
  return out;
}

/**
 * Pure TypeScript reference implementation of `fillMistBillboardsInto` used as a fallback on
 * runtimes without synchronous WASM instantiation (`workerd`) and as the parity baseline.
 */
export function fillMistBillboardsIntoTs(
  visible: readonly VisibleWaterfall[],
  camH: number,
  radiusM: number,
  timeS: number,
  windS: number,
  windU: number,
  maxBillboards: number,
  out: Float32Array,
): number {
  const cap = Number.isFinite(maxBillboards)
    ? Math.min(Math.floor(maxBillboards), Math.floor(out.length / MIST_BILLBOARD_INSTANCE_FLOATS))
    : 0;
  if (
    cap <= 0 ||
    !Number.isFinite(camH) ||
    !Number.isFinite(radiusM) ||
    !(radiusM > 0) ||
    !Number.isFinite(timeS)
  ) {
    return 0;
  }
  const safeWindS = Number.isFinite(windS) ? windS : 0;
  const safeWindU = Number.isFinite(windU) ? windU : 0;
  let count = 0;
  for (let i = 0; i < visible.length && count < cap; i++) {
    const v = visible[i] as VisibleWaterfall;
    const f = v.feature;
    if (f.kind === 'dryCascade' || !(f.dischargeM3s > 0)) continue;

    // Hero falls draw ray-marched volumes when close, crossfading to billboards smoothly (`1 - volumeWeight`).
    const billboardWeight = v.mistMode === 'volume' ? 1 - v.volumeWeight : 1;
    // Rim cascades also draw towering mid/far mist column billboards smoothly beyond/around volume core.
    const effWeight = v.opacityScale * billboardWeight;
    if (!Number.isFinite(effWeight) || effWeight <= 0.005) continue;

    const isRim = f.kind === 'rimCascade';
    const puffs = isRim ? 12 : f.dropM >= 80 ? 9 : 6;
    const cycleS = isRim ? 18.0 : Math.max(5.5, Math.min(12.0, 4.5 + f.dropM * 0.02));
    const lipHashBase = Math.abs(Math.round(f.ts0 * 31 + f.s * 7 + f.u * 3)) & 0xffff;

    for (let p = 0; p < puffs && count < cap; p++) {
      const r0 = hash01(lipHashBase, p * 3 + 1);
      const r1 = hash01(lipHashBase, p * 3 + 2);
      const r2 = hash01(lipHashBase, p * 3 + 3);
      const phase = timeS / cycleS + r0;
      const cycleIdx = Math.floor(phase);
      const frac = phase - cycleIdx;
      const lifeAlpha = mistLifecycleAlpha(frac);
      if (lifeAlpha <= 0.004) continue;

      let localForward: number;
      let localAcross: number;
      let localH: number;
      let puffRadius: number;
      let baseOpacity: number;

      if (isRim) {
        // Vertical sunlit breakup column from mid-wall mist veil down to vaporizing base cloud.
        const colT = (p + 0.35 + 0.3 * r1) / puffs;
        const driftScale = 0.25 + 0.75 * colT;
        localForward =
          f.chuteRunM * (0.45 + 0.5 * colT) + (r1 - 0.5) * f.widthM * (1.8 + colT * 3.5);
        localAcross = (r2 - 0.5) * f.widthM * (1.4 + colT * 4.5);
        localH = f.lipH - f.dropM * (0.14 + 0.78 * colT) + frac * f.dropM * 0.06;
        // Kilometre-tall rim cascades break into aerosol plumes ~1.4–3.2 km across, findable at 200+ km.
        puffRadius = Math.max(f.widthM * 1.8, f.dropM * (0.14 + 0.22 * colT) * (0.85 + 0.3 * frac));
        localForward += safeWindS * f.flowDirS * driftScale * frac * 6.0;
        localAcross += (-safeWindS * f.flowDirU + safeWindU * f.flowDirS) * driftScale * frac * 6.0;
        baseOpacity = 0.58 * (0.55 + 0.45 * Math.sin(Math.PI * colT));
      } else {
        // Plunge-pool billowing spray halo near the bottom of the fall.
        const angle = (r1 * 2 - 1) * Math.PI * 0.85;
        const spreadR = Math.max(f.widthM * 0.35, Math.min(44, f.dropM * 0.12 + 3.0));
        const radial = spreadR * (0.2 + 0.75 * frac) * (0.65 + 0.55 * r2);
        localForward = f.chuteRunM * (0.88 + 0.14 * r1) + Math.cos(angle) * radial;
        localAcross = (r2 - 0.5) * f.widthM * 0.95 + Math.sin(angle) * radial * 0.75;
        const riseM = Math.min(f.dropM * 0.36 + 3.5, spreadR * (0.4 + 0.8 * frac));
        localH = f.lipH - f.dropM + riseM * (0.4 + 0.6 * r0);
        puffRadius = Math.max(
          2.6,
          Math.min(72, (f.widthM * 0.36 + f.dropM * 0.07) * (0.72 + 0.52 * frac)),
        );
        localForward += (safeWindS * f.flowDirS + safeWindU * f.flowDirU) * frac * 2.5;
        localAcross += (-safeWindS * f.flowDirU + safeWindU * f.flowDirS) * frac * 2.5;
        baseOpacity = 0.44;
      }

      const rightS = -f.flowDirU;
      const rightU = f.flowDirS;
      const ds = v.lipMinusCamS + f.flowDirS * localForward + rightS * localAcross;
      const du = v.lipMinusCamU + f.flowDirU * localForward + rightU * localAcross;

      const o = count * MIST_BILLBOARD_INSTANCE_FLOATS;
      writeCylinderCamRelPos(ds, du, localH, camH, radiusM, out, o);
      out[o + 3] = puffRadius;
      out[o + 4] = baseOpacity * lifeAlpha * effWeight;
      out[o + 5] = isRim ? 1 : 0;
      out[o + 6] = frac;
      out[o + 7] = r2 * 6.2831853 + cycleIdx * 0.37;
      out[o + 8] = f.flowDirS;
      out[o + 9] = f.flowDirU;
      out[o + 10] = Math.min(puffRadius * 0.65, isRim ? 180 : 12);
      out[o + 11] = v.distanceM;
      count++;
    }
  }
  return count;
}

/** Populates ray-marched mist volume instances into `out` (`MIST_VOLUME_INSTANCE_FLOATS` stride). */
export function fillMistVolumesInto(
  visible: readonly VisibleWaterfall[],
  camH: number,
  radiusM: number,
  maxVolumes: number,
  out: Float32Array,
): number {
  const cap = Number.isFinite(maxVolumes)
    ? Math.min(Math.floor(maxVolumes), Math.floor(out.length / MIST_VOLUME_INSTANCE_FLOATS))
    : 0;
  if (cap <= 0 || !Number.isFinite(camH) || !Number.isFinite(radiusM) || !(radiusM > 0)) {
    return 0;
  }
  let count = 0;
  for (let i = 0; i < visible.length && count < cap; i++) {
    const v = visible[i] as VisibleWaterfall;
    if (v.mistMode !== 'volume' || !Number.isFinite(v.volumeWeight) || v.volumeWeight <= 0.005) {
      continue;
    }
    const f = v.feature;
    writeMistVolumeBoundsInto(f, scratchBounds);
    const ds = v.lipMinusCamS + f.flowDirS * scratchBounds.centerOffsetForwardM;
    const du = v.lipMinusCamU + f.flowDirU * scratchBounds.centerOffsetForwardM;
    const theta = ds / Math.max(1000, radiusM);
    const cosT = Math.cos(theta);
    const sinT = Math.sin(theta);

    const o = count * MIST_VOLUME_INSTANCE_FLOATS;
    // vec4 centerAndDist: xyz camera-relative center (m), w center distanceM
    writeCylinderCamRelPos(ds, du, scratchBounds.centerH, camH, radiusM, out, o);
    out[o + 3] = v.distanceM;
    // vec4 halfExtentsAndSoft: across (m), forward (m), vertical (m), softDepthM
    out[o + 4] = scratchBounds.halfAcrossM;
    out[o + 5] = scratchBounds.halfForwardM;
    out[o + 6] = scratchBounds.halfVerticalM;
    out[o + 7] = scratchBounds.softDepthM;
    // vec4 flowAndDensity: flowDirS, flowDirU, density * opacity * volumeWeight, isRimCascade
    out[o + 8] = f.flowDirS;
    out[o + 9] = f.flowDirU;
    out[o + 10] = scratchBounds.density * v.opacityScale * v.volumeWeight;
    out[o + 11] = f.kind === 'rimCascade' ? 1 : 0;
    // vec4 cylAndSteps: cosTheta, sinTheta, raySteps, dropM
    out[o + 12] = cosT;
    out[o + 13] = sinT;
    out[o + 14] = scratchBounds.steps;
    out[o + 15] = f.dropM;
    count++;
  }
  return count;
}

/**
 * Populates instanced soft mist billboards into `out` (`MIST_BILLBOARD_INSTANCE_FLOATS` stride).
 * Handles:
 * - Near-base rising spray puffs for interior falls (at `laptop` and mid/far LOD)
 * - Kilometres-tall sunlit drifting mist columns for `rimCascade` (even beyond 200 km)
 * Uses the zero-import synchronous WASM kernel when available and falls back cleanly to pure TS.
 */
export function fillMistBillboardsInto(
  visible: readonly VisibleWaterfall[],
  camH: number,
  radiusM: number,
  timeS: number,
  windS: number,
  windU: number,
  maxBillboards: number,
  out: Float32Array,
): number {
  if (visible.length === 0 || maxBillboards <= 0) return 0;
  const wasmCount = tryFillMistBillboardsWasm(
    visible,
    camH,
    radiusM,
    timeS,
    windS,
    windU,
    maxBillboards,
    out,
  );
  if (wasmCount !== null) return wasmCount;
  return fillMistBillboardsIntoTs(visible, camH, radiusM, timeS, windS, windU, maxBillboards, out);
}

/** Outer red-edge cosine of the primary antisolar mist rainbow (~43.9°). */
export const MIST_RAINBOW_COS_OUTER = 0.72;
/** Center cosine of the primary antisolar mist rainbow (`cos(42°)`). */
export const MIST_RAINBOW_COS_CENTER = Math.cos((42 * Math.PI) / 180);
/** Inner violet-edge cosine of the primary antisolar mist rainbow (~39.5°). */
export const MIST_RAINBOW_COS_INNER = 0.772;
/** Minimum `sunVisible` required for physical daylight mist rainbow dispersion. */
export const MIST_RAINBOW_MIN_SUN_VIS = 0.15;

function smoothstepMist(lo: number, hi: number, x: number): number {
  const t = Math.max(0, Math.min(1, (x - lo) / (hi - lo)));
  return t * t * (3 - 2 * t);
}

function rainbowBell(x: number, center: number, halfWidth: number): number {
  const u = Math.max(0, Math.min(1, Math.abs(x - center) / Math.max(halfWidth, 1e-4)));
  const m = 1 - u * u;
  return m * m;
}

/**
 * Pure CPU mirror of `evalMistRainbow` in `waterfalls.wgsl`: computes the physical 42° antisolar
 * mist rainbow RGB spectral dispersion (`R -> O -> Y -> G -> B -> V`) from `cosAnti = dot(rd, -sunDir)`,
 * strictly gated to daylight (`sunVis > 0.15`, `sunDirZ > 0.02`).
 */
export function evaluateMistRainbowRgb(
  cosAnti: number,
  sunVis: number,
  sunDirZ: number,
  out: [number, number, number] = [0, 0, 0],
): [number, number, number] {
  if (
    !Number.isFinite(cosAnti) ||
    !Number.isFinite(sunVis) ||
    !Number.isFinite(sunDirZ) ||
    sunVis <= MIST_RAINBOW_MIN_SUN_VIS ||
    sunDirZ <= 0.02 ||
    cosAnti <= MIST_RAINBOW_COS_OUTER ||
    cosAnti >= MIST_RAINBOW_COS_INNER
  ) {
    out[0] = 0;
    out[1] = 0;
    out[2] = 0;
    return out;
  }
  const t = Math.max(
    0,
    Math.min(
      1,
      (cosAnti - MIST_RAINBOW_COS_OUTER) / (MIST_RAINBOW_COS_INNER - MIST_RAINBOW_COS_OUTER),
    ),
  );
  const env = smoothstepMist(0, 0.18, t) * (1 - smoothstepMist(0.82, 1, t));
  const dayGate = smoothstepMist(0.15, 0.45, sunVis) * smoothstepMist(0.02, 0.22, sunDirZ);
  const gain = env * dayGate;
  out[0] = (rainbowBell(t, 0.27, 0.24) + 0.34 * rainbowBell(t, 0.87, 0.16)) * gain;
  out[1] = rainbowBell(t, 0.5, 0.26) * gain;
  out[2] = rainbowBell(t, 0.77, 0.24) * gain;
  return out;
}
