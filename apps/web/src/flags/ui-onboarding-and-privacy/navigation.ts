import type { AppOptions } from '../../app.ts';
import { stripBase, withBase } from '../../base-path.ts';
import { parseQualityParam } from '../../quality.ts';

export const FRESH_NAV_KEY = 'arcward.ui.freshNav';

let pendingArrival: 'fresh' | 'shared' | undefined;

const NEW_WORLD_DISQUALIFYING_PARAMS = [
  'terrainVersion',
  'class',
  'ends',
  'bands',
  'radius',
  'width',
  'light',
  'day',
  'g',
  'ocean',
  'star',
  'gen',
  't',
  'look',
  'alt',
] as const;

export function parseTerrainVersionQuery(raw: string | null | undefined): 1 | 2 | undefined {
  if (typeof raw !== 'string') return undefined;
  const trimmed = raw.trim();
  if (trimmed === '1') return 1;
  if (trimmed === '2') return 2;
  return undefined;
}

/**
 * True when an in-app navigation points at a freshly rolled `/r/<new-ring>` ("New world" button
 * or `/`) rather than a same-ring class/habitat/quality switch or saved sector/shared link.
 */
export function isFreshNewWorldNavigation(
  path: string,
  origin: string,
  currentRing?: string,
): boolean {
  const dest = new URL(path, origin);
  if (dest.pathname === '/' || dest.pathname === '') {
    return !dest.searchParams.has('terrainVersion');
  }
  const segs = dest.pathname.replace(/^\/+|\/+$/g, '').split('/');
  if (segs.length !== 2 || segs[0] !== 'r' || !segs[1]) return false;
  if (typeof currentRing === 'string' && segs[1].toLowerCase() === currentRing.toLowerCase()) {
    return false;
  }
  return NEW_WORLD_DISQUALIFYING_PARAMS.every((k) => !dest.searchParams.has(k));
}

/**
 * Builds the destination URL for in-app navigation (class switch / "New world"), preserving
 * active `?telemetry=off|on`, `?q=low|high`, `?tour=1`, and `?terrainVersion=1|2` query
 * parameters unless overridden by `path`.
 */
export function buildNavigationUrl(path: string, currentSearch: string, origin: string): string {
  const dest = new URL(withBase(path), origin);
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
  const keptTerrainVersion = parseTerrainVersionQuery(params.get('terrainVersion'));
  if (keptTerrainVersion !== undefined && !dest.searchParams.has('terrainVersion')) {
    dest.searchParams.set('terrainVersion', String(keptTerrainVersion));
  }
  return `${dest.pathname}${dest.search}${dest.hash}`;
}

/**
 * Classifies arrival before boot rewrites `/`: home page `/` and in-app "New world" /
 * class-change navigations are fresh starts; direct `/r/<ring>` links (with or without
 * a sector) are shared arrivals (docs/design/31-onboarding.md).
 */
function detectArrival(pathname: string): 'fresh' | 'shared' {
  if (stripBase(pathname) === '/' || pathname === '') return 'fresh';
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
