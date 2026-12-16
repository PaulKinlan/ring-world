// Bounded local terrain gradient sampling (`dh/ds`, `dh/du`) for terrestrial fauna only (#6522).
// Shared by `materialize.ts`, pure-TS `steering-ts.ts`, and `wasm/index.ts` so TS and WASM
// paths stay bit-exact (`0-ULP`) with zero per-frame allocations and zero airborne/aquatic probes.
import { floorMod, type Ground, TILE_BASE_M } from '@arcward/core';
import type { FaunaBodyPlan } from '@arcward/worldgen';
import { FAUNA_MAX_GROUND_SLOPE, FAUNA_SLOPE_PROBE_M, type FaunaCreatureBuffer } from './types.ts';

const MAX_SLOPE_SQ = FAUNA_MAX_GROUND_SLOPE * FAUNA_MAX_GROUND_SLOPE;

/**
 * True for land-bound terrestrial/ground-following body plans (`grazer`, `burrower`, `construct`).
 * Strictly false for airborne (`glider`) and aquatic (`shoaler`) plans so they stay unchanged.
 */
export function isTerrestrialFaunaPlan(bodyPlan: FaunaBodyPlan): boolean {
  return bodyPlan === 'grazer' || bodyPlan === 'burrower' || bodyPlan === 'construct';
}

/**
 * Samples a ring-seam-safe, rim-clamped, radially bounded local ground gradient `(dh/ds, dh/du)`
 * around `(ts0, s, u)` reusing the already-queried `centerH`, writing `0, 0` on nonfinite samples,
 * water-clamped shorelines, or missing ground. Performs zero heap allocations.
 */
export function sampleTerrestrialGroundSlopeInto(
  ground: Ground | null,
  ts0: number,
  s: number,
  u: number,
  centerH: number,
  waterRefM: number,
  tilesAround0: number,
  maxU: number,
  outSlopeS: Float32Array | undefined,
  outSlopeU: Float32Array | undefined,
  idx: number,
): void {
  if (!outSlopeS || !outSlopeU || idx < 0 || idx >= outSlopeS.length || idx >= outSlopeU.length) {
    return;
  }
  if (
    !ground ||
    !Number.isFinite(centerH) ||
    centerH <= waterRefM ||
    !Number.isFinite(ts0) ||
    !Number.isFinite(s) ||
    !Number.isFinite(u) ||
    !Number.isFinite(tilesAround0) ||
    tilesAround0 <= 0
  ) {
    outSlopeS[idx] = 0;
    outSlopeU[idx] = 0;
    return;
  }

  const step = FAUNA_SLOPE_PROBE_M;
  let probeTs0 = ts0;
  let probeS = s + step;
  if (probeS >= TILE_BASE_M) {
    probeS -= TILE_BASE_M;
    const nextTs0 = probeTs0 + 1;
    probeTs0 = nextTs0 >= 0 && nextTs0 < tilesAround0 ? nextTs0 : floorMod(nextTs0, tilesAround0);
  }
  const safeMaxU = Number.isFinite(maxU) && maxU > 0 ? maxU : 1e6;
  const duStep = u + step > safeMaxU ? -step : step;

  const hs = ground.heightAt(probeTs0, probeS, u);
  const hu = ground.heightAt(ts0, s, u + duStep);
  if (!Number.isFinite(hs) || !Number.isFinite(hu)) {
    outSlopeS[idx] = 0;
    outSlopeU[idx] = 0;
    return;
  }

  const hsDry = Math.max(hs, waterRefM);
  const huDry = Math.max(hu, waterRefM);
  let gs = (hsDry - centerH) / step;
  let gu = (huDry - centerH) / duStep;
  if (!Number.isFinite(gs) || !Number.isFinite(gu)) {
    outSlopeS[idx] = 0;
    outSlopeU[idx] = 0;
    return;
  }

  const magSq = gs * gs + gu * gu;
  if (magSq > MAX_SLOPE_SQ) {
    const scale = FAUNA_MAX_GROUND_SLOPE / Math.sqrt(magSq);
    gs *= scale;
    gu *= scale;
  }
  const fS = Math.fround(gs);
  const fU = Math.fround(gu);
  outSlopeS[idx] = fS === 0 ? 0 : fS;
  outSlopeU[idx] = fU === 0 ? 0 : fU;
}

/** Zeroes active slots `[0 .. count - 1]` of optional slope buffers without touching unused tails. */
export function clearGroundSlopeRange(buf: FaunaCreatureBuffer, count: number): void {
  const sArr = buf.groundSlopeS;
  const uArr = buf.groundSlopeU;
  if (!sArr || !uArr || count <= 0) return;
  const n = Math.min(count, sArr.length, uArr.length);
  sArr.fill(0, 0, n);
  uArr.fill(0, 0, n);
}
