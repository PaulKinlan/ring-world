// Float64 geometry for the arch telescope: where an aim meets the ring, how the ground
// moves under a change of aim, and the light and haze at the far place. The shader only
// ever sees small numbers made from these.
import type { LightSample, RingSpec } from '@arcward/core';
import { lightAt } from '@arcward/light';
import {
  ARCH_TELESCOPE_MAX_PATCH_SIZE,
  ARCH_TELESCOPE_MAX_ZOOM,
  ARCH_TELESCOPE_MIN_ZOOM,
  ARCH_TELESCOPE_PATCH_SIZE,
  ARCH_TELESCOPE_SLOPE_RANGE,
  type ArchTelescopeAim,
  type ArchTelescopeFootprint,
  type ArchTelescopePatchInput,
} from './types.ts';

const TILE_M = 64;

export interface ArchTelescopeEye {
  readonly ts0: number;
  readonly s: number;
  readonly u: number;
  readonly h: number;
}

type Vec3 = readonly [number, number, number];

/** Zoom clamped to what the eyepiece draws; anything not a number is the lowest. */
export function clampTelescopeZoom(zoom: number): number {
  if (!Number.isFinite(zoom)) return ARCH_TELESCOPE_MIN_ZOOM;
  return Math.min(ARCH_TELESCOPE_MAX_ZOOM, Math.max(ARCH_TELESCOPE_MIN_ZOOM, zoom));
}

/**
 * Camera basis in the local frame (s, u, h) for a yaw and pitch (yaw 0 faces +s, positive
 * toward +u; pitch up positive). Facing +s, +u is on the right.
 */
export function telescopeBasis(
  yaw: number,
  pitch: number,
): { forward: Vec3; right: Vec3; up: Vec3 } {
  const cy = Math.cos(yaw);
  const sy = Math.sin(yaw);
  const cp = Math.cos(pitch);
  const sp = Math.sin(pitch);
  return {
    forward: [cp * cy, cp * sy, sp],
    right: [-sy, cy, 0],
    up: [-sp * cy, -sp * sy, cp],
  };
}

/**
 * Where the line of sight `dir` from `eye` meets the ring floor (the datum cylinder), or
 * null when it leaves through the side or runs along the axis. Looking up gives the far
 * arch; looking down gives the ground at your feet.
 */
export function telescopeAim(
  ring: Pick<RingSpec, 'radiusM' | 'widthM' | 'circumferenceM'>,
  eye: ArchTelescopeEye,
  dir: Vec3,
  out?: ArchTelescopeAim,
): ArchTelescopeAim | null {
  const R = ring?.radiusM;
  if (!(R > 0) || !dir || !eye) return null;
  const len = Math.hypot(dir[0], dir[1], dir[2]);
  if (!(len > 0) || !Number.isFinite(len)) return null;
  const ds = dir[0] / len;
  const du = dir[1] / len;
  const dh = dir[2] / len;
  const a = ds * ds + dh * dh;
  if (!(a > 1e-12)) return null;
  const h = Number.isFinite(eye.h) ? Math.min(Math.max(eye.h, 0), R * 0.999) : 0;
  const r0 = R - h;
  // (t ds)^2 + (t dh - r0)^2 = R^2, the far root. R^2 - r0^2 is h (2R - h), exactly.
  const t = (r0 * dh + Math.sqrt(r0 * r0 * dh * dh + a * h * (2 * R - h))) / a;
  if (!(t > 0) || !Number.isFinite(t)) return null;
  const x = t * ds;
  const z = t * dh - r0;
  const u = eye.u + t * du;
  if (!(Math.abs(u) <= ring.widthM / 2)) return null;
  const circ = ring.circumferenceM > 0 ? ring.circumferenceM : 2 * Math.PI * R;
  const eyeS = eye.ts0 * TILE_M + eye.s;
  let absS = (eyeS + Math.atan2(x, -z) * R) % circ;
  if (absS < 0) absS += circ;
  const aim = out ?? { absS: 0, u: 0, rangeM: 0, cosIncidence: 0 };
  aim.absS = absS;
  aim.u = u;
  aim.rangeM = t;
  aim.cosIncidence = Math.min(1, Math.abs(ds * x + dh * z) / R);
  return aim;
}

function shortestArc(from: number, to: number, circ: number): number {
  let d = (to - from) % circ;
  if (d > circ / 2) d -= circ;
  else if (d < -circ / 2) d += circ;
  return d;
}

/**
 * How far the ground under the aim moves, in metres round the ring and across it, per
 * radian of aim to the right and up, measured over `spanRad` either side. Null when the
 * aim or one of its neighbours misses the ring.
 */
