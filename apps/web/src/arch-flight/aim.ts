// What the player is pointing at on the arch.
import type { RingPos, RingSpec } from '@arcward/core';
import { dayFractionAt } from '@arcward/light';
import { provinceBlendAt, type RingContext } from '@arcward/worldgen';
import { dayPartOf, formatLocalTime } from '../arch-telescope/local-time.ts';
import {
  formatJumpDistance,
  intersectArchCylinder,
  snapQuickJumpPosToLandStrip,
} from '../quick-jump/geometry.ts';
import { sectorOf } from '../world.ts';
import { absS, directionTo } from './path.ts';

/** Below this the player is looking at the horizon, not up at the arch. */
const MIN_PITCH_RAD = 0.14;
/** A far part of the arch is a few pixels wide, so an aim this close to it counts. */
const SNAP_RAD = 0.07;
/** An aim this close to the place the last flight began means that place. */
const HOME_SNAP_RAD = 0.05;
/** Aim at the edge of the band lands this far in, as a part of the half width. */
export const EDGE_FRACTION = 0.8;
export interface ArchAim {
  readonly pos: RingPos;
  readonly distanceM: number;
  /** True when this is the place the last flight began. */
  readonly home: boolean;
}

type Vec3 = readonly [number, number, number];

function unit(v: Vec3): [number, number, number] {
  const n = Math.hypot(v[0], v[1], v[2]) || 1;
  return [v[0] / n, v[1] / n, v[2] / n];
}

function angleTo(a: Vec3, b: Vec3): number {
  const [x, y] = [unit(a), unit(b)];
  return Math.acos(Math.min(1, Math.max(-1, x[0] * y[0] + x[1] * y[1] + x[2] * y[2])));
}

/** The place on the arch the player is looking at, or null when they are not looking at it. */
export function aimAtArch(
  spec: RingSpec,
  eye: RingPos,
  look: readonly [number, number],
  home: RingPos | null = null,
): ArchAim | null {
  if (!(look[1] >= MIN_PITCH_RAD)) return null;
  const cp = Math.cos(look[1]);
  const dir: Vec3 = [cp * Math.cos(look[0]), cp * Math.sin(look[0]), Math.sin(look[1])];
  if (home) {
    const toHome = directionTo(spec, eye, home);
    if (angleTo(dir, toHome) < HOME_SNAP_RAD) {
      return { pos: home, distanceM: Math.hypot(...toHome), home: true };
    }
  }
  // Ask for the hit on an endless cylinder, then bring it in to the band of land.
  const hit = intersectArchCylinder({ ...spec, widthM: Number.MAX_VALUE }, eye, dir);
  if (!hit) return null;
  const edge = (spec.widthM / 2) * EDGE_FRACTION;
  const u = Math.max(-edge, Math.min(edge, hit.pos.u));
  const pos = snapQuickJumpPosToLandStrip(spec, { ...hit.pos, u });
  const to = directionTo(spec, eye, pos);
  if (angleTo(dir, to) > SNAP_RAD && Math.abs(hit.pos.u) > spec.widthM / 2) return null;
  return { pos, distanceM: Math.hypot(...to), home: false };
}

/** Name of the province at a place, or its sector when it has no name. */
export function placeName(spec: RingSpec, ctx: RingContext, pos: RingPos): string {
  const blend = provinceBlendAt(ctx, pos.ts0, pos.s, pos.u);
  const name = ctx.provinceStyles[blend.dominantIndex]?.data.name;
  return typeof name === 'string' && name.length > 0 ? name : sectorOf(spec, pos).sector;
}

/** "9,300 km away · 15:42 there, day" */
export function describeAim(spec: RingSpec, aim: ArchAim, ringTimeS: number): string {
  const f = dayFractionAt(spec, absS(aim.pos, spec.circumferenceM), ringTimeS);
  return `${formatJumpDistance(aim.distanceM)} away · ${formatLocalTime(f)} there, ${dayPartOf(f)}`;
}

interface ScreenPoint {
  readonly x: number;
  readonly y: number;
}

/** Where a place falls on the screen, in CSS pixels, or null when it is behind the camera. */
export function projectToScreen(
  spec: RingSpec,
  eye: RingPos,
  look: readonly [number, number],
  place: RingPos,
  width: number,
  height: number,
  fovRad: number,
): ScreenPoint | null {
  const [s, u, h] = unit(directionTo(spec, eye, place));
  const [cy, sy, cp, sp] = [
    Math.cos(look[0]),
    Math.sin(look[0]),
    Math.cos(look[1]),
    Math.sin(look[1]),
  ];
  const depth = cp * cy * s + cp * sy * u + sp * h;
  if (depth <= 0.05) return null;
  const f = height / 2 / Math.tan(fovRad / 2);
  const right = -sy * s + cy * u;
  const up = -sp * cy * s - sp * sy * u + cp * h;
  return { x: width / 2 + (right / depth) * f, y: height / 2 - (up / depth) * f };
}
