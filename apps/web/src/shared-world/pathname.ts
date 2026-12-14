export { isSharedWorldPath } from '../base-path.ts';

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
