// A closed cylinder's physical sources as the shared frame light (decision 2026-12-11-cylinder-light-sources-in-the-frame-light): one `LightSample` per floor point and a 16-float light block of kind `LIGHT_KIND_CYLINDER_SOURCES`, so every pass that reads the frame light (sunDir, the light block) is lit by the window mirrors and the axial lamp. Nothing here is reached from `lightAtInto` or `lightUniforms`: the selection (`frameLightAtInto`, `frameDayFractionAt`) takes the sources only on a closed cylinder that lists them and only when its caller passes the flag, so a ring without sources, or a frame with the flag off, is lit exactly as before.

import {
  type AxialLine,
  type CylinderLightSource,
  LIGHT_BLOCK_FLOATS,
  type LightSample,
  type RingSpec,
  type SunThroughWindows,
} from '@arcward/core';
import { datan2, dcos, dhypot, dsin, floorMod } from '@arcward/detmath';
import { LIGHT_KIND_CYLINDER_SOURCES } from '../constants.ts';
import { dayFractionAt, lightAtInto, timeForDayFraction } from '../light.ts';
import {
  axialLineIrradiance,
  cylinderSourceDayFraction,
  type WindowMirrorState,
  windowBeamCoverage,
  windowMirrorStateInto,
} from './cylinder-sources.ts';

const TWO_PI = 2 * Math.PI;

/** Night floor of the sky light inside a closed cylinder: the habitat's own faint glow. */
export const CYLINDER_SKY_NIGHT_FLOOR = 0.02;

/**
 * Combined source strength (`|V|` in `cylinderSourcesLightInto`, the unclamped `sunVisible`) below which the reported light direction sinks under the floor's horizon, reaching straight down at 0. Passes that tell day from night by the light's elevation (the M1 clouds' sky light, the twilight effects) were written for a star that sets; a lamp or window beam stays overhead when it goes dark, so without this they would see noon at the sources' night. At or above this strength the direction is the sources' own, unchanged.
 */
export const CYLINDER_NIGHT_DIRECTION_SHARE = 0.05;

/**
 * Writes the unit light direction for the source vector `(vx, 0, vz)` of length `len` into `dir`. At `len >= CYLINDER_NIGHT_DIRECTION_SHARE` it is `V / |V|`. Below, the elevation angle is moved from the lit direction's (`atan2(vz, |vx|)`, or straight up when `len <= eps`) toward -pi/2 by `1 - smoothstep(0, 1, len / CYLINDER_NIGHT_DIRECTION_SHARE)`, keeping the lit direction's lean along x (spinward when `vx` is 0), so the direction is continuous in `len`, its elevation never rises above the lit one (a flat floor receives at most the model's light) and it is exactly `(0, 0, -1)` at `len = 0`. `eps` is the length below which `V` has no direction (the caller's float tolerance).
 */
function writeCylinderLightDirection(
  vx: number,
  vz: number,
  len: number,
  eps: number,
  dir: [number, number, number],
): void {
  dir[1] = 0;
  if (len >= CYLINDER_NIGHT_DIRECTION_SHARE) {
    dir[0] = vx / len;
    dir[2] = vz / len;
    return;
  }
  const lean = vx < 0 ? -1 : 1;
  const litElev = len > eps ? datan2(vz, Math.abs(vx)) : Math.PI / 2;
  const share = smoothstep01(len / CYLINDER_NIGHT_DIRECTION_SHARE);
  if (share === 0) {
    dir[0] = 0;
    dir[2] = -1;
    return;
  }
  const elev = -Math.PI / 2 + (litElev + Math.PI / 2) * share;
  dir[0] = lean * dcos(elev);
  dir[2] = dsin(elev);
}

/**
 * Wall irradiance, W/m^2, that counts as full daylight for a lamp (`sunVisible = 1`): the full-output wall irradiance the presets size their lamps to (decision 2026-12-11-cylinder-light-scenario-sources, `E = 1000 W/m^2`).
 */
export const CYLINDER_LAMP_DAYLIGHT_W_M2 = 1_000;

/**
 * Floats in the packed source rows, three `vec4<f32>`:
 * - `win`: x strip count (0 = no window source), y day length s, z phase (day fraction), w max tilt rad
 * - `lamp`: x power W/m (0 = no lamp), y day length s (1 when absent), z phase, w wall radius m
 * - `clock`: x window time of day s, y lamp time of day s, zw 0
 *
 * Times are reduced modulo each source's day in float64, so a float32 shader sees a time below one day (`fract(phase + t / D)` is periodic in `t` with period `D`).
 */
