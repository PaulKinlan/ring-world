// The arch telescope's sums (`?flags=arch-telescope`, task web-arch-telescope, #4932, design 54):
// where the line of sight meets the ring, how wide the eyepiece sees there, what the readout
// says about the place, the pin it makes, and whether travel may be offered. No DOM here.
import { featureName } from '@arcward/address';
import { absS, type Feature, fromAbsS, type RingPos, type RingSpec } from '@arcward/core';
import { dayFractionAt } from '@arcward/light';
import {
  featuresNear,
  heightAt,
  provinceBlendAt,
  type RingContext,
  sampleCoarse,
  sectorFeatures,
} from '@arcward/worldgen';
import { formatDistanceCompact } from '../arch-lens/model.ts';
import {
  intersectArchCylinder,
  planQuickJumpLanding,
  type QuickJumpLanding,
} from '../quick-jump/target.ts';
import type { WaypointRecord } from '../waypoints/model.ts';
import { sectorOf, sectorSizeM } from '../world.ts';

export const ARCH_TELESCOPE_FLAG = 'arch-telescope';
/** The flag whose rules decide travel. The telescope never unlocks travel by itself. */
export const QUICK_JUMP_FLAG = 'quick-jump';

/** The same limits as the eyepiece pass in `@arcward/render`. */
export const TELESCOPE_MIN_ZOOM = 4;
/** The zoom always goes at least this deep; on a big ring it goes much deeper. */
export const TELESCOPE_MAX_ZOOM = 200;
/** It never goes deeper than this (the eyepiece pass allows up to a million). */
export const TELESCOPE_DEEPEST_ZOOM = 1_000_000;
/** At its deepest the eyepiece shows this much ground, metres: a lake, a village's worth. */
export const TELESCOPE_DEEPEST_FIELD_M = 1_000;
/** Eyepiece radius as a fraction of the screen height (the pass draws the same). */
export const TELESCOPE_RADIUS_FRACTION = 0.3;
/** One wheel notch or zoom button press multiplies the zoom by this. */
export const TELESCOPE_ZOOM_STEP = 1.5;
/** The eyepiece never asks for a picture narrower than this, metres, or wider than the ring. */
export const TELESCOPE_MIN_FIELD_M = 150;
/** Looking for a notable feature this far round the aim at least, metres. */
const FEATURE_MIN_RADIUS_M = 2_000;
const FEATURE_MAX_RADIUS_M = 40_000;
/**
 * Only probe walking-scale 256 m grid cells when zoomed in tightly (`fieldM <= 1 km`), and bound
 * that walking probe to `<= 512 m` (~25 cells max) so wide arch views never stall the UI thread
 * scanning tens of thousands of 256 m walking cells (#5193).
 */
const WALK_FEATURE_MAX_FIELD_M = 1_000;
const WALK_FEATURE_MAX_RADIUS_M = 512;

/** `zoom` kept between 4 and `maxZoom` (default 200; see `telescopeMaxZoom`). */
export function clampTelescopeZoom(zoom: number, maxZoom = TELESCOPE_MAX_ZOOM): number {
  if (!Number.isFinite(zoom)) return TELESCOPE_MIN_ZOOM;
  const max = Number.isFinite(maxZoom)
    ? Math.min(TELESCOPE_DEEPEST_ZOOM, Math.max(TELESCOPE_MIN_ZOOM, maxZoom))
    : TELESCOPE_MAX_ZOOM;
  return Math.min(max, Math.max(TELESCOPE_MIN_ZOOM, zoom));
}

/** Zoom after `notches` steps in (positive) or out (negative); fractions are fine. */
export function stepTelescopeZoom(
  zoom: number,
  notches: number,
  maxZoom = TELESCOPE_MAX_ZOOM,
): number {
  const n = Number.isFinite(notches) ? Math.max(-40, Math.min(40, notches)) : 0;
  const z = clampTelescopeZoom(zoom, maxZoom) * Math.exp(n * Math.log(TELESCOPE_ZOOM_STEP));
  return clampTelescopeZoom(z, maxZoom);
}

/** The angle across the eyepiece at zoom 1, radians, for a vertical field of view. */
function eyepieceAngleAtZoom1(fovRad: number): number {
  const fov = Number.isFinite(fovRad) && fovRad > 0.05 && fovRad < 3 ? fovRad : 1.2;
  return 2 * TELESCOPE_RADIUS_FRACTION * 2 * Math.tan(fov / 2);
}

