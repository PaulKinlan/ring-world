// Physical light sources of a closed cylinder (decision 2026-12-10-cylinder-light-sources): the
// star entering through window strips via their mirrors, and an axial lamp along the spin axis.
// Everything here is a pure CPU model in the cylinder's cross-section; the shader mirrors it later.

import type { AxialLine, CylinderLightSource, SunThroughWindows } from '@arcward/core';
import { clamp, dcos, fract, smoothstep } from '@arcward/detmath';

const TWO_PI = 2 * Math.PI;

/** The lit half of the day for a window source is the day fraction in [0.25, 0.75] (noon at 0.5). */
const DAY_START = 0.25;
const DAY_END = 0.75;
/** Fraction of the lit half over which the mirror opens and closes at dawn and dusk. */
const DAWN_FRACTION = 0.1;

function dayFraction(timeS: number, dayLengthS: number, phase: number): number {
  return fract(phase + timeS / dayLengthS);
}

/**
 * A source's own day fraction at `timeS`, in [0, 1): `fract(phase + timeS / dayLengthS)`, the clock every model here runs on. Noon is 0.5 for both kinds (a window's lit half is [0.25, 0.75], a lamp is brightest where `-cos(2 pi f)` peaks).
 */
export function cylinderSourceDayFraction(src: CylinderLightSource, timeS: number): number {
  return dayFraction(timeS, src.dayLengthS, src.phase);
}

/** Signed angular difference a - b wrapped to (-pi, pi]. */
function angleDelta(a: number, b: number): number {
  const d = (((a - b) % TWO_PI) + TWO_PI) % TWO_PI;
  return d > Math.PI ? d - TWO_PI : d;
}

/** Mirror state of a window source: the beam tilt in radians and how open the mirror is, in [0, 1]. */
export interface WindowMirrorState {
  tiltRad: number;
  open: number;
}

/**
 * Writes the mirror state of a window source at `timeS` into `out` and returns it, allocating
 * nothing: the beam tilt in radians (negative before noon, positive after) and how open the mirror
 * is, 0 at night and 1 through the day. Tilt swings linearly from `-maxTiltRad` at the start of the
 * lit half to `+maxTiltRad` at its end.
 */
export function windowMirrorStateInto(
  src: SunThroughWindows,
  timeS: number,
  out: WindowMirrorState,
): WindowMirrorState {
  const f = dayFraction(timeS, src.dayLengthS, src.phase);
  if (f <= DAY_START || f >= DAY_END) {
    out.tiltRad = 0;
    out.open = 0;
    return out;
  }
  const u = (f - DAY_START) / (DAY_END - DAY_START);
  out.open = smoothstep(0, DAWN_FRACTION, u) * smoothstep(0, DAWN_FRACTION, 1 - u);
  out.tiltRad = (2 * u - 1) * src.maxTiltRad;
  return out;
}

/** `windowMirrorStateInto` into a new object; hot paths call `windowMirrorStateInto` with a scratch. */
export function windowMirrorState(src: SunThroughWindows, timeS: number): WindowMirrorState {
  return windowMirrorStateInto(src, timeS, { tiltRad: 0, open: 0 });
}

/** Fraction of a strip arc over which a landing patch fades in and out at each edge. */
export const WINDOW_STRIP_EDGE_FRACTION = 0.05;

/**
 * How much of the floor at `thetaRad` lies in a landing patch, times how open the mirrors are, in
 * [0, 1]: the visibility of the beam from that point, before the `cos(tilt)` of oblique incidence.
 * Landing patches never overlap (each spans `1.1` strip arcs with its edge fades and they are two
 * strip arcs apart), so the sum over windows is at most 1.
 */
export function windowBeamCoverage(
  src: SunThroughWindows,
  state: WindowMirrorState,
  thetaRad: number,
): number {
  if (state.open === 0) return 0;
  const stripArc = TWO_PI / src.bands;
  const half = stripArc / 2;
  const edge = stripArc * WINDOW_STRIP_EDGE_FRACTION;
  let sum = 0;
  for (let j = 1; j < src.bands; j += 2) {
    const centre = (j + 0.5) * stripArc;
    const landing = centre + Math.PI - 2 * state.tiltRad;
    const off = Math.abs(angleDelta(thetaRad, landing));
    sum += 1 - smoothstep(half - edge, half + edge, off);
  }
  return sum * state.open;
}

// Scratch for `sunThroughWindowsIrradiance`: the model runs synchronously, so one module-level
// state is never observed by two calls at once.
const scratchState: WindowMirrorState = { tiltRad: 0, open: 0 };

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
  const state = windowMirrorStateInto(src, timeS, scratchState);
  return windowBeamCoverage(src, state, thetaRad) * dcos(state.tiltRad);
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
