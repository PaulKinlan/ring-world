// Pure ring-seam shortest-arc bearing math, adaptive ETA, 6 curated landmarks, CRUD persistence,
// and #5106 hotkey guards for `?flags=waypoints`.
import { formatAddress } from '@arcward/address';
import {
  deltaPosS,
  floorMod,
  fromAbsS,
  type RingPos,
  type RingSpec,
  type WorldAddress,
} from '@arcward/core';
import { datan2, dhypot } from '@arcward/detmath';
import { hasOpenModalDialog, isEditableKeyTarget } from '../keyboard-guards.ts';
import { addressFromView } from '../world.ts';

export const WAYPOINTS_FLAG = 'waypoints';
export const WAYPOINT_DROP_KEY = 'KeyM';
export const WAYPOINT_CYCLE_KEY = 'KeyN';
export const MAX_USER_WAYPOINTS = 32;
export const MAX_WAYPOINT_LABEL_LEN = 48;

const TWO_PI = 2 * Math.PI;
const RAD_TO_DEG = 180 / Math.PI;
const STORAGE_PREFIX = 'arcward:waypoints:v1:';

export type WaypointKind = 'landmark' | 'user';
export type TravelSpeedProfile = 'walk' | 'flycycle' | 'ship';

export const TRAVEL_SPEED_MPS: Readonly<Record<TravelSpeedProfile, number>> = {
  walk: 5,
  flycycle: 120,
  ship: 600,
};

export interface RingWaypoint {
  readonly id: string;
  readonly label: string;
  readonly kind: WaypointKind;
  readonly pos: RingPos;
  readonly summary: string;
}

export interface WaypointBearing {
  readonly waypoint: RingWaypoint;
  readonly dsM: number;
  readonly duM: number;
  readonly dhM: number;
  readonly distanceM: number;
  readonly azimuthRad: number;
  readonly azimuthDeg: number;
  readonly relativeRad: number;
  readonly relativeDeg: number;
  readonly cardinal: string;
  readonly etaS: number | null;
}

export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem?(key: string): void;
}

function finiteOr(v: number | undefined, fallback: number): number {
  return typeof v === 'number' && Number.isFinite(v) ? (v === 0 ? 0 : v) : fallback;
}

function safeCircumference(spec: RingSpec): number {
  return spec && Number.isFinite(spec.circumferenceM) && spec.circumferenceM > 0
    ? spec.circumferenceM
    : 1;
}

/** Strips control characters, collapses whitespace, and bounds pin labels safely. */
export function sanitizeWaypointLabel(raw: unknown, fallback = 'Waypoint'): string {
  if (typeof raw !== 'string') return fallback;
  let cleaned = '';
  for (let i = 0; i < raw.length; i++) {
    const code = raw.charCodeAt(i);
    if (code === 0x09 || code === 0x0a || code === 0x0d) cleaned += ' ';
    else if (code >= 0x20 && code !== 0x7f) cleaned += raw.charAt(i);
  }
  const collapsed = cleaned.trim().replace(/\s+/g, ' ');
  if (!collapsed) return fallback;
  return collapsed.slice(0, MAX_WAYPOINT_LABEL_LEN);
}

/** Wraps signed angle delta into `[-pi, pi)`. */
export function wrapSignedAngleRad(rad: number): number {
  if (!Number.isFinite(rad)) return 0;
  const wrapped = floorMod(rad + Math.PI, TWO_PI) - Math.PI;
  return wrapped === 0 ? 0 : wrapped;
}

/** Converts ring azimuth (`0 = +s spinward`, `90 = +u starboard`) into concise ring cardinal labels. */
export function ringCardinalLabel(azimuthDeg: number): string {
  const d = floorMod(finiteOr(azimuthDeg, 0), 360);
  if (d >= 337.5 || d < 22.5) return '+S Spin';
  if (d < 67.5) return '+S/+U';
  if (d < 112.5) return '+U Stbd';
  if (d < 157.5) return '-S/+U';
  if (d < 202.5) return '-S Anti';
  if (d < 247.5) return '-S/-U';
  if (d < 292.5) return '-U Port';
  return '+S/-U';
}

