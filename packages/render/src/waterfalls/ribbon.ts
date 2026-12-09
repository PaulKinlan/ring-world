// Canonical instanced ribbon mesh and parametric trajectory math for falling water (#325).
//
// `evaluateRibbonSurface` mirrors `waterfalls.wgsl`'s ribbon vertex formula verbatim so CPU tests
// verify lip-continuity, monotonic descent, discharge-scaled width, plunge-pool penetration,
// and curved-cylinder surface normals without needing a GPU device.
import { cylinderCamRelPos, cylinderRotateNormal } from '../wgsl/cylinder.ts';
import type { WaterfallFeature } from './features.ts';

/** Subdivisions across the stream width (uNorm in [-0.5, 0.5]). */
export const RIBBON_U_SEGMENTS = 10;
/** Rows upstream of the crest brink (vNorm in [RIBBON_V_MIN, 0]). */
export const RIBBON_LIP_SEGMENTS = 4;
/** Rows along the falling trajectory down to the plunge pool (vNorm in [0, 1]). */
export const RIBBON_DROP_SEGMENTS = 24;
export const RIBBON_V_SEGMENTS = RIBBON_LIP_SEGMENTS + RIBBON_DROP_SEGMENTS;
/** Normalized parametric start behind the cliff brink so incoming water tucks with zero gap. */
export const RIBBON_V_MIN = -0.14;
export const RIBBON_V_MAX = 1.0;

/** Floats per ribbon vertex: [uNorm, vNorm, edgeTaper, crestMask]. */
export const RIBBON_VERTEX_STRIDE_FLOATS = 4;
export const RIBBON_VERTEX_STRIDE_BYTES = RIBBON_VERTEX_STRIDE_FLOATS * 4;

export interface RibbonMesh {
  readonly vertices: Float32Array;
  readonly indices: Uint16Array;
  readonly vertexCount: number;
  readonly indexCount: number;
}

export interface RibbonSurfaceSample {
  /** Local horizontal displacement from lip along (s, u) axes, metres. */
  readonly dsLocal: number;
  readonly duLocal: number;
  /** Elevation above ring datum, metres. */
  readonly h: number;
  /** Camera-relative cylinder coordinates, metres. */
  readonly camRelPos: readonly [number, number, number];
  /** Outward surface normal rotated onto the ring cylinder in camera-relative frame. */
  readonly normal: readonly [number, number, number];
  /** Longitudinal distance along ribbon curve, metres (0 at lip brink). */
  readonly arcM: number;
}

/**
 * Builds the canonical indexed ribbon grid `[uNorm in [-0.5, 0.5]] x [vNorm in [RIBBON_V_MIN, 1]]`.
 * Rendered double-sided (`cullMode: 'none'`), while triangles keep consistent winding.
 */
export function buildRibbonMesh(
  uSegments = RIBBON_U_SEGMENTS,
  lipSegments = RIBBON_LIP_SEGMENTS,
  dropSegments = RIBBON_DROP_SEGMENTS,
): RibbonMesh {
  if (
    !Number.isSafeInteger(uSegments) ||
    uSegments < 1 ||
    !Number.isSafeInteger(lipSegments) ||
    lipSegments < 1 ||
    !Number.isSafeInteger(dropSegments) ||
    dropSegments < 1
  ) {
    throw new RangeError('buildRibbonMesh: segment counts must be positive safe integers');
  }
  const cols = uSegments + 1;
  const vSegments = lipSegments + dropSegments;
  const rows = vSegments + 1;
  const vertexCount = cols * rows;
  if (vertexCount > 65535) {
    throw new RangeError(`buildRibbonMesh: vertex count ${vertexCount} exceeds uint16 limit`);
  }
  const vertices = new Float32Array(vertexCount * RIBBON_VERTEX_STRIDE_FLOATS);

  let vi = 0;
  for (let j = 0; j < rows; j++) {
    const vNorm =
      j <= lipSegments ? RIBBON_V_MIN * (1 - j / lipSegments) : (j - lipSegments) / dropSegments;
    const edgeV = j === rows - 1 ? 0 : 1;
    const crestMask = Math.exp(-(((vNorm - 0.02) / 0.14) ** 2));
    for (let i = 0; i < cols; i++) {
      const uNorm = i / uSegments - 0.5;
      const edgeU = 1 - Math.min(1, Math.abs(uNorm) * 2) ** 4;
      const o = vi++ * RIBBON_VERTEX_STRIDE_FLOATS;
      vertices[o] = uNorm;
      vertices[o + 1] = vNorm;
      vertices[o + 2] = edgeU * edgeV;
      vertices[o + 3] = crestMask;
    }
  }

  const indexCount = uSegments * vSegments * 6;
  const indices = new Uint16Array(indexCount);
  let k = 0;
  for (let j = 0; j < vSegments; j++) {
    for (let i = 0; i < uSegments; i++) {
      const v00 = j * cols + i;
      const v10 = v00 + 1;
      const v01 = v00 + cols;
      const v11 = v01 + 1;
      indices[k++] = v00;
      indices[k++] = v10;
      indices[k++] = v11;
      indices[k++] = v00;
      indices[k++] = v11;
      indices[k++] = v01;
    }
  }

  return { vertices, indices, vertexCount, indexCount };
}

