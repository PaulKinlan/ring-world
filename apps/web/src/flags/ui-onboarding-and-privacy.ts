// ?flags=ui-onboarding-and-privacy: mounts @arcward/ui (including first-run telemetry
// notice, contextual onboarding hints, and survey reticle) over the walking skeleton.
// Keeps heavy runtime dependencies (`@arcward/ui`, `@arcward/light`, `@arcward/ringspec`,
// `perf-profiler/*`, `hud/*`, `integration/*`, `share/api`) behind a lazy `import()` into
// `../ui/onboarding-boot.ts` so the cold-boot static entry chunk stays lean (Refs #4765).
import {
  isQualityPreset,
  QUALITY_PRESET_BASE,
  type Quality,
  type QualityPreset,
} from '@arcward/core';
import { parseQualityParam } from '../quality.ts';
import type { FeatureFlag } from '../skeleton/flags.ts';
import { mountLazyFlag } from '../skeleton/frame-yield.ts';
import { reportLazyImportError } from '../skeleton/stale-chunk.ts';

export const FRESH_NAV_KEY = 'arcward.ui.freshNav';
/** Matches `MIN_SPEED_LOG10`, `MAX_SPEED_LOG10`, and `NOTCHES_PER_DECADE` in `@arcward/sim` (`packages/sim/src/fly/fly.ts`), inlined to keep `@arcward/sim` and `@arcward/worldgen` off the cold-boot main thread. */
export const UI_MIN_SPEED_LOG10 = 0;
export const UI_MAX_SPEED_LOG10 = 6;
export const UI_NOTCHES_PER_DECADE = 4;

let pendingArrival: 'fresh' | 'shared' | undefined;

/**
 * Builds the destination URL for in-app navigation (class switch / "New world"), preserving
 * active `?telemetry=off|on` and `?q=low|high` query parameters unless overridden by `path`.
 */
export function buildNavigationUrl(path: string, currentSearch: string, origin: string): string {
  const dest = new URL(path, origin);
  const params = new URLSearchParams(currentSearch);
  const keptTelemetry = params.get('telemetry');
  if ((keptTelemetry === 'off' || keptTelemetry === 'on') && !dest.searchParams.has('telemetry')) {
    dest.searchParams.set('telemetry', keptTelemetry);
  }
  const keptQuality = parseQualityParam(currentSearch);
  if (keptQuality !== undefined && !dest.searchParams.has('q')) {
    dest.searchParams.set('q', keptQuality);
  }
  if (params.get('tour') === '1' && !dest.searchParams.has('tour')) {
    dest.searchParams.set('tour', '1');
  }
  return `${dest.pathname}${dest.search}${dest.hash}`;
}

/**
 * Classifies arrival before boot rewrites `/`: home page `/` and in-app "New world" /
 * class-change navigations are fresh starts; direct `/r/<ring>` links (with or without
 * a sector) are shared arrivals (docs/design/31-onboarding.md).
 */
function detectArrival(pathname: string): 'fresh' | 'shared' {
  if (pathname === '/' || pathname === '') return 'fresh';
  try {
    const expected = sessionStorage.getItem(FRESH_NAV_KEY);
    if (expected !== null) {
      sessionStorage.removeItem(FRESH_NAV_KEY);
      if (expected === pathname) return 'fresh';
    }
  } catch {
    // Ignore blocked storage.
  }
  return 'shared';
}

export const FOUR_TIER_QUALITY_FLAG = 'four-tier-quality';

interface FourTierAppLike {
  readonly flags?: readonly string[];
  readonly address?: { readonly flags?: readonly string[] };
  readonly qualityPreset?: unknown;
  setQualityPreset?(preset: QualityPreset): void;
  setQuality?(quality: Quality): void;
}

/**
 * Exposes `setQualityPreset` & `initialQualityPreset` to `@arcward/ui` ONLY when
 * `?flags=four-tier-quality` is active on `app`, preserving bare `/` 2-button Low/High
 * behavior while compiling cleanly regardless of PR #4654 merge order (#4603).
 */
export function fourTierQualityUiBridge(app: unknown): {
  readonly isActive: boolean;
  readonly initialQualityPreset?: QualityPreset;
  readonly api: { setQualityPreset?: (preset: QualityPreset) => void };
} {
  if (!app || typeof app !== 'object') {
    return { isActive: false, api: {} };
  }
  const a = app as FourTierAppLike;
  const active =
    (Array.isArray(a.flags) && a.flags.includes(FOUR_TIER_QUALITY_FLAG)) ||
    (Array.isArray(a.address?.flags) && a.address.flags.includes(FOUR_TIER_QUALITY_FLAG));
  if (!active) {
    return { isActive: false, api: {} };
  }
  const initialQualityPreset =
    'qualityPreset' in a && isQualityPreset(a.qualityPreset) ? a.qualityPreset : undefined;
  return {
    isActive: true,
    ...(initialQualityPreset !== undefined ? { initialQualityPreset } : {}),
    api: {
      setQualityPreset(preset: QualityPreset) {
        if (!isQualityPreset(preset)) return;
        if ('setQualityPreset' in a && typeof a.setQualityPreset === 'function') {
          a.setQualityPreset(preset);
        } else {
          a.setQuality?.(QUALITY_PRESET_BASE[preset]);
        }
      },
    },
  };
}

const flag: FeatureFlag = {
  name: 'ui-onboarding-and-privacy',
  defaults: { group: 'core', order: 0 },
  task: 'ui-onboarding-and-privacy',
  hub: {
    label: 'Onboarding & Privacy',
    milestone: 'm5-survival-inventory',
    description: 'Calm Arcward overlay with arrival hints, reticle & telemetry notice.',
  },
  turnsOn: 'Arcward overlay with onboarding hints, survey reticle and telemetry notice',
  replacesSkeletonHud: true,
  configure(opts) {
    const loc = opts.location ?? globalThis.location;
    pendingArrival = detectArrival(loc?.pathname ?? '');
    if (new URLSearchParams(loc?.search ?? '').get('tour') === '1') {
      try {
        sessionStorage.setItem('arcward.ui.tour', '1');
      } catch {
        // Ignore blocked storage.
      }
    }
  },
  apply(app) {
    if (!app.spec) return undefined;
    const arrival = pendingArrival ?? detectArrival(globalThis.location?.pathname ?? '');
    pendingArrival = undefined;
    let stopped = false;
    let teardown: (() => void) | undefined;

    mountLazyFlag(
      () => import('../ui/onboarding-boot.ts'),
      ({ mountOnboardingUi }) => {
        if (stopped) return;
        teardown = mountOnboardingUi(app, arrival, () => stopped);
      },
      {
        isStopped: () => stopped,
        onError: (e) => {
          reportLazyImportError(e, 'flag.apply:ui-onboarding-and-privacy', {
            kind: 'flag.apply',
            flag: 'ui-onboarding-and-privacy',
          });
        },
      },
    );

    return () => {
      stopped = true;
      const run = teardown;
      teardown = undefined;
      run?.();
    };
  },
};

export default flag;
