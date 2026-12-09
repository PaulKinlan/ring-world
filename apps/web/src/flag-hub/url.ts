// Pure URL & flag-list helpers preserving `/r/<ring>`, coordinates, `?t=`, `?q=`, `?telemetry=`,
// `?tour=1`, and hash fragment cleanly (docs/tasks/web-flag-hub-flag.md, #1413).
import { formatAddress } from '@arcward/address';
import type { WorldAddress } from '@arcward/core';
import type { App } from '../app.ts';
import { appendKeptQueryExtras } from '../instant-class-switch/transform.ts';
import { addressFromView } from '../world.ts';

const VALID_FLAG_RE = /^[a-z0-9-]+$/;

/** Canonical sorted deduplicated lowercase flag array preserving valid `[a-z0-9-]+` tokens. */
export function sanitizeFlagList(raw: Iterable<string>): string[] {
  const out = new Set<string>();
  for (const item of raw) {
    if (typeof item !== 'string') continue;
    const clean = item.trim().toLowerCase();
    if (VALID_FLAG_RE.test(clean)) out.add(clean);
  }
  return Array.from(out).sort();
}

export interface LocationParts {
  readonly pathname: string;
  readonly search: string;
  readonly hash: string;
}

/**
 * Formats the relative target URL for `nextFlags` while keeping `/r/<ring>`, current
 * view pose & time (`addressFromView`), quality, telemetry, tour, and hash fragment intact.
 */
export function buildFlagHubUrl(
  app: App,
  nextFlags: readonly string[],
  loc?: LocationParts,
): string {
  const cleanFlags = sanitizeFlagList(nextFlags);
  const search = loc?.search ?? (typeof window !== 'undefined' ? window.location.search : '');
  const hash = loc?.hash ?? (typeof window !== 'undefined' ? window.location.hash : '');
  const pathname =
    loc?.pathname ?? (typeof window !== 'undefined' ? window.location.pathname : '/');
  const params = new URLSearchParams(search);

  const view = app.readCurrentView?.() ?? app.readLiveView?.();
  if (app.spec && app.address) {
    const baseAddr: WorldAddress = {
      ...app.address,
      flags: cleanFlags,
    };
    const nextAddr = view
      ? addressFromView(app.spec, baseAddr, {
          pos: view.pos,
          look: [view.look[0], view.look[1]],
          timeS: 'timeS' in view && typeof view.timeS === 'number' ? view.timeS : 0,
        })
      : baseAddr;
    return appendKeptQueryExtras(formatAddress(nextAddr), {
      telemetry: params.get('telemetry'),
      quality: params.get('q'),
      tour: params.get('tour') === '1',
      hash,
    });
  }

  params.delete('flags');
  if (cleanFlags.length > 0) {
    params.set('flags', cleanFlags.join(','));
  }
  const qs = params.toString();
  return `${pathname}${qs ? `?${qs}` : ''}${hash}`;
}
