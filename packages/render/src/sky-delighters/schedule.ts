// Deterministic CPU-side scheduling and geometry for `?flags=sky-delighters` (#192 PR 1):
//   1. Distant hairline sister rings locked in the inertial celestial sphere (1–2 on select seeds)
//   2. Seeded grazing shooting stars / meteoroids entering at oblique angles relative to ring spin
//   3. Smoothed, WCAG <= 3 Hz flash-safe shadow-plate diamond-ring solar corona during eclipses
//   4. Gentle, <= 0.4 Hz distant thunderstorm glows strictly on the dark night arch
//
// Zero DOM dependencies, zero Math.random(), zero steady-state allocations.
import { absS, floorMod, type RingSpec, type Seed } from '@arcward/core';

/** Number of pooled meteor streak slots packed into the pass uniform buffer. */
export const MAX_METEOR_SLOTS = 4;
/** Maximum number of distant hairline sister rings per ring seed. */
export const MAX_SISTER_RINGS = 2;
/** Maximum number of distant dark-arch thunderstorm glow cells. */
export const MAX_ARCH_STORMS = 2;

const TWO_PI = Math.PI * 2;

export interface LightQuerySample {
  readonly sunDirLocal: readonly [number, number, number];
  readonly sunVisible: number;
  readonly skyLight: number;
}

export interface SisterRingSpec {
  readonly centerDir: readonly [number, number, number];
  readonly axis: readonly [number, number, number];
  readonly angularRadiusRad: number;
  readonly brightness: number;
  readonly tintRGB: readonly [number, number, number];
  readonly sunPhase: number;
}

export interface MeteorSlot {
  active: boolean;
  startX: number;
  startY: number;
  startZ: number;
  arcLenRad: number;
  tanX: number;
  tanY: number;
  tanZ: number;
  uHead: number;
  r: number;
  g: number;
  b: number;
  tailFrac: number;
}

export interface CoronaParams {
  strength: number;
  /** Burnt-orange diamond-ring diffraction flare envelope in `[0, 1]`, peaking at plate-edge contact. */
  diamondFlare: number;
  /** Shadow-square contact side along local `s`: `+1` at dusk ingress, `-1` at dawn egress. */
  edgeSign: number;
  starX: number;
  starY: number;
  starZ: number;
  starAlpha: number;
  r: number;
  g: number;
  b: number;
  diamondX: number;
  diamondY: number;
  diamondZ: number;
}

export interface ArchStormSlot {
  active: boolean;
  dirX: number;
  dirY: number;
  dirZ: number;
  angularRadiusRad: number;
  r: number;
  g: number;
  b: number;
}

function clamp(x: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, x));
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = clamp((x - edge0) / (edge1 - edge0), 0, 1);
  return t * t * (3 - 2 * t);
}

/** Folds a 64-bit `Seed` (`bigint`) or integer into a deterministic 32-bit unsigned seed. */
export function seedToU32(seed: Seed | number): number {
  if (typeof seed === 'bigint') {
    return Number((seed ^ (seed >> 32n)) & 0xffffffffn) >>> 0;
  }
  return seed >>> 0;
}

/** Pure 32-bit integer avalanche mix (deterministic across all JS runtimes). */
export function mix32(x: number): number {
  let h = x | 0;
  h = Math.imul(h ^ (h >>> 16), 0x85ebca6b);
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35);
  return (h ^ (h >>> 16)) >>> 0;
}

function hashFloat(seed: Seed | number, a: number, b: number): number {
  const s32 = seedToU32(seed);
  const h = mix32(s32 ^ Math.imul(a | 0, 374761393) ^ Math.imul(b | 0, 668265263));
  return h / 4294967296;
}

/** Allocates a reusable pool of `MAX_METEOR_SLOTS` meteor records. */
export function createMeteorPool(): MeteorSlot[] {
  const pool: MeteorSlot[] = [];
  for (let i = 0; i < MAX_METEOR_SLOTS; i++) {
    pool.push({
      active: false,
      startX: 0,
      startY: 0,
      startZ: 1,
      arcLenRad: 0.2,
      tanX: 1,
      tanY: 0,
      tanZ: 0,
      uHead: 0,
      r: 1,
      g: 1,
      b: 1,
      tailFrac: 0.25,
    });
  }
  return pool;
}

