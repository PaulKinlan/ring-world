// Pure helpers & constants for the 5-preset Guided Tour inside `ring-picker` (#279).
import { formatAddress } from '@arcward/address';
import type { RingClass, WorldAddress } from '@arcward/core';
import type { UiPreset } from '../../types.ts';

export const TOUR_STORAGE_KEY = 'arcward.ui.tour';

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
  return presets
    .filter((p): p is UiPreset => p != null && typeof p.id === 'string')
    .sort((a, b) => {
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
  const idx = list.findIndex((p) => p.id === currentClass);
  const nextIdx =
    idx >= 0 ? (idx + delta + list.length) % list.length : delta > 0 ? 0 : list.length - 1;
  return list[nextIdx] ?? null;
}

/** Classifies a view look pair into `'arch'` (tilted up) or `'ground'`. */
export function detectTourView(look?: readonly [number, number]): TourViewId {
  return (look?.[1] ?? 0) >= 15 ? 'arch' : 'ground';
}

/** Formats `1/5 · Great · Arch` step header text. */
export function tourStepLabel(
  presets: readonly UiPreset[],
  ringClass: string,
  look?: readonly [number, number],
): string {
  const list = orderedTourPresets(presets);
  const idx = list.findIndex((p) => p.id === ringClass);
  const name = (idx >= 0 ? list[idx]?.name : undefined) ?? ringClass;
  const viewLabel = detectTourView(look) === 'arch' ? 'Arch' : 'Ground';
  if (idx < 0 || list.length === 0) return `${name} · ${viewLabel}`;
  return `${idx + 1}/${list.length} · ${name} · ${viewLabel}`;
}

/** Returns the matching time bookmark id when `dayFraction` is near one, else `null`. */
export function activeTourTimeId(dayFraction: number): string | null {
  if (!Number.isFinite(dayFraction)) return null;
  const f = ((dayFraction % 1) + 1) % 1;
  for (const t of TOUR_TIMES) {
    const diff = Math.abs(f - t.fraction);
    const wrapped = Math.min(diff, 1 - diff);
    if (wrapped <= 0.04) return t.id;
  }
  return null;
}

export function isTourInSearch(search: string): boolean {
  if (typeof search !== 'string' || search.length === 0) return false;
  return new URLSearchParams(search).get('tour') === '1';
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
  const base = formatAddress(address);
  return `${base}${base.includes('?') ? '&' : '?'}tour=1`;
}
