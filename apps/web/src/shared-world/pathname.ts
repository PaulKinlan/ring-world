// Lightweight `/w/<ring>` shared-world pathname detection for cold-boot feature stubs (zero heavy imports).
import { isSharedRoutePath } from '../base-path.ts';

/** True iff `pathname` addresses a canonical `/w/<ring>` shared world (including under Vite `BASE_URL`). */
export function isSharedWorldPath(pathname: string | null | undefined): boolean {
  return isSharedRoutePath(pathname);
}

/** Resolves `location.pathname` defensively for browser and SSR/test environments. */
export function resolveWindowPathname(): string {
  try {
    if (typeof window !== 'undefined' && typeof window.location?.pathname === 'string') {
      return window.location.pathname;
    }
    if (typeof globalThis.location?.pathname === 'string') {
      return globalThis.location.pathname;
    }
  } catch {
    // Ignore cross-origin or synthetic window location errors.
  }
  return '/r/';
}