/** Allocates a reusable pool of `MAX_ARCH_STORMS` arch thunderstorm records. */
export function createArchStormPool(): ArchStormSlot[] {
  const pool: ArchStormSlot[] = [];
  for (let i = 0; i < MAX_ARCH_STORMS; i++) {
    pool.push({
      active: false,
      dirX: 0,
      dirY: 0,
      dirZ: 1,
      angularRadiusRad: 0.014,
      r: 0,
      g: 0,
      b: 0,
    });
  }
  return pool;
}

/** Allocates a reusable `CoronaParams` container. */
export function createCoronaParams(): CoronaParams {
  return {
    strength: 0,
    diamondFlare: 0,
    edgeSign: 1,
    starX: 0,
    starY: 0,
    starZ: 1,
    starAlpha: 0.005,
    r: 0,
    g: 0,
    b: 0,
    diamondX: 1,
    diamondY: 0,
    diamondZ: 0,
  };
}

/** Converts local sky light into night-delighter visibility `[0, 1]` (0 at bright noon, 1 at night). */
export function computeNightGain(skyLight: number): number {
  if (!Number.isFinite(skyLight)) return skyLight === Number.NEGATIVE_INFINITY ? 1 : 0;
  return 1 - smoothstep(0.05, 0.34, clamp(skyLight, 0, 1));
}

/**
 * Deterministically selects `0–2` distant hairline sister rings in the inertial celestial sphere
 * for a given ring seed (~65% of rings get 1, ~25% get 2, ~10% get 0).
 */
export function computeSisterRings(seed: Seed | number): SisterRingSpec[] {
  const roll = hashFloat(seed, 19, 101);
  const count = roll < 0.1 ? 0 : roll < 0.75 ? 1 : 2;
  const out: SisterRingSpec[] = [];
  for (let i = 0; i < count; i++) {
    const az = hashFloat(seed, 200 + i, 1) * TWO_PI;
    // Place away from the ring's own equatorial arch band (|u| offset) so the sister ring sits
    // cleanly in open deep space beside the overhead arch.
    const side =
      i === 0
        ? hashFloat(seed, 200 + i, 2) < 0.5
          ? -1
          : 1
        : -Math.sign(out[0]?.centerDir[1] ?? 1);
    const lat = side * (0.34 + 0.52 * hashFloat(seed, 200 + i, 3));
    const cl = Math.cos(lat);
    const cx = cl * Math.cos(az);
    const cy = Math.sin(lat);
    const cz = cl * Math.sin(az);

    // Tilted normal axis defining the apparent elliptical foreshortening of the distant ring.
    const axAz = az + 0.6 + 1.9 * hashFloat(seed, 200 + i, 4);
    const axLat = (hashFloat(seed, 200 + i, 5) - 0.5) * 1.4;
    const acl = Math.cos(axLat);
    const ax = acl * Math.cos(axAz);
    const ay = Math.sin(axLat);
    const azz = acl * Math.sin(axAz);

    // Subtle hairline apparent angular radius (0.012 .. 0.032 rad ≈ 0.7° .. 1.8° across the sky).
    const angularRadiusRad = 0.012 + 0.02 * hashFloat(seed, 200 + i, 6);
    const brightness = (i === 0 ? 0.42 : 0.28) + 0.22 * hashFloat(seed, 200 + i, 7);
    const warm = hashFloat(seed, 200 + i, 8);
    const tintRGB: [number, number, number] = [
      0.78 + 0.22 * warm,
      0.84 + 0.12 * (1 - Math.abs(warm - 0.5) * 2),
      1.0 - 0.28 * warm,
    ];
    const sunPhase = (hashFloat(seed, 200 + i, 9) - 0.5) * TWO_PI;
    out.push({
      centerDir: [cx, cy, cz],
      axis: [ax, ay, azz],
      angularRadiusRad,
      brightness,
      tintRGB,
      sunPhase,
    });
  }
  return out;
}

/**
 * Evaluates sparse, seeded grazing meteor streaks into `out` and returns the number of active slots.
 * Each slot wakes briefly (`0.75–1.25 s`) every `20–34 s` with a smooth `sin^2` fade envelope so
 * brightness changes stay slow and strictly WCAG `<= 3 Hz` flash-safe.
 */
