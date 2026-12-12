// Deterministic outer-hull underside surface height, material, grip, and outward normals
// (`hullSurface` / `hullSurfaceInto`, docs/tasks/worldgen-hull.md, design 60).
// Zero heap allocations per query on `hullSurfaceInto` and zero seam jump across `s = 0`.
import { floorMod, type RingPos, TILE_BASE_M } from '@arcward/core';
import { clamp, dsqrt, smoothstep } from '@arcward/detmath';
import type { RingContext } from '../context/ring-context.ts';
import { evalCoreHullSurfaceInto, wrappedDeltaSNormM } from './cells.ts';
import { evalHatchSuperCell, HULL_HATCH_RECESS_M } from './hatches.ts';
import {
  createHullSurfaceSample,
  getHullContext,
  HULL_HATCH_RADIUS_M,
  HULL_MATERIAL_IDS,
  type HullContext,
  type HullDetail,
  type HullSurfaceSample,
  isValidHullContext,
  normaliseHullTS,
  normalizeHullDetail,
} from './types.ts';
import { evalHullSurfaceWasmInto } from './wasm/runtime.ts';

const scratchNormCenter: [number, number, number] = [0, 0, 0];
const scratchNormS: [number, number, number] = [0, 0, 0];
const scratchProbeS = createHullSurfaceSample();
const scratchProbeU = createHullSurfaceSample();

function applyHatchCollarOverlay(
  ctx: RingContext,
  hctx: HullContext,
  nTs0: number,
  nS: number,
  sNorm: number,
  u: number,
  out: HullSurfaceSample,
): void {
  const absS = nTs0 * TILE_BASE_M + nS;
  const hx = Math.floor(absS / hctx.hatchCellSM);
  if (hx < 0 || hx >= hctx.hatchPeriodS) return;
  const hu = Math.floor(u / hctx.hatchCellUM);
  const hatch = evalHatchSuperCell(ctx, hctx, hx, hu);
  if (hatch === null) return;

  const hatchSNorm = floorMod((hatch.pos.ts0 + hatch.pos.s / TILE_BASE_M) * ctx.invTilesAround0, 1);
  const ds = wrappedDeltaSNormM(hatchSNorm, sNorm, ctx.spec.circumferenceM);
  const du = u - hatch.pos.u;
  const dist = dsqrt(ds * ds + du * du);
  const apronR = HULL_HATCH_RADIUS_M * 1.75;
  if (dist >= apronR) return;

  if (dist <= HULL_HATCH_RADIUS_M) {
    // Inside the circular airlock door well: flat recessed threshold (`HULL_HATCH_RECESS_M`).
    const ringGlow = smoothstep(HULL_HATCH_RADIUS_M * 0.72, HULL_HATCH_RADIUS_M * 0.94, dist);
    out.reliefM += HULL_HATCH_RECESS_M;
    out.heightM = out.datumM - out.reliefM;
    out.material = 'hatch';
    out.materialId = HULL_MATERIAL_IDS.hatch;
    out.roughness = 0.34;
    out.grip = 1.0;
    out.emissive = clamp(0.18 + ringGlow * 0.42, 0, 1);
    out.featureKind = 'hatch';
    return;
  }

  // Raised bolted lock-ring apron immediately outside the hatch door.
  const apronT = 1 - smoothstep(HULL_HATCH_RADIUS_M, apronR, dist);
  out.reliefM += apronT * 0.35;
  out.heightM = out.datumM - out.reliefM;
  if (apronT > 0.35) {
    out.material = 'hatch';
    out.materialId = HULL_MATERIAL_IDS.hatch;
    out.roughness = 0.38;
    out.grip = 1.0;
    out.emissive = clamp(apronT * 0.25, 0, 1);
    out.featureKind = 'hatch';
  }
}

function evalScalarHeightAt(
  ctx: RingContext,
  hctx: HullContext,
  nTs0: number,
  nS: number,
  sNorm: number,
  u: number,
  detail: 0 | 1 | 2,
  out: HullSurfaceSample,
): void {
  evalCoreHullSurfaceInto(ctx, hctx, nTs0, nS, sNorm, u, detail, out);
  if (detail >= 2 && out.material !== 'window-frame') {
    applyHatchCollarOverlay(ctx, hctx, nTs0, nS, sNorm, u, out);
  }
}

