// Does this page start on low quality? (decision 2026-12-11-flags-on-as-much-as-possible)
// Features turned on by default without a real-GPU measurement stay off where frames are
// scarcest: phones, `?q=low`, and players who took the lighter-graphics offer. This asks
// the same three questions the quality code asks later in `configure` (mobile-quality-tier,
// lighter-graphics-offer), early enough to choose the default flags. An explicit
// `?flags=<name>` still switches anything on anywhere.
import type { Quality, QualityPreset } from '@arcward/core';
import { loadOfferMemory, rememberedStartQuality } from '../perf-offer/memory.ts';

export interface LowStartEnv {
  /** `(pointer: coarse)`: phones and tablets. */
  readonly coarsePointer: boolean;
  /** Where the lighter-graphics answer is remembered; null when storage is blocked. */
  readonly storage: Pick<Storage, 'getItem'> | null;
  readonly nowMs: number;
}

export interface LowStartQualityOptions {
  /** Programmatic legacy quality override passed to `startSkeleton` / `startApp` (`opts.quality`). */
  readonly quality?: Quality;
  /** Programmatic 4-tier quality preset override passed to `startSkeleton` / `startApp` (`opts.preset`). */
  readonly preset?: QualityPreset;
}

/** Reads the environment from the browser; safe where `matchMedia` or storage is missing. */
export function browserLowStartEnv(): LowStartEnv {
  let coarsePointer = false;
  try {
    coarsePointer = globalThis.matchMedia?.('(pointer: coarse)')?.matches === true;
  } catch {
    coarsePointer = false;
  }
  let storage: Storage | null = null;
  try {
    storage = globalThis.localStorage ?? null;
  } catch {
    storage = null;
  }
  return { coarsePointer, storage, nowMs: Date.now() };
}

/**
 * True when the page will start on low quality: programmatic `preset: 'low'` / `quality: 'low'`,
 * `?q=low` or `?quality=low`, the `mobile-quality-tier` flag in the link, a coarse pointer, or a
 * remembered "use lighter graphics". Any explicit non-low preset/quality override or `?q=` wins.
 */
export function startsOnLowQuality(
  search: string,
  requested: ReadonlySet<string>,
  env: LowStartEnv = browserLowStartEnv(),
  opts?: LowStartQualityOptions,
): boolean {
  if (opts?.preset !== undefined) return opts.preset === 'low';
  if (opts?.quality !== undefined) return opts.quality === 'low';
  const safeSearch = typeof search === 'string' ? search : '';
  let q: string | null = null;
  let qualityParam: string | null = null;
  try {
    const params = new URLSearchParams(safeSearch);
    q = params.get('q')?.trim().toLowerCase() ?? null;
    qualityParam = params.get('quality')?.trim().toLowerCase() ?? null;
  } catch {
    q = null;
    qualityParam = null;
  }
  if (q === 'low') return true;
  if (q !== null && q !== '') return false;
  if (qualityParam === 'low') return true;
  if (qualityParam !== null && qualityParam !== '') return false;
  if (requested.has('mobile-quality-tier')) return true;
  if (env.coarsePointer && !requested.has('no-mobile-quality-tier')) return true;
  return rememberedStartQuality(loadOfferMemory(env.storage, env.nowMs), safeSearch) === 'low';
}