export function evaluateMeteorsInto(
  seed: Seed | number,
  timeS: number,
  nightGain: number,
  out: MeteorSlot[],
): number {
  if (!Number.isFinite(nightGain) || nightGain <= 0.001 || !Number.isFinite(timeS)) {
    for (let i = 0; i < out.length; i++) {
      const slot = out[i];
      if (slot) slot.active = false;
    }
    return 0;
  }

  let activeCount = 0;
  const n = Math.min(out.length, MAX_METEOR_SLOTS);
  for (let i = 0; i < n; i++) {
    const slot = out[i];
    if (!slot) continue;
    const periodS = 20 + i * 4.7 + 3.5 * hashFloat(seed, 400 + i, 1);
    const phaseOffset = periodS * hashFloat(seed, 400 + i, 2);
    const shifted = timeS + phaseOffset;
    const cycle = Math.floor(shifted / periodS);
    const localT = shifted - cycle * periodS;
    const durationS = 0.78 + 0.48 * hashFloat(seed, cycle, 500 + i * 13);

    if (!Number.isFinite(localT) || localT < 0 || localT >= durationS) {
      slot.active = false;
      continue;
    }

    const u = localT / durationS;
    // Smooth sin^2 envelope: zero derivative at entry and burn-out (no harsh flashes).
    const s = Math.sin(Math.PI * u);
    const envelope = s * s;
    const brightness = nightGain * envelope * (1.25 + 1.1 * hashFloat(seed, cycle, 501 + i * 13));
    if (brightness <= 0.005) {
      slot.active = false;
      continue;
    }

    // Spawn high in the open sky (z > 0.24) offset slightly from the narrow arch strip.
    const az = hashFloat(seed, cycle, 502 + i * 13) * TWO_PI;
    const elev = 0.28 + 0.92 * hashFloat(seed, cycle, 503 + i * 13);
    const ce = Math.cos(elev);
    const sx = ce * Math.cos(az);
    const sy = ce * Math.sin(az);
    const sz = Math.sin(elev);

    // Oblique grazing tangent biased relative to ring spin (+x = +s) with downward air-slab plunge.
    const rx = 0.72 + 0.45 * (hashFloat(seed, cycle, 504 + i * 13) - 0.5);
    const ry = (hashFloat(seed, cycle, 505 + i * 13) - 0.5) * 1.1;
    const rz = -0.35 - 0.35 * hashFloat(seed, cycle, 506 + i * 13);
    // Project orthogonal to startDir so the streak follows a clean great-circle arc.
    const proj = rx * sx + ry * sy + rz * sz;
    let tx = rx - proj * sx;
    let ty = ry - proj * sy;
    let tz = rz - proj * sz;
    const tLen = Math.hypot(tx, ty, tz);
    if (tLen < 1e-4) {
      tx = -sy;
      ty = sx;
      tz = 0;
    } else {
      tx /= tLen;
      ty /= tLen;
      tz /= tLen;
    }

    // Atmospheric entry ionization tint: incandescent warm-ivory to pale cyan-green.
    const tintRoll = hashFloat(seed, cycle, 507 + i * 13);
    const cr = tintRoll < 0.65 ? 1.0 : 0.72;
    const cg = tintRoll < 0.65 ? 0.94 : 0.98;
    const cb = tintRoll < 0.65 ? 0.82 : 1.0;

    slot.active = true;
    slot.startX = sx;
    slot.startY = sy;
    slot.startZ = sz;
    slot.arcLenRad = 0.14 + 0.16 * hashFloat(seed, cycle, 508 + i * 13);
    slot.tanX = tx;
    slot.tanY = ty;
    slot.tanZ = tz;
    slot.uHead = u;
    slot.r = cr * brightness;
    slot.g = cg * brightness;
    slot.b = cb * brightness;
    slot.tailFrac = 0.22 + 0.16 * hashFloat(seed, cycle, 509 + i * 13);
    activeCount++;
  }
  return activeCount;
}

/**
 * Resolves the shadow-square occultation edge sign from local day fraction in `[0, 1)`:
 * - `dayFrac >= 0.5` (dusk / ingress): plate enters from `-s` toward `+s`, leaving the final
 *   exposed crescent & diamond-ring diffraction flare on the `+s` (spinward, `+1`) limb.
 * - `dayFrac < 0.5` (dawn / egress): plate exits toward `+s`, exposing the emerging crescent &
 *   diamond-ring diffraction flare on the `-s` (antispinward, `-1`) limb.
 */
