// Physical light sources of a closed cylinder (decision 2026-12-10-cylinder-light-sources): the
// star entering through window strips via their mirrors, and an axial lamp along the spin axis.
// Everything here is a pure CPU model in the cylinder's cross-section; the shader mirrors it later.

import { clamp, dcos, fract, smoothstep } from '@arcward/detmath';

const TWO_PI = 2 * Math.PI;

/** The star entering an Option B cylinder through its window strips, redirected by their mirrors. */
export interface SunThroughWindows {
  kind: 'sun-through-windows';
  /** Circumferential strip count, an even integer >= 2: odd strips are windows, even are land. */
  bands: number;
  /** Seconds in one mirror cycle (the habitat's day). */
  dayLengthS: number;
  /** Day fraction at `timeS = 0`, in [0, 1). */
  phase: number;
  /**
   * Largest angle in radians between a beam and its window's inward normal over the lit half of
   * the day, in (0, pi/2): the mirror swings the beam from one side of the cylinder to the other.
   */
  maxTiltRad: number;
}

/** A lamp along the spin axis (Rama's light strips, a topopolis rod). */
export interface AxialLine {
  kind: 'axial-line';
  /** Radiant power per unit length of the lamp, in W per metre. */
  powerWPerM: number;
  /** Seconds in one lamp cycle. */
  dayLengthS: number;
  /** Day fraction at `timeS = 0`, in [0, 1). */
  phase: number;
}

export type CylinderLightSource = SunThroughWindows | AxialLine;

/** The lit half of the day for a window source is the day fraction in [0.25, 0.75] (noon at 0.5). */
const DAY_START = 0.25;
const DAY_END = 0.75;
/** Fraction of the lit half over which the mirror opens and closes at dawn and dusk. */
const DAWN_FRACTION = 0.1;

function dayFraction(timeS: number, dayLengthS: number, phase: number): number {
  return fract(phase + timeS / dayLengthS);
}

/** Signed angular difference a - b wrapped to (-pi, pi]. */
function angleDelta(a: number, b: number): number {
  const d = (((a - b) % TWO_PI) + TWO_PI) % TWO_PI;
  return d > Math.PI ? d - TWO_PI : d;
}

/**
 * Mirror state of a window source at `timeS`: the beam tilt in radians (negative before noon,
 * positive after) and how open the mirror is, 0 at night and 1 through the day. Tilt swings
 * linearly from `-maxTiltRad` at the start of the lit half to `+maxTiltRad` at its end.
 */
export function windowMirrorState(
  src: SunThroughWindows,
  timeS: number,
): { tiltRad: number; open: number } {
  const f = dayFraction(timeS, src.dayLengthS, src.phase);
  if (f <= DAY_START || f >= DAY_END) return { tiltRad: 0, open: 0 };
  const u = (f - DAY_START) / (DAY_END - DAY_START);
  const open = smoothstep(0, DAWN_FRACTION, u) * smoothstep(0, DAWN_FRACTION, 1 - u);
  return { tiltRad: (2 * u - 1) * src.maxTiltRad, open };
}

/**
 * Irradiance on the floor at angle `thetaRad` around the axis from the star through the windows,
 * as a fraction of the flux the mirrors send in (1 = the beam arrives square on).
 *
 * Geometry: a beam leaves a window centred at `phi` at angle `tilt` from the inward normal and
 * crosses the cross-section as a chord, landing at `phi + pi - 2 * tilt`. A chord meets the wall at
 * the same angle at both ends, so it arrives at incidence `tilt` and lights a patch as wide as the
 * window (`2 pi / bands` of arc): the beam is narrower by `cos(tilt)` and spreads by `1 / cos(tilt)`
 * on landing, so floor irradiance is `cos(tilt)` times the beam flux and power is conserved.
 */
export function sunThroughWindowsIrradiance(
  src: SunThroughWindows,
  thetaRad: number,
  timeS: number,
): number {
  const { tiltRad, open } = windowMirrorState(src, timeS);
  if (open === 0) return 0;
  const stripArc = TWO_PI / src.bands;
  const half = stripArc / 2;
  const edge = stripArc * 0.05;
  let sum = 0;
  for (let j = 1; j < src.bands; j += 2) {
    const centre = (j + 0.5) * stripArc;
    const landing = centre + Math.PI - 2 * tiltRad;
    const off = Math.abs(angleDelta(thetaRad, landing));
    sum += 1 - smoothstep(half - edge, half + edge, off);
  }
  return sum * dcos(tiltRad) * open;
}

/**
 * Irradiance in W/m^2 on the wall of radius `radiusM` from an axial line lamp: a line source of
 * power `powerWPerM` per metre spreads over a cylinder of area `2 pi R` per metre, and its light
 * reaches the wall square on. The lamp brightens and dims with the day: full when `-cos(2 pi f)`
 * is high (f = day fraction), dark when it is low, easing between.
 */
export function axialLineIrradiance(src: AxialLine, radiusM: number, timeS: number): number {
  const f = dayFraction(timeS, src.dayLengthS, src.phase);
  const level = clamp(-dcos(TWO_PI * f), 0, 1);
  return (src.powerWPerM / (TWO_PI * radiusM)) * smoothstep(0, 0.4, level);
}

/** Total irradiance at `thetaRad` from a cylinder's sources: windows in flux fractions, lamps in W/m^2. */
export function cylinderSourcesIrradiance(
  sources: readonly CylinderLightSource[],
  radiusM: number,
  thetaRad: number,
  timeS: number,
): { windowFraction: number; lampWPerM2: number } {
  let windowFraction = 0;
  let lampWPerM2 = 0;
  for (const s of sources) {
    if (s.kind === 'sun-through-windows') {
      windowFraction += sunThroughWindowsIrradiance(s, thetaRad, timeS);
    } else {
      lampWPerM2 += axialLineIrradiance(s, radiusM, timeS);
    }
  }
  return { windowFraction, lampWPerM2 };
}
