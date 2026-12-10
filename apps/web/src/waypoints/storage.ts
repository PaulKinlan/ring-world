// Resilient cap-32 per-ring localStorage persistence for custom Ring-Address pins (#2282).
// Guards private/blocked storage, corrupt JSON, control characters, and prototype pollution.
import type { RingPos } from '@arcward/core';
import { normZero, type WaypointRecord } from './model.ts';

export const WAYPOINTS_STORAGE_PREFIX = 'arcward.waypoints.v1:';
export const MAX_CUSTOM_WAYPOINTS = 32;
export const MAX_WAYPOINT_LABEL_LEN = 48;

export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem?(key: string): void;
}

function isPlainRecord(raw: unknown): raw is Record<string, unknown> {
  return typeof raw === 'object' && raw !== null && !Array.isArray(raw);
}

function ownProp(obj: Record<string, unknown>, key: string): unknown {
  return Object.hasOwn(obj, key) ? obj[key] : undefined;
}

export function sanitizeWaypointLabel(raw: unknown, fallback = 'Marked Pin'): string {
  if (typeof raw !== 'string') return fallback;
  let cleaned = '';
  for (let i = 0; i < raw.length; i += 1) {
    const code = raw.charCodeAt(i);
    if (code < 0x20 || (code >= 0x7f && code <= 0x9f)) {
      cleaned += ' ';
    } else {
      cleaned += raw[i] as string;
    }
  }
  const trimmed = cleaned.trim().slice(0, MAX_WAYPOINT_LABEL_LEN);
  return trimmed.length > 0 ? trimmed : fallback;
}

export function waypointStorageKey(ringName: string, ringClass?: string): string {
  const safeRing =
    typeof ringName === 'string' && ringName.trim().length > 0 ? ringName.trim() : 'default';
  const safeClass =
    typeof ringClass === 'string' && ringClass.trim().length > 0 ? ringClass.trim() : 'ring';
  return `${WAYPOINTS_STORAGE_PREFIX}${safeRing}:${safeClass}`;
}

function validatePos(raw: unknown): RingPos | null {
  if (!isPlainRecord(raw)) return null;
  const ts0 = ownProp(raw, 'ts0');
  const s = ownProp(raw, 's');
  const u = ownProp(raw, 'u');
  const h = ownProp(raw, 'h');
  if (
    typeof ts0 !== 'number' ||
    !Number.isFinite(ts0) ||
    typeof s !== 'number' ||
    !Number.isFinite(s) ||
    typeof u !== 'number' ||
    !Number.isFinite(u) ||
    typeof h !== 'number' ||
    !Number.isFinite(h)
  ) {
    return null;
  }
  return { ts0: normZero(ts0), s: normZero(s), u: normZero(u), h: normZero(h) };
}

function parseSavedPin(raw: unknown): WaypointRecord | null {
  if (!isPlainRecord(raw)) return null;
  const id = ownProp(raw, 'id');
  if (typeof id !== 'string' || id.length === 0 || id.length > 80) return null;
  const pos = validatePos(ownProp(raw, 'pos'));
  if (!pos) return null;
  const createdRaw = ownProp(raw, 'createdAtMs');
  const createdAtMs =
    typeof createdRaw === 'number' && Number.isFinite(createdRaw) && createdRaw >= 0
      ? createdRaw
      : 0;
  const name = sanitizeWaypointLabel(ownProp(raw, 'name'));
  const summary = sanitizeWaypointLabel(ownProp(raw, 'summary'), 'Personal Ring-Address pin');
  return {
    id,
    kind: 'pin',
    name,
    category: 'pin',
    summary,
    pos,
    createdAtMs,
  };
}

function resolveDefaultStorage(): StorageLike | null {
  try {
    return typeof globalThis.localStorage !== 'undefined' ? globalThis.localStorage : null;
  } catch {
    return null;
  }
}

/** Loads up to 32 validated personal pins for the active ring, returning `[]` on blocked/corrupt storage. */
export function loadCustomWaypoints(
  ringName: string,
  ringClass?: string,
  storage: StorageLike | null = resolveDefaultStorage(),
): WaypointRecord[] {
  if (!storage || typeof storage.getItem !== 'function') return [];
  try {
    const raw = storage.getItem(waypointStorageKey(ringName, ringClass));
    if (!raw || raw.length > 65_536) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const out: WaypointRecord[] = [];
    const seenIds = new Set<string>();
    for (let i = 0; i < parsed.length && out.length < MAX_CUSTOM_WAYPOINTS; i += 1) {
      if (!Object.hasOwn(parsed, i)) continue;
      const pin = parseSavedPin(parsed[i]);
      if (!pin || seenIds.has(pin.id)) continue;
      seenIds.add(pin.id);
      out.push(pin);
    }
    return out;
  } catch {
    return [];
  }
}

/** Saves personal pins (capped at 32 newest) cleanly under `try/catch`. */
export function saveCustomWaypoints(
  ringName: string,
  ringClass: string | undefined,
  pins: readonly WaypointRecord[],
  storage: StorageLike | null = resolveDefaultStorage(),
): boolean {
  if (!storage || typeof storage.setItem !== 'function' || !Array.isArray(pins)) return false;
  const trimmed = pins
    .filter((p) => p && p.kind === 'pin')
    .slice(-MAX_CUSTOM_WAYPOINTS)
    .map((p) => ({
      id: p.id,
      kind: 'pin',
      name: sanitizeWaypointLabel(p.name),
      category: 'pin',
      summary: sanitizeWaypointLabel(p.summary, 'Personal Ring-Address pin'),
      pos: p.pos,
      createdAtMs: p.createdAtMs,
    }));
  try {
    storage.setItem(waypointStorageKey(ringName, ringClass), JSON.stringify(trimmed));
    return true;
  } catch {
    return false;
  }
}

/** Appends a new pin, enforcing the 32-pin FIFO eviction cap cleanly. */
export function appendCustomWaypoint(
  existing: readonly WaypointRecord[],
  nextPin: WaypointRecord,
): WaypointRecord[] {
  const safeExisting = Array.isArray(existing) ? existing.filter((p) => p.id !== nextPin.id) : [];
  const merged = [...safeExisting, nextPin];
  if (merged.length <= MAX_CUSTOM_WAYPOINTS) return merged;
  return merged.slice(merged.length - MAX_CUSTOM_WAYPOINTS);
}