/**
 * How deep the zoom may go when looking at a place `distanceM` away: deep enough that the
 * eyepiece spans `TELESCOPE_DEEPEST_FIELD_M` of ground there, and never less than 200.
 * On a great ring the far side is hundreds of thousands of kilometres off, so this is in
 * the tens of thousands.
 */
export function telescopeMaxZoom(
  spec: Pick<RingSpec, 'radiusM'>,
  distanceM: number,
  fovRad: number,
): number {
  if (!Number.isFinite(distanceM) || !(distanceM > 0)) return TELESCOPE_MAX_ZOOM;
  const R = spec.radiusM > 0 ? spec.radiusM : 1;
  const cosIncidence = Math.min(1, Math.max(0.15, distanceM / (2 * R)));
  const z = (eyepieceAngleAtZoom1(fovRad) * distanceM) / cosIncidence / TELESCOPE_DEEPEST_FIELD_M;
  if (!Number.isFinite(z)) return TELESCOPE_MAX_ZOOM;
  return Math.min(TELESCOPE_DEEPEST_ZOOM, Math.max(TELESCOPE_MAX_ZOOM, z));
}

/** The line of sight for a look, in the local frame (along, across, up). */
export function telescopeLookDir(yaw: number, pitch: number): [number, number, number] {
  const y = Number.isFinite(yaw) ? yaw : 0;
  const p = Number.isFinite(pitch) ? pitch : 0;
  const cp = Math.cos(p);
  return [cp * Math.cos(y), cp * Math.sin(y), Math.sin(p)];
}

/** A place on the ring found through the telescope. */
export interface TelescopeSighting {
  /** On the datum (h is 0): the ground height is a matter for the patch. */
  readonly pos: RingPos;
  /** Metres round the ring, in [0, circumference). */
  readonly absS: number;
  /** Straight-line distance from the eye, metres. */
  readonly distanceM: number;
  readonly sNorm: number;
  readonly uNorm: number;
}

/**
 * Where the look from `eye` meets the ring, or null at open sky (off the side of the ring,
 * or a ring with no size). Looking up gives the far arch.
 */
export function telescopeSighting(
  spec: RingSpec | undefined,
  eye: RingPos | null | undefined,
  look: readonly [number, number] | null | undefined,
): TelescopeSighting | null {
  if (!spec || !eye || !look) return null;
  const dir = telescopeLookDir(look[0], look[1]);
  // Start a little above the datum so that a player standing in a valley still sees out.
  const from: RingPos = { ts0: eye.ts0, s: eye.s, u: eye.u, h: Math.max(eye.h, 2) };
  const hit = intersectArchCylinder(spec, from, dir, 1);
  if (!hit || !Number.isFinite(hit.distanceM)) return null;
  const pos: RingPos = { ts0: hit.pos.ts0, s: hit.pos.s, u: hit.pos.u, h: 0 };
  return {
    pos,
    absS: absS(pos),
    distanceM: hit.distanceM,
    sNorm: hit.sNorm,
    uNorm: hit.uNorm,
  };
}

/**
 * How many metres of ground the eyepiece spans at a sighting: the angle the eyepiece covers
 * at this zoom, times the range, stretched by how slantwise the ground is seen.
 */
export function telescopeFieldWidthM(
  spec: Pick<RingSpec, 'radiusM' | 'widthM'>,
  distanceM: number,
  zoom: number,
  fovRad: number,
): number {
  const fieldRad = eyepieceAngleAtZoom1(fovRad) / clampTelescopeZoom(zoom, TELESCOPE_DEEPEST_ZOOM);
  const R = spec.radiusM > 0 ? spec.radiusM : 1;
  // A chord of the ring meets the floor at an angle whose cosine is chord / diameter.
  const cosIncidence = Math.min(1, Math.max(0.15, distanceM / (2 * R)));
  const width = (fieldRad * Math.max(0, distanceM)) / cosIncidence;
  if (!Number.isFinite(width)) return TELESCOPE_MIN_FIELD_M;
  const widest = Math.max(TELESCOPE_MIN_FIELD_M, spec.widthM > 0 ? spec.widthM : width);
  return Math.min(widest, Math.max(TELESCOPE_MIN_FIELD_M, width));
}