export function eclipseEdgeSignFromDayFraction(dayFrac: number): 1 | -1 {
  if (!Number.isFinite(dayFrac)) return 1;
  return dayFrac < 0.5 ? -1 : 1;
}

/**
 * Computes smoothed shadow-plate diamond-ring solar corona & penumbra parameters during partial
 * occultation. Strictly zero outside `shadow-squares` rings or when the star is fully lit or
 * deeply occluded, and varies smoothly with `sunVisible` (far below the WCAG 3 Hz flash threshold).
 */
export function evaluateCoronaInto(
  ring: RingSpec,
  localLight: LightQuerySample,
  out: CoronaParams,
  eclipseEdgeSign = 1,
): number {
  const edgeSign = Number.isFinite(eclipseEdgeSign) && eclipseEdgeSign < 0 ? -1 : 1;
  out.edgeSign = edgeSign;
  if (ring.light.kind !== 'squares' || !Number.isFinite(localLight.sunVisible)) {
    out.strength = 0;
    out.diamondFlare = 0;
    out.r = 0;
    out.g = 0;
    out.b = 0;
    return 0;
  }
  const vis = clamp(localLight.sunVisible, 0, 1);
  // Smooth coronal penumbra bell peaking around sunVisible ~ 0.14..0.24, vanishing smoothly to 0
  // in both deep eclipse (<= 0.005) and full sun (>= 0.96).
  const rise = smoothstep(0.005, 0.14, vis);
  const fall = 1 - smoothstep(0.24, 0.96, vis);
  const strength = rise * fall;
  if (strength <= 0.001) {
    out.strength = 0;
    out.diamondFlare = 0;
    out.r = 0;
    out.g = 0;
    out.b = 0;
    return 0;
  }
  // Burnt-orange diamond-ring diffraction flare peaks cleanly right at plate-edge grazing contact
  // (sunVisible ~ 0.075..0.16) and decays smoothly as the star disc uncovers (0 above 0.52).
  const flareRise = smoothstep(0.006, 0.075, vis);
  const flareFall = 1 - smoothstep(0.16, 0.52, vis);
  const diamondFlare = clamp(flareRise * flareFall, 0, 1);

  const sx = localLight.sunDirLocal[0];
  const sy = localLight.sunDirLocal[1];
  const sz = localLight.sunDirLocal[2];
  const finiteSun = Number.isFinite(sx) && Number.isFinite(sy) && Number.isFinite(sz);
  const sLen = finiteSun ? Math.hypot(sx, sy, sz) : 0;
  const ux = Number.isFinite(sLen) && sLen > 1e-5 ? sx / sLen : 0;
  const uy = Number.isFinite(sLen) && sLen > 1e-5 ? sy / sLen : 0;
  const uz = Number.isFinite(sLen) && sLen > 1e-5 ? sz / sLen : 1;

  // Tangent along `edgeSign * +s` perpendicular to star direction marks the grazing plate edge:
  // `+s` at dusk ingress (last sunlit limb), `-s` at dawn egress (first emerging limb).
  const dotS = edgeSign * ux;
  let dx = edgeSign - dotS * ux;
  let dy = -dotS * uy;
  let dz = -dotS * uz;
  const dLen = Math.hypot(dx, dy, dz);
  if (dLen > 1e-4) {
    dx /= dLen;
    dy /= dLen;
    dz /= dLen;
  } else {
    dx = 0;
    dy = edgeSign;
    dz = 0;
  }

  const rawAlpha = ring.star.angularRadiusRad;
  const starAlpha = Number.isFinite(rawAlpha) ? Math.min(0.5, Math.max(rawAlpha, 0.003)) : 0.003;
  const tint = ring.star.colorRGB;
  const tintR = Number.isFinite(tint[0]) && tint[0] >= 0 ? tint[0] : 1;
  const tintG = Number.isFinite(tint[1]) && tint[1] >= 0 ? tint[1] : 1;
  const tintB = Number.isFinite(tint[2]) && tint[2] >= 0 ? tint[2] : 1;
  // Pearlescent gold-white corona tinted lightly by the parent star.
  out.strength = strength;
  out.diamondFlare = diamondFlare;
  out.starX = ux;
  out.starY = uy;
  out.starZ = uz;
  out.starAlpha = starAlpha;
  out.r = (0.72 + 0.28 * tintR) * strength;
  out.g = (0.68 + 0.32 * tintG) * strength;
  out.b = (0.62 + 0.38 * tintB) * strength;
  out.diamondX = dx;
  out.diamondY = dy;
  out.diamondZ = dz;
  return strength;
}

