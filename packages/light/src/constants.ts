// Shared constants and uniform scheme tags for @arcward/light.

export const TWO_PI = 2 * Math.PI;
export const HALF_PI = Math.PI / 2;

/** Scheme id stored in `light[0].x` of FrameUniforms. */
export const LIGHT_KIND_SQUARES = 0;
export const LIGHT_KIND_ORBITAL = 1;
export const LIGHT_KIND_ARTIFICIAL = 2;
/**
 * A closed cylinder lit by its own physical sources (`cylinderSourcesUniforms`). Never produced by
 * `lightUniforms`, which packs the ring's scheme: a caller selects it explicitly.
 */
export const LIGHT_KIND_CYLINDER_SOURCES = 3;

/** Minimum diffuse sky light at deep night (arch-shine and star corona). */
export const NIGHT_SKY_FLOOR = 0.02;

/** Shadow-squares twilight extends this many star angular radii around each plate edge. */
export const SQUARES_TWILIGHT_FACTOR = 2;

/** Orbital twilight ramp in sin(elevation): starts below horizon, reaches full sky above. */
export const ORBITAL_TWILIGHT_LO = -0.18;
export const ORBITAL_TWILIGHT_HI = 0.35;

/** Guard minimum angular radius so smoothstep(-a, a, x) always has edge0 < edge1. */
export const MIN_ALPHA_RAD = 1e-6;