export interface TelescopeFeatureReading {
  readonly name: string;
  readonly kind: Feature['kind'];
  /** From the centre of the eyepiece to the feature, metres. */
  readonly distanceM: number;
  readonly pos: RingPos;
}

export interface TelescopeReadout {
  readonly province: string;
  readonly sector: string;
  readonly feature: TelescopeFeatureReading | null;
  /** The shorter way round the ring from the eye to the place, metres (never negative). */
  readonly roundRingM: number;
  /** True when that shorter way is spinward (along +s). */
  readonly spinward: boolean;
  /** Local day fraction there: 0 midnight, 0.5 noon. */
  readonly dayFraction: number;
  /** Local time there as a 24 hour clock, "HH:MM". */
  readonly localTime: string;
  readonly dayPart: 'night' | 'dawn' | 'day' | 'dusk';
}

/** "HH:MM" on a 24 hour dial for a day fraction. */
export function formatLocalTime(dayFraction: number): string {
  const f = Number.isFinite(dayFraction) ? dayFraction - Math.floor(dayFraction) : 0;
  const minutes = Math.floor(f * 1440 + 1e-6) % 1440;
  const hh = String(Math.floor(minutes / 60)).padStart(2, '0');
  const mm = String(minutes % 60).padStart(2, '0');
  return `${hh}:${mm}`;
}

export function dayPartOf(dayFraction: number): TelescopeReadout['dayPart'] {
  const f = Number.isFinite(dayFraction) ? dayFraction - Math.floor(dayFraction) : 0;
  if (f < 0.22 || f >= 0.8) return 'night';
  if (f < 0.3) return 'dawn';
  if (f < 0.72) return 'day';
  return 'dusk';
}

function provinceNameAt(ctx: RingContext, pos: RingPos): string {
  try {
    const blend = provinceBlendAt(ctx, pos.ts0, pos.s, pos.u);
    const name = ctx.provinceStyles[blend.dominantIndex]?.data.name;
    if (typeof name === 'string' && name.length > 0) return name;
  } catch {
    // A ring without provinces reads as open country.
  }
  return 'Open country';
}

function signedArcM(fromAbsS: number, toAbsS: number, circumferenceM: number): number {
  let d = (toAbsS - fromAbsS) % circumferenceM;
  if (d > circumferenceM / 2) d -= circumferenceM;
  if (d < -circumferenceM / 2) d += circumferenceM;
  return d;
}

function sectorSpanDistanceSq(
  absPos: number,
  u: number,
  sStart: number,
  sEnd: number,
  uStart: number,
  uEnd: number,
  circumferenceM: number,
): number {
  const ds =
    absPos >= sStart && absPos <= sEnd
      ? 0
      : Math.min(
          Math.abs(signedArcM(absPos, sStart, circumferenceM)),
          Math.abs(signedArcM(absPos, sEnd, circumferenceM)),
        );
  const du = u < uStart ? uStart - u : u > uEnd ? u - uEnd : 0;
  return ds * ds + du * du;
}

/**
 * The notable feature nearest the centre of the eyepiece, or null when none is in reach.
 *
 * Uses sector-scale notable features (`sectorFeatures`, cached per sector in `@arcward/worldgen`)
 * across the at-most `3×3` overlapping sectors instead of running `featuresNear(..., 40_000)`,
 * whose `WALK_CELL_M = 256 m` loop otherwise probes ~76,700 walking cells (~1.2–1.8 s UI stall,
 * #5193). Walking-scale cells are queried only on tight close-up zoom (`fieldM <= 1 km`) with a
 * strictly bounded `<= 512 m` disk.
 */
