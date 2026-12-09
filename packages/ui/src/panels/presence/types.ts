import type { RingPos, ViewState } from '@arcward/core';

/** DOM event dispatched on `document` by `?flags=sky-arch-beacons` to update the presence panel. */
export const SKY_ARCH_BEACONS_EVENT = 'arcward:sky-arch-beacons';

/** DOM event dispatched on `document` by the presence panel when the player invokes an action. */
export const SKY_ARCH_BEACONS_ACTION_EVENT = 'arcward:sky-arch-beacons-action';

/** Maximum simultaneously rendered sky-arch/horizon presence clusters (task `sky-arch-beacons`). */
export const MAX_PRESENCE_MARKERS = 24;

export type UiPresenceVisibility = 'public' | 'friends' | 'stealth';
export type UiPresenceActivity = 'walking' | 'gliding' | 'camped' | 'rally';
export type UiPresenceDistanceFilter = 'all' | 'arch' | 'regional';

export interface UiPresenceBeacon {
  readonly id: string;
  readonly sector: string;
  readonly count: number;
  readonly repPos: RingPos;
  /** Signed angular offset from viewer in `(-pi, pi]` radians. */
  readonly phiRad: number;
  /** Straight-line chord distance in metres. */
  readonly chordDistanceM: number;
  readonly isOverheadArch: boolean;
  readonly primaryActivity: UiPresenceActivity;
  readonly hasRally: boolean;
  /** True when Explore-mode jump-to-sector is permitted for this cluster. */
  readonly canJump: boolean;
}

export interface SkyArchBeaconsPanelDetail {
  readonly active: boolean;
  readonly overlayVisible?: boolean;
  readonly visibility?: UiPresenceVisibility;
  readonly filter?: UiPresenceDistanceFilter;
  readonly beacons?: readonly UiPresenceBeacon[];
  readonly totalExplorers?: number;
  /** Optional lock-free view-pose reader supplied by `boot.ts` when `api.readViewSnapshot` is absent. */
  readonly readView?: (out: ViewState) => boolean;
}

export type SkyArchBeaconsActionDetail =
  | { readonly type: 'ready' }
  | { readonly type: 'toggleOverlay'; readonly visible: boolean }
  | { readonly type: 'setVisibility'; readonly visibility: UiPresenceVisibility }
  | { readonly type: 'setFilter'; readonly filter: UiPresenceDistanceFilter }
  | {
      readonly type: 'jump';
      readonly sector: string;
      readonly repPos: RingPos;
      readonly isOverheadArch: boolean;
    };

export function formatExplorerCount(count: number): string {
  const n = Number.isFinite(count) ? Math.max(1, Math.floor(count)) : 1;
  return n === 1 ? '1 explorer' : `${n} explorers`;
}

export function formatAngularOffsetDeg(phiRad: number): string {
  if (!Number.isFinite(phiRad)) return '0°';
  const deg = Math.round((phiRad * 180) / Math.PI);
  if (deg === 0) return '0°';
  return deg > 0 ? `+${deg}°` : `${deg}°`;
}

/**
 * Formats straight-line chord distance from metres up to great-ring overhead-arch distances
 * (`~3 × 10⁸ km`), keeping labels compact and legible.
 */
export function formatChordDistance(meters: number): string {
  if (!Number.isFinite(meters) || meters < 0) return '—';
  if (meters < 1_000) return `${Math.round(meters)} m`;
  const km = meters / 1_000;
  if (km < 10_000) return `${km < 100 ? km.toFixed(1) : Math.round(km)} km`;
  if (km < 1_000_000) return `${(km / 1_000).toFixed(1)}k km`;
  const exp = Math.floor(Math.log10(km));
  const mantissa = km / 10 ** exp;
  const supDigits = ['⁰', '¹', '²', '³', '⁴', '⁵', '⁶', '⁷', '⁸', '⁹'];
  const expStr = String(exp)
    .split('')
    .map((ch) => supDigits[Number(ch)] ?? ch)
    .join('');
  return `${mantissa.toFixed(2)} × 10${expStr} km`;
}

export function formatActivityLabel(activity: UiPresenceActivity): string {
  switch (activity) {
    case 'walking':
      return 'Walking';
    case 'gliding':
      return 'Gliding';
    case 'camped':
      return 'Camped';
    case 'rally':
      return 'Rally Beacon';
  }
}

export function formatVisibilityLabel(visibility: UiPresenceVisibility): string {
  switch (visibility) {
    case 'public':
      return 'Visible on ring';
    case 'friends':
      return 'Friends only';
    case 'stealth':
      return 'Stealth (hidden)';
  }
}
