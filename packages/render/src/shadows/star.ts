// Where the star is, for the shadow code. The same question the frame uniforms answer
// (`frame.sunDir`), asked on the CPU: passes get the uniforms as a GPU buffer only, and
// the shadow code has to decide things from the star's direction before it draws.
import { absS, type FrameContext } from '@arcward/core';
import { createLightSample, lightAtInto } from '@arcward/light';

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