/** Formats metres cleanly into `420 m`, `3.4 km`, or `12,400 km`. */
export function formatDistanceM(distanceM: number): string {
  if (!Number.isFinite(distanceM) || distanceM < 0) return '0 m';
  if (distanceM < 1000) return `${Math.round(distanceM)} m`;
  const km = distanceM / 1000;
  if (km < 10) return `${km.toFixed(2)} km`;
  if (km < 100) return `${km.toFixed(1)} km`;
  return `${Math.round(km).toLocaleString('en-US')} km`;
}

/** Formats ETA seconds cleanly (`45 s`, `3.2 min`, `1.4 h`, or `--`). */
export function formatEta(etaS: number | null): string {
  if (etaS === null || !Number.isFinite(etaS) || etaS < 0) return '--';
  if (etaS < 1) return '< 1 s';
  if (etaS < 60) return `${Math.round(etaS)} s`;
  const min = etaS / 60;
  if (min < 60) return `${min.toFixed(1)} min`;
  const hr = min / 60;
  return `${hr.toFixed(1)} h`;
}

/** Builds the 6 deterministic built-in Ringworld Landmarks scaled to `spec`. */
export function curatedRingLandmarks(spec: RingSpec): readonly RingWaypoint[] {
  const c = safeCircumference(spec);
  const halfW = spec && Number.isFinite(spec.widthM) && spec.widthM > 0 ? spec.widthM * 0.5 : 0;
  const defs: ReadonlyArray<{
    readonly id: string;
    readonly label: string;
    readonly sFrac: number;
    readonly uFrac: number;
    readonly h: number;
    readonly summary: string;
  }> = [
    {
      id: 'landmark:amber-hollow',
      label: 'Amber Hollow',
      sFrac: 0,
      uFrac: 0,
      h: 40,
      summary: 'Ring origin basin along the sunlit valley centreline',
    },
    {
      id: 'landmark:rimwall-overlook',
      label: 'Rimwall Overlook',
      sFrac: 0.08,
      uFrac: 0.88,
      h: 220,
      summary: 'High terrace overlooking the starboard containment wall',
    },
    {
      id: 'landmark:shadow-square-meridian',
      label: 'Shadow-Square Meridian',
      sFrac: 0.25,
      uFrac: 0,
      h: 80,
      summary: 'Quarter-ring meridian beneath overhead shadow-square transit',
    },
    {
      id: 'landmark:valley-canyon',
      label: 'Valley Canyon',
      sFrac: 0.42,
      uFrac: -0.36,
      h: 25,
      summary: 'Deep port-side river canyon cut across the valley floor',
    },
    {
      id: 'landmark:great-arch-vista',
      label: 'Great Arch Vista',
      sFrac: 0.5,
      uFrac: 0,
      h: 150,
      summary: 'Antipodal vantage framing the opposite ring arch overhead',
    },
    {
      id: 'landmark:terminator-twilight',
      label: 'Terminator Twilight',
      sFrac: 0.75,
      uFrac: 0.24,
      h: 95,
      summary: 'Three-quarter twilight boundary sweeping into shadow-edge weather',
    },
  ];

  return defs.map((d) => ({
    id: d.id,
    label: d.label,
    kind: 'landmark' as const,
    pos: fromAbsS(d.sFrac * c, c, d.uFrac * halfW, d.h),
    summary: d.summary,
  }));
}

/**
 * Computes shortest-arc horizontal distance, ring azimuth (`0 = +s spinward`), relative bearing
 * against `viewerYawRad`, vertical elevation offset, and adaptive ETA (`0` banned `Math.*`/`**`).
 */
