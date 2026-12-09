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
  if (!raw || typeof raw === 'string') return [];
  const iterator = (raw as Partial<Iterable<unknown>>)[Symbol.iterator];
  if (typeof iterator !== 'function') return [];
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

function normalizeHash(raw: unknown): string {
  if (typeof raw !== 'string' || raw.length === 0) return '';
  return raw.startsWith('#') ? raw : `#${raw}`;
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
  const rawSearch = loc?.search ?? (typeof window !== 'undefined' ? window.location.search : '');
  const search = typeof rawSearch === 'string' ? rawSearch : '';
  const rawHash = loc?.hash ?? (typeof window !== 'undefined' ? window.location.hash : '');
  const hash = normalizeHash(rawHash);
  const rawPathname =
    loc?.pathname ?? (typeof window !== 'undefined' ? window.location.pathname : '/');
  const pathname = typeof rawPathname === 'string' && rawPathname.length > 0 ? rawPathname : '/';
  let params: URLSearchParams;
  try {
    params = new URLSearchParams(search);
  } catch {
    params = new URLSearchParams();
  }

  let view:
    | ReturnType<NonNullable<App['readCurrentView']>>
    | ReturnType<NonNullable<App['readLiveView']>>
    | undefined;
  try {
    view = app?.readCurrentView?.() ?? app?.readLiveView?.();
  } catch {
    view = undefined;
  }

  if (app?.spec && app?.address) {
    try {
      const baseAddr: WorldAddress = {
        ...app.address,
        flags: cleanFlags,
      };
      const nextAddr =
        view != null &&
        typeof view === 'object' &&
        view.pos != null &&
        typeof view.pos === 'object' &&
        Array.isArray(view.look) &&
        view.look.length >= 2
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
    } catch {
      // Fall back to relative pathname/query formatting when spec/address is malformed.
    }
  }

  params.delete('flags');
  if (cleanFlags.length > 0) {
    params.set('flags', cleanFlags.join(','));
  }
  const qs = params.toString();
  return `${pathname}${qs ? `?${qs}` : ''}${hash}`;
}
