import type { App, AppRingUpdate } from '../../app.ts';
import {
  canSpaNavigateRing,
  installSpaPopstateSync,
  navigateRingUrl,
  type SpaNavAppLike,
} from '../../skeleton/spa-ring-nav.ts';
import { buildNavigationUrl, FRESH_NAV_KEY, isFreshNewWorldNavigation } from './navigation.ts';
import { parseTerrainVersionParam } from './terrain-version.ts';

function applySearchTerrainVersion(next: AppRingUpdate, search: string): AppRingUpdate {
  const tv = parseTerrainVersionParam(new URLSearchParams(search).get('terrainVersion'));
  if (tv === 2 && next.spec.terrainVersion !== 2) {
    return { ...next, spec: { ...next.spec, terrainVersion: 2 } };
  }
  if (tv !== 2 && next.spec.terrainVersion !== undefined) {
    const { terrainVersion: _drop, ...rest } = next.spec;
    return { ...next, spec: rest };
  }
  return next;
}

// Only the lazy mount needs the world and address machinery for in-page navigation.
export function mountNavigation(app: App, cleanups: Array<() => void>) {
  const win = typeof window !== 'undefined' ? window : { location };
  let pendingSearch: string | undefined;
  const navApp: SpaNavAppLike = {
    get address() {
      return app.address;
    },
    get flags() {
      return app.flags;
    },
    get spec() {
      return app.spec;
    },
    get hub() {
      return app.hub;
    },
    readCurrentView: () => app.readCurrentView?.() ?? null,
    updateRing: (next: AppRingUpdate) => {
      const search = pendingSearch ?? win.location?.search ?? '';
      app.updateRing?.(applySearchTerrainVersion(next, search));
    },
  };
  cleanups.push(installSpaPopstateSync(navApp, win));
  return (path: string) => {
    const isNewWorld = isFreshNewWorldNavigation(path, location.origin, app.address?.ring);
    const baseTarget = buildNavigationUrl(path, location.search, location.origin);
    const dest = new URL(baseTarget, location.origin);
    if (isNewWorld) {
      dest.searchParams.set('terrainVersion', '2');
    }
    const target = `${dest.pathname}${dest.search}${dest.hash}`;
    if (!canSpaNavigateRing(target, location)) {
      try {
        sessionStorage.setItem(FRESH_NAV_KEY, dest.pathname);
      } catch {
        // Ignore blocked storage.
      }
    }
    pendingSearch = dest.search;
    try {
      navigateRingUrl(target, { app: navApp, win });
    } finally {
      pendingSearch = undefined;
    }
  };
}
