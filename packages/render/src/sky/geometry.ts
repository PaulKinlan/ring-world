// Pure TypeScript mirror of the sky pass's analytic geometry (docs/tasks/render-sky.md,
// docs/design/21-player-movement-and-camera.md precision rule 5).
//
// Everything is set up in float64 on the CPU as dimensionless ratios relative to the ring
// radius R and camera angle, so the GPU shader never touches large metre coordinates.
// Local camera frame (matches packages/render/src/frame/camera.ts):
//   +x = +s (spinward tangent), +y = +u (across, parallel to axis), +z = +h (up toward axis).
export {
  airPathAirmasses,
  airPathAirmassesF32,
  centralStarVector,
  GRAZING_AIR_GAP_SHELLS,
  intersectPlateRing,
  localToInertial,
} from './geometry-airmass.ts';
export {
  SKY_FRUSTUM_PLATES_BIT,
  SKY_FRUSTUM_WALL_BIT,
  skyFrustumVisibilityMask,
} from './geometry-frustum.ts';
export {
  intersectRimWalls,
  intersectRing,
  intersectRingF32,
  rimWallPlaneDistance,
} from './geometry-intersect.ts';
export {
  AIR_THICKNESS_1G_M,
  type AirPathAirmasses,
  archApparentWidthRad,
  archDistanceM,
  archElevationRad,
  clampSkyBasinHeightM,
  makeSkyCameraSetup,
  type PlateRingHit,
  type RimWallHit,
  type RingHit,
  ringAirThicknessM,
  SKY_BASIN_MIN_EH,
  SKY_BASIN_MIN_H_M,
  SKY_PASS_ORDER,
  type SkyCameraSetup,
  writeSkyCameraUniforms,
} from './geometry-setup.ts';