export const CYLINDER_SOURCE_ROW_FLOATS = 12;

/** The packed rows hold at most one window source and one lamp: the first of each kind in list order. */
export const MAX_CYLINDER_WINDOW_SOURCES = 1;
/** See `MAX_CYLINDER_WINDOW_SOURCES`. */
export const MAX_CYLINDER_LAMP_SOURCES = 1;

/**
 * Writes the source rows for `sources` at `timeS` into `out[offset .. offset + 12)` and returns how many sources the cap left out (0 when every source was packed). `radiusM` is the wall radius the lamp lights.
 */
export function packCylinderSourceRows(
  sources: readonly CylinderLightSource[],
  radiusM: number,
  timeS: number,
  out: Float32Array,
  offset: number,
): number {
  let win: SunThroughWindows | undefined;
  let lamp: AxialLine | undefined;
  let dropped = 0;
  for (let i = 0; i < sources.length; i++) {
    const s = sources[i] as CylinderLightSource;
    if (s.kind === 'sun-through-windows') {
      if (win === undefined) win = s;
      else dropped++;
    } else if (lamp === undefined) {
      lamp = s;
    } else {
      dropped++;
    }
  }
  out.fill(0, offset, offset + CYLINDER_SOURCE_ROW_FLOATS);
  out[offset + 5] = 1;
  if (win !== undefined) {
    out[offset] = win.bands;
    out[offset + 1] = win.dayLengthS;
    out[offset + 2] = win.phase;
    out[offset + 3] = win.maxTiltRad;
    out[offset + 8] = floorMod(timeS, win.dayLengthS);
  }
  if (lamp !== undefined) {
    out[offset + 4] = lamp.powerWPerM;
    out[offset + 5] = lamp.dayLengthS;
    out[offset + 6] = lamp.phase;
    out[offset + 9] = floorMod(timeS, lamp.dayLengthS);
  }
  out[offset + 7] = radiusM;
  return dropped;
}

/**
 * Packs the 16-float frame light block (`LIGHT_BLOCK_FLOATS`) for a closed cylinder's sources into `out` and returns how many sources the cap left out. Layout: row 0 `[LIGHT_KIND_CYLINDER_SOURCES, 0, 0, CYLINDER_SKY_NIGHT_FLOOR]`, rows 1 to 3 the source rows of `packCylinderSourceRows`.
 *
 * Row 0's `y` (the star's angular radius in the scheme blocks) is 0: the kind has no star-disc edge, and the sky passes take `light[0].y > 0` to mean "a scheme block they may read as their own", so they keep drawing the star from their own fallback block. Allocates nothing.
 */
export function cylinderSourcesUniforms(
  sources: readonly CylinderLightSource[],
  radiusM: number,
  timeS: number,
  out: Float32Array,
): number {
  if (!out || out.length < LIGHT_BLOCK_FLOATS) {
    throw new RangeError(`out must have length >= ${LIGHT_BLOCK_FLOATS}`);
  }
  out[0] = LIGHT_KIND_CYLINDER_SOURCES;
  out[1] = 0;
  out[2] = 0;
  out[3] = CYLINDER_SKY_NIGHT_FLOOR;
  return packCylinderSourceRows(sources, radiusM, timeS, out, 4);
}

// Synchronous scratch: no call re-enters while another uses it.
const scratchState: WindowMirrorState = { tiltRad: 0, open: 0 };

/**
 * The frame light of a closed cylinder at `sNorm` (fraction of the circumference, so `theta = 2 pi sNorm`) from its first window source and first lamp (the same cap as `packCylinderSourceRows`, so CPU and GPU agree). Writes into `out` and returns it; allocates nothing. `LightSample` fields, as every lit pass reads them (`sunDir.xyz` and `sunDir.w` of the frame, shaded `sunVisible * max(dot(N, sunDirLocal), 0)`):
 *
 * - Window beam: the chord from the lit window to the floor point lands at `phi + pi - 2 tilt` and meets the floor at incidence `tilt`, arriving from the anti-spinward side for positive tilt, so the direction toward it is `(-sin tilt, 0, cos tilt)` (+x spinward, +z up toward the axis). Its visibility is the landing-patch coverage times how open the mirror is, so a flat floor receives `visibility * cos(tilt)`, exactly `sunThroughWindowsIrradiance`.
 * - Axial lamp: overhead at every floor point `(0, 0, 1)`, visibility `axialLineIrradiance / CYLINDER_LAMP_DAYLIGHT_W_M2`.
 * - Both: `V = sum(visibility_i * dir_i)`, direction `V / |V|`, `sunVisible = min(|V|, 1)`, so
 * `sunVisible * dot(N, dir) = sum(visibility_i * dot(N, dir_i))` for every normal lit by both (Lambert is linear); the clamp only bites with both sources at full strength at once, which no preset has (each has one source).
 * - `skyLight`: the scattered light, the night floor plus the flux the open mirrors admit (`open * cos(tilt)`) plus the lamp level, saturating at 1.
 * - Below `CYLINDER_NIGHT_DIRECTION_SHARE` of combined strength the direction sinks under the horizon (`writeCylinderLightDirection`), so with nothing lit it is straight down and `sunVisible` is 0: passes that read night from the light's elevation see night, as under a setting star.
 */
