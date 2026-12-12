// Where the star is, for the shadow code. The same question the frame uniforms answer
// (`frame.sunDir`), asked on the CPU: passes get the uniforms as a GPU buffer only, and
// the shadow code has to decide things from the star's direction before it draws.
import { absS, type FrameContext, floorMod } from '@arcward/core';
import { createLightSample, lightAtInto } from '@arcward/light';
import { hasCylinderLightSources } from '../sky/cylinder-sources.ts';
import { cylinderLightColourInto, frameLightAtInto } from '../sky/light-compat.ts';

export interface Star {
  /** Unit direction to the star in the local frame at the camera: x is +s, y is +u, z is up. */
  x: number;
  y: number;
  z: number;
  /** 0 when the star is hidden at the camera (night), up to 1. */
  visible: number;
  /** Angular radius of the star, radians. */
  angularRadius: number;
}

export function emptyStar(): Star {
  return { x: 0, y: 0, z: 1, visible: 1, angularRadius: 0 };
}

const scratch = createLightSample();
// sunColor-shaped scratch for `frameStarAt`'s angular radius.
const colour: [number, number, number, number] = [0, 0, 0, 0];

/** Reads the star at the camera into `out`, from `@arcward/light`. Allocates nothing. */
export function starAt(ctx: FrameContext, out: Star): Star {
  lightAtInto(ctx.ring, absS(ctx.view), ctx.view.u, ctx.view.timeS, scratch);
  out.x = scratch.sunDirLocal[0];
  out.y = scratch.sunDirLocal[1];
  out.z = scratch.sunDirLocal[2];
  out.visible = scratch.sunVisible;
  out.angularRadius = ctx.ring.star.angularRadiusRad;
  return out;
}

/**
 * Reads the light the frame's `sunDir` holds at the camera into `out`: `starAt` with
 * `cylinderSources` false; with it true (`?flags=cylinder-light-sources`, matching
 * `cylinderSourcesLightFill`) a closed cylinder's own sources, whose direction is the window beam
 * or the overhead lamp and whose angular radius is `cylinderLightColourInto`'s, the rule
 * `cylinderSourcesLightFill` writes to `sunColor.w`.
 * Allocates nothing.
 */
export function frameStarAt(ctx: FrameContext, out: Star, cylinderSources: boolean): Star {
  if (!cylinderSources) return starAt(ctx, out);
  frameLightAtInto(ctx.ring, absS(ctx.view), ctx.view.u, ctx.view.timeS, scratch, true);
  out.x = scratch.sunDirLocal[0];
  out.y = scratch.sunDirLocal[1];
  out.z = scratch.sunDirLocal[2];
  out.visible = scratch.sunVisible;
  const ring = ctx.ring;
  const sources = ring.lightSources;
  if (sources !== undefined && hasCylinderLightSources(ring)) {
    const c = ring.circumferenceM;
    const sNorm = floorMod(absS(ctx.view), c) / c;
    cylinderLightColourInto(ring, sources, sNorm, ctx.view.timeS, colour);
    out.angularRadius = colour[3];
  } else {
    out.angularRadius = ring.star.angularRadiusRad;
  }
  return out;
}
