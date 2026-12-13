import { absS, type RingPos, type RingSpec } from '@arcward/core';

export function clamp01(value: number): number {
  if (!Number.isFinite(value) || value <= 0) return 0;
  return Math.min(value, 1);
}

/**
 * Returns true when circumferential coordinate `worldS` lies on an O'Neill Option B glass window
 * strip (`ends === 'caps' && bands >= 2`), handling both even (`6`) and odd (`3`) band counts
 * identically to `packages/render/src/sky/oneill.ts`.
 */
export function isWorldSInOptionBWindow(
  spec: Pick<RingSpec, 'ends' | 'bands' | 'circumferenceM'> | null | undefined,
  worldS: number,
): boolean {
  if (
    !Number.isFinite(worldS) ||
    spec?.ends !== 'caps' ||
    typeof spec.bands !== 'number' ||
    !Number.isFinite(spec.bands) ||
    spec.bands < 2 ||
    typeof spec.circumferenceM !== 'number' ||
    !Number.isFinite(spec.circumferenceM) ||
    spec.circumferenceM <= 0
  ) {
    return false;
  }
  const circ = spec.circumferenceM;
  const wrappedS = ((worldS % circ) + circ) % circ;
  const n = Math.floor(spec.bands);
  const stripCount = n % 2 === 0 ? n : n * 2;
  const stripIndex = Math.floor((wrappedS / circ) * stripCount) % stripCount;
  return stripIndex % 2 === 1;
}

/** Returns true when `pos` lies over an O'Neill Option B transparent window strip (`ends === 'caps' && bands >= 2`). */
export function isPoseInOptionBWindow(
  spec: Pick<RingSpec, 'ends' | 'bands' | 'circumferenceM'> | null | undefined,
  pos: RingPos | null | undefined,
): boolean {
  if (!pos) return false;
  return isWorldSInOptionBWindow(spec, absS(pos));
}

export function ringSpecSeedUint32(
  spec: Pick<RingSpec, 'seed'> | null | undefined,
  fallback: number,
): number {
  const rawSeed: unknown = spec?.seed;
  if (typeof rawSeed === 'bigint') {
    return Number(BigInt.asUintN(32, rawSeed)) >>> 0 || fallback;
  }
  if (typeof rawSeed === 'number' && Number.isFinite(rawSeed)) {
    return rawSeed >>> 0 || fallback;
  }
  if (typeof rawSeed === 'string' && rawSeed.length > 0) {
    let h = 2166136261;
    for (let i = 0; i < rawSeed.length; i++) {
      h ^= rawSeed.charCodeAt(i);
      h = Math.imul(h, 16777619);
    }
    return h >>> 0 || fallback;
  }
  return fallback;
}

/**
 * Resolves total alternating strips (`bandPairs * 2`) for an O'Neill Option B cylinder
 * (`ends === 'caps'`), treating omitted `bands` on `oneill-banded-v1` (which `generate.ts`
 * omits at default) as `6` (3 land + 3 window) and odd `bands >= 2` as `bands * 2` total strips.
 */
export function resolveOptionBStripCount(
  spec: Pick<RingSpec, 'ends' | 'bands' | 'generator'> | null | undefined,
): number {
  if (spec?.ends !== 'caps') return 0;
  const raw = spec.bands === undefined && spec.generator === 'oneill-banded-v1' ? 6 : spec.bands;
  if (typeof raw !== 'number' || !Number.isFinite(raw) || raw < 2) return 0;
  const n = Math.floor(raw);
  return n % 2 === 0 ? n : n * 2;
}

export function isPoseInOptionBSkylightWindow(
  spec: Pick<RingSpec, 'ends' | 'bands' | 'circumferenceM' | 'generator'> | null | undefined,
  pos: RingPos | null | undefined,
): boolean {
  if (!spec || !pos) return false;
  const stripCount = resolveOptionBStripCount(spec);
  if (stripCount < 2) return false;
  return isPoseInOptionBWindow(
    { ends: 'caps', bands: stripCount, circumferenceM: spec.circumferenceM },
    pos,
  );
}
