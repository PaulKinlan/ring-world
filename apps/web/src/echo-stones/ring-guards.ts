import { floorMod, type RingPos, type RingSpec, TILE_BASE_M } from '@arcward/core';

/** Conservative seam margin (fraction of one Option B pair) around glass skylight bays. */
export const WEB_ECHO_STONE_OPTION_B_SEAM_MARGIN = 0.04;

/** Atmosphere density at or below which acoustic Echo-Stone propagation is silent (vacuum). */
export const WEB_ECHO_STONE_VACUUM_DENSITY_THRESHOLD = 0.005;

/**
 * Resolves O'Neill Option B land/window pair count (`3` for `bands: 6`, odd `bands: 3`, or
 * omitted/non-finite `bands` on `ends === 'caps'` + trimmed lowercase `oneill-banded-v1`),
 * returning `0` on open rings (`ends !== 'caps'`) and explicit Option A (`bands < 2`).
 */
export function resolveWebEchoStoneOptionBPairs(
  spec: Pick<RingSpec, 'ends' | 'bands' | 'generator'> | null | undefined,
): number {
  if (spec?.ends !== 'caps') return 0;
  const raw = spec.bands;
  if (typeof raw === 'number' && Number.isFinite(raw)) {
    if (raw < 2) return 0;
    const n = Math.floor(raw);
    return n % 2 === 0 ? Math.min(12, Math.floor(n / 2)) : Math.min(12, n);
  }
  const gen = typeof spec.generator === 'string' ? spec.generator.trim().toLowerCase() : '';
  return gen === 'oneill-banded-v1' ? 3 : 0;
}

/** Overflow-safe multi-tile wrap of `pos` into `[0, circumferenceM)`. */
export function wrapWebEchoStoneAbsS(
  pos: Pick<RingPos, 'ts0' | 's'>,
  circumferenceM: number,
): number {
  if (!Number.isFinite(circumferenceM) || circumferenceM <= 0) return 0;
  const ts0 = Number.isFinite(pos.ts0) ? pos.ts0 : 0;
  const s = Number.isFinite(pos.s) ? pos.s : 0;
  const raw = ts0 * TILE_BASE_M + s;
  if (Number.isFinite(raw)) {
    const w = floorMod(raw, circumferenceM);
    return w === 0 ? 0 : w;
  }
  const tilesAround = circumferenceM / TILE_BASE_M;
  if (!Number.isFinite(tilesAround) || tilesAround <= 0) return 0;
  const wrappedTs0 = floorMod(ts0, tilesAround);
  const wrappedS = floorMod(s, circumferenceM);
  const w = floorMod(wrappedTs0 * TILE_BASE_M + wrappedS, circumferenceM);
  return w === 0 ? 0 : w;
}

/** True when `pos` lies on an O'Neill Option B recessed glass window bay or seam margin. */
export function isWebEchoStonePosOnOptionBWindow(
  spec: Pick<RingSpec, 'circumferenceM' | 'ends' | 'bands' | 'generator'> | null | undefined,
  pos: Pick<RingPos, 'ts0' | 's'>,
  margin = WEB_ECHO_STONE_OPTION_B_SEAM_MARGIN,
): boolean {
  const pairs = resolveWebEchoStoneOptionBPairs(spec);
  if (pairs <= 0 || !spec || !Number.isFinite(spec.circumferenceM) || spec.circumferenceM <= 0) {
    return false;
  }
  const safeMargin = Number.isFinite(margin) ? Math.max(0, Math.min(0.2, margin)) : 0;
  const sAbs = wrapWebEchoStoneAbsS(pos, spec.circumferenceM);
  const phase = floorMod((sAbs / spec.circumferenceM) * pairs, 1);
  return phase >= 0.5 - safeMargin || phase < safeMargin;
}

/**
 * True when acoustic Echo-Stones cannot propagate on this ring: airless vacuum
 * (`atmosphere.density <= 0.005`) or `'wrecked'` hulk condition.
 */
export function isEchoStoneRingSilent(
  spec: Pick<RingSpec, 'atmosphere' | 'condition'> | null | undefined,
): boolean {
  if (!spec) return false;
  if (spec.condition === 'wrecked') return true;
  const rawDensity = spec.atmosphere?.density;
  if (typeof rawDensity === 'number' && Number.isFinite(rawDensity)) {
    return rawDensity <= WEB_ECHO_STONE_VACUUM_DENSITY_THRESHOLD;
  }
  return false;
}
