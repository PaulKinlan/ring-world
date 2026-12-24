// Where a flight sets the player down. The search takes 3 to 45 ms, so a worldgen worker runs it
// (`landmark-service.ts`).
import { floorMod, fromAbsS, type RingPos, type RingSpec } from '@arcward/core';
import { EYE_HEIGHT_M, resolvePlacement } from '@arcward/sim';
import { groundFor, type RingContext, sampleCoarse } from '@arcward/worldgen';
import { snapQuickJumpPosToLandStrip } from '../quick-jump/geometry.ts';
import { EDGE_FRACTION } from './aim.ts';
import { absS } from './path.ts';

/** A shore this close to the aim, seen from where the player stands, will do for a landing. */
const COAST_RAD = 0.04;
const COAST_RINGS = 12;
const COAST_SPOKES = 16;
const COAST_TRIES = 6;
/** Height above the sea that counts as land in the coarse map. */
const COAST_HEIGHT_M = 8;

export interface Landing {
  /** Eye position on arrival. */
  readonly pos: RingPos;
  readonly groundM: number;
  /** `fly` only where there is no dry ground to stand on. */
  readonly mode: 'walk' | 'fly';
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
