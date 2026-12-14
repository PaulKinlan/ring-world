// Does this page start on low quality? (decision 2026-12-11-flags-on-as-much-as-possible)
// Features turned on by default without a real-GPU measurement stay off where frames are
// scarcest: phones, `?q=low`, and players who took the lighter-graphics offer. This asks
// the same three questions the quality code asks later in `configure` (mobile-quality-tier,
// lighter-graphics-offer), early enough to choose the default flags. An explicit
// `?flags=<name>` still switches anything on anywhere.
import type { Quality, QualityPreset } from '@arcward/core';
import { loadOfferMemory, rememberedStartQuality } from '../perf-offer/memory.ts';

const MOBILE_UA_RE = /\b(iphone|ipad|ipod|android|mobile)\b/i;
const SAVED_QUALITY_PRESET_KEY = 'arcward.quality-preset.v1';

export interface LowStartEnv {
  /** `(pointer: coarse)`: phones and tablets. */
  readonly coarsePointer: boolean;
  /** Navigator userAgent string for tablet / mobile-UA detection (#6297). */
  readonly userAgent?: string;
  /** Navigator platform string for iPadOS desktop-site detection (#6297). */
  readonly platform?: string;
  /** Touch point count for iPadOS desktop-site detection (`MacIntel` + `maxTouchPoints > 1`). */
  readonly maxTouchPoints?: number;
  /** Software fallback adapter flag when known synchronously (#6297). */
  readonly isFallbackAdapter?: boolean;
  /** Where the lighter-graphics / preset answer is remembered; null when storage is blocked. */
  readonly storage: Pick<Storage, 'getItem'> | null;
  readonly nowMs: number;
}

export interface LowStartQualityOptions {
  /** Programmatic legacy quality override passed to `startSkeleton` / `startApp` (`opts.quality`). */
  readonly quality?: Quality;
  /** Programmatic 4-tier quality preset override passed to `startSkeleton` / `startApp` (`opts.preset`). */
  readonly preset?: QualityPreset;
}

function isIpadDesktopMode(
  platform: string | undefined,
  userAgent: string | undefined,
  maxTouchPoints: number | undefined,
): boolean {
  if (
    typeof maxTouchPoints !== 'number' ||
    !Number.isFinite(maxTouchPoints) ||
    maxTouchPoints <= 1
  ) {
    return false;
  }
  const p = typeof platform === 'string' ? platform.trim().toLowerCase() : '';
  const ua = typeof userAgent === 'string' ? userAgent.trim().toLowerCase() : '';
  return p.includes('mac') || ua.includes('macintosh') || ua.includes('mac os');
}

function readSavedQualityPreset(
  storage: Pick<Storage, 'getItem'> | null | undefined,
): string | null {
  try {
    const raw = storage?.getItem(SAVED_QUALITY_PRESET_KEY)?.trim().toLowerCase() ?? null;
    if (raw === 'low' || raw === 'medium' || raw === 'high' || raw === 'ultra') return raw;
    return null;
  } catch {
    return null;
  }
}

/** Reads the environment from the browser; safe where `matchMedia`, `navigator`, or storage is missing. */
export function browserLowStartEnv(): LowStartEnv {
  let coarsePointer = false;
  try {
    coarsePointer = globalThis.matchMedia?.('(pointer: coarse)')?.matches === true;
  } catch {
    coarsePointer = false;
  }
  let userAgent = '';
  let platform = '';
  let maxTouchPoints = 0;
  try {
    const nav = globalThis.navigator as
      | { userAgent?: string; platform?: string; maxTouchPoints?: number }
      | undefined;
    userAgent = typeof nav?.userAgent === 'string' ? nav.userAgent : '';
    platform = typeof nav?.platform === 'string' ? nav.platform : '';
    if (typeof nav?.maxTouchPoints === 'number' && Number.isFinite(nav.maxTouchPoints)) {
      maxTouchPoints = nav.maxTouchPoints;
    }
  } catch {
    userAgent = '';
    platform = '';
    maxTouchPoints = 0;
  }
  let storage: Storage | null = null;
  try {
    storage = globalThis.localStorage ?? null;
  } catch {
    storage = null;
  }
  return { coarsePointer, userAgent, platform, maxTouchPoints, storage, nowMs: Date.now() };
}

/**
 * True when the page will start on low quality: programmatic `preset: 'low'` / `quality: 'low'`,
 * `?q=low` or `?quality=low`, saved Options `'low'` preset, the `mobile-quality-tier` flag in the
 * link, a mobile/tablet UA or coarse pointer or software fallback adapter, or a remembered "use
 * lighter graphics". Any explicit non-low preset/quality override, saved non-low tier, or `?q=` wins.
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
  const savedPreset = readSavedQualityPreset(env?.storage);
  if (savedPreset === 'low') return true;
  if (savedPreset !== null) return false;
  if (requested.has('mobile-quality-tier')) return true;
  const ua = typeof env?.userAgent === 'string' ? env.userAgent : '';
  const mobileLike =
    Boolean(env?.coarsePointer) ||
    MOBILE_UA_RE.test(ua) ||
    isIpadDesktopMode(env?.platform, ua, env?.maxTouchPoints) ||
    env?.isFallbackAdapter === true;
  if (mobileLike && !requested.has('no-mobile-quality-tier')) return true;
  return (
    rememberedStartQuality(loadOfferMemory(env?.storage ?? null, env?.nowMs ?? 0), safeSearch) ===
    'low'
  );
}
