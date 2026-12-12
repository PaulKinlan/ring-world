// CPU side of the hull walk view (#4953): the camera basis, the uniform block, and an exact
// float64 mirror of what the shader's line of sight meets (hull, rim wall, far ring, star or
// space), so tests can check the geometry without a GPU.
import { type LightSample, type RingSpec, TILE_BASE_M } from '@arcward/core';
import { lightAt } from '@arcward/light';
import { isValidHullSurfacePatch } from './patch.ts';
import {
  HULL_CELL_M,
  HULL_DEFAULT_DECK_H,
  HULL_HATCH_VEC4,
  HULL_LIGHT_STRIP_SAMPLES,
  HULL_MAX_HATCHES,
  HULL_PATCH_VEC4,
  HULL_STRIP_VEC4,
  HULL_UNIFORM_FLOATS,
  type HullCameraBasis,
  type HullRayHit,
  type HullSurfacePatch,
  type HullView,
} from './types.ts';

type Vec3 = [number, number, number];

const TWO_PI = 2 * Math.PI;
const DEFAULT_FOV = 1.15;
/** Suit lamp: radiance scale at 1 m, and the cosine of the cone's edge. */
export const HULL_LAMP_INTENSITY = 6;
export const HULL_LAMP_COS_OUTER = 0.8;
/** Starlight and zodiacal glow on the hull where nothing else lights it. */
export const HULL_AMBIENT = 0.006;
/** Radiance of the star's disc (the post pass blooms and tone maps it). */
export const HULL_STAR_RADIANCE = 40;
const STAR_TINT: Vec3 = [1, 0.95, 0.88];
const CELL_WRAP = 8192;
const _starHit: HullRayHit = { kind: 'space', t: Number.POSITIVE_INFINITY, sNorm: 0, u: 0 };

/**
 * Camera basis in `(s, u, h)` for the hull walker: "up" is outward (`-h`), the way spin flings
 * you, so a level gaze has the hull below and the stars above, as standing on a floor. 0 yaw
 * faces +s; positive yaw turns toward +u; positive pitch looks out at the stars.
 */
export function hullBasis(yaw: number, pitch: number): HullCameraBasis {
  const y = Number.isFinite(yaw) ? yaw : 0;
  const p = Number.isFinite(pitch) ? Math.max(-1.5607, Math.min(1.5607, pitch)) : 0;
  const cy = Math.cos(y);
  const sy = Math.sin(y);
  const cp = Math.cos(p);
  const sp = Math.sin(p);
  // forward = heading * cos(p) + outward * sin(p); outward is (0, 0, -1).
  const forward: Vec3 = [cp * cy, cp * sy, -sp];
  // right = cross(outward, heading): facing +s with outward up, +u is on the left.
  const right: Vec3 = [sy, -cy, 0];
  // up = cross(forward, right).
  const up: Vec3 = [
    forward[1] * right[2] - forward[2] * right[1],
    forward[2] * right[0] - forward[0] * right[2],
    forward[0] * right[1] - forward[1] * right[0],
  ];
  return { forward, right, up };
}

/** Everything the geometry needs, in float64, resolved once per frame. */
export interface HullScene {
  /** Ring radius to the foundation datum (h = 0), m. */
  radiusM: number;
  halfWidthM: number;
  rimWallHeightM: number;
  circumferenceM: number;
  /** Radius of the outer hull deck, m. */
  hullRadiusM: number;
  /** Radius of the eye, m (> hull radius). */
  eyeRadiusM: number;
  /** Eye height below the deck, m (> 0). */
  clearanceM: number;
  eyeAbsS: number;
  eyeU: number;
  /** True when there is a star to draw (squares and orbital light; not artificial light). */
  hasStar: boolean;
  /** Unit direction to the star from the eye, `(s, u, h)` (meaningful when `hasStar`). */
  readonly starDir: Vec3;
  starAngularRadiusRad: number;
}

/** A fresh, empty scene to resolve into. */
export function createHullScene(): HullScene {
  return {
    radiusM: 0,
    halfWidthM: 0,
    rimWallHeightM: 0,
    circumferenceM: 0,
    hullRadiusM: 0,
    eyeRadiusM: 0,
    clearanceM: 0,
    eyeAbsS: 0,
    eyeU: 0,
    hasStar: false,
    starDir: [0, 0, 1],
    starAngularRadiusRad: 0.00465,
  };
}

function finite(v: number | undefined, fb: number): number {
  return typeof v === 'number' && Number.isFinite(v) ? v : fb;
}

