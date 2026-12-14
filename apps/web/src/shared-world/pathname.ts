import { stripBase } from '../base-path.ts';
// Lightweight `/w/<ring>` shared-world pathname detection for cold-boot feature stubs (zero heavy imports).

/** True iff `pathname` addresses a canonical `/w/<ring>` shared world. */
export function isSharedWorldPath(pathname: string | null | undefined): boolean {
  if (typeof pathname !== 'string') return false;
  const path = stripBase(pathname);
  return path === '/w' || path.startsWith('/w/');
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