/** Horizontal overhang length extending upstream behind the brink so no river-to-fall gap opens. */
export function ribbonLipOverlapM(widthM: number, chuteRunM: number): number {
  const w = Number.isFinite(widthM) ? widthM : 0;
  const r = Number.isFinite(chuteRunM) ? chuteRunM : 0;
  return Math.max(2.5, Math.min(28, Math.max(w * 0.42, r * 0.22)));
}

/** Depth tucked below `lipH - dropM` at `vNorm = 1` so the foot embeds into the plunge pool. */
export function ribbonPlungeSinkM(dropM: number): number {
  const d = Number.isFinite(dropM) ? dropM : 0;
  return Math.min(8, Math.max(0.6, d * 0.035));
}

function smoothstep(e0: number, e1: number, x: number): number {
  const t = Math.min(1, Math.max(0, (x - e0) / (e1 - e0)));
  return t * t * (3 - 2 * t);
}

/**
 * Evaluates local ribbon profile `(forwardM, heightM, widthScale)` at `(uNorm, vNorm)`.
 * Exact TypeScript mirror of `ribbonProfile` in `waterfalls.wgsl`.
 */
export function evaluateRibbonProfile(
  feature: Pick<WaterfallFeature, 'kind' | 'lipH' | 'dropM' | 'widthM' | 'chuteRunM'>,
  uNorm: number,
  vNorm: number,
): { forwardM: number; acrossM: number; h: number } {
  if (!feature || typeof feature !== 'object') {
    return { forwardM: 0, acrossM: 0, h: 0 };
  }
  const safeLipH = Number.isFinite(feature.lipH) ? feature.lipH : 0;
  const safeDropM = Number.isFinite(feature.dropM) && feature.dropM > 0 ? feature.dropM : 0;
  const safeWidthM = Number.isFinite(feature.widthM) && feature.widthM > 0 ? feature.widthM : 0;
  const safeChuteRunM =
    Number.isFinite(feature.chuteRunM) && feature.chuteRunM >= 0 ? feature.chuteRunM : 0;
  const safeU = Number.isFinite(uNorm) ? uNorm : 0;
  const safeV = Number.isFinite(vNorm) ? vNorm : 0;
  const overlapM = ribbonLipOverlapM(safeWidthM, safeChuteRunM);
  const sinkM = ribbonPlungeSinkM(safeDropM);
  const upRiseM = Math.min(2.2, Math.max(0.06, safeDropM * 0.008 + overlapM * 0.015));

  let forwardM: number;
  let h: number;
  if (safeV < 0) {
    // Upstream lip apron (`vNorm` in [RIBBON_V_MIN, 0]): level/gently sloping toward brink,
    // meeting the brink `vNorm = 0` at exact height `lipH` and `forwardM = 0` (C0 continuous).
    const s = Math.min(1, Math.max(0, -safeV / -RIBBON_V_MIN));
    forwardM = -s * overlapM;
    h = safeLipH + upRiseM * s;
  } else {
    const v = Math.min(1, Math.max(0, safeV));
    // Parabolic ballistic trajectory: rapid exit past brink turning nearly vertical into pool.
    const arc = Math.sin(0.5 * Math.PI * v);
    forwardM = safeChuteRunM * (0.58 * v + 0.42 * arc);
    const fallFrac = 0.18 * v + 0.82 * v ** 1.85;
    const plunge = sinkM * smoothstep(0.9, 1.0, v);
    h = safeLipH - safeDropM * fallFrac - plunge;
  }

  const fan = feature.kind === 'rimCascade' ? 0.9 : 0.24;
  const spread = 1 + Math.max(0, safeV) * fan;
  const halfW = 0.5 * safeWidthM * spread;
  const acrossM = safeU * (2 * halfW);
  // Subtle rounded cross-stream crown + tucked edge skirts along bank borders.
  const crownDropM = 4 * safeU * safeU * Math.min(0.65, safeWidthM * 0.02);
  h -= crownDropM;

  return { forwardM, acrossM, h };
}

