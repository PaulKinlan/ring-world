// What the player is pointing at on the arch, and where a flight there would set them down.
import { floorMod, fromAbsS, type RingPos, type RingSpec } from '@arcward/core';
import { dayFractionAt } from '@arcward/light';
import { EYE_HEIGHT_M, resolvePlacement } from '@arcward/sim';
import { groundFor, provinceBlendAt, type RingContext, sampleCoarse } from '@arcward/worldgen';
import { dayPartOf, formatLocalTime } from '../arch-telescope/model.ts';
import {
  formatJumpDistance,
  intersectArchCylinder,
  snapQuickJumpPosToLandStrip,
} from '../quick-jump/target.ts';
import { sectorOf } from '../world.ts';
import { absS, directionTo } from './path.ts';

/** Below this the player is looking at the horizon, not up at the arch. */
export const MIN_PITCH_RAD = 0.14;
/** A far part of the arch is a few pixels wide, so an aim this close to it counts. */
export const SNAP_RAD = 0.07;
/** An aim this close to the place the last flight began means that place. */
export const HOME_SNAP_RAD = 0.05;
/** Aim at the edge of the band lands this far in, as a part of the half width. */
const EDGE_FRACTION = 0.8;
/** A shore this close to the aim, seen from where the player stands, will do for a landing. */
const COAST_RAD = 0.04;
const COAST_RINGS = 12;
const COAST_SPOKES = 16;
const COAST_TRIES = 6;
/** Height above the sea that counts as land in the coarse map. */
const COAST_HEIGHT_M = 8;

export interface ArchAim {
  readonly pos: RingPos;
  readonly distanceM: number;
  /** True when this is the place the last flight began. */
  readonly home: boolean;
}

export interface Landing {
  /** Eye position on arrival. */
  readonly pos: RingPos;
  readonly groundM: number;
  /** `fly` only where there is no dry ground to stand on. */
  readonly mode: 'walk' | 'fly';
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

function placeAt(spec: RingSpec, ctx: RingContext, target: RingPos): Landing {
  const water = Number.isFinite(ctx.waterLevelM) ? ctx.waterLevelM : 0;
  const placed = resolvePlacement(groundFor(ctx), target, {
    circumferenceM: spec.circumferenceM,
    widthM: spec.widthM,
    waterLevelM: water,
  });
  const walk = placed.mode === 'walk';
  return {
    pos: { ...placed.pos, h: placed.pos.h + (walk ? EYE_HEIGHT_M : 0) },
    groundM: walk ? placed.pos.h : Math.min(placed.pos.h, water),
    mode: placed.mode,
  };
}

/**
 * Finds dry ground to stand on. An aim at open sea lands on the nearest shore, as long as that is
 * too close to the aim to tell apart from the ground (`COAST_RAD` at `distanceM`); only an aim at
 * the middle of an ocean arrives in the air above it.
 */
export function planLanding(
  spec: RingSpec,
  ctx: RingContext,
  target: RingPos,
  distanceM: number,
): Landing {
  const there = placeAt(spec, ctx, target);
  if (there.mode === 'walk') return there;
  const C = spec.circumferenceM;
  const halfW = spec.widthM / 2;
  const s0 = absS(target, C);
  let tries = 0;
  for (let ring = 1; ring <= COAST_RINGS; ring++) {
    // Rings grow with the square, so a near shore is found before a far one.
    const r = distanceM * COAST_RAD * (ring / COAST_RINGS) ** 2;
    for (let i = 0; i < COAST_SPOKES; i++) {
      const a = ((i + (ring % 2) / 2) / COAST_SPOKES) * 2 * Math.PI;
      const u = target.u + r * Math.sin(a);
      if (Math.abs(u) > halfW * EDGE_FRACTION) continue;
      const s = floorMod(s0 + r * Math.cos(a), C);
      const { heightM } = sampleCoarse(ctx, s / C, u / halfW);
      if (!(heightM > ctx.waterLevelM + COAST_HEIGHT_M)) continue;
      const shore = snapQuickJumpPosToLandStrip(spec, fromAbsS(s, C, u, 0));
      const landing = placeAt(spec, ctx, shore);
      if (landing.mode === 'walk') return landing;
      if (++tries >= COAST_TRIES) return there;
    }
  }
  return there;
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

/** Height of the ground under an eye position, from the coarse world function. */
export function groundUnder(spec: RingSpec, ctx: RingContext, eye: RingPos): number {
  const h = groundFor(ctx).heightAt(eye.ts0, eye.s, eye.u);
  if (Number.isFinite(h)) return Math.min(h, eye.h - 1);
  const c = sampleCoarse(
    ctx,
    absS(eye, spec.circumferenceM) / spec.circumferenceM,
    eye.u / (spec.widthM / 2),
  );
  return Math.min(c.heightM, eye.h - 1);
}

export interface ScreenPoint {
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