export function cylinderSourcesLightInto(
  sources: readonly CylinderLightSource[],
  radiusM: number,
  sNorm: number,
  timeS: number,
  out: LightSample,
): LightSample {
  let win: SunThroughWindows | undefined;
  let lamp: AxialLine | undefined;
  for (let i = 0; i < sources.length; i++) {
    const s = sources[i] as CylinderLightSource;
    if (s.kind === 'sun-through-windows') win ??= s;
    else lamp ??= s;
  }
  let vx = 0;
  let vz = 0;
  let admitted = 0;
  if (win !== undefined) {
    const state = windowMirrorStateInto(win, timeS, scratchState);
    const visibility = windowBeamCoverage(win, state, TWO_PI * sNorm);
    const cosTilt = dcos(state.tiltRad);
    vx -= dsin(state.tiltRad) * visibility;
    vz += cosTilt * visibility;
    admitted += state.open * cosTilt;
  }
  if (lamp !== undefined) {
    const level = Math.min(
      axialLineIrradiance(lamp, radiusM, timeS) / CYLINDER_LAMP_DAYLIGHT_W_M2,
      1,
    );
    vz += level;
    admitted += level;
  }
  const len = dhypot(vx, vz);
  writeCylinderLightDirection(vx, vz, len, 1e-9, out.sunDirLocal);
  out.sunVisible = Math.min(len, 1);
  out.skyLight = CYLINDER_SKY_NIGHT_FLOOR + (1 - CYLINDER_SKY_NIGHT_FLOOR) * Math.min(admitted, 1);
  return out;
}

/**
 * `?flags=cylinder-light-sources`: light closed cylinders from `RingSpec.lightSources`. The flag argument of `frameLightAtInto` and `frameDayFractionAt` is this name's presence in the page's flags; the render worker, the sim worker and the main thread each read it from the same resolved list.
 */
export const CYLINDER_LIGHT_SOURCES_FLAG = 'cylinder-light-sources';

/** True when `ring` is a closed cylinder (`ends === 'caps'`) that lists at least one light source: the rings whose frame light comes from their sources when the flag is on. */
export function hasCylinderLightSources(ring: Pick<RingSpec, 'ends' | 'lightSources'>): boolean {
  return ring.ends === 'caps' && (ring.lightSources?.length ?? 0) > 0;
}

/**
 * The frame light at `(absSM, u, timeS)` into `out`: a closed cylinder's own sources (`cylinderSourcesLightInto`) when `cylinderSources` is set and the ring lists them (`hasCylinderLightSources`), the ring's scheme (`lightAtInto`, with `repairedMask`) otherwise. The one selection every CPU reader that must agree with the rendered frame uses (the render passes, the main-thread effect models, the transit-ride flicker in `@arcward/sim`), with the same flag the render worker chose its `lightFill` by. Allocates nothing.
 */
export function frameLightAtInto(
  ring: RingSpec,
  absSM: number,
  u: number,
  timeS: number,
  out: LightSample,
  cylinderSources: boolean,
  repairedMask = 0,
): LightSample {
  const sources = ring.lightSources;
  if (cylinderSources && sources !== undefined && hasCylinderLightSources(ring)) {
    const c = ring.circumferenceM;
    return cylinderSourcesLightInto(sources, ring.radiusM, floorMod(absSM, c) / c, timeS, out);
  }
  return lightAtInto(ring, absSM, u, timeS, out, repairedMask);
}

