// Seam-safe Ring-Address waypoints, 6 curated landmarks, azimuth compass bearings, and
// adaptive Foot/Flycycle/Ship ETA math (#2282). Uses `@arcward/core` + `@arcward/detmath`
// + `@arcward/address`: 0 banned Math.*/** calls, 0 #8544 IP terms.
import { formatAddress } from '@arcward/address';
import {
  deltaPosS,
  fromAbsS,
  normalisePos,
  type RingPos,
  type RingSpec,
  TILE_BASE_M,
  type WorldAddress,
} from '@arcward/core';
import { clamp, datan2, dhypot, floorMod } from '@arcward/detmath';
import { addressFromView } from '../world.ts';

export type WaypointKind = 'landmark' | 'pin';
export type WaypointTravelMode = 'walk' | 'fly' | 'flycycle' | 'ship';

export interface WaypointRecord {
  readonly id: string;
  readonly kind: WaypointKind;
  readonly name: string;
  readonly category: string;
  readonly summary: string;
  readonly pos: RingPos;
  readonly createdAtMs: number;
}

export interface CuratedLandmarkSpec {
  readonly id: string;
  readonly name: string;
  readonly category: string;
  readonly summary: string;
  readonly sFrac: number;
  readonly uFrac: number;
  readonly hM: number;
}

export interface WaypointBearing {
  readonly waypoint: WaypointRecord;
  readonly deltaSM: number;
  readonly deltaUM: number;
  readonly horizontalM: number;
  readonly distance3dM: number;
  readonly altitudeDeltaM: number;
  readonly bearingDeg: number;
  readonly relativeAngleDeg: number;
  readonly cardinal: string;
  readonly etaS: number | null;
  readonly etaText: string;
  readonly shareUrl: string;
}

export interface EtaInput {
  readonly mode?: WaypointTravelMode | undefined;
  readonly liveSpeedMps?: number | undefined;
}

const DEG_PER_RAD = 180 / Math.PI;
const DEFAULT_CIRC_M = 1_000_000;
const CARDINALS = ['SPN', 'SPN-E', 'STBD', 'ANTI-E', 'ANTI', 'ANTI-W', 'PORT', 'SPN-W'] as const;

const MODE_SPEED_MPS: Record<WaypointTravelMode, number> = {
  walk: 7.5,
  fly: 140,
  flycycle: 185,
  ship: 720,
};

/** Six deterministic curated Arcward ring landmarks projected onto any active RingSpec. */
export const CURATED_RING_LANDMARKS: readonly CuratedLandmarkSpec[] = [
  {
    id: 'summit-observatory',
    name: 'Summit Observatory',
    category: 'ridge',
    summary: 'High-elevation ridge overlook watching the arch horizon and cloud decks.',
    sFrac: 0.04,
    uFrac: 0.34,
    hM: 920,
  },
  {
    id: 'arch-shadow-sanctuary',
    name: 'Arch-Shadow Sanctuary',
    category: 'valley',
    summary: 'Sheltered basin sitting directly beneath the overhead sun-shade lane.',
    sFrac: 0.12,
    uFrac: 0.0,
    hM: 140,
  },
  {
    id: 'spill-basalt-spire',
    name: 'Spill Basalt Spire',
    category: 'peak',
    summary: 'Towering basalt column flanking a coastal cataract corridor.',
    sFrac: 0.25,
    uFrac: 0.28,
    hM: 1180,
  },
  {
    id: 'estuary-tide-beacon',
    name: 'Estuary Tide Beacon',
    category: 'coast',
    summary: 'Sea-level channel marker guiding craft into the broad tidal delta.',
    sFrac: 0.41,
    uFrac: -0.24,
    hM: 28,
  },
  {
    id: 'rim-wall-overlook',
    name: 'Rim-Wall Overlook',
    category: 'rim',
    summary: 'Atmospheric retaining-wall bastion looking inward across the ring floor.',
    sFrac: 0.63,
    uFrac: 0.44,
    hM: 640,
  },
  {
    id: 'dawn-trench-harbor',
    name: 'Dawn Trench Harbor',
    category: 'harbor',
    summary: 'Deep-channel fjord port positioned in the spinward terminator approach.',
    sFrac: 0.82,
    uFrac: -0.18,
    hM: 45,
  },
];

export function normZero(v: number): number {
  return !Number.isFinite(v) || v === 0 ? 0 : v;
}

function safeCircM(spec: RingSpec | null | undefined): number {
  const c = spec?.circumferenceM;
  if (typeof c === 'number' && Number.isFinite(c) && c > 0) return c;
  return DEFAULT_CIRC_M;
}