export function nearestTelescopeFeature(
  spec: RingSpec,
  ctx: RingContext,
  sighting: TelescopeSighting,
  fieldM: number,
): TelescopeFeatureReading | null {
  const safeFieldM = Number.isFinite(fieldM) ? fieldM : FEATURE_MIN_RADIUS_M;
  const radius = Math.min(FEATURE_MAX_RADIUS_M, Math.max(FEATURE_MIN_RADIUS_M, safeFieldM));
  const rSq = radius * radius;
  const C = spec.circumferenceM;
  const halfW = spec.widthM * 0.5;
  if (!(C > 0) || !(halfW > 0)) return null;

  let best: TelescopeFeatureReading | null = null;
  const consider = (list: readonly Feature[], limitM: number): void => {
    for (let k = 0; k < list.length; k++) {
      const f = list[k];
      if (!f?.pos) continue;
      const ds = signedArcM(sighting.absS, absS(f.pos), C);
      const d = Math.hypot(ds, f.pos.u - sighting.pos.u);
      if (!Number.isFinite(d) || d > limitM + 1e-6 || (best && d >= best.distanceM)) continue;
      best = { name: featureName(f.kind, f.nameSeed), kind: f.kind, distanceM: d, pos: f.pos };
    }
  };

  // 1. Sector-scale notable landmarks across at most the 3×3 sectors overlapping the search disk.
  try {
    const S = sectorSizeM(spec);
    if (Number.isFinite(S) && S > 0) {
      const secCountS = Math.max(1, Math.ceil(C / S));
      const centerI = Math.min(secCountS - 1, Math.max(0, Math.floor(sighting.absS / S)));
      const centerJ = Math.round(sighting.pos.u / S);

      const sIndices: number[] = [centerI];
      if (secCountS > 1) {
        const prevI = (centerI - 1 + secCountS) % secCountS;
        const nextI = (centerI + 1) % secCountS;
        if (prevI !== centerI) sIndices.push(prevI);
        if (nextI !== centerI && nextI !== prevI) sIndices.push(nextI);
      }

      for (let iIdx = 0; iIdx < sIndices.length; iIdx++) {
        const si = sIndices[iIdx] as number;
        const sStart = si * S;
        const sEnd = Math.min((si + 1) * S, C);
        if (sEnd <= sStart) continue;
        for (let dj = -1; dj <= 1; dj++) {
          const rawJ = centerJ + dj;
          const sj = rawJ === 0 ? 0 : rawJ;
          const uStart = Math.max((sj - 0.5) * S, -halfW);
          const uEnd = Math.min((sj + 0.5) * S, halfW);
          if (uEnd <= uStart) continue;
          if (
            sectorSpanDistanceSq(sighting.absS, sighting.pos.u, sStart, sEnd, uStart, uEnd, C) > rSq
          ) {
            continue;
          }
          const sec = sectorFeatures(ctx, si, sj);
          consider(sec.features, radius);
        }
      }
    }
  } catch {
    // Fall through to bounded walking probe / null if sector features are unavailable.
  }

  // 2. Tight close-up zoom only: bounded <= 512 m walking-scale feature probe.
  if (safeFieldM <= WALK_FEATURE_MAX_FIELD_M) {
    const walkRadius = Math.min(
      WALK_FEATURE_MAX_RADIUS_M,
      Math.max(TELESCOPE_MIN_FIELD_M, safeFieldM),
    );
    try {
      consider(featuresNear(ctx, sighting.pos, walkRadius), walkRadius);
    } catch {
      // Ignore walking-feature errors and keep any sector landmark found above.
    }
  }

  return best;
}

/**
 * What the readout says about a sighting. `ringTimeS` must be the ring's own time: the
 * local time shown is the time there now, not a previewed clock.
 *
 * When `featureOverride` is passed (`TelescopeFeatureReading | null`), uses it directly instead
 * of running `nearestTelescopeFeature` synchronously (used when the off-thread patch worker
 * resolves cold sector landmarks alongside `telescopePatch`, #5193).
 */
export function readTelescopeSighting(
  spec: RingSpec,
  ctx: RingContext,
  eye: RingPos,
  sighting: TelescopeSighting,
  ringTimeS: number,
  fieldM = FEATURE_MIN_RADIUS_M,
  featureOverride?: TelescopeFeatureReading | null,
): TelescopeReadout {
  const arc = signedArcM(absS(eye), sighting.absS, spec.circumferenceM);
  let dayFraction = 0;
  try {
    dayFraction = dayFractionAt(spec, sighting.absS, Number.isFinite(ringTimeS) ? ringTimeS : 0);
  } catch {
    dayFraction = 0;
  }
  if (!Number.isFinite(dayFraction)) dayFraction = 0;
  return {
    province: provinceNameAt(ctx, sighting.pos),
    sector: sectorOf(spec, sighting.pos).sector,
    feature:
      featureOverride !== undefined
        ? featureOverride
        : nearestTelescopeFeature(spec, ctx, sighting, fieldM),
    roundRingM: Math.abs(arc),
    spinward: arc >= 0,
    dayFraction,
    localTime: formatLocalTime(dayFraction),
    dayPart: dayPartOf(dayFraction),
  };
}

