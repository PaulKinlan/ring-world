import type { AppOptions } from '../../app.ts';
import { parseQualityParam } from '../../quality.ts';

export const FRESH_NAV_KEY = 'arcward.ui.freshNav';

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

export function configureArrival(opts: AppOptions): undefined {
  const loc = opts.location ?? globalThis.location;
  pendingArrival = detectArrival(loc?.pathname ?? '');
  if (new URLSearchParams(loc?.search ?? '').get('tour') === '1') {
    try {
      sessionStorage.setItem('arcward.ui.tour', '1');
    } catch {
      // Ignore blocked storage.
    }
  }
}

export function takeArrival() {
  const arrival = pendingArrival ?? detectArrival(globalThis.location?.pathname ?? '');
  pendingArrival = undefined;
  return arrival;
}

export function navigate(path: string) {
  const target = buildNavigationUrl(path, location.search, location.origin);
  const dest = new URL(target, location.origin);
  try {
    sessionStorage.setItem(FRESH_NAV_KEY, dest.pathname);
  } catch {
    // Ignore blocked storage.
  }
  location.assign(target);
}
