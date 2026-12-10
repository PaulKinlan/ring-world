// Pure helpers & constants for the 5-preset Guided Tour inside `ring-picker` (#279).
import { formatAddress } from '@arcward/address';
import type { RingClass, WorldAddress } from '@arcward/core';
import type { UiPreset } from '../../types.ts';

export const TOUR_STORAGE_KEY = 'arcward.ui.tour';
/** Maximum number of tour presets considered when sorting or stepping. */
export const MAX_TOUR_PRESETS = 64;
/** Maximum accepted URL search string length when checking `?tour=1`. */
export const MAX_TOUR_SEARCH_CHARS = 4096;

function own(obj: unknown, key: string): unknown {
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return undefined;
  return Object.hasOwn(obj, key) ? (obj as Record<string, unknown>)[key] : undefined;
}

/** Canonical D1 preset tour order matching `demos/m1-stand-on-the-ring/README.md`. */
export const TOUR_PRESET_ORDER: readonly RingClass[] = [
  'great',
  'orbital',
  'tuned',
  'small',
  'bishop',
];

export type TourViewId = 'ground' | 'arch';

export interface TourViewBookmark {
  readonly id: TourViewId;
  readonly label: string;
  readonly look: readonly [number, number];
}

export const TOUR_VIEWS: readonly TourViewBookmark[] = [
  { id: 'ground', label: 'Ground', look: [20, -5] },
  { id: 'arch', label: 'Arch', look: [0, 40] },
];

export interface TourTimeBookmark {
  readonly id: string;
  readonly label: string;
  readonly fraction: number;
}

export const TOUR_TIMES: readonly TourTimeBookmark[] = [
  { id: 'morning', label: 'Morning', fraction: 0.4 },
  { id: 'noon', label: 'Noon', fraction: 0.5 },
  { id: 'dusk', label: 'Dusk', fraction: 0.72 },
  { id: 'night', label: 'Night', fraction: 0.0 },
];

/** Orders `presets` in canonical tour order, appending any extra/custom presets at the end. */
export function orderedTourPresets(presets: readonly UiPreset[]): UiPreset[] {
  if (!Array.isArray(presets)) return [];
  const rank = new Map<string, number>(TOUR_PRESET_ORDER.map((id, i) => [id, i]));
  const out: UiPreset[] = [];
  for (let i = 0; i < presets.length && out.length < MAX_TOUR_PRESETS; i++) {
    if (!Object.hasOwn(presets, i)) continue;
    const p = presets[i];
    const id = own(p, 'id');
    if (typeof id !== 'string' || id.length === 0) continue;
    out.push(p as UiPreset);
  }
  return out.sort((a, b) => {
    const ra = rank.get(a.id) ?? Number.MAX_SAFE_INTEGER;
    const rb = rank.get(b.id) ?? Number.MAX_SAFE_INTEGER;
    return ra - rb;
  });
}

/** Returns the next (`delta = +1`) or previous (`delta = -1`) preset, wrapping cleanly. */
export function adjacentTourPreset(
  presets: readonly UiPreset[],
  currentClass: string,
  delta: -1 | 1,
): UiPreset | null {
  const list = orderedTourPresets(presets);
  if (list.length === 0) return null;
  const step = Number.isFinite(delta) ? Math.trunc(delta) : 1;
  const idx = list.findIndex((p) => p.id === currentClass);
  const nextIdx =
    idx >= 0
      ? (((idx + step) % list.length) + list.length) % list.length
      : step >= 0
        ? 0
        : list.length - 1;
  return list[nextIdx] ?? null;
}

/** Classifies a view look pair into `'arch'` (tilted up) or `'ground'`. */
export function detectTourView(look?: readonly [number, number]): TourViewId {
  const pitch = Array.isArray(look) && Object.hasOwn(look, 1) ? look[1] : undefined;
  return typeof pitch === 'number' && Number.isFinite(pitch) && pitch >= 15 ? 'arch' : 'ground';
}

/** Formats `1/5 · Great · Arch` step header text. */
export function tourStepLabel(
  presets: readonly UiPreset[],
  ringClass: string,
  look?: readonly [number, number],
): string {
  const safeClass = typeof ringClass === 'string' ? ringClass : '';
  const list = orderedTourPresets(presets);
  const idx = list.findIndex((p) => p.id === safeClass);
  const rawName = idx >= 0 ? own(list[idx], 'name') : undefined;
  const name = typeof rawName === 'string' ? rawName : safeClass;
  const viewLabel = detectTourView(look) === 'arch' ? 'Arch' : 'Ground';
  if (idx < 0 || list.length === 0) return `${name} · ${viewLabel}`;
  return `${idx + 1}/${list.length} · ${name} · ${viewLabel}`;
}

/** Returns the matching time bookmark id when `dayFraction` is near one, else `null`. */
export function activeTourTimeId(dayFraction: number): string | null {
  if (!Number.isFinite(dayFraction)) return null;
  const f =
    dayFraction >= 0 && dayFraction < 1
      ? dayFraction === 0
        ? 0
        : dayFraction
      : ((dayFraction % 1) + 1) % 1;
  for (const t of TOUR_TIMES) {
    const diff = Math.abs(f - t.fraction);
    const wrapped = Math.min(diff, 1 - diff);
    if (wrapped <= 0.04) return t.id;
  }
  return null;
}

export function isTourInSearch(search: string): boolean {
  if (typeof search !== 'string' || search.length === 0 || search.length > MAX_TOUR_SEARCH_CHARS) {
    return false;
  }
  if (!search.includes('tour=')) return false;
  try {
    return new URLSearchParams(search).get('tour') === '1';
  } catch {
    return false;
  }
}

export function isTourStored(): boolean {
  try {
    return globalThis.sessionStorage?.getItem(TOUR_STORAGE_KEY) === '1';
  } catch {
    return false;
  }
}

export function setTourStored(active: boolean): void {
  try {
    if (active) globalThis.sessionStorage?.setItem(TOUR_STORAGE_KEY, '1');
    else globalThis.sessionStorage?.removeItem(TOUR_STORAGE_KEY);
  } catch {
    // Ignore blocked storage.
  }
}

/** Builds the navigation path for stepping presets or viewpoints while keeping `tour=1`. */
export function formatTourPath(address: WorldAddress): string {
  if (!address || typeof address !== 'object' || Array.isArray(address)) return '/r/?tour=1';
  const base = formatAddress(address);
  const hashIdx = base.indexOf('#');
  const beforeHash = hashIdx >= 0 ? base.slice(0, hashIdx) : base;
  const hash = hashIdx >= 0 ? base.slice(hashIdx) : '';
  const qIdx = beforeHash.indexOf('?');
  const path = qIdx >= 0 ? beforeHash.slice(0, qIdx) : beforeHash;
  const rawQuery = qIdx >= 0 ? beforeHash.slice(qIdx + 1) : '';
  if (!rawQuery) return `${path}?tour=1${hash}`;
  const parts = rawQuery.split('&').filter((part) => part.length > 0 && !part.startsWith('tour='));
  parts.push('tour=1');
  return `${path}?${parts.join('&')}${hash}`;
}