function safeWidthM(spec: RingSpec | null | undefined): number {
  const w = spec?.widthM;
  if (typeof w === 'number' && Number.isFinite(w) && w >= 0) return w;
  return 200_000;
}

function safeRingPos(pos: RingPos | null | undefined, circumferenceM = DEFAULT_CIRC_M): RingPos {
  if (!pos || typeof pos !== 'object' || Array.isArray(pos)) {
    return { ts0: 0, s: 0, u: 0, h: 0 };
  }
  const circ =
    Number.isFinite(circumferenceM) && circumferenceM > 0 ? circumferenceM : DEFAULT_CIRC_M;
  const ts0 = Number.isFinite(pos.ts0) ? normZero(pos.ts0) : 0;
  const s = Number.isFinite(pos.s) ? normZero(pos.s) : 0;
  const u = Number.isFinite(pos.u) ? normZero(pos.u) : 0;
  const h = Number.isFinite(pos.h) ? normZero(pos.h) : 0;
  if (Math.abs(ts0) <= 1e11 && Math.abs(s) <= 1e14) {
    try {
      const norm = normalisePos({ ts0, s, u, h }, circ);
      if (Number.isFinite(norm.ts0) && Number.isFinite(norm.s)) return norm;
    } catch {
      // Fall back to sanitized raw coordinates on non-finite normalisePos boundary.
    }
  }
  return { ts0, s, u, h };
}

/**
 * Overflow-safe shortest signed ring distance `(to - from)` along `s` even when
 * `ts0 = 1e305` or `s = 1e308` exceeds `Number.MAX_SAFE_INTEGER`.
 */
export function safeSignedDeltaS(from: RingPos, to: RingPos, circumferenceM: number): number {
  const circ =
    Number.isFinite(circumferenceM) && circumferenceM > 0 ? circumferenceM : DEFAULT_CIRC_M;
  const safeFrom = safeRingPos(from, circ);
  const safeTo = safeRingPos(to, circ);
  const rawFromAbs = safeFrom.ts0 * TILE_BASE_M + safeFrom.s;
  const rawToAbs = safeTo.ts0 * TILE_BASE_M + safeTo.s;
  if (
    Number.isFinite(rawFromAbs) &&
    Number.isFinite(rawToAbs) &&
    Math.abs(rawFromAbs) <= 1e14 &&
    Math.abs(rawToAbs) <= 1e14
  ) {
    return normZero(deltaPosS(safeFrom, safeTo, circ));
  }
  const tilesAround = circ / TILE_BASE_M;
  const wrapCoord = (p: RingPos): number => {
    const tPart =
      Number.isFinite(tilesAround) && tilesAround > 0
        ? floorMod(p.ts0, tilesAround) * TILE_BASE_M
        : 0;
    const tWrap = Number.isFinite(tPart) ? floorMod(tPart, circ) : 0;
    const sWrap = floorMod(p.s, circ);
    const sum = tWrap + sWrap;
    return Number.isFinite(sum) ? floorMod(sum, circ) : tWrap;
  };
  let d = wrapCoord(safeTo) - wrapCoord(safeFrom);
  if (d > circ * 0.5) d -= circ;
  if (d < -circ * 0.5) d += circ;
  return normZero(d);
}

/** Projects the 6 curated landmarks onto concrete RingPos coordinates on `spec`. */
export function resolveCuratedLandmarks(spec: RingSpec): WaypointRecord[] {
  const circ = safeCircM(spec);
  const width = safeWidthM(spec);
  return CURATED_RING_LANDMARKS.map((lm) => {
    const baseS = floorMod(lm.sFrac * circ, circ);
    const pos2d = fromAbsS(
      baseS,
      circ,
      clamp(lm.uFrac * width, -width * 0.48, width * 0.48),
      lm.hM,
    );
    return {
      id: `landmark:${lm.id}`,
      kind: 'landmark',
      name: lm.name,
      category: lm.category,
      summary: lm.summary,
      pos: safeRingPos(pos2d, circ),
      createdAtMs: 0,
    };
  });
}

export function cardinalForDeg(deg: number): string {
  const wrapped = floorMod(Number.isFinite(deg) ? deg : 0, 360);
  const idx = Math.round(wrapped / 45) % CARDINALS.length;
  return CARDINALS[idx] ?? 'SPN';
}

