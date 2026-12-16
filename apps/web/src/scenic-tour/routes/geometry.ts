import {
  DEFAULT_WORLD_GENERATOR,
  floorMod,
  type Ground,
  normalisePos,
  type RingPos,
  type RingSpec,
  TILE_BASE_M,
} from '@arcward/core';
import { groundFor, ringContext } from '@arcward/worldgen';
import {
  CYLINDER_MAX_H_FRAC,
  CYLINDER_MAX_U_FRAC,
  RIM_MARGIN_M,
  SCENIC_ALTITUDE_PROFILE_SCALES,
  SCENIC_TOUR_FLAG,
  type ScenicAltitudeProfile,
  type ScenicCylinderWorldKind,
  type ScenicLegMetrics,
  type ScenicTourShareUrlOptions,
  type ScenicTourStop,
} from './types.ts';

const groundCache = new WeakMap<RingSpec, Ground>();

/** Returns the WeakMap-cached `@arcward/worldgen` ground sampler for `spec`. */
export function getGround(spec: RingSpec): Ground {
  let g = groundCache.get(spec);
  if (!g) {
    g = groundFor(ringContext(spec));
    groundCache.set(spec, g);
  }
  return g;
}

/** Clamps lateral `u` strictly inside safe scenic flyover rim bounds for `spec`. */
export function clampU(u: number, spec: RingSpec): number {
  const halfW = spec.widthM * 0.5;
  const limit =
    spec.ends === 'caps'
      ? Math.min(halfW * (CYLINDER_MAX_U_FRAC * 2), Math.max(0, halfW - RIM_MARGIN_M))
      : halfW > RIM_MARGIN_M
        ? halfW - RIM_MARGIN_M
        : halfW * 0.85;
  if (!Number.isFinite(u)) return 0;
  return Math.max(-limit, Math.min(limit, u));
}

/** Clamps O'Neill cylinder waypoint altitude strictly below `0.85 * radiusM`. */
export function clampCylinderH(h: number, radiusM: number): number {
  const safeR = Number.isFinite(radiusM) && radiusM > 0 ? radiusM : 1_000;
  const maxH = safeR * CYLINDER_MAX_H_FRAC;
  if (!Number.isFinite(h)) return Math.min(24, maxH);
  return Math.max(Math.min(12, maxH), Math.min(maxH, h));
}

/** Wraps and clamps a scenic waypoint offset `(ds, du, h)` relative to `base`. */
export function wrapAt(spec: RingSpec, base: RingPos, ds: number, du: number, h: number): RingPos {
  const n = normalisePos(
    {
      ts0: base.ts0,
      s: base.s + ds,
      u: clampU(base.u + du, spec),
      h: Number.isFinite(h) ? h : 0,
    },
    spec.circumferenceM,
  );
  return { ts0: n.ts0, s: n.s, u: clampU(n.u, spec), h: n.h };
}

/** Safely samples `ground.heightAt` and falls back to `0` on non-finite results or throws. */
export function safeGroundH(ground: Ground, pos: Readonly<RingPos>): number {
  try {
    const h = ground.heightAt(pos.ts0, pos.s, pos.u);
    return Number.isFinite(h) ? h : 0;
  } catch {
    return 0;
  }
}

/** Normalizes Option B O'Neill cylinder band counts (even `6` & odd `3` -> `3` land/window pairs). */
export function normalizeOptionBBandPairs(
  spec: (Pick<RingSpec, 'ends' | 'bands'> & { readonly generator?: string }) | null | undefined,
): number {
  if (!spec || typeof spec !== 'object' || Array.isArray(spec) || spec.ends !== 'caps') return 0;
  const fallbackBands =
    typeof spec.generator === 'string' && spec.generator.trim().toLowerCase() === 'oneill-banded-v1'
      ? 6
      : 1;
  const raw = Math.floor(
    typeof spec.bands === 'number' && Number.isFinite(spec.bands) ? spec.bands : fallbackBands,
  );
  if (!Number.isFinite(raw) || raw < 2) return 0;
  return raw % 2 === 0 ? Math.min(12, Math.floor(raw / 2)) : Math.min(12, raw);
}