function wrap(x: number, period: number): number {
  const r = x % period;
  return r < 0 ? r + period : r;
}

/** Writes the unit direction to the star into `out.starDir`; false when none is drawn. */
function resolveStar(ring: RingSpec, out: HullScene, timeS: number, sample: LightSample): boolean {
  const kind = ring.light?.kind;
  const d = out.starDir;
  if (kind === 'orbital') {
    // The star is outside the ring: the light function already gives its direction.
    lightAt(ring, out.eyeAbsS, out.eyeU, timeS, sample);
    const s = sample.sunDirLocal;
    const len = Math.hypot(s[0], s[1], s[2]);
    if (!(len > 0) || !Number.isFinite(len)) return false;
    d[0] = s[0] / len;
    d[1] = s[1] / len;
    d[2] = s[2] / len;
    return true;
  }
  if (kind === 'squares') {
    // The star sits on the axis in the plane of the centre line: up through the ring.
    const len = Math.hypot(out.eyeU, out.eyeRadiusM);
    if (!(len > 0)) return false;
    d[0] = 0;
    d[1] = -out.eyeU / len;
    d[2] = out.eyeRadiusM / len;
    return true;
  }
  return false;
}

/**
 * Resolves the float64 scene for `view` on `ring` into `out` without allocating. Returns false
 * when the view is not drawable (inside, or a degenerate ring).
 */
export function resolveHullSceneInto(
  ring: RingSpec,
  view: HullView | null | undefined,
  timeS: number,
  out: HullScene,
  sample: LightSample,
): boolean {
  if (!view?.active || !view.pos || !ring) return false;
  const radiusM = finite(ring.radiusM, 0);
  const widthM = finite(ring.widthM, 0);
  if (!(radiusM > 1000) || !(widthM > 0)) return false;
  const circumferenceM = finite(ring.circumferenceM, TWO_PI * radiusM);
  const deckH = Math.min(-0.5, finite(view.deckH, HULL_DEFAULT_DECK_H));
  const eyeH = finite(view.pos.h, deckH - 1.7);
  // The eye must be outside the deck; clamp a hair below it so the maths never divides by 0.
  out.clearanceM = Math.max(0.05, deckH - eyeH);
  out.radiusM = radiusM;
  out.halfWidthM = widthM / 2;
  out.rimWallHeightM = Math.max(0, finite(ring.rimWallHeightM, 0));
  out.circumferenceM = circumferenceM;
  out.hullRadiusM = radiusM - deckH;
  out.eyeRadiusM = out.hullRadiusM + out.clearanceM;
  out.eyeAbsS = wrap(finite(view.pos.ts0, 0) * TILE_BASE_M + finite(view.pos.s, 0), circumferenceM);
  out.eyeU = finite(view.pos.u, 0);
  out.starAngularRadiusRad = Math.max(1e-5, finite(ring.star?.angularRadiusRad, 0.00465));
  out.hasStar = resolveStar(ring, out, timeS, sample);
  return true;
}

/** Allocating convenience over `resolveHullSceneInto` (tests, tools). */
export function resolveHullScene(
  ring: RingSpec,
  view: HullView | null | undefined,
  timeS: number,
): HullScene | null {
  const out = createHullScene();
  const sample: LightSample = { sunDirLocal: [0, 0, 1], sunVisible: 1, skyLight: 1 };
  return resolveHullSceneInto(ring, view, timeS, out, sample) ? out : null;
}

/**
 * Nearest root `t > 0` where the ray from radius `rho` (in units of `R`) with cross-section
 * direction `(ds, dn)` (dn outward) meets the circle of radius `q`, entering from outside.
 * `gap = rho - q` is passed separately so a tiny clearance keeps its precision.
 */
function enterCircle(rho: number, gap: number, q: number, ds: number, dn: number): number {
  const a = ds * ds + dn * dn;
  if (!(a > 0) || dn >= 0) return Number.POSITIVE_INFINITY;
  const b = rho * dn;
  const c = gap * (rho + q);
  const disc = b * b - a * c;
  if (disc < 0) return Number.POSITIVE_INFINITY;
  return c / (-b + Math.sqrt(disc));
}

/** Far root (leaving the inside of the circle of radius `q`) for a ray from outside it. */
function exitCircle(rho: number, gap: number, q: number, ds: number, dn: number): number {
  const a = ds * ds + dn * dn;
  if (!(a > 0)) return Number.POSITIVE_INFINITY;
  const b = rho * dn;
  const c = gap * (rho + q);
  const disc = b * b - a * c;
  if (disc < 0 || b >= 0) return Number.POSITIVE_INFINITY;
  return (-b + Math.sqrt(disc)) / a;
}