export function telescopeFootprint(
  ring: Pick<RingSpec, 'radiusM' | 'widthM' | 'circumferenceM'>,
  eye: ArchTelescopeEye,
  dir: Vec3,
  right: Vec3,
  up: Vec3,
  spanRad: number,
): ArchTelescopeFootprint | null {
  const e = Number.isFinite(spanRad) && spanRad > 0 ? Math.min(spanRad, 0.2) : 1e-4;
  const circ = ring.circumferenceM > 0 ? ring.circumferenceM : 2 * Math.PI * ring.radiusM;
  const at = (axis: Vec3, sign: number): ArchTelescopeAim | null =>
    telescopeAim(ring, eye, [
      dir[0] + sign * e * axis[0],
      dir[1] + sign * e * axis[1],
      dir[2] + sign * e * axis[2],
    ]);
  const r0 = at(right, -1);
  const r1 = at(right, 1);
  const u0 = at(up, -1);
  const u1 = at(up, 1);
  if (!r0 || !r1 || !u0 || !u1) return null;
  const inv = 1 / (2 * e);
  return {
    sRight: shortestArc(r0.absS, r1.absS, circ) * inv,
    sUp: shortestArc(u0.absS, u1.absS, circ) * inv,
    uRight: (r1.u - r0.u) * inv,
    uUp: (u1.u - u0.u) * inv,
  };
}

/** The light at a far place and time, from the shared light model. */
export function telescopeFarLight(
  ring: RingSpec,
  absS: number,
  u: number,
  timeS: number,
  out?: LightSample,
): LightSample {
  return lightAt(ring, absS, u, Number.isFinite(timeS) ? timeS : 0, out);
}

/**
 * How much of the far place the air hides, 0 to 0.85: more air along a grazing line of
 * sight at either end, and more in a thick or hazy atmosphere.
 */
export function telescopeHaze(
  ring: Pick<RingSpec, 'atmosphere'>,
  sinElevation: number,
  cosIncidence: number,
): number {
  const density = Number.isFinite(ring?.atmosphere?.density) ? ring.atmosphere.density : 1;
  const haze = Number.isFinite(ring?.atmosphere?.haze) ? ring.atmosphere.haze : 0.3;
  const near = 1 / Math.max(0.06, Math.abs(sinElevation));
  const far = 1 / Math.max(0.06, Math.abs(cosIncidence));
  const optical = 0.035 * Math.max(0, density) * (1 + 2 * Math.max(0, haze)) * (near + far);
  return Math.min(0.85, 1 - Math.exp(-optical));
}

/** Texels each way of a patch: its own `size`, or 128 when it does not say. 0 when unusable. */
export function telescopePatchSize(patch: Pick<ArchTelescopePatchInput, 'size'>): number {
  const n = patch.size ?? ARCH_TELESCOPE_PATCH_SIZE;
  return Number.isInteger(n) && n >= 2 && n <= ARCH_TELESCOPE_MAX_PATCH_SIZE ? n : 0;
}

/** Where a place sits in a patch, as texture coordinates (0 to 1 inside), wrap-safe. */
export function telescopePatchUv(
  patch: ArchTelescopePatchInput,
  absS: number,
  u: number,
  out: { x: number; y: number },
): void {
  const widthM = telescopePatchSize(patch) * patch.stepM;
  const circ = patch.tilesAround0 * TILE_M;
  const originS = patch.origin.ts0 * TILE_M + patch.origin.s;
  let dS = (absS - originS) % circ;
  if (dS < -circ / 2) dS += circ;
  else if (dS > circ / 2) dS -= circ;
  // Texel i sits at origin + i steps: its centre in texture space is (i + 0.5) / size.
  out.x = (dS + 0.5 * patch.stepM) / widthM;
  out.y = (u - patch.origin.u + 0.5 * patch.stepM) / widthM;
}

/**
 * Packs a patch's slopes, cloud and cover into RGBA8 for the eyepiece: R and G are the
 * slope along s and u (128 is flat), B is cloud, A is 255 on the ring and 0 off it.
 */
export function packTelescopeAux(patch: ArchTelescopePatchInput, out: Uint8Array): Uint8Array {
  const N = telescopePatchSize(patch);
  const h = patch.heights;
  const scale = 127 / ARCH_TELESCOPE_SLOPE_RANGE;
  const inv = 1 / patch.stepM;
  const enc = (slope: number): number => {
    const v = Math.round(128 + slope * scale);
    return v < 1 ? 1 : Math.min(v, 255);
  };
  for (let j = 0; j < N; j++) {
    const jm = j > 0 ? j - 1 : j;
    const jp = j < N - 1 ? j + 1 : j;
    for (let i = 0; i < N; i++) {
      const im = i > 0 ? i - 1 : i;
      const ip = i < N - 1 ? i + 1 : i;
      const k = j * N + i;
      const o = k * 4;
      const onRing = patch.cover[k] !== 0;
      // A neighbour off the ring has no height: the slope there is flat.
      const sOk = patch.cover[j * N + im] !== 0 && patch.cover[j * N + ip] !== 0;
      const uOk = patch.cover[jm * N + i] !== 0 && patch.cover[jp * N + i] !== 0;
      const dS = sOk
        ? (((h[j * N + ip] as number) - (h[j * N + im] as number)) * inv) / (ip - im || 1)
        : 0;
      const dU = uOk
        ? (((h[jp * N + i] as number) - (h[jm * N + i] as number)) * inv) / (jp - jm || 1)
        : 0;
      out[o] = enc(Number.isFinite(dS) ? dS : 0);
      out[o + 1] = enc(Number.isFinite(dU) ? dU : 0);
      out[o + 2] = patch.cloud[k] as number;
      out[o + 3] = onRing ? 255 : 0;
    }
  }
  return out;
}
