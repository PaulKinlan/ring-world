// Formulas from docs/design/01-physics-and-scale.md, used to check the data. Not exported.

/** Standard gravity, m/s². */
export const G0 = 9.80665;
/** Astronomical unit, m. */
export const AU_M = 1.495978707e11;
/** Solar radius, m. */
export const SUN_RADIUS_M = 6.957e8;
/** Earth's surface area, m². */
export const EARTH_AREA_M2 = 5.1007e14;
/** Atmospheric scale height at 1 g, m (Earth-like air). Scales as 1/g. */
export const SCALE_HEIGHT_1G_M = 8500;
/** Rim walls must be at least this many scale heights tall, so the air above them is under 1e-5 of the floor's. */
export const RIM_WALL_SCALE_HEIGHTS = 12;

/** v = sqrt(g r), m/s. */
export function spinMps(radiusM: number, gravityG: number): number {
  return Math.sqrt(gravityG * G0 * radiusM);
}

/** T = 2 pi r / v, seconds. */
export function rotationS(radiusM: number, gravityG: number): number {
  return (2 * Math.PI * radiusM) / spinMps(radiusM, gravityG);
}

/** A = 2 pi r w, m². */
export function areaM2(radiusM: number, widthM: number): number {
  return 2 * Math.PI * radiusM * widthM;
}
