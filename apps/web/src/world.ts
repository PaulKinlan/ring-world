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
 * One band of sectors: [start, end) metres along (or across, from the -u edge), the last
 * band cut short by the ring's end. Its centre is the middle of what is on the ring, so on
 * a ring narrower than a sector the only band across is centred on the centre line.
 * Proposed decision 2026-12-08-sector-grid-geometry.
 */
function band(index: number, size: number, extent: number): { start: number; centre: number } {
  const start = index * size;
  const end = Math.min(start + size, extent);
  return { start, centre: (start + end) / 2 };
}

/** Sectors along and across. Along is capped by the sector word range, across likewise. */
export function sectorCounts(spec: RingSpec): { along: number; across: number } {
  const size = sectorSizeM(spec);
  return {
    along: Math.min(Math.ceil(spec.circumferenceM / size), SECTOR_I_LIMIT),
    across: Math.min(Math.ceil(spec.widthM / size), SECTOR_J_LIMIT),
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
  let across = W / 2;
  if (a.sector !== undefined) {
    const ij = decodeSector(a.sector);
    if (!ij) return null;
    const counts = sectorCounts(spec);
    if (ij[0] >= counts.along || ij[1] >= counts.across) return null;
    along = band(ij[0], size, spec.circumferenceM).centre + (a.x ?? 0) * 1000;
    across = band(ij[1], size, W).centre + (a.y ?? 0) * 1000;
  }
  const u = Math.min(Math.max(across - W / 2, -W / 2), W / 2);
  const place: Place = {
    pos: fromAbsS(along, spec.circumferenceM, u, 0),
    look: a.look ? [a.look[0] * DEG, a.look[1] * DEG] : [0, 0],
  };
  if (a.alt !== undefined) place.altM = a.alt;
  return place;
}

/** The sector and kilometre offsets of a position. */
export function sectorOf(
  spec: RingSpec,
  pos: RingPos,
): { sector: string; x: number; y: number; along: number; across: number } {
  const size = sectorSizeM(spec);
  const counts = sectorCounts(spec);
  const along = floorMod(absS(pos), spec.circumferenceM);
  const across = Math.min(Math.max(pos.u + spec.widthM / 2, 0), spec.widthM);
  const i = Math.min(Math.floor(along / size), counts.along - 1);
  const j = Math.min(Math.floor(across / size), counts.across - 1);
  const x = (along - band(i, size, spec.circumferenceM).centre) / 1000;
  const y = (across - band(j, size, spec.widthM).centre) / 1000;
  return { sector: encodeSector(i, j), x, y, along, across };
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
