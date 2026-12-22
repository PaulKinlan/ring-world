// What the opened link asked for. `app.address` gains the player's own place and time a few
// seconds after the page opens, and First Light can load later than that on a slow device.
import { parseAddress } from '@arcward/address';
import type { WorldAddress } from '@arcward/core';

export interface OpenedLink {
  readonly time: boolean;
  readonly place: boolean;
  readonly look: boolean;
}

function navigatedUrl(win: Window | undefined | null): URL | null {
  try {
    const entry = win?.performance?.getEntriesByType?.('navigation')[0];
    return entry ? new URL(entry.name) : null;
  } catch {
    return null;
  }
}

/** Reads the page's own navigation, or `address` when that is not a ring link. */
export function openedLink(
  win: Window | undefined | null,
  address: WorldAddress | undefined,
): OpenedLink {
  const url = navigatedUrl(win);
  if (url?.pathname === '/') return { time: false, place: false, look: false };
  const parsed = url ? parseAddress(url.pathname + url.search) : null;
  const a = parsed && !('error' in parsed) ? parsed : address;
  return {
    time: Number.isFinite(a?.t),
    place: a?.sector !== undefined,
    look: Array.isArray(a?.look) && Number.isFinite(a.look[0]) && Number.isFinite(a.look[1]),
  };
}