export function computeWaypointBearing(
  spec: RingSpec,
  fromPos: RingPos,
  viewerYawRad: number,
  waypoint: RingWaypoint,
  profile: TravelSpeedProfile,
  measuredSpeedMps?: number,
): WaypointBearing {
  const c = safeCircumference(spec);
  const rawDs = deltaPosS(fromPos, waypoint.pos, c);
  const dsM = Number.isFinite(rawDs) ? rawDs : 0;
  const duM = finiteOr(waypoint.pos?.u, 0) - finiteOr(fromPos?.u, 0);
  const dhM = finiteOr(waypoint.pos?.h, 0) - finiteOr(fromPos?.h, 0);
  const distanceM = dhypot(dsM, duM);

  const azimuthRaw = dsM === 0 && duM === 0 ? 0 : floorMod(datan2(duM, dsM), TWO_PI);
  const azimuthRad = azimuthRaw === 0 ? 0 : azimuthRaw;
  const azimuthDeg = azimuthRad * RAD_TO_DEG;

  const safeYaw = Number.isFinite(viewerYawRad) ? viewerYawRad : 0;
  const relativeRad = wrapSignedAngleRad(azimuthRad - safeYaw);
  const relativeDeg = relativeRad * RAD_TO_DEG;

  const profileSpeed = TRAVEL_SPEED_MPS[profile] ?? TRAVEL_SPEED_MPS.walk;
  const live =
    typeof measuredSpeedMps === 'number' &&
    Number.isFinite(measuredSpeedMps) &&
    measuredSpeedMps > 0.5
      ? measuredSpeedMps
      : profileSpeed;
  const speedMps = profile === 'walk' ? Math.max(live, profileSpeed) : profileSpeed;
  const etaS = speedMps > 0 ? distanceM / speedMps : null;

  return {
    waypoint,
    dsM,
    duM,
    dhM,
    distanceM,
    azimuthRad,
    azimuthDeg,
    relativeRad,
    relativeDeg,
    cardinal: ringCardinalLabel(azimuthDeg),
    etaS,
  };
}

/** Formats a shareable `/r/...` address path pointing to `waypoint.pos`. */
export function waypointSharePath(
  spec: RingSpec,
  baseAddress: WorldAddress,
  waypoint: RingWaypoint,
  timeS: number,
): string {
  const addr = addressFromView(spec, baseAddress, {
    pos: waypoint.pos,
    look: [0, 0],
    timeS: finiteOr(timeS, 0),
  });
  return formatAddress(addr);
}

/** Adds a sanitized user waypoint (evicting oldest user pin cleanly beyond `MAX_USER_WAYPOINTS`). */
export function addUserWaypoint(
  list: readonly RingWaypoint[],
  label: string,
  pos: RingPos,
  idSeed: number,
  summary = 'Custom user pin',
): readonly RingWaypoint[] {
  const cleanLabel = sanitizeWaypointLabel(label, `Pin ${list.length + 1}`);
  const safePos: RingPos = {
    ts0: Math.trunc(finiteOr(pos?.ts0, 0)),
    s: finiteOr(pos?.s, 0),
    u: finiteOr(pos?.u, 0),
    h: finiteOr(pos?.h, 0),
  };
  const nextPin: RingWaypoint = {
    id: `user:${Math.max(0, Math.floor(finiteOr(idSeed, 0)))}`,
    label: cleanLabel,
    kind: 'user',
    pos: safePos,
    summary: sanitizeWaypointLabel(summary, 'Custom user pin'),
  };
  const combined = [...list, nextPin];
  if (combined.length <= MAX_USER_WAYPOINTS) return combined;
  return combined.slice(combined.length - MAX_USER_WAYPOINTS);
}

/** Removes a user waypoint by `id`. */
export function removeUserWaypoint(
  list: readonly RingWaypoint[],
  id: string,
): readonly RingWaypoint[] {
  return list.filter((w) => w.id !== id);
}

function storageKeyForRing(ringName: string): string {
  const clean = typeof ringName === 'string' && ringName.trim() ? ringName.trim() : 'default';
  return `${STORAGE_PREFIX}${clean}`;
}