/** The readout as short lines of text, most important first. */
export function telescopeReadoutLines(readout: TelescopeReadout): string[] {
  const lines = [`${readout.province} province, sector ${readout.sector}`];
  lines.push(
    readout.feature
      ? `Nearest: ${readout.feature.name}, ${formatDistanceCompact(readout.feature.distanceM)} from centre`
      : 'No notable feature near the centre',
  );
  lines.push(
    `${formatDistanceCompact(readout.roundRingM)} round the ring, ${readout.spinward ? 'spinward' : 'antispinward'}`,
  );
  lines.push(`${readout.localTime} there (${readout.dayPart})`);
  return lines;
}

/** The ground under a sighting, from the same terrain function the player will stand on. */
export function telescopeGroundPos(ctx: RingContext, sighting: TelescopeSighting): RingPos {
  let h = Number.NaN;
  try {
    h = heightAt(ctx, sighting.pos.ts0, sighting.pos.s, sighting.pos.u);
  } catch {
    h = Number.NaN;
  }
  return { ...sighting.pos, h: Number.isFinite(h) ? h : 0 };
}

/** A waypoint pin for a sighting, in the shape the waypoints drawer saves. */
export function makeTelescopePin(
  spec: RingSpec,
  ctx: RingContext,
  sighting: TelescopeSighting,
  readout: TelescopeReadout,
  nowMs: number,
): WaypointRecord {
  const pos = telescopeGroundPos(ctx, sighting);
  const wrapped = fromAbsS(sighting.absS, spec.circumferenceM, pos.u, pos.h);
  const near = readout.feature && readout.feature.distanceM <= 5_000 ? readout.feature.name : null;
  return {
    id: `telescope-${Math.round(sighting.absS)}-${Math.round(pos.u)}`,
    kind: 'pin',
    name: near ? `Near ${near}` : `${readout.province} sighting`,
    category: 'pin',
    summary: 'Pinned through the telescope',
    pos: wrapped,
    createdAtMs: Number.isFinite(nowMs) ? nowMs : 0,
  };
}

export type TelescopeTravel =
  | { readonly offered: true; readonly landing: QuickJumpLanding }
  | { readonly offered: false; readonly reason: 'no-place' | 'quick-jump-off' | 'no-landing' };

/**
 * Whether travel to a sighting may be offered. The rules are quick jump's: it must be
 * switched on for this page, the place must be on the ring, and quick jump must be able to
 * plan a safe arrival there. Nothing here adds a rule or lifts one.
 */
export function telescopeTravel(
  spec: RingSpec | undefined,
  ctx: RingContext | null | undefined,
  sighting: TelescopeSighting | null,
  opts: { readonly flags: readonly string[]; readonly yaw: number },
): TelescopeTravel {
  if (!spec || !ctx || !sighting) return { offered: false, reason: 'no-place' };
  if (!Array.isArray(opts.flags) || !opts.flags.includes(QUICK_JUMP_FLAG)) {
    return { offered: false, reason: 'quick-jump-off' };
  }
  try {
    const coarse = sampleCoarse(ctx, sighting.sNorm, sighting.uNorm);
    const pos: RingPos = {
      ...sighting.pos,
      h: Number.isFinite(coarse.heightM) ? coarse.heightM : 0,
    };
    const landing = planQuickJumpLanding(
      spec,
      ctx,
      {
        kind: 'arch',
        distanceM: sighting.distanceM,
        pos,
        sector: sectorOf(spec, pos).sector,
        materialId: coarse.material,
      },
      opts.yaw,
    );
    const p = landing.pos;
    if (
      !Number.isFinite(p.ts0) ||
      !Number.isFinite(p.s) ||
      !Number.isFinite(p.u) ||
      !Number.isFinite(p.h) ||
      Math.abs(p.u) > spec.widthM / 2
    ) {
      return { offered: false, reason: 'no-landing' };
    }
    return { offered: true, landing };
  } catch {
    return { offered: false, reason: 'no-landing' };
  }
}

export function telescopeTravelText(travel: TelescopeTravel): string {
  if (travel.offered) return 'You can go there with quick jump.';
  if (travel.reason === 'quick-jump-off') return 'Travel is not unlocked here. Pin it and walk.';
  if (travel.reason === 'no-landing') return 'No safe arrival there.';
  return 'Nothing to travel to.';
}