/**
 * Evaluates full ribbon world/camera-relative vertex position and outward surface normal.
 * `camDs`, `camDu` are `(lip - camera)` offsets in metres along `(s, u)` on the ring.
 */
export function evaluateRibbonSurface(
  feature: Pick<
    WaterfallFeature,
    'kind' | 'lipH' | 'dropM' | 'widthM' | 'chuteRunM' | 'flowDirS' | 'flowDirU'
  >,
  uNorm: number,
  vNorm: number,
  lipMinusCamS: number,
  lipMinusCamU: number,
  camH: number,
  radiusM: number,
): RibbonSurfaceSample {
  if (!feature || typeof feature !== 'object') {
    return {
      dsLocal: 0,
      duLocal: 0,
      h: 0,
      camRelPos: [0, 0, 0],
      normal: [0, 0, 1],
      arcM: 0,
    };
  }
  const safeDs = Number.isFinite(lipMinusCamS) ? lipMinusCamS : 0;
  const safeDu = Number.isFinite(lipMinusCamU) ? lipMinusCamU : 0;
  const safeCamH = Number.isFinite(camH) ? camH : 0;
  const safeRadiusM = Number.isFinite(radiusM) && radiusM > 0 ? radiusM : 1000;
  const safeU = Number.isFinite(uNorm) ? uNorm : 0;
  const safeV = Number.isFinite(vNorm) ? vNorm : 0;
  const safeLipH = Number.isFinite(feature.lipH) ? feature.lipH : 0;
  const dirS = Number.isFinite(feature.flowDirS) ? feature.flowDirS : 1;
  const dirU = Number.isFinite(feature.flowDirU) ? feature.flowDirU : 0;
  // Across tangent perpendicular to flow in local right-handed horizontal basis: (-dirU, dirS)
  const rightS = -dirU;
  const rightU = dirS;

  const p = evaluateRibbonProfile(feature, safeU, safeV);
  const epsU = 0.01;
  const epsV = 0.005;
  const pu = evaluateRibbonProfile(feature, Math.min(0.5, safeU + epsU), safeV);
  const pv = evaluateRibbonProfile(feature, safeU, Math.min(1.0, safeV + epsV));

  const duLocalDeltaForward = pu.forwardM - p.forwardM;
  const duLocalDeltaAcross = pu.acrossM - p.acrossM;
  const dU_s = dirS * duLocalDeltaForward + rightS * duLocalDeltaAcross;
  const dU_u = dirU * duLocalDeltaForward + rightU * duLocalDeltaAcross;
  const dU_h = pu.h - p.h;

  const dvLocalDeltaForward = pv.forwardM - p.forwardM;
  const dvLocalDeltaAcross = pv.acrossM - p.acrossM;
  const dV_s = dirS * dvLocalDeltaForward + rightS * dvLocalDeltaAcross;
  const dV_u = dirU * dvLocalDeltaForward + rightU * dvLocalDeltaAcross;
  const dV_h = pv.h - p.h;

  // Outward water-face normal: tangent_u x tangent_v points +forward / +up when flowing.
  const nxRaw = dU_u * dV_h - dU_h * dV_u;
  const nyRaw = dU_h * dV_s - dU_s * dV_h;
  const nzRaw = dU_s * dV_u - dU_u * dV_s;
  const nLen = Math.hypot(nxRaw, nyRaw, nzRaw) || 1;
  const nLocalS = nxRaw / nLen;
  const nLocalU = nyRaw / nLen;
  const nLocalH = nzRaw / nLen;

  const dsLocal = dirS * p.forwardM + rightS * p.acrossM;
  const duLocal = dirU * p.forwardM + rightU * p.acrossM;
  const dsTotal = safeDs + dsLocal;
  const duTotal = safeDu + duLocal;

  const camRelPos = cylinderCamRelPos(dsTotal, duTotal, p.h, safeCamH, safeRadiusM);
  const normal = cylinderRotateNormal(nLocalS, nLocalU, nLocalH, dsTotal, safeRadiusM);

  const arcM = safeV < 0 ? p.forwardM : Math.hypot(p.forwardM, Math.max(0, safeLipH - p.h));

  return {
    dsLocal,
    duLocal,
    h: p.h,
    camRelPos,
    normal,
    arcM,
  };
}