/** Persists custom user pins cleanly inside `try/catch` (handles quota/private mode throws). */
export function saveUserWaypoints(
  ringName: string,
  list: readonly RingWaypoint[],
  storage?: StorageLike | null,
): boolean {
  const target =
    storage !== undefined
      ? storage
      : typeof globalThis !== 'undefined' && 'localStorage' in globalThis
        ? (globalThis.localStorage as StorageLike)
        : null;
  if (!target || typeof target.setItem !== 'function') return false;
  try {
    const capped = list.slice(0, MAX_USER_WAYPOINTS).map((w) => ({
      id: w.id,
      label: sanitizeWaypointLabel(w.label),
      pos: w.pos,
      summary: sanitizeWaypointLabel(w.summary, 'Custom user pin'),
    }));
    target.setItem(storageKeyForRing(ringName), JSON.stringify(capped));
    return true;
  } catch {
    return false;
  }
}

/** Restores custom user pins safely, discarding malformed/corrupt entries. */
export function loadUserWaypoints(
  ringName: string,
  storage?: StorageLike | null,
): readonly RingWaypoint[] {
  const target =
    storage !== undefined
      ? storage
      : typeof globalThis !== 'undefined' && 'localStorage' in globalThis
        ? (globalThis.localStorage as StorageLike)
        : null;
  if (!target || typeof target.getItem !== 'function') return [];
  try {
    const raw = target.getItem(storageKeyForRing(ringName));
    if (!raw) return [];
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    const out: RingWaypoint[] = [];
    for (let i = 0; i < parsed.length && out.length < MAX_USER_WAYPOINTS; i++) {
      const item = parsed[i] as Record<string, unknown> | null;
      if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
      const p = item.pos as Record<string, unknown> | null;
      if (!p || typeof p !== 'object') continue;
      const ts0 = Number(p.ts0);
      const s = Number(p.s);
      const u = Number(p.u);
      const h = Number(p.h);
      if (
        !Number.isFinite(ts0) ||
        !Number.isFinite(s) ||
        !Number.isFinite(u) ||
        !Number.isFinite(h)
      ) {
        continue;
      }
      const id =
        typeof item.id === 'string' && item.id.trim() ? item.id.trim() : `user:loaded-${i}`;
      out.push({
        id,
        label: sanitizeWaypointLabel(item.label, `Pin ${i + 1}`),
        kind: 'user',
        pos: { ts0: Math.trunc(ts0), s, u, h },
        summary: sanitizeWaypointLabel(item.summary, 'Custom user pin'),
      });
    }
    return out;
  } catch {
    return [];
  }
}

function isEditableOrModalBlocked(e: KeyboardEvent, doc: Document): boolean {
  if (isEditableKeyTarget(e.target) || isEditableKeyTarget(doc.activeElement)) return true;
  if (typeof e.composedPath === 'function') {
    try {
      const path = e.composedPath();
      if (Array.isArray(path) && path.length > 0 && isEditableKeyTarget(path[0])) {
        return true;
      }
    } catch {
      // Ignore synthetic events with throwing composedPath.
    }
  }
  if (hasOpenModalDialog(doc)) return true;
  if (doc.documentElement?.classList?.contains('aw-clean')) return true;
  if (typeof doc.querySelector === 'function') {
    try {
      if (
        doc.querySelector('[aria-modal="true"]:not([hidden])') != null ||
        doc.querySelector('.aw-ui.aw-clean') != null ||
        doc.querySelector('.aw-ui[hidden]') != null
      ) {
        return true;
      }
    } catch {
      // Ignore selector failures on stub documents.
    }
  }
  return false;
}

/**
 * Guards `Shift+M` (drop pin) and `Shift+N` (cycle target) against IME `isComposing`, Shadow DOM
 * editable targets, open modal dialogs, `[aria-modal="true"]:not([hidden])`, and `.aw-clean` (#5106).
 */
export function shouldIgnoreWaypointHotkey(
  e: KeyboardEvent | null | undefined,
  doc: Document | null | undefined,
  expectedCode: string,
): boolean {
  if (!e || !doc) return true;
  if (e.defaultPrevented || e.repeat || e.isComposing) return true;
  if (!e.shiftKey || e.ctrlKey || e.metaKey || e.altKey) return true;
  if (e.code !== expectedCode) return true;
  return isEditableOrModalBlocked(e, doc);
}
