// The ring and the place in it, from an address and back (07). The one file that uses
// ringspec and light, so swapping their stand-ins for the real packages is one edit here.
import { decodeSector, encodeSector, SECTOR_I_LIMIT, SECTOR_J_LIMIT } from '@arcward/address';
import {
  absS,
  floorMod,
  fromAbsS,
  type RingOverrides,
  type RingPos,
  type RingSpec,
  TILE_BASE_M,
  type WorldAddress,
} from '@arcward/core';
import { dayFractionAt, timeForDayFraction } from '@arcward/light';
import {
  CLASS_ATMOSPHERE_FLAG,
  type RingSpecOptions,
  ringSpecFromName,
  sectorSizeM,
} from '@arcward/ringspec';

export { CLASS_ATMOSPHERE_FLAG, type RingSpecOptions, ringSpecFromName, sectorSizeM };

export function buildRing(
  name: string,
  overrides: RingOverrides,
  options?: RingSpecOptions,
): { spec: RingSpec; corrected: RingOverrides } {
  const safeName = typeof name === 'string' ? name : '';
  const safeOverrides =
    overrides && typeof overrides === 'object' && !Array.isArray(overrides) ? overrides : {};
  return ringSpecFromName(safeName, safeOverrides, options);
}

/**
 * One band of sectors along the ring: [start, end) metres of absolute s, the last band
 * cut short by the ring's end. Its centre is the middle of what is on the ring.
 * Decision 2026-12-08-sector-grid-geometry (accepted).
 */
function alongCentre(i: number, size: number, circumference: number): number {
  const start = i * size;
  return (start + Math.min(start + size, circumference)) / 2;
}

/**
 * Across, sectors are counted from the centre line: j (signed) covers u in
 * [(j - 1/2)·S, (j + 1/2)·S), cut short by the rims; its centre is the middle of the part
 * on the ring, so a ring narrower than a sector has only j = 0, centred on u = 0.
 */
function acrossCentre(j: number, size: number, width: number): number {
  const lo = Math.max((j - 0.5) * size, -width / 2);
  const hi = Math.min((j + 0.5) * size, width / 2);
  return (lo + hi) / 2;
}

/** The largest |j| on a ring: the last band whose lower edge is inside the rim. */
function maxAbsJ(size: number, width: number): number {
  return Math.max(0, Math.ceil(width / (2 * size) + 0.5) - 1);
}

function safePositive(v: number | undefined, fallback: number): number {
  return typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : fallback;
}

function normalizeZero(v: number): number {
  return v === 0 ? 0 : v;
}

function isPlainRecord(v: unknown): v is Record<string, unknown> {
  return Boolean(v) && typeof v === 'object' && !Array.isArray(v);
}

function safeSectorSize(spec: RingSpec | null | undefined): number {
  if (!isPlainRecord(spec)) return 1;
  const raw = sectorSizeM(spec);
  return Number.isFinite(raw) && raw > 0 ? raw : 1;
}

/** Wraps `pos` into `[0, circumferenceM)` safely even when `pos.ts0 * TILE_BASE_M` overflows float64. */
function safeAbsSOnRing(pos: RingPos | null | undefined, circumferenceM: number): number {
  if (!isPlainRecord(pos) || !Number.isFinite(circumferenceM) || circumferenceM <= 0) return 0;
  const raw = absS(pos);
  if (Number.isFinite(raw)) return normalizeZero(floorMod(raw, circumferenceM));
  const ts0 = typeof pos.ts0 === 'number' && Number.isFinite(pos.ts0) ? pos.ts0 : 0;
  const s = typeof pos.s === 'number' && Number.isFinite(pos.s) ? pos.s : 0;
  const tilesAround = circumferenceM / TILE_BASE_M;
  const wrappedTs0 =
    Number.isFinite(tilesAround) && tilesAround > 0 ? floorMod(ts0, tilesAround) : 0;
  const wrappedS = floorMod(s, circumferenceM);
  const combined = wrappedTs0 * TILE_BASE_M + wrappedS;
  return Number.isFinite(combined) ? normalizeZero(floorMod(combined, circumferenceM)) : 0;
}

/** Sectors along, and the largest |j| across. Capped by the sector word range. */
export function sectorCounts(spec: RingSpec): { along: number; maxAbsJ: number } {
  const size = safeSectorSize(spec);
  const circ = safePositive(spec?.circumferenceM, size);
  const width = safePositive(spec?.widthM, 0);
  const rawAlong = Math.ceil(circ / size);
  const along =
    Number.isFinite(rawAlong) && rawAlong >= 1
      ? Math.min(rawAlong, SECTOR_I_LIMIT)
      : SECTOR_I_LIMIT;
  const rawMaxJ = maxAbsJ(size, width);
  const clampedMaxJ =
    Number.isFinite(rawMaxJ) && rawMaxJ >= 0
      ? Math.min(rawMaxJ, SECTOR_J_LIMIT - 1)
      : SECTOR_J_LIMIT - 1;
  return {
    along,
    maxAbsJ: clampedMaxJ,
  };
}

