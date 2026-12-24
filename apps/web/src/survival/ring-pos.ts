// Position guards shared by survival and the surface sampler. Free of `@arcward/sim` and
// `@arcward/worldgen`, so phones can load them without the rest of survival (#7569).
import { deltaPosS, floorMod, type RingPos, TILE_BASE_M } from '@arcward/core';

export function isFinitePos(pos: RingPos | null | undefined): pos is RingPos {
  return (
    pos != null &&
    typeof pos === 'object' &&
    Number.isFinite(pos.ts0) &&
    Number.isFinite(pos.s) &&
    Number.isFinite(pos.u) &&
    Number.isFinite(pos.h)
  );
}

export function wrapAbsS(pos: Readonly<RingPos>, circumferenceM: number): number {
  const safeS = Number.isFinite(pos.s) ? pos.s : 0;
  const safeTs0 = Number.isFinite(pos.ts0) ? pos.ts0 : 0;
  if (!Number.isFinite(circumferenceM) || circumferenceM <= 0) {
    return safeTs0 * TILE_BASE_M + safeS;
  }
  const tsMod = floorMod(safeTs0, circumferenceM / TILE_BASE_M);
  return floorMod(tsMod * TILE_BASE_M + safeS, circumferenceM);
}

export function safeDeltaS(
  a: Readonly<RingPos>,
  b: Readonly<RingPos>,
  circumferenceM: number,
): number {
  if (!Number.isFinite(circumferenceM) || circumferenceM <= 0) return 0;
  try {
    const direct = deltaPosS(a, b, circumferenceM);
    if (Number.isFinite(direct)) return direct;
  } catch {
    // Fallback to modular difference across non-quantized test ring circumferences.
  }
  const sa = wrapAbsS(a, circumferenceM);
  const sb = wrapAbsS(b, circumferenceM);
  const half = circumferenceM * 0.5;
  let d = sb - sa;
  if (d > half) d -= circumferenceM;
  else if (d < -half) d += circumferenceM;
  return Number.isFinite(d) ? d : 0;
}