export function formatDistanceM(distanceM: number): string {
  const d = Number.isFinite(distanceM) && distanceM >= 0 ? distanceM : 0;
  if (d >= 1_000_000) return `${(d / 1000).toFixed(0)} km`;
  if (d >= 10_000) return `${(d / 1000).toFixed(1)} km`;
  if (d >= 1000) return `${(d / 1000).toFixed(2)} km`;
  return `${Math.round(d)} m`;
}

export function formatEtaS(etaS: number | null): string {
  if (etaS === null || !Number.isFinite(etaS) || etaS < 0) return '--';
  const sec = Math.round(etaS);
  if (sec < 60) return `${sec}s`;
  if (sec < 3600) {
    const m = Math.floor(sec / 60);
    const s = sec % 60;
    return `${m}m ${String(s).padStart(2, '0')}s`;
  }
  const h = Math.floor(sec / 3600);
  if (h > 99) return '>99h';
  const m = Math.floor((sec % 3600) / 60);
  return `${h}h ${String(m).padStart(2, '0')}m`;
}

/** Computes adaptive travel speed across Walk, Fly, Flycycle, and Pulse-Boost Ship modes. */
export function resolveEffectiveTravelSpeedMps(eta?: EtaInput): number {
  const mode = eta?.mode ?? 'walk';
  const base = Object.hasOwn(MODE_SPEED_MPS, mode) ? MODE_SPEED_MPS[mode] : MODE_SPEED_MPS.walk;
  const live = eta?.liveSpeedMps;
  if (typeof live === 'number' && Number.isFinite(live) && live > base * 0.65) {
    return clamp(live, 1, 25_000);
  }
  return base;
}

/** Formats a shareable Ring-Address URL pointing directly at `waypoint.pos` on `spec`. */
export function buildWaypointShareUrl(
  spec: RingSpec,
  baseAddress: WorldAddress,
  waypointPos: RingPos,
): string {
  try {
    const safeBase: WorldAddress =
      baseAddress && typeof baseAddress === 'object' && !Array.isArray(baseAddress)
        ? baseAddress
        : { ring: spec?.name || 'amber-hollow', overrides: {}, flags: [] };
    const safePos = safeRingPos(waypointPos, safeCircM(spec));
    const addr = addressFromView(spec, safeBase, { pos: safePos, look: [0, 0], timeS: 0 });
    return formatAddress({
      ...addr,
      flags: Array.isArray(safeBase.flags) ? safeBase.flags : [],
    });
  } catch {
    return `/r/${spec?.name || 'amber-hollow'}`;
  }
}

/** Computes seam-safe azimuth bearing, relative compass angle, 3D distance, and ETA. */
export function computeWaypointBearing(
  spec: RingSpec,
  baseAddress: WorldAddress,
  viewerPos: RingPos,
  viewerLook: readonly [number, number],
  waypoint: WaypointRecord,
  eta?: EtaInput,
): WaypointBearing {
  const circ = safeCircM(spec);
  const from = safeRingPos(viewerPos, circ);
  const to = safeRingPos(waypoint.pos, circ);
  const deltaSM = safeSignedDeltaS(from, to, circ);
  const deltaUM = normZero(to.u - from.u);
  const altitudeDeltaM = normZero(to.h - from.h);
  const horizontalM = normZero(dhypot(deltaSM, deltaUM));
  const distance3dM = normZero(dhypot(horizontalM, altitudeDeltaM));

  // Bearing: 0 deg = +s (spinward), 90 deg = +u (starboard), 180 deg = -s, 270 deg = -u.
  const rawBearingRad = horizontalM > 0.001 ? datan2(deltaUM, deltaSM) : 0;
  const bearingDeg = normZero(floorMod(rawBearingRad * DEG_PER_RAD, 360));
  const yawRad =
    viewerLook && typeof viewerLook[0] === 'number' && Number.isFinite(viewerLook[0])
      ? viewerLook[0]
      : 0;
  const headingDeg = floorMod(yawRad * DEG_PER_RAD, 360);
  let rel = bearingDeg - headingDeg;
  if (rel > 180) rel -= 360;
  if (rel < -180) rel += 360;
  const relativeAngleDeg = normZero(rel);

  const travelSpeedMps = resolveEffectiveTravelSpeedMps(eta);
  const etaS = distance3dM > 0.5 ? normZero(distance3dM / travelSpeedMps) : 0;

  return {
    waypoint,
    deltaSM,
    deltaUM,
    horizontalM,
    distance3dM,
    altitudeDeltaM,
    bearingDeg,
    relativeAngleDeg,
    cardinal: cardinalForDeg(bearingDeg),
    etaS,
    etaText: formatEtaS(etaS),
    shareUrl: buildWaypointShareUrl(spec, baseAddress, to),
  };
}