export interface Place {
  pos: RingPos;
  /** [yaw, pitch] radians, as in core messages. */
  look: [number, number];
  /** Metres above the ground, if the address gave one. */
  altM?: number;
}

const DEG = Math.PI / 180;

/**
 * Where an address puts you. Without a sector: the start of the ring on the centre line.
 * With a sector but no position: the sector's centre (later: worldgen's viewpoint).
 * Returns null if the sector does not exist on this ring.
 */
export function placeFromAddress(spec: RingSpec, a: WorldAddress): Place | null {
  if (
    !isPlainRecord(spec) ||
    !isPlainRecord(a) ||
    typeof spec.circumferenceM !== 'number' ||
    !Number.isFinite(spec.circumferenceM) ||
    spec.circumferenceM <= 0
  ) {
    return null;
  }
  if (typeof spec.widthM !== 'number' || !Number.isFinite(spec.widthM) || spec.widthM < 0) {
    return null;
  }
  const size = safeSectorSize(spec);
  const W = spec.widthM;
  const C = spec.circumferenceM;
  let along = 0;
  let u = 0;
  if (a.sector !== undefined) {
    if (typeof a.sector !== 'string') return null;
    const ij = decodeSector(a.sector);
    if (!ij) return null;
    const counts = sectorCounts(spec);
    const i = ij[0];
    const j = ij[1];
    if (!Number.isFinite(i) || !Number.isFinite(j) || i < 0 || i >= counts.along) return null;
    if (Math.abs(j) > counts.maxAbsJ) return null;
    const ax = typeof a.x === 'number' && Number.isFinite(a.x) ? a.x : 0;
    const ay = typeof a.y === 'number' && Number.isFinite(a.y) ? a.y : 0;
    const dxM = ax * 1000;
    const dyM = ay * 1000;
    const baseAlong = alongCentre(i, size, C);
    const rawAlong = baseAlong + dxM;
    along = Number.isFinite(rawAlong)
      ? rawAlong
      : floorMod(baseAlong, C) + (Number.isFinite(dxM) ? floorMod(dxM, C) : 0);
    const rimBound = Math.sign(ay) * (W / 2);
    const rawU = Number.isFinite(dyM) ? acrossCentre(j, size, W) + dyM : rimBound;
    u = Number.isFinite(rawU) ? rawU : rimBound;
  }
  const look = Array.isArray(a.look) && a.look.length >= 2 ? a.look : null;
  const yawDeg = look && typeof look[0] === 'number' && Number.isFinite(look[0]) ? look[0] : 0;
  const pitchDeg = look && typeof look[1] === 'number' && Number.isFinite(look[1]) ? look[1] : 0;
  const yawRad = normalizeZero(yawDeg * DEG);
  const pitchRad = normalizeZero(pitchDeg * DEG);
  const clampedU = normalizeZero(Math.min(Math.max(u, -W / 2), W / 2));
  const place: Place = {
    pos: fromAbsS(along, C, clampedU, 0),
    look: [Number.isFinite(yawRad) ? yawRad : 0, Number.isFinite(pitchRad) ? pitchRad : 0],
  };
  if (typeof a.alt === 'number' && Number.isFinite(a.alt)) place.altM = normalizeZero(a.alt);
  return place;
}

/** The sector (with signed j) and kilometre offsets of a position. */
export function sectorOf(
  spec: RingSpec,
  pos: RingPos,
): { sector: string; i: number; j: number; x: number; y: number } {
  const size = safeSectorSize(spec);
  const counts = sectorCounts(spec);
  const C = safePositive(isPlainRecord(spec) ? spec.circumferenceM : undefined, size);
  const W = safePositive(isPlainRecord(spec) ? spec.widthM : undefined, 0);
  const along = safeAbsSOnRing(pos, C);
  const rawU =
    isPlainRecord(pos) && typeof pos.u === 'number' && Number.isFinite(pos.u) ? pos.u : 0;
  const u = Math.min(Math.max(rawU, -W / 2), W / 2);
  const rawI = Math.floor(along / size);
  const i = Number.isFinite(rawI) ? Math.max(0, Math.min(rawI, counts.along - 1)) : 0;
  const rawJ = Math.floor(u / size + 0.5);
  const j = Number.isFinite(rawJ) ? Math.min(Math.max(rawJ, -counts.maxAbsJ), counts.maxAbsJ) : 0;
  const rawX = (along - alongCentre(i, size, C)) / 1000;
  const rawY = (u - acrossCentre(j, size, W)) / 1000;
  const x = Number.isFinite(rawX) ? normalizeZero(rawX) : 0;
  const y = Number.isFinite(rawY) ? normalizeZero(rawY) : 0;
  return { sector: encodeSector(i, j), i, j, x, y };
}

