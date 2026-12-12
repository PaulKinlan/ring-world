// Where a place on the ring falls on the screen (#4948): the herd marker and the waypoint for
// the next stage. Far places rise up the arch, so the marker for a herd a quarter of the way
// round sits high in the sky where that part of the ring is drawn.
import { deltaPosS, type RingPos } from '@arcward/core';
import { DEFAULT_FOV_Y_RAD, type ProjectedPoint, projectLocalDir } from '../scale-guide/math.ts';

/**
 * The vector from the eye to a place, in the eye's local frame: x along +s, y along +u, z up
 * (towards the axis). `radiusM` is the ring's floor radius; `h` is height above the floor.
 */
export function vectorTo(
  radiusM: number,
  circumferenceM: number,
  eye: RingPos,
  target: RingPos,
): [number, number, number] {
  const phi = deltaPosS(eye, target, circumferenceM) / radiusM;
  const rTarget = radiusM - target.h;
  return [rTarget * Math.sin(phi), target.u - eye.u, radiusM - eye.h - rTarget * Math.cos(phi)];
}

/** Projects a place to screen pixels. `out.visible` is false behind the camera or on bad input. */
export function markerOnScreen(
  radiusM: number,
  circumferenceM: number,
  eye: RingPos,
  look: readonly [number, number],
  target: RingPos,
  widthPx: number,
  heightPx: number,
  out: ProjectedPoint,
  fovYRad: number = DEFAULT_FOV_Y_RAD,
): ProjectedPoint {
  if (
    !Number.isFinite(radiusM) ||
    !(radiusM > 0) ||
    !Number.isFinite(circumferenceM) ||
    !(circumferenceM > 0)
  ) {
    out.x = 0;
    out.y = 0;
    out.visible = false;
    return out;
  }
  const v = vectorTo(radiusM, circumferenceM, eye, target);
  return projectLocalDir(v[0], v[1], v[2], look[0], look[1], fovYRad, widthPx, heightPx, out);
}
