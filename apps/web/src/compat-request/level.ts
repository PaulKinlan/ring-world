// web-compat-level-offer (#7360, idea W10, design 50, decision
// 2026-12-20-build-a-compatibility-level): starts the game at the compatibility level when
// the browser has only a compatibility-mode adapter. Behind `?flags=compat-level`, off by
// default until Paul has seen it.
//
// The page flag `compat-level` only offers the level. The renderer is started at it by the
// render flag `compat-level-render` (`COMPAT_LEVEL_FLAG` in `@arcward/render`'s
// `compat-level/list.ts`, not imported so this module stays small): when the watcher finds a
// compatibility-only adapter after full WebGPU failed, the page reloads itself with that
// flag added, once. A page that already carries it never reloads again, so it cannot loop.
import { parseFlags } from '@arcward/core';

/** The page flag that offers the level (`flags/web-compat-level-offer.ts`). */
export const COMPAT_LEVEL_OFFER_FLAG = 'compat-level';
/** The render flag that starts the renderer at the level (render's `COMPAT_LEVEL_FLAG`). */
export const COMPAT_LEVEL_RENDER_FLAG = 'compat-level-render';
/** Event, once per page that drew its first frame at the level: `{ ms }`. */
export const COMPAT_LEVEL_EVENT = 'web.gpu.compat_level';

/** What the watcher does when it finds a compatibility-only adapter. */
export interface CompatLevelOffer {
  /** The page asked for the level (`?flags=compat-level`). */
  readonly offer: boolean;
  /** The renderer was already started at the level on this page. */
  readonly already: boolean;
  /** Restarts the game at the level. */
  restart(): void;
}

/** Whether the page at `search` offers the level, and whether it already runs at it. */
export function compatLevelState(search: string): { offer: boolean; already: boolean } {
  const flags = parseFlags(search);
  return {
    offer: flags.has(COMPAT_LEVEL_OFFER_FLAG),
    already: flags.has(COMPAT_LEVEL_RENDER_FLAG),
  };
}

/** `href` with the render flag added to its `flags` (path, other params and hash kept). */
export function compatLevelUrl(href: string): string {
  const url = new URL(href);
  const flags = url.searchParams.getAll('flags').flatMap((v) => v.split(','));
  const kept = flags.map((f) => f.trim()).filter((f) => f.length > 0);
  if (!kept.some((f) => f.toLowerCase() === COMPAT_LEVEL_RENDER_FLAG)) {
    kept.push(COMPAT_LEVEL_RENDER_FLAG);
  }
  url.searchParams.delete('flags');
  url.searchParams.set('flags', kept.join(','));
  return url.toString();
}

/** The offer for the browser's own page. Undefined where there is no location. */
export function browserCompatLevelOffer(
  loc: Pick<Location, 'href' | 'search' | 'replace'> | undefined = globalThis.location,
): CompatLevelOffer | undefined {
  if (!loc || typeof loc.search !== 'string' || typeof loc.replace !== 'function') {
    return undefined;
  }
  const { offer, already } = compatLevelState(loc.search);
  return {
    offer,
    already,
    restart: () => loc.replace(compatLevelUrl(loc.href)),
  };
}