/** Game time for `?t=` at a place. */
export function timeForT(spec: RingSpec, pos: RingPos, t: number): number {
  if (!isPlainRecord(spec)) return 0;
  const raw = isPlainRecord(pos) ? absS(pos) : 0;
  const s = Number.isFinite(raw) ? raw : safeAbsSOnRing(pos, spec.circumferenceM ?? 0);
  const safeT = typeof t === 'number' && Number.isFinite(t) ? t : 0;
  const res = timeForDayFraction(spec, s, safeT);
  return Number.isFinite(res) ? normalizeZero(res) : 0;
}

/** The `t` of an address for a game time at a place: the inverse of timeForT. */
export function tAt(spec: RingSpec, pos: RingPos, timeS: number): number {
  if (!isPlainRecord(spec)) return 0;
  const raw = isPlainRecord(pos) ? absS(pos) : 0;
  const s = Number.isFinite(raw) ? raw : safeAbsSOnRing(pos, spec.circumferenceM ?? 0);
  const safeTimeS = typeof timeS === 'number' && Number.isFinite(timeS) ? timeS : 0;
  const res = dayFractionAt(spec, s, safeTimeS);
  return Number.isFinite(res) ? normalizeZero(res) : 0;
}

/**
 * The address of where the view is, keeping the ring, shared mode, overrides, gen and flags of `base`.
 * `alt` is left out: the main thread does not know the ground height. `t` is left out when the
 * view is at the ring's real time (design 61).
 */
export function addressFromView(
  spec: RingSpec,
  base: WorldAddress,
  view: {
    pos: RingPos;
    look: [number, number];
    timeS: number;
    /** Ring time now, from the sim's `view` in the clock's real mode (design 61). */
    ringNowS?: number;
    previewing?: boolean;
  },
): WorldAddress {
  const safeBase = isPlainRecord(base) ? base : null;
  const safeView = isPlainRecord(view) ? view : null;
  const s = sectorOf(spec, safeView?.pos as RingPos);
  const hasLook = Array.isArray(safeView?.look) && safeView.look.length >= 2;
  const rawYaw =
    hasLook && typeof safeView.look[0] === 'number' && Number.isFinite(safeView.look[0])
      ? safeView.look[0]
      : 0;
  const rawPitch =
    hasLook && typeof safeView.look[1] === 'number' && Number.isFinite(safeView.look[1])
      ? safeView.look[1]
      : 0;
  const yawDeg = rawYaw / DEG;
  const rawWrappedYaw = Number.isFinite(yawDeg)
    ? floorMod(yawDeg, 360)
    : floorMod(rawYaw, 2 * Math.PI) / DEG;
  const wrappedYaw =
    Number.isFinite(rawWrappedYaw) && rawWrappedYaw >= 0 && rawWrappedYaw < 360
      ? normalizeZero(rawWrappedYaw)
      : 0;
  const pitchDeg = rawPitch / DEG;
  const clampedPitch = Number.isFinite(pitchDeg)
    ? normalizeZero(Math.min(90, Math.max(-90, pitchDeg)))
    : 0;
  const safeTimeS =
    typeof safeView?.timeS === 'number' && Number.isFinite(safeView.timeS) ? safeView.timeS : 0;
  const rawT = tAt(spec, safeView?.pos as RingPos, safeTimeS);
  const a: WorldAddress = {
    ring: typeof safeBase?.ring === 'string' ? safeBase.ring : '',
    sector: s.sector,
    x: s.x,
    y: s.y,
    t: Number.isFinite(rawT) ? normalizeZero(rawT) : 0,
    look: [wrappedYaw, clampedPitch],
    overrides: isPlainRecord(safeBase?.overrides) ? safeBase.overrides : {},
    flags: Array.isArray(safeBase?.flags) ? safeBase.flags : [],
  };
  // Ring time (61): a ring at now has no time in its address, so the link opens at now for
  // whoever follows it. A preview keeps its `t`, and so does every view without ring time.
  if (typeof safeView?.ringNowS === 'number' && safeView.previewing !== true) delete a.t;
  if (safeBase?.shared === true) a.shared = true;
  if (typeof safeBase?.gen === 'string') a.gen = safeBase.gen;
  return a;
}