/**
 * What the line of sight `dir` (unit, `(s, u, h)`) from the eye meets first. The same tests in
 * the same order as `hull.wgsl`, in float64.
 */
export function traceHullRay(
  scene: HullScene,
  dir: readonly [number, number, number],
  out: HullRayHit = { kind: 'space', t: Number.POSITIVE_INFINITY, sNorm: 0, u: 0 },
): HullRayHit {
  const R = scene.hullRadiusM;
  const ds = dir[0];
  const du = dir[1];
  const dn = -dir[2]; // outward component
  const rho = scene.eyeRadiusM / R;
  const halfW = scene.halfWidthM;
  out.kind = 'space';
  out.t = Number.POSITIVE_INFINITY;
  out.sNorm = 0;
  out.u = 0;

  // 1. The hull deck (radius R), only across the band.
  let best = Number.POSITIVE_INFINITY;
  const tHull = enterCircle(rho, scene.clearanceM / R, 1, ds, dn) * R;
  if (Number.isFinite(tHull)) {
    const uHit = scene.eyeU + tHull * du;
    if (Math.abs(uHit) <= halfW) {
      best = tHull;
      out.kind = 'hull';
      out.t = tHull;
      out.u = uHit;
    }
  }

  // 2. The rim walls: planes u = +-halfW from the deck up to the wall tops.
  if (Math.abs(du) > 1e-12) {
    const rTop = scene.radiusM - scene.rimWallHeightM;
    for (let side = -1; side <= 1; side += 2) {
      const t = (side * halfW - scene.eyeU) / du;
      if (!(t > 0) || t >= best) continue;
      const x = t * ds;
      const y = scene.eyeRadiusM + t * dn;
      const r = Math.hypot(x, y);
      if (r <= R && r >= rTop) {
        best = t;
        out.kind = 'rim-wall';
        out.t = t;
        out.u = side * halfW;
      }
    }
  }

  // 3. The far side of the ring: the inner floor (radius radiusM) seen from inside the ring,
  // after the line of sight passes outside the band.
  const q = scene.radiusM / R;
  const gapInner = (scene.eyeRadiusM - scene.radiusM) / R;
  const tFar = exitCircle(rho, gapInner, q, ds, dn) * R;
  if (Number.isFinite(tFar) && tFar < best) {
    const uHit = scene.eyeU + tFar * du;
    if (Math.abs(uHit) <= halfW) {
      best = tFar;
      out.kind = 'far-ring';
      out.t = tFar;
      out.u = uHit;
      const phi = Math.atan2(tFar * ds, scene.eyeRadiusM + tFar * dn);
      out.sNorm = wrap(scene.eyeAbsS / scene.circumferenceM + phi / TWO_PI, 1);
    }
  }

  // 4. The star's disc, if nothing nearer is in the way.
  if (!Number.isFinite(best) && scene.hasStar) {
    const sd = scene.starDir;
    const cosA = ds * sd[0] + du * sd[1] + dir[2] * sd[2];
    if (cosA >= Math.cos(scene.starAngularRadiusRad)) out.kind = 'star';
  }
  return out;
}

/**
 * Fraction 0..1 of the star's disc seen from the eye past the band and the rim wall tops: 0
 * anywhere under the band, rising across the star's own angular radius just past the edge.
 */
export function hullStarVisibility(scene: HullScene): number {
  if (!scene.hasStar) return 0;
  const sd = scene.starDir;
  const hit = traceHullRay(scene, sd, _starHit);
  if (hit.kind !== 'star' && hit.kind !== 'space') return 0;
  // Soften against the nearest band edge (rim wall top) across the disc.
  const absU = Math.abs(scene.eyeU);
  if (absU <= scene.halfWidthM) return 0;
  const toStar = Math.atan2(sd[1] * Math.sign(scene.eyeU), sd[2]);
  const dh = scene.eyeRadiusM - (scene.radiusM - scene.rimWallHeightM);
  const toEdge = Math.atan2(scene.halfWidthM - absU, Math.max(1e-6, dh));
  const a = scene.starAngularRadiusRad;
  const x = Math.max(0, Math.min(1, (toStar - toEdge + a) / (2 * a)));
  return x * x * (3 - 2 * x);
}

function hash01(n: number): number {
  let h = Math.imul((n | 0) ^ 0x9e3779b9, 0x85ebca6b);
  h ^= h >>> 13;
  h = Math.imul(h, 0xc2b2ae35);
  h ^= h >>> 16;
  return (h >>> 0) / 4294967296;
}

