import type { App } from '../../app.ts';
import {
  canSpaNavigateRing,
  installSpaPopstateSync,
  navigateRingUrl,
} from '../../skeleton/spa-ring-nav.ts';
import { buildNavigationUrl, FRESH_NAV_KEY } from './navigation.ts';

// Only the lazy mount needs the world and address machinery for in-page navigation.
export function mountNavigation(app: App, cleanups: Array<() => void>) {
  const win = typeof window !== 'undefined' ? window : { location };
  cleanups.push(installSpaPopstateSync(app, win));
  return (path: string) => {
    const target = buildNavigationUrl(path, location.search, location.origin);
    const dest = new URL(target, location.origin);
    if (!canSpaNavigateRing(target, location)) {
      try {
        sessionStorage.setItem(FRESH_NAV_KEY, dest.pathname);
      } catch {
        // Ignore blocked storage.
      }
    }
    navigateRingUrl(target, { app, win });
  };
}
