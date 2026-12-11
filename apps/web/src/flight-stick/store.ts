// Where a player's stick changes are kept (task web-flight-stick): one small record in
// localStorage, by device model. Registered in the save registry as a setting.
import { type StickOverride, type StickOverrides, sanitizeStickOverride } from '@arcward/input';

export const FLIGHT_STICK_STORAGE_KEY = 'arcward.flight-stick.v1';
const MAX_BYTES = 16_384;
const MAX_DEVICES = 16;

type Store = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

function storage(given?: Store | null): Store | null {
  if (given !== undefined) return given;
  try {
    return typeof localStorage !== 'undefined' ? localStorage : null;
  } catch {
    return null;
  }
}

/** Reads the stored overrides. Anything unreadable or malformed gives none. */
export function loadStickOverrides(given?: Store | null): StickOverrides {
  const s = storage(given);
  if (!s) return {};
  try {
    const raw = s.getItem(FLIGHT_STICK_STORAGE_KEY);
    if (typeof raw !== 'string' || raw.length === 0 || raw.length > MAX_BYTES) return {};
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return {};
    const devices = (parsed as { devices?: unknown }).devices;
    if (typeof devices !== 'object' || devices === null || Array.isArray(devices)) return {};
    const out: Record<string, StickOverride> = Object.create(null);
    let n = 0;
    for (const key of Object.keys(devices)) {
      if (key.length === 0 || key.length > 80 || n >= MAX_DEVICES) continue;
      const clean = sanitizeStickOverride((devices as Record<string, unknown>)[key]);
      if (Object.keys(clean).length === 0) continue;
      out[key] = clean;
      n++;
    }
    return out;
  } catch {
    return {};
  }
}

/** Writes the overrides; with none left, removes the record. Never throws. */
export function saveStickOverrides(overrides: StickOverrides, given?: Store | null): void {
  const s = storage(given);
  if (!s) return;
  try {
    const devices: Record<string, StickOverride> = {};
    for (const key of Object.keys(overrides).slice(0, MAX_DEVICES)) {
      const clean = sanitizeStickOverride(overrides[key]);
      if (Object.keys(clean).length > 0) devices[key] = clean;
    }
    if (Object.keys(devices).length === 0) s.removeItem(FLIGHT_STICK_STORAGE_KEY);
    else s.setItem(FLIGHT_STICK_STORAGE_KEY, JSON.stringify({ v: 1, devices }));
  } catch {
    // Storage full or blocked: the change lasts for this visit only.
  }
}
