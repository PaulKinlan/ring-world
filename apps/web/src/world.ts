// The ring and the place in it, from an address and back (07). The one file that uses
// ringspec and light, so swapping their stand-ins for the real packages is one edit here.
import { decodeSector, encodeSector } from '@arcward/address';
import {
  absS,
  floorMod,
  type RingOverrides,
  type RingPos,
  type RingSpec,
  type WorldAddress,
} from '@arcward/core';
import {
  CYLINDER_LIGHT_SOURCES_FLAG,
  frameDayFractionAt,
  frameTimeForDayFraction,
} from '@arcward/light';
import {
  CLASS_ATMOSPHERE_FLAG,
  type Place,
  type RingSpecOptions,
  ringSpecFromName,
  placeFromAddress as ringspecPlaceFromAddress,
  sectorOf as ringspecSectorOf,
  type SectorLocation,
  sectorCounts,
  sectorSizeM,
  wrapRingAbsS,
} from '@arcward/ringspec';

export {
  CLASS_ATMOSPHERE_FLAG,
  type Place,
  type RingSpecOptions,
  ringSpecFromName,
  sectorCounts,
  sectorSizeM,
};

/** The profile changes the hashed star and air. All /w/ clients, including MCP, must
 * build the same spec for logs, render messages and verified writes (#6176). */
export function usesClassAtmosphere(address: WorldAddress, flags: readonly string[]): boolean {
  return address.shared === true || (Array.isArray(flags) && flags.includes(CLASS_ATMOSPHERE_FLAG));
}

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
 * Resolves the active terrain generator version (`1 | 2 | undefined`) from the current
 * `RingSpec` or URL query (`?terrainVersion=1|2`), preserving `v2` across ring swaps (#7010).
 */
export function resolvePreservedTerrainVersion(
  spec?: Pick<RingSpec, 'terrainVersion'> | null,
  search: string | undefined = typeof globalThis.location?.search === 'string'
    ? globalThis.location.search
    : undefined,
): 1 | 2 | undefined {
  if (isPlainRecord(spec)) {
    if (spec.terrainVersion === 2) return 2;
    if (spec.terrainVersion === 1) return 1;
  }
  if (typeof search === 'string' && search.length > 0) {
    try {
      const raw = new URLSearchParams(search).get('terrainVersion')?.trim();
      if (raw === '2') return 2;
      if (raw === '1') return 1;
    } catch {
      // Ignore malformed query strings in synthetic environments.
    }
  }
  return undefined;
}

function normalizeZero(v: number): number {
  return v === 0 ? 0 : v;
}

function isPlainRecord(v: unknown): v is Record<string, unknown> {
  return Boolean(v) && typeof v === 'object' && !Array.isArray(v);
}

const DEG = Math.PI / 180;

/**
 * Where an address puts you. Without a sector: the start of the ring on the centre line.
 * With a sector but no position: the sector's centre (later: worldgen's viewpoint).
 * Returns null if the sector does not exist on this ring.
 */
export function placeFromAddress(spec: RingSpec, a: WorldAddress): Place | null {
  return ringspecPlaceFromAddress(spec, a, decodeSector);
}

/** The sector (with signed j) and kilometre offsets of a position. */
export function sectorOf(spec: RingSpec, pos: RingPos): SectorLocation {
  return ringspecSectorOf(spec, pos, encodeSector);
}

function sourceClock(flags?: readonly string[]): boolean {
  return Array.isArray(flags) && flags.includes(CYLINDER_LIGHT_SOURCES_FLAG);
}

/** Game time for `?t=` at a place, using the resolved worker flags. */
export function timeForT(
  spec: RingSpec,
  pos: RingPos,
  t: number,
  flags?: readonly string[],
): number {
  if (!isPlainRecord(spec)) return 0;
  const raw = isPlainRecord(pos) ? absS(pos) : 0;
  const s = Number.isFinite(raw) ? raw : wrapRingAbsS(pos, spec.circumferenceM ?? 0);
  const safeT = typeof t === 'number' && Number.isFinite(t) ? t : 0;
  const res = frameTimeForDayFraction(spec, s, safeT, sourceClock(flags));
  return Number.isFinite(res) ? normalizeZero(res) : 0;
}

/** The `t` of an address for a game time at a place: the inverse of timeForT. */
export function tAt(
  spec: RingSpec,
  pos: RingPos,
  timeS: number,
  flags?: readonly string[],
): number {
  if (!isPlainRecord(spec)) return 0;
  const raw = isPlainRecord(pos) ? absS(pos) : 0;
  const s = Number.isFinite(raw) ? raw : wrapRingAbsS(pos, spec.circumferenceM ?? 0);
  const safeTimeS = typeof timeS === 'number' && Number.isFinite(timeS) ? timeS : 0;
  const res = frameDayFractionAt(spec, s, safeTimeS, sourceClock(flags));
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
  flags: readonly string[] | undefined = base?.flags,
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
  const rawT = tAt(spec, safeView?.pos as RingPos, safeTimeS, flags);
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