/**
 * The local day fraction at `(absSM, timeS)` that matches `frameLightAtInto` with the same flag: on a closed cylinder with sources and the flag set, the clock of the first window source, else of the first lamp (`cylinderSourceDayFraction`; the same first-of-kind order the packed block and the light colour use), so noon (0.5) is when that source is brightest; the ring's scheme (`dayFractionAt`) otherwise.
 */
export function frameDayFractionAt(
  ring: RingSpec,
  absSM: number,
  timeS: number,
  cylinderSources: boolean,
): number {
  const clock = clockSource(ring, cylinderSources);
  return clock !== undefined
    ? cylinderSourceDayFraction(clock, timeS)
    : dayFractionAt(ring, absSM, timeS);
}

/** Inverse of frameDayFractionAt within the selected clock's first day. */
export function frameTimeForDayFraction(
  ring: RingSpec,
  absSM: number,
  fraction: number,
  cylinderSources: boolean,
): number {
  const clock = clockSource(ring, cylinderSources);
  return clock !== undefined
    ? floorMod(fraction - clock.phase, 1) * clock.dayLengthS
    : timeForDayFraction(ring, absSM, fraction);
}

/** The first active window source, else the first lamp; undefined for the scheme clock. */
function clockSource(ring: RingSpec, cylinderSources: boolean): CylinderLightSource | undefined {
  const sources = ring.lightSources;
  if (!cylinderSources || sources === undefined || !hasCylinderLightSources(ring)) return undefined;
  let lamp: CylinderLightSource | undefined;
  for (const s of sources) {
    if (s.kind === 'sun-through-windows') return s;
    lamp ??= s;
  }
  return lamp;
}

const TWO_PI_F32 = Math.fround(TWO_PI);

/** `smoothstep(0, 1, x)`. */
function smoothstep01(x: number): number {
  const t = Math.min(Math.max(x, 0), 1);
  return t * t * (3 - 2 * t);
}

/**
 * Reads a cylinder-sources light block (`cylinderSourcesUniforms`) at `sNorm` the way the WGSL branch of `lightSampleAtVec4x4` does: the nearest landing patch in closed form (equal to the strip loop, since patches never overlap) from the float32 rows. CPU twin for tests of the packed block.
 */
export function sampleCylinderSourcesBlock(
  light: Float32Array,
  sNorm: number,
  out: LightSample,
): LightSample {
  const bands = light[4] ?? 0;
  const lampPower = light[8] ?? 0;
  let vx = 0;
  let vz = 0;
  let admitted = 0;
  if (bands >= 2) {
    const dayLengthS = light[5] ?? 1;
    const phase = light[6] ?? 0;
    const maxTilt = light[7] ?? 0;
    const f = floorMod(phase + (light[12] ?? 0) / dayLengthS, 1);
    if (f > 0.25 && f < 0.75) {
      const u = (f - 0.25) / 0.5;
      const open = smoothstep01(u / 0.1) * smoothstep01((1 - u) / 0.1);
      const tilt = (2 * u - 1) * maxTilt;
      const stripArc = TWO_PI / bands;
      const half = stripArc / 2;
      const edge = stripArc * 0.05;
      const spacing = 2 * stripArc;
      const x = TWO_PI_F32 * Math.fround(sNorm) - (1.5 * stripArc + Math.PI - 2 * tilt);
      const off = Math.abs(x - spacing * Math.round(x / spacing));
      const visibility = (1 - smoothstep01((off - (half - edge)) / (2 * edge))) * open;
      vx -= dsin(tilt) * visibility;
      vz += dcos(tilt) * visibility;
      admitted += open * dcos(tilt);
    }
  }
  if (lampPower > 0) {
    const dayLengthS = light[9] ?? 1;
    const phase = light[10] ?? 0;
    const radiusM = light[11] ?? 1;
    const f = floorMod(phase + (light[13] ?? 0) / dayLengthS, 1);
    const lvl = Math.min(Math.max(-dcos(TWO_PI * f), 0), 1);
    const irradiance = (lampPower / (TWO_PI * radiusM)) * smoothstep01(lvl / 0.4);
    const level = Math.min(irradiance / CYLINDER_LAMP_DAYLIGHT_W_M2, 1);
    vz += level;
    admitted += level;
  }
  const len = dhypot(vx, vz);
  writeCylinderLightDirection(vx, vz, len, 1e-6, out.sunDirLocal);
  out.sunVisible = Math.min(len, 1);
  const floor = light[3] ?? CYLINDER_SKY_NIGHT_FLOOR;
  out.skyLight = floor + (1 - floor) * Math.min(admitted, 1);
  return out;
}
