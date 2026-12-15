// Pure ring-coordinate and O'Neill Option B band helpers shared by `audio/soundscape-params.ts`
// and `audio/world-probe.ts` (#6645). Keeps the full 532-line acoustic terrain/water worker
// prober (`world-probe.ts`) out of main-thread `boot-features`.
import { type RingSpec, TILE_BASE_M } from '@arcward/core';

const DEFAULT_ONEILL_BANDED_PAIRS = 3;

/**
 * Resolves the active alternating land/window pair count for an O'Neill Option B cylinder
 * (matching `@arcward/worldgen` `resolveCylinderBandPairs` bit-for-bit without importing worldgen):
 * - Open rings (`ends !== 'caps'`): `0`.
 * - Even `bands >= 2` (e.g. `bands: 6` = 3L+3W): `bands / 2` pairs (`3`).
 * - Odd `bands >= 3` (legacy pair count, e.g. `bands: 3`): `bands` pairs (`3`), clamped to `1..12`.
 * - `generator === 'oneill-banded-v1'` with omitted/`<= 1` bands: defaults to `3` pairs.
 */
export function resolveOneillOptionBWindowPairs(
  spec: Pick<RingSpec, 'ends' | 'bands' | 'generator'> | null | undefined,
): number {
  if (!spec || typeof spec !== 'object' || Array.isArray(spec) || spec.ends !== 'caps') return 0;
  const raw = spec.bands;
  const isBandedGen =
    typeof spec.generator === 'string' &&
    spec.generator.trim().toLowerCase() === 'oneill-banded-v1';
  if (typeof raw === 'number' && Number.isFinite(raw)) {
    const n = Math.floor(raw);
    if (n <= 1) return isBandedGen ? DEFAULT_ONEILL_BANDED_PAIRS : 0;
    const pairs = n % 2 === 0 ? n / 2 : n;
    return Math.min(12, Math.max(1, pairs));
  }
  return isBandedGen ? DEFAULT_ONEILL_BANDED_PAIRS : 0;
}

/**
 * True when normalized circumferential coordinate `sNorm` in `[0, 1)` lies on a transparent
 * structural glass strip (`phase >= 0.5`) of an O'Neill Option B cylinder.
 */
export function isOneillOptionBWindowStrip(
  spec: Pick<RingSpec, 'ends' | 'bands' | 'generator'> | null | undefined,
  sNorm: number,
): boolean {
  const pairs = resolveOneillOptionBWindowPairs(spec);
  if (pairs <= 0 || !Number.isFinite(sNorm)) return false;
  const wrapped = ((sNorm % 1) + 1) % 1;
  const phase = (((wrapped * pairs) % 1) + 1) % 1;
  return phase >= 0.5;
}

/** Normalizes `(ts0, s)` into `[0, 1)` around `circM` without overflow on huge ring scales. */
export function safeSNorm(ts0: number, s: number, circM: number): number {
  if (!Number.isFinite(circM) || circM <= 0) return 0;
  const raw = ts0 * TILE_BASE_M + s;
  if (Number.isFinite(raw)) {
    const n = (((raw / circM) % 1) + 1) % 1;
    return n >= 1 || !Number.isFinite(n) ? 0 : n;
  }
  const tiles = circM / TILE_BASE_M;
  const wrappedTs0 = ((ts0 % tiles) + tiles) % tiles;
  const wrappedS = ((s % circM) + circM) % circM;
  const n = ((((wrappedTs0 * TILE_BASE_M + wrappedS) / circM) % 1) + 1) % 1;
  return n >= 1 || !Number.isFinite(n) ? 0 : n;
}
