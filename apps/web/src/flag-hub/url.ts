// Pure URL & flag-list helpers preserving `/r/<ring>`, coordinates, `?t=`, `?q=`, `?telemetry=`,
// `?tour=1`, and hash fragment cleanly (docs/tasks/web-flag-hub-flag.md, #1413).
import { formatAddress } from '@arcward/address';
import type { WorldAddress } from '@arcward/core';
import type { App } from '../app.ts';
import { appendKeptQueryExtras } from '../instant-class-switch/transform.ts';
import { addressFromView } from '../world.ts';

const VALID_FLAG_RE = /^[a-z0-9-]+$/;

export const MAX_FLAG_HUB_FLAGS = 128;
export const MAX_FLAG_HUB_TOKEN_CHARS = 64;
export const MAX_FLAG_HUB_HASH_CHARS = 256;

const MAX_FLAG_HUB_SCAN_ITEMS = MAX_FLAG_HUB_FLAGS * 16;

function stripControlChars(raw: string): string {
  let out = '';
  for (let i = 0; i < raw.length; i++) {
    const code = raw.charCodeAt(i);
    if (code < 0x20 || code === 0x7f || (code >= 0x80 && code <= 0x9f)) continue;
    out += raw[i] ?? '';
  }
  return out;
}

/** Canonical sorted deduplicated lowercase flag array preserving valid `[a-z0-9-]+` tokens. */
export function sanitizeFlagList(raw: Iterable<string>): string[] {
  if (!raw || typeof raw === 'string') return [];
  const iterator = (raw as Partial<Iterable<unknown>>)[Symbol.iterator];
  if (typeof iterator !== 'function') return [];
  const out = new Set<string>();
  let scanned = 0;
  for (const item of raw) {
    scanned += 1;
    if (scanned > MAX_FLAG_HUB_SCAN_ITEMS) break;
    if (typeof item !== 'string') continue;
    const clean = item.trim().toLowerCase();
    if (clean.length > MAX_FLAG_HUB_TOKEN_CHARS) continue;
    if (VALID_FLAG_RE.test(clean)) {
      out.add(clean);
      if (out.size >= MAX_FLAG_HUB_FLAGS) break;
    }
  }
  return Array.from(out).sort();
}

export interface LocationParts {
  readonly pathname: string;
  readonly search: string;
  readonly hash: string;
}

function sanitizePathname(raw: unknown): string {
  if (typeof raw !== 'string') return '/';
  const clean = stripControlChars(raw).trim();
  if (clean.length === 0 || !clean.startsWith('/') || clean.startsWith('//')) return '/';
  return clean;
}

function normalizeHash(raw: unknown): string {
  if (typeof raw !== 'string' || raw.length === 0) return '';
  const clean = stripControlChars(raw).slice(0, MAX_FLAG_HUB_HASH_CHARS);
  if (clean.length === 0) return '';
  return clean.startsWith('#') ? clean : `#${clean}`;
}

function extractFiniteView(view: unknown): {
  pos: { ts0: number; s: number; u: number; h: number };
  look: [number, number];
  timeS: number;
} | null {
  if (!view || typeof view !== 'object' || Array.isArray(view)) return null;
  if (!Object.hasOwn(view, 'pos') || !Object.hasOwn(view, 'look')) return null;
  const rawPos = (view as { pos?: unknown }).pos;
  const rawLook = (view as { look?: unknown }).look;
  if (!rawPos || typeof rawPos !== 'object' || Array.isArray(rawPos)) return null;
  if (
    !Object.hasOwn(rawPos, 'ts0') ||
    !Object.hasOwn(rawPos, 's') ||
    !Object.hasOwn(rawPos, 'u') ||
    !Object.hasOwn(rawPos, 'h')
  ) {
    return null;
  }
  const posObj = rawPos as { ts0: unknown; s: unknown; u: unknown; h: unknown };
  if (
    typeof posObj.ts0 !== 'number' ||
    !Number.isFinite(posObj.ts0) ||
    typeof posObj.s !== 'number' ||
    !Number.isFinite(posObj.s) ||
    typeof posObj.u !== 'number' ||
    !Number.isFinite(posObj.u) ||
    typeof posObj.h !== 'number' ||
    !Number.isFinite(posObj.h)
  ) {
    return null;
  }
  if (!Array.isArray(rawLook) || rawLook.length < 2) return null;
  const yaw = rawLook[0];
  const pitch = rawLook[1];
  if (
    typeof yaw !== 'number' ||
    !Number.isFinite(yaw) ||
    typeof pitch !== 'number' ||
    !Number.isFinite(pitch)
  ) {
    return null;
  }
  const rawTimeS = Object.hasOwn(view, 'timeS') ? (view as { timeS?: unknown }).timeS : 0;
  const timeS = typeof rawTimeS === 'number' && Number.isFinite(rawTimeS) ? rawTimeS : 0;
  return {
    pos: { ts0: posObj.ts0, s: posObj.s, u: posObj.u, h: posObj.h },
    look: [yaw, pitch],
    timeS,
  };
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
  const pathname = sanitizePathname(rawPathname);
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

  if (app?.spec && app?.address && !Array.isArray(app.address)) {
    try {
      const baseAddr: WorldAddress = {
        ...app.address,
        flags: cleanFlags,
      };
      const finiteView = extractFiniteView(view);
      const nextAddr = finiteView ? addressFromView(app.spec, baseAddr, finiteView) : baseAddr;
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
