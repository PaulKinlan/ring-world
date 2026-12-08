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
  type WorldAddress,
} from '@arcward/core';
import { dayLengthS, timeForDayFraction } from './stubs/light.ts';
import { ringSpecFromName, sectorSizeM } from './stubs/ringspec.ts';

export { ringSpecFromName, sectorSizeM };

export function buildRing(
  name: string,
  overrides: RingOverrides,
): { spec: RingSpec; corrected: RingOverrides } {
  return ringSpecFromName(name, overrides);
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

/**
 * Signed j in the sector word, by zigzag (0, -1, 1, -2, ... as 0, 1, 2, 3, ...). The
 * address package will carry signed j itself; then delete these two and pass j through.
 */
export function zigzagJ(j: number): number {
  return j >= 0 ? 2 * j : -2 * j - 1;
}
export function unzigzagJ(n: number): number {
  return n % 2 === 0 ? n / 2 : -(n + 1) / 2;
}

/** Sectors along, and the largest |j| across. Capped by the sector word range. */
export function sectorCounts(spec: RingSpec): { along: number; maxAbsJ: number } {
  const size = sectorSizeM(spec);
  return {
    along: Math.min(Math.ceil(spec.circumferenceM / size), SECTOR_I_LIMIT),
    maxAbsJ: Math.min(maxAbsJ(size, spec.widthM), Math.floor((SECTOR_J_LIMIT - 1) / 2)),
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
  const size = sectorSizeM(spec);
  const W = spec.widthM;
  let along = 0;
  let u = 0;
  if (a.sector !== undefined) {
    const ij = decodeSector(a.sector);
    if (!ij) return null;
    const counts = sectorCounts(spec);
    const j = unzigzagJ(ij[1]);
    if (ij[0] >= counts.along || Math.abs(j) > counts.maxAbsJ) return null;
    along = alongCentre(ij[0], size, spec.circumferenceM) + (a.x ?? 0) * 1000;
    u = acrossCentre(j, size, W) + (a.y ?? 0) * 1000;
  }
  const place: Place = {
    pos: fromAbsS(along, spec.circumferenceM, Math.min(Math.max(u, -W / 2), W / 2), 0),
    look: a.look ? [a.look[0] * DEG, a.look[1] * DEG] : [0, 0],
  };
  if (a.alt !== undefined) place.altM = a.alt;
  return place;
}

/** The sector (with signed j) and kilometre offsets of a position. */
export function sectorOf(
  spec: RingSpec,
  pos: RingPos,
): { sector: string; i: number; j: number; x: number; y: number } {
  const size = sectorSizeM(spec);
  const counts = sectorCounts(spec);
  const along = floorMod(absS(pos), spec.circumferenceM);
  const u = Math.min(Math.max(pos.u, -spec.widthM / 2), spec.widthM / 2);
  const i = Math.min(Math.floor(along / size), counts.along - 1);
  const j = Math.min(Math.max(Math.floor(u / size + 0.5), -counts.maxAbsJ), counts.maxAbsJ);
  const x = (along - alongCentre(i, size, spec.circumferenceM)) / 1000;
  const y = (u - acrossCentre(j, size, spec.widthM)) / 1000;
  return { sector: encodeSector(i, zigzagJ(j)), i, j, x, y };
}

/** Game time for `?t=` at a place. */
export function timeForT(spec: RingSpec, pos: RingPos, t: number): number {
  return timeForDayFraction(spec, absS(pos), t);
}

/** The `t` of an address for a game time at a place: the inverse of timeForT. */
export function tAt(spec: RingSpec, pos: RingPos, timeS: number): number {
  const day = dayLengthS(spec);
  if (!(day > 0)) return 0;
  const t0 = timeForDayFraction(spec, absS(pos), 0);
  return floorMod((timeS - t0) / day, 1);
}

/**
 * The address of where the view is, keeping the ring, overrides, gen and flags of `base`.
 * `alt` is left out: the main thread does not know the ground height.
 */
export function addressFromView(
  spec: RingSpec,
  base: WorldAddress,
  view: { pos: RingPos; look: [number, number]; timeS: number },
): WorldAddress {
  const s = sectorOf(spec, view.pos);
  const a: WorldAddress = {
    ring: base.ring,
    sector: s.sector,
    x: s.x,
    y: s.y,
    t: tAt(spec, view.pos, view.timeS),
    look: [floorMod(view.look[0] / DEG, 360), Math.min(90, Math.max(-90, view.look[1] / DEG))],
    overrides: base.overrides,
    flags: base.flags,
  };
  if (base.gen !== undefined) a.gen = base.gen;
  return a;
}
