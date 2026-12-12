// Physical constants and the tuning numbers ringspec uses that no content file holds yet.
// Physics comes from docs/design/01-physics-and-scale.md; the tuning numbers are recorded
// in docs/decisions/2026-12-08-ringspec-generation-rules.md (proposed).

/** Standard gravity, m/s². The same value as @arcward/content's checks. */
export const G0 = 9.80665;
/** Astronomical unit, m. */
export const AU_M = 1.495978707e11;
/** Solar radius, m. */
export const SUN_RADIUS_M = 6.957e8;
/** Atmospheric scale height at 1 g, m. Scales as 1/g. */
export const SCALE_HEIGHT_1G_M = 8500;
/** Rim walls must be at least this many scale heights tall to hold the air (content rule). */
export const RIM_WALL_SCALE_HEIGHTS = 12;
export const TWO_PI = 2 * Math.PI;

/** Shadow squares: the fraction of each day that is night. */
export const NIGHT_FRACTION: readonly [number, number] = [0.35, 0.55];
/** Shadow squares: plate ring radius as a fraction of the ring radius. */
export const PLATE_RADIUS_FRACTION: readonly [number, number] = [0.05, 0.25];
/** Shadow squares: the plate ring stays at least this many star radii from the star. */
export const PLATE_MIN_STAR_RADII = 4;
/**
 * Shadow squares: each plate, seen from the ring, is at least this many times as wide as
 * the star's disc, so every night is a full eclipse for most of its length. Raises the
 * plate ring radius where the drawn one is too close to the star.
 */
export const PLATE_ECLIPSE_MARGIN = 2;

/** Ocean fraction range; the draw is the mean of two uniforms, so middling seas are commonest. */
export const OCEAN_FRACTION: readonly [number, number] = [0.05, 0.9];
/** Air density relative to Earth sea level. */
export const ATMOSPHERE_DENSITY: readonly [number, number] = [0.7, 1.3];
/** Art-directed haze strength. */
export const ATMOSPHERE_HAZE: readonly [number, number] = [0.1, 0.6];
/** Rayleigh sky tint (λ⁻⁴ at 680, 550, 440 nm), linear RGB, brightest channel 1. */
export const RAYLEIGH_TINT: readonly [number, number, number] = [0.175, 0.41, 1];
/** Each tint channel is scaled by 1 ± this before renormalising. */
export const TINT_JITTER = 0.15;

/** Ring condition: weights of the weighted draw, in a fixed order. */
export const CONDITION_WEIGHTS = [
  ['pristine', 0.2],
  ['weathered', 0.45],
  ['failing', 0.25],
  ['wrecked', 0.1],
] as const;
/** Artificial light condition (1 working, 0 dead) by ring condition. */
export const ARTIFICIAL_CONDITION = {
  pristine: 1,
  weathered: 0.9,
  failing: 0.5,
  wrecked: 0.2,
} as const;

/**
 * Radius and axial length ranges (metres) for closed O'Neill cylinders (`ends === 'caps'`, #2219):
 * covers Kalpana One (~1 km), compact 32 km closed cylinders (~3.26–3.91 km × 32 km),
 * deep 50 km closed cylinders (~7.82 km × 50 km), and McKendree cylinders up to 100 km × 500 km.
 */
export const CYLINDER_RADIUS_RANGE_M: readonly [number, number] = [1_000, 100_000];
export const CYLINDER_WIDTH_RANGE_M: readonly [number, number] = [2_000, 500_000];
/** Maximum even band count for banded O'Neill cylinders (e.g. 6 = 3 land + 3 window strips). */
export const MAX_CYLINDER_BANDS = 12;