function seedLow32(seed: unknown): number {
  if (typeof seed === 'bigint') return Number(seed & 0xffffffffn) | 0;
  if (typeof seed === 'number' && Number.isFinite(seed)) return seed | 0;
  return 0;
}

const _sample: LightSample = { sunDirLocal: [0, 0, 1], sunVisible: 1, skyLight: 1 };
const _scene: HullScene = createHullScene();
const EMPTY_HATCHES: NonNullable<HullView['hatches']> = [];
const _hatchDist = new Float64Array(HULL_MAX_HATCHES);
const _hatchDs = new Float64Array(HULL_MAX_HATCHES);
const _hatchU = new Float64Array(HULL_MAX_HATCHES);
const _hatchR = new Float64Array(HULL_MAX_HATCHES);

/**
 * Packs the uniform block for `view` into `out` (`HULL_UNIFORM_FLOATS`). Returns false (and
 * leaves `out` untouched) when there is nothing to draw: the player is inside.
 *
 * Lanes (vec4 index: x, y, z, w):
 *  0: eye s phase mod 2048 m, eye u (m), clearance (m), hull radius R (m)
 *  1: forward xyz, tan(fov/2)      2: right xyz, aspect      3: up xyz, half width (m)
 *  4: clearance/R, (eye radius - ring radius)/R, (eye radius - wall top radius)/R, 1/R
 *  5: star dir xyz (from the eye), star angular radius   6: star rgb, visible fraction
 *  7: lamp intensity, lamp cos outer, ambient, radians per pixel
 *  8: eye 2048 m cell index mod 8192, time (s) mod 4096, eye sNorm, seed hash 0..1
 *  9: hatch count, half width / R, eye u / R, eye u phase mod 2048 m
 *  10..13: hatches: ds from the eye (m, wrapped), du from the eye (m), collar radius (m), 1
 *  14..45: far ring light round the circumference, 128 samples
 *  46: half width - eye u (m), half width + eye u (m), eye 2048 m row index mod 8192, patch size (0 = none)
 *  47: near-field patch ds from eye (m, wrapped), du from eye (m), 1/spanM (0 = none), texelM (spanM/size)
 */