function mulModFinite(a: number, b: number, m: number): number {
  if (!Number.isFinite(a) || !Number.isFinite(b) || !Number.isFinite(m) || m <= 0) return 0;
  let x = a % m;
  const y = b % m;
  const direct = x * y;
  if (Number.isFinite(direct)) {
    const r = direct % m;
    return r === 0 ? 0 : r;
  }
  const sign = x < 0 ? -1 : 1;
  x = Math.abs(x);
  let intPart = Math.floor(x);
  const fracPart = x - intPart;
  let acc = (fracPart * y) % m;
  let add = y;
  while (intPart > 0) {
    if (intPart % 2 === 1) {
      acc = (acc + add) % m;
    }
    add = (add + add) % m;
    intPart = Math.floor(intPart / 2);
  }
  return acc === 0 ? 0 : sign * acc;
}

/** Overflow-safe multi-tile wrap of `pos` into `[0, circumferenceM)`. */
export function wrapScenicAbsS(
  pos: Pick<RingPos, 'ts0' | 's'> | null | undefined,
  circumferenceM: number,
): number {
  if (
    !pos ||
    typeof pos !== 'object' ||
    Array.isArray(pos) ||
    !Number.isFinite(circumferenceM) ||
    circumferenceM <= 0
  ) {
    return 0;
  }
  const ts0 = Number.isFinite(pos.ts0) ? pos.ts0 : 0;
  const s = Number.isFinite(pos.s) ? pos.s : 0;
  const raw = ts0 * TILE_BASE_M + s;
  if (Number.isFinite(raw)) {
    const w = floorMod(raw, circumferenceM);
    return w === 0 ? 0 : w;
  }
  const tileMod = floorMod(TILE_BASE_M, circumferenceM);
  const tsPart = mulModFinite(ts0 % circumferenceM, tileMod, circumferenceM);
  const sPart = s % circumferenceM;
  const w = floorMod(tsPart + sPart, circumferenceM);
  return !Number.isFinite(w) || w === 0 ? 0 : w;
}

/** True when `pos` lies over an Option B O'Neill transparent glass window strip (odd strip index). */
export function isScenicPosOnOptionBWindow(
  spec:
    | (Pick<RingSpec, 'circumferenceM' | 'ends' | 'bands'> & { readonly generator?: string })
    | null
    | undefined,
  pos: Readonly<RingPos> | null | undefined,
): boolean {
  const pairs = normalizeOptionBBandPairs(spec);
  if (
    pairs <= 0 ||
    !spec ||
    !pos ||
    typeof pos !== 'object' ||
    Array.isArray(pos) ||
    !Number.isFinite(spec.circumferenceM) ||
    spec.circumferenceM <= 0
  ) {
    return false;
  }
  const stripCount = pairs * 2;
  const absS = wrapScenicAbsS(pos, spec.circumferenceM);
  const stripIdx = Math.floor((absS / spec.circumferenceM) * stripCount) % stripCount;
  return stripIdx % 2 === 1;
}

/** Classifies an O'Neill cylinder spec as continuous or banded habitat. */
export function classifyOneillWorldKind(spec: RingSpec): ScenicCylinderWorldKind {
  return normalizeOptionBBandPairs(spec) > 0 ? 'oneill-banded' : 'oneill-continuous';
}

/** Normalizes any unknown altitude profile input to `'vista-cruise'`. */
export function normalizeAltitudeProfile(profile?: ScenicAltitudeProfile): ScenicAltitudeProfile {
  if (profile === 'ridge-skim' || profile === 'vista-cruise' || profile === 'high-panorama') {
    return profile;
  }
  return 'vista-cruise';
}

/** Scales baseline AGL altitude for the requested altitude profile with an 18 m safety floor. */
export function scaleAgl(baseAglM: number, profile: ScenicAltitudeProfile): number {
  const scaled = Math.round(baseAglM * SCENIC_ALTITUDE_PROFILE_SCALES[profile]);
  return Math.max(18, scaled);
}

/** Computes wrap-safe 3D leg distance (metres) and scaled ETA (seconds) between consecutive stops. */
export function computeScenicLegMetrics(
  fromStop: ScenicTourStop,
  toStop: ScenicTourStop,
  circumferenceM: number,
  paceMultiplier = 1.0,
): ScenicLegMetrics {
  const safeC = Number.isFinite(circumferenceM) && circumferenceM > 0 ? circumferenceM : 1_000_000;
  const fromAbsS = wrapScenicAbsS(fromStop.pos, safeC);
  const toAbsS = wrapScenicAbsS(toStop.pos, safeC);
  let ds = floorMod(toAbsS - fromAbsS, safeC);
  if (ds > safeC * 0.5) ds -= safeC;
  const fromU = Number.isFinite(fromStop.pos.u) ? fromStop.pos.u : 0;
  const toU = Number.isFinite(toStop.pos.u) ? toStop.pos.u : 0;
  const fromH = Number.isFinite(fromStop.pos.h) ? fromStop.pos.h : 0;
  const toH = Number.isFinite(toStop.pos.h) ? toStop.pos.h : 0;
  const distanceM = Math.hypot(ds, toU - fromU, toH - fromH);
  const safePace = Number.isFinite(paceMultiplier) && paceMultiplier > 0 ? paceMultiplier : 1.0;
  const safeTransitS =
    Number.isFinite(fromStop.transitS) && fromStop.transitS > 0 ? fromStop.transitS : 1;
  const etaS = Math.max(1, Math.round(safeTransitS / safePace));
  return { distanceM, etaS };
}

