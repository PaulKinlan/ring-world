// Does this page start on low quality? (decision 2026-12-11-flags-on-as-much-as-possible)
// Features turned on by default without a real-GPU measurement stay off where frames are
// scarcest: phones, `?q=low`, and players who took the lighter-graphics offer. This asks
// the same three questions the quality code asks later in `configure` (mobile-quality-tier,
// lighter-graphics-offer), early enough to choose the default flags. An explicit
// `?flags=<name>` still switches anything on anywhere.
import { loadOfferMemory, rememberedStartQuality } from '../perf-offer/memory.ts';

export interface LowStartEnv {
  /** `(pointer: coarse)`: phones and tablets. */
  readonly coarsePointer: boolean;
  /** Where the lighter-graphics answer is remembered; null when storage is blocked. */
  readonly storage: Pick<Storage, 'getItem'> | null;
  readonly nowMs: number;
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
 * True when the page will start on low quality: `?q=low`, the `mobile-quality-tier` flag
 * in the link, a coarse pointer, or a remembered "use lighter graphics". Any other `?q=`
 * is the player's explicit choice and wins.
 */
export function startsOnLowQuality(
  search: string,
  requested: ReadonlySet<string>,
  env: LowStartEnv = browserLowStartEnv(),
): boolean {
  const safeSearch = typeof search === 'string' ? search : '';
  let q: string | null = null;
  try {
    q = new URLSearchParams(safeSearch).get('q');
  } catch {
    q = null;
  }
  if (q === 'low') return true;
  if (q !== null && q !== '') return false;
  if (requested.has('mobile-quality-tier')) return true;
  if (env.coarsePointer && !requested.has('no-mobile-quality-tier')) return true;
  return rememberedStartQuality(loadOfferMemory(env.storage, env.nowMs), safeSearch) === 'low';
}
