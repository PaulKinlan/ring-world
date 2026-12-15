import { formatAddress } from '@arcward/address';
import type { WorldAddress } from '@arcward/core';
// The deployment sub-path. The game is served from the site root in production, but a GitHub
// Pages project site serves it under `/<repository>/`. World addresses are path URLs
// (`/r/<ring>/...`), so every place that reads the page's own path must drop the prefix and
// every place that builds a link or navigation target must add it (`addressPath` for a world address). Vite sets
// `import.meta.env.BASE_URL` to `/` or to a path with a leading and trailing slash.

/** The prefix without a trailing slash: `''` at the site root, `'/ring-world'` under a sub-path. */
export function basePrefix(baseUrl: string = import.meta.env.BASE_URL): string {
  return baseUrl.replace(/\/+$/, '');
}

/** Drops the deployment prefix from a page pathname, so `/ring-world/r/x` reads as `/r/x`. */
export function stripBase(pathname: string, prefix: string = basePrefix()): string {
  if (prefix === '') return pathname;
  if (pathname === prefix) return '/';
  return pathname.startsWith(`${prefix}/`) ? pathname.slice(prefix.length) : pathname;
}

/** The URL path of a world address under the deployment prefix. */
export function addressPath(address: WorldAddress, prefix: string = basePrefix()): string {
  return withBase(formatAddress(address), prefix);
}

/** Adds the deployment prefix to a root-relative path or path with query or fragment. */
export function withBase(path: string, prefix: string = basePrefix()): string {
  return prefix === '' || !path.startsWith('/') ? path : `${prefix}${path}`;
}

/** True iff `pathname` addresses a canonical `/w/<ring>` shared world under the deployment prefix. */
export function isSharedRoutePath(
  pathname: string | null | undefined,
  prefix: string = basePrefix(),
): boolean {
  if (typeof pathname !== 'string') return false;
  const clean = pathname.trim().split(/[?#]/, 1)[0] ?? '';
  const stripped = stripBase(clean, prefix);
  return stripped === '/w' || stripped.startsWith('/w/');
}

const DAY_HASH_MARKER_RE = /(?:^#|&)day=\d{4}-\d{2}-\d{2}(?:&|$)/;

/** True iff `pathname` addresses a Ring of the Day `/day` or `/day/<date>` route under `prefix`. */
export function isDayRoutePath(
  pathname: string | null | undefined,
  prefix: string = basePrefix(),
): boolean {
  if (typeof pathname !== 'string') return false;
  const clean = pathname.trim().split(/[?#]/, 1)[0] ?? '';
  const stripped = stripBase(clean, prefix);
  return stripped === '/day' || stripped.startsWith('/day/');
}

/** True iff a URL fragment carries a collector-resolved `#day=YYYY-MM-DD` marker. */
export function hasDayHashMarker(hash: string | null | undefined): boolean {
  return typeof hash === 'string' && DAY_HASH_MARKER_RE.test(hash.trim());
}