/** Formats leg distance cleanly as `420 m` or `1.4 km`. */
export function formatScenicLegDistance(distanceM: number): string {
  if (!Number.isFinite(distanceM) || distanceM < 0) return '0 m';
  if (distanceM >= 1000) return `${(distanceM / 1000).toFixed(1)} km`;
  return `${Math.round(distanceM)} m`;
}

function hasControlChar(value: string): boolean {
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i);
    if (code <= 0x1f || (code >= 0x7f && code <= 0x9f)) return true;
  }
  return false;
}

function normZeroInt(value: number): number {
  if (!Number.isFinite(value)) return 0;
  const rounded = Math.round(value);
  return rounded === 0 ? 0 : rounded;
}

/** Builds a clean shareable Arcward URL capturing the active world, stop coordinates, pace & altitude profile. */
export function buildScenicTourShareUrl(
  spec: RingSpec,
  stop: ScenicTourStop,
  opts: ScenicTourShareUrlOptions = {},
): string {
  const safeOpts: ScenicTourShareUrlOptions =
    opts && typeof opts === 'object' && !Array.isArray(opts) ? opts : {};
  const rawBaseHref =
    typeof safeOpts.baseHref === 'string' && !hasControlChar(safeOpts.baseHref)
      ? safeOpts.baseHref
      : 'https://arcward.app/r/';
  let url: URL;
  try {
    const parsed = new URL(rawBaseHref);
    url =
      parsed.protocol === 'http:' || parsed.protocol === 'https:'
        ? parsed
        : new URL('https://arcward.app/r/');
  } catch {
    url = new URL('https://arcward.app/r/');
  }
  if (
    typeof safeOpts.pathname === 'string' &&
    safeOpts.pathname.startsWith('/') &&
    !safeOpts.pathname.startsWith('//') &&
    !hasControlChar(safeOpts.pathname)
  ) {
    url.pathname = safeOpts.pathname;
  }
  const existingFlags = (url.searchParams.get('flags') ?? '')
    .split(',')
    .map((f) => f.trim())
    .filter(Boolean);
  if (!existingFlags.includes(SCENIC_TOUR_FLAG)) {
    existingFlags.push(SCENIC_TOUR_FLAG);
  }
  url.searchParams.set('flags', existingFlags.join(','));
  const rawAbsS =
    (Number.isFinite(stop.pos.ts0) ? stop.pos.ts0 : 0) * TILE_BASE_M +
    (Number.isFinite(stop.pos.s) ? stop.pos.s : 0);
  const absS = Number.isFinite(rawAbsS)
    ? normZeroInt(rawAbsS)
    : normZeroInt(wrapScenicAbsS(stop.pos, spec.circumferenceM));
  const safeU = normZeroInt(stop.pos.u);
  const safeAlt = normZeroInt(stop.pos.h);
  url.searchParams.set('s', String(absS));
  url.searchParams.set('u', String(safeU));
  url.searchParams.set('alt', String(safeAlt));
  if (spec.generator && spec.generator !== DEFAULT_WORLD_GENERATOR) {
    url.searchParams.set('generator', spec.generator);
  }
  if (typeof safeOpts.stopIndex === 'number' && Number.isFinite(safeOpts.stopIndex)) {
    url.searchParams.set('tourStop', String(Math.max(1, Math.floor(safeOpts.stopIndex) + 1)));
  }
  if (typeof safeOpts.pace === 'string' && safeOpts.pace.length > 0) {
    url.searchParams.set('tourPace', safeOpts.pace);
  }
  if (safeOpts.altitudeProfile && safeOpts.altitudeProfile !== 'vista-cruise') {
    url.searchParams.set('tourAlt', safeOpts.altitudeProfile);
  } else {
    url.searchParams.delete('tourAlt');
  }
  return url.toString();
}