/**
 * Evaluates up to `MAX_ARCH_STORMS` slow, WCAG-safe (`<= 0.4 Hz`) distant lightning glows
 * strictly along the night-side overhead arch band.
 */
export function evaluateArchStormsInto(
  ring: RingSpec,
  ts0: number,
  s: number,
  timeS: number,
  nightGain: number,
  out: ArchStormSlot[],
): number {
  // Only show distant storm-band pinpricks on rings with an atmosphere and at night.
  if (
    !Number.isFinite(nightGain) ||
    nightGain <= 0.15 ||
    !Number.isFinite(ring.atmosphere.density) ||
    ring.atmosphere.density <= 0.05 ||
    !Number.isFinite(timeS) ||
    !Number.isFinite(ts0) ||
    !Number.isFinite(s) ||
    !(ring.circumferenceM > 0) ||
    !Number.isFinite(ring.circumferenceM) ||
    !(ring.radiusM > 0) ||
    !Number.isFinite(ring.radiusM) ||
    !(ring.widthM > 0) ||
    !Number.isFinite(ring.widthM)
  ) {
    for (let i = 0; i < out.length; i++) {
      const slot = out[i];
      if (slot) slot.active = false;
    }
    return 0;
  }
  const rawAbsS = absS({ ts0, s, u: 0, h: 0 });
  const camSNorm = Number.isFinite(rawAbsS) ? floorMod(rawAbsS / ring.circumferenceM, 1) : 0;
  const halfWOverR = (0.5 * ring.widthM) / ring.radiusM;
  let activeCount = 0;
  const n = Math.min(out.length, MAX_ARCH_STORMS);
  for (let i = 0; i < n; i++) {
    const slot = out[i];
    if (!slot) continue;
    // Slow period (12–18 s) with a soft 1.6 s pulse (well below 3 Hz; <= 0.35 Hz effective).
    const periodS = 12.5 + i * 5.3 + 2.0 * hashFloat(ring.seed, 700 + i, 1);
    const offset = periodS * hashFloat(ring.seed, 700 + i, 2);
    const shifted = timeS + offset;
    const cycle = Math.floor(shifted / periodS);
    const localT = shifted - cycle * periodS;
    const pulseS = 1.6;
    if (!Number.isFinite(localT) || localT < 0 || localT >= pulseS) {
      slot.active = false;
      continue;
    }
    const u = localT / pulseS;
    const pulse = Math.sin(Math.PI * u);
    const intensity = nightGain * pulse * pulse * 0.65;
    if (intensity <= 0.01) {
      slot.active = false;
      continue;
    }

    // Place on the high visible overhead arch (phi in [0.45, 2.55] rad either side).
    const sign = hashFloat(ring.seed, cycle, 710 + i * 7) < 0.5 ? -1 : 1;
    const phi = sign * (0.55 + 1.85 * hashFloat(ring.seed, cycle, 711 + i * 7));
    const uFrac = (hashFloat(ring.seed, cycle, 712 + i * 7) - 0.5) * 1.4;
    // Point on cylinder from camera at (0, 0, -R): delta = (R sin phi, u, R(1 - cos phi)).
    const vx = Math.sin(phi);
    const vy = uFrac * halfWOverR;
    const vz = 1 - Math.cos(phi);
    const len = Math.hypot(vx, vy, vz);
    if (len < 1e-4) {
      slot.active = false;
      continue;
    }

    // Ensure the storm cell sits stably in a seeded band relative to the ring surface.
    const bandS = floorMod(camSNorm + phi / TWO_PI, 1);
    const cellHue = hashFloat(ring.seed, Math.floor(bandS * 64), 713 + i);
    slot.active = true;
    slot.dirX = vx / len;
    slot.dirY = vy / len;
    slot.dirZ = vz / len;
    slot.angularRadiusRad = 0.01 + 0.008 * cellHue;
    // Cool pale blue-violet distant cloud flash tint.
    slot.r = 0.58 * intensity;
    slot.g = 0.72 * intensity;
    slot.b = 1.0 * intensity;
    activeCount++;
  }
  return activeCount;
}