function evalHullSurfaceNormalizedTs(
  ctx: RingContext,
  hctx: HullContext,
  nTs0: number,
  nS: number,
  sNorm: number,
  safeU: number,
  dLevel: 0 | 1 | 2,
  out: HullSurfaceSample,
): HullSurfaceSample {
  evalScalarHeightAt(ctx, hctx, nTs0, nS, sNorm, safeU, dLevel, out);

  // Compute exact outward-pointing surface normal via seam-wrapped forward differences.
  // Surface is h(s, u) = datumM - reliefM(s, u); outward normal points in -h direction:
  // n = normalize( (d(heightM)/ds, d(heightM)/du, -1) ).
  const stepM = dLevel === 0 ? 4 : dLevel === 1 ? 1.5 : 0.5;
  normaliseHullTS(ctx.tilesAround0, ctx.invTilesAround0, nTs0, nS + stepM, scratchNormS);
  evalScalarHeightAt(
    ctx,
    hctx,
    scratchNormS[0],
    scratchNormS[1],
    scratchNormS[2],
    safeU,
    dLevel,
    scratchProbeS,
  );
  const uProbe = safeU + stepM <= ctx.halfWidthM ? safeU + stepM : safeU - stepM;
  const uSign = uProbe >= safeU ? 1 : -1;
  evalScalarHeightAt(ctx, hctx, nTs0, nS, sNorm, uProbe, dLevel, scratchProbeU);

  const dhds = (scratchProbeS.heightM - out.heightM) / stepM;
  const dhdu = ((scratchProbeU.heightM - out.heightM) / stepM) * uSign;
  const invLen = 1 / dsqrt(dhds * dhds + dhdu * dhdu + 1);
  out.normalS = dhds * invLen;
  out.normalU = dhdu * invLen;
  out.normalH = -invLen;
  return out;
}

/**
 * Pure-TypeScript reference implementation of `hullSurfaceInto` (workerd fallback & 0-ULP oracle).
 */
export function hullSurfaceIntoTs(
  ctx: RingContext,
  pos: Pick<RingPos, 'ts0' | 's' | 'u'> & { readonly h?: number },
  detail: HullDetail | undefined,
  out: HullSurfaceSample,
): HullSurfaceSample {
  if (!isValidHullContext(ctx)) {
    out.datumM = -520;
    out.reliefM = 0;
    out.heightM = -520;
    out.normalS = 0;
    out.normalU = 0;
    out.normalH = -1;
    out.material = 'plate';
    out.materialId = HULL_MATERIAL_IDS.plate;
    out.roughness = 0.62;
    out.grip = 1;
    out.emissive = 0;
    out.featureKind = null;
    return out;
  }

  const dLevel = normalizeHullDetail(detail);
  const hctx = getHullContext(ctx);
  const rawTs0 = pos && Number.isFinite(pos.ts0) ? pos.ts0 : 0;
  const rawS = pos && Number.isFinite(pos.s) ? pos.s : 0;
  const rawU = pos && Number.isFinite(pos.u) ? pos.u : 0;
  const safeU = clamp(rawU, -ctx.halfWidthM, ctx.halfWidthM);

  normaliseHullTS(ctx.tilesAround0, ctx.invTilesAround0, rawTs0, rawS, scratchNormCenter);
  return evalHullSurfaceNormalizedTs(
    ctx,
    hctx,
    scratchNormCenter[0],
    scratchNormCenter[1],
    scratchNormCenter[2],
    safeU,
    dLevel,
    out,
  );
}

/**
 * Evaluates the underside hull surface at `pos` into caller-owned `out` with zero heap allocations.
 * `detail`: `'coarse'` (`0`), `'medium'` (`1`), or `'fine'` (`2`, default).
 */
export function hullSurfaceInto(
  ctx: RingContext,
  pos: Pick<RingPos, 'ts0' | 's' | 'u'> & { readonly h?: number },
  detail: HullDetail | undefined,
  out: HullSurfaceSample,
): HullSurfaceSample {
  if (!isValidHullContext(ctx)) {
    out.datumM = -520;
    out.reliefM = 0;
    out.heightM = -520;
    out.normalS = 0;
    out.normalU = 0;
    out.normalH = -1;
    out.material = 'plate';
    out.materialId = HULL_MATERIAL_IDS.plate;
    out.roughness = 0.62;
    out.grip = 1;
    out.emissive = 0;
    out.featureKind = null;
    return out;
  }

  const dLevel = normalizeHullDetail(detail);
  const hctx = getHullContext(ctx);
  const rawTs0 = pos && Number.isFinite(pos.ts0) ? pos.ts0 : 0;
  const rawS = pos && Number.isFinite(pos.s) ? pos.s : 0;
  const rawU = pos && Number.isFinite(pos.u) ? pos.u : 0;
  const safeU = clamp(rawU, -ctx.halfWidthM, ctx.halfWidthM);

  normaliseHullTS(ctx.tilesAround0, ctx.invTilesAround0, rawTs0, rawS, scratchNormCenter);
  const nTs0 = scratchNormCenter[0];
  const nS = scratchNormCenter[1];
  const sNorm = scratchNormCenter[2];

  if (evalHullSurfaceWasmInto(ctx, hctx, nTs0, nS, sNorm, safeU, dLevel, out)) {
    return out;
  }
  return evalHullSurfaceNormalizedTs(ctx, hctx, nTs0, nS, sNorm, safeU, dLevel, out);
}

/**
 * Evaluates the underside hull surface at `pos` (`detail` defaults to `'fine'`) and returns a fresh
 * `HullSurfaceSample`. Prefer `hullSurfaceInto` inside hot sim/render loops.
 */
export function hullSurface(
  ctx: RingContext,
  pos: Pick<RingPos, 'ts0' | 's' | 'u'> & { readonly h?: number },
  detail: HullDetail = 'fine',
): HullSurfaceSample {
  return hullSurfaceInto(ctx, pos, detail, createHullSurfaceSample());
}