export function buildHullUniformsInto(
  ring: RingSpec,
  view: HullView | null | undefined,
  width: number,
  height: number,
  timeS: number,
  out: Float32Array,
  patch?: HullSurfacePatch | null,
): boolean {
  if (!(out instanceof Float32Array) || out.length < HULL_UNIFORM_FLOATS) return false;
  if (!(width >= 1) || !(height >= 1)) return false;
  const t = Number.isFinite(timeS) ? timeS : 0;
  const scene = _scene;
  if (!view || !resolveHullSceneInto(ring, view, t, scene, _sample)) return false;

  const basis = view.basis ?? hullBasis(view.yaw, view.pitch);
  const fov =
    Number.isFinite(view.fovRad) && (view.fovRad as number) > 0.05
      ? (view.fovRad as number)
      : DEFAULT_FOV;
  const tanHalf = Math.tan(Math.min(3, fov) / 2);
  const R = scene.hullRadiusM;

  out.fill(0, 0, HULL_UNIFORM_FLOATS);
  out[0] = wrap(scene.eyeAbsS, HULL_CELL_M);
  out[1] = scene.eyeU;
  out[2] = scene.clearanceM;
  out[3] = R;
  out[4] = basis.forward[0];
  out[5] = basis.forward[1];
  out[6] = basis.forward[2];
  out[7] = tanHalf;
  out[8] = basis.right[0];
  out[9] = basis.right[1];
  out[10] = basis.right[2];
  out[11] = width / height;
  out[12] = basis.up[0];
  out[13] = basis.up[1];
  out[14] = basis.up[2];
  out[15] = scene.halfWidthM;
  out[16] = scene.clearanceM / R;
  out[17] = (scene.eyeRadiusM - scene.radiusM) / R;
  out[18] = (scene.eyeRadiusM - (scene.radiusM - scene.rimWallHeightM)) / R;
  out[19] = 1 / R;

  const sd = scene.starDir;
  if (scene.hasStar) {
    out[20] = sd[0];
    out[21] = sd[1];
    out[22] = sd[2];
    out[23] = scene.starAngularRadiusRad;
    const vis = hullStarVisibility(scene);
    out[24] = STAR_TINT[0] * HULL_STAR_RADIANCE;
    out[25] = STAR_TINT[1] * HULL_STAR_RADIANCE;
    out[26] = STAR_TINT[2] * HULL_STAR_RADIANCE;
    out[27] = vis;
  }

  out[28] = view.lampOn === false ? 0 : HULL_LAMP_INTENSITY;
  out[29] = HULL_LAMP_COS_OUTER;
  out[30] = HULL_AMBIENT;
  out[31] = (2 * tanHalf) / height;

  out[32] = wrap(Math.floor(scene.eyeAbsS / HULL_CELL_M), CELL_WRAP);
  out[33] = wrap(t, 4096);
  out[34] = wrap(scene.eyeAbsS / scene.circumferenceM, 1);
  out[35] = hash01(seedLow32(ring.seed));

  // Nearest hatches first (insertion into a fixed list: no allocation per frame).
  const hatches = view.hatches ?? EMPTY_HATCHES;
  const circ = scene.circumferenceM;
  let kept = 0;
  for (let i = 0; i < hatches.length; i++) {
    const hch = hatches[i];
    if (!hch?.pos || !(hch.radiusM > 0) || !Number.isFinite(hch.radiusM)) continue;
    const hs = finite(hch.pos.ts0, 0) * TILE_BASE_M + finite(hch.pos.s, 0);
    let ds = wrap(hs - scene.eyeAbsS, circ);
    if (ds >= circ / 2) ds -= circ;
    const hu = finite(hch.pos.u, 0);
    const d = Math.hypot(ds, hu - scene.eyeU);
    if (!Number.isFinite(d)) continue;
    let slot = kept;
    while (slot > 0 && (_hatchDist[slot - 1] as number) > d) {
      if (slot < HULL_MAX_HATCHES) {
        _hatchDist[slot] = _hatchDist[slot - 1] as number;
        _hatchDs[slot] = _hatchDs[slot - 1] as number;
        _hatchU[slot] = _hatchU[slot - 1] as number;
        _hatchR[slot] = _hatchR[slot - 1] as number;
      }
      slot--;
    }
    if (slot < HULL_MAX_HATCHES) {
      _hatchDist[slot] = d;
      _hatchDs[slot] = ds;
      _hatchU[slot] = hu;
      _hatchR[slot] = hch.radiusM;
      if (kept < HULL_MAX_HATCHES) kept++;
    }
  }
  for (let k = 0; k < kept; k++) {
    const base = (HULL_HATCH_VEC4 + k) * 4;
    out[base] = _hatchDs[k] as number;
    out[base + 1] = (_hatchU[k] as number) - scene.eyeU;
    out[base + 2] = _hatchR[k] as number;
    out[base + 3] = 1;
  }
  out[36] = kept;
  out[37] = scene.halfWidthM / R;
  out[38] = scene.eyeU / R;
  out[39] = wrap(scene.eyeU, HULL_CELL_M);
  out[184] = scene.halfWidthM - scene.eyeU;
  out[185] = scene.halfWidthM + scene.eyeU;
  out[186] = wrap(Math.floor(scene.eyeU / HULL_CELL_M), CELL_WRAP);

  // Near-field worldgen surface patch transform (#5175): exact f64 wrapped delta from the eye.
  if (isValidHullSurfacePatch(patch)) {
    const ps = finite(patch.center.ts0, 0) * TILE_BASE_M + finite(patch.center.s, 0);
    let ds = wrap(ps - scene.eyeAbsS, circ);
    if (ds >= circ / 2) ds -= circ;
    const du = finite(patch.center.u, 0) - scene.eyeU;
    if (Number.isFinite(ds) && Number.isFinite(du)) {
      const pBase = HULL_PATCH_VEC4 * 4;
      out[187] = patch.size;
      out[pBase] = ds;
      out[pBase + 1] = du;
      out[pBase + 2] = 1 / patch.spanM;
      out[pBase + 3] = patch.spanM / patch.size;
    }
  }

  // The far ring's light: what the one light function says, round the whole circumference.
  const stripBase = HULL_STRIP_VEC4 * 4;
  for (let i = 0; i < HULL_LIGHT_STRIP_SAMPLES; i++) {
    const absS = ((i + 0.5) / HULL_LIGHT_STRIP_SAMPLES) * circ;
    lightAt(ring, absS, 0, t, _sample);
    const lit = 0.85 * _sample.sunVisible + 0.15 * _sample.skyLight;
    out[stripBase + i] = Number.isFinite(lit) ? Math.max(0, Math.min(1, lit)) : 0;
  }
  return true;
}
