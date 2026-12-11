// Screens in the world (W4, design 44, `?flags=world-screens`, #4898): pure layout, distance
// fade, zero-allocation GPU packing and the survey-ray hit test for `WorldScreensPass`.
//
// Frame: the local `(s, u, h)` frame of the ring (x = +s, y = +u, z = up toward the axis).
// Facing +s, +u is on the right (decision 2026-12-08-render-pass-conventions), so for a screen
// whose front faces direction `n`, a viewer in front of it looks along `-n` and the screen's
// right edge is along `n x up`.
import { deltaPosS, PASS_ORDER, type RingPos, type RingSpec } from '@arcward/core';
import { cylinderCamRelPos, cylinderRotateNormal } from '../wgsl/index.ts';

/** URL flag gating world screens (`?flags=world-screens`), the same flag as `@arcward/ui`. */
export const WORLD_SCREENS_FLAG = 'world-screens';

/**
 * Opaque geometry: after groundcover (240) and the other small opaque props (+5..+12), before
 * inscriptions (+15) and the scene copy (270), so reflections, water and fog all see the screens.
 */
export const WORLD_SCREENS_PASS_ORDER = PASS_ORDER.groundcover + 14; // 254

/** At most this many screens are drawn in a frame (the nearest ones win). */
export const MAX_WORLD_SCREENS = 8;

/** Screen sides are clamped to this range, metres. */
export const WORLD_SCREEN_MIN_SIZE_M = 0.05;
export const WORLD_SCREEN_MAX_SIZE_M = 50;

/**
 * Distance fade, as multiples of the screen's larger side. A 1 m screen is about 6 px across at
 * 200 m on a 1440p view (fov 60 deg): from there it dims toward a soft glow (its mips already
 * average the text away), and past 400 m (~3 px) it is not drawn at all: zero draws, zero cost.
 */
export const WORLD_SCREEN_FADE_START_PER_M = 200;
export const WORLD_SCREEN_CULL_PER_M = 400;

/** No screen is drawn beyond this distance whatever its size, metres. */
export const WORLD_SCREEN_MAX_DISTANCE_M = 4000;

/** Emissive scale at the end of the fade (1 when near). */
export const WORLD_SCREEN_FAR_EMISSIVE = 0.6;

/** Width of the dark bezel round the picture, metres (capped to 4% of the smaller side). */
export const WORLD_SCREEN_BEZEL_M = 0.012;

/** Uniform block: one header vec4, then four vec4 per screen. */
export const WORLD_SCREENS_HEADER_VEC4S = 1;
export const WORLD_SCREENS_ITEM_VEC4S = 4;
export const WORLD_SCREENS_UNIFORM_FLOATS =
  (WORLD_SCREENS_HEADER_VEC4S + MAX_WORLD_SCREENS * WORLD_SCREENS_ITEM_VEC4S) * 4; // 132
export const WORLD_SCREENS_UNIFORM_BYTES = WORLD_SCREENS_UNIFORM_FLOATS * 4; // 528 B

/** Where a screen is and which way its picture faces. */
export interface WorldScreenPose {
  /** Centre of the picture. */
  readonly pos: RingPos;
  /** Direction the picture faces, as a look yaw (0 = +s, +pi/2 = +u), radians. */
  readonly yawRad: number;
  /** Tilt of the facing direction, up positive, radians (0 = upright). */
  readonly pitchRad?: number;
}

/** One screen as `WorldScreensPass.setScreens` takes it. */
export interface WorldScreenInput {
  readonly id: string;
  readonly pose: WorldScreenPose;
  /** Picture width and height, metres (the bezel is drawn outside this). */
  readonly sizeM: readonly [widthM: number, heightM: number];
  /**
   * The picture: what `WorldScreenTextureSource.drawToTexture` (`@arcward/ui`) draws into.
   * Needs `TEXTURE_BINDING` usage. A texture that already has a full mip chain in an `-srgb`
   * format is sampled directly; anything else is copied into the pass's own sRGB mip chain.
   */
  readonly texture: GPUTexture;
  /**
   * Bumped by the owner each time the picture changes (`WorldScreenTextureSource.version`).
   * The pass rebuilds its mip chain only when this changes; leave it out to rebuild every frame.
   */
  readonly version?: number;
}

/** A ray in the local `(s, u, h)` frame at `origin`, for pointing at screens. */
export interface WorldScreenRay {
  readonly origin: RingPos;
  /** Direction in the local frame at `origin`; need not be unit length. */
  readonly dir: readonly [number, number, number];
}

/** Where a ray meets a screen: `u` left to right, `v` top to bottom, both in [0, 1]. */
export interface WorldScreenHit {
  readonly id: string;
  readonly u: number;
  readonly v: number;
  /** Distance along the (normalised) ray, metres. */
  readonly distanceM: number;
}

/** Unit facing direction, right and up of a screen in the local frame at its own position. */
export interface WorldScreenBasis {
  readonly normal: readonly [number, number, number];
  readonly right: readonly [number, number, number];
  readonly up: readonly [number, number, number];
}

function finiteOr(v: number | undefined, fallback: number): number {
  return typeof v === 'number' && Number.isFinite(v) ? v : fallback;
}

function clampSize(v: number | undefined): number {
  const x = finiteOr(v, 1);
  return x < WORLD_SCREEN_MIN_SIZE_M
    ? WORLD_SCREEN_MIN_SIZE_M
    : x > WORLD_SCREEN_MAX_SIZE_M
      ? WORLD_SCREEN_MAX_SIZE_M
      : x;
}

/** Look direction for `(yaw, pitch)` in the local frame (same convention as `@arcward/sim`). */
export function worldScreenViewDirection(yaw: number, pitch: number): [number, number, number] {
  const y = finiteOr(yaw, 0);
  const p = finiteOr(pitch, 0);
  const cp = Math.cos(p);
  return [cp * Math.cos(y), cp * Math.sin(y), Math.sin(p)];
}

/** A pointing ray from a view position and look angles (the survey ray). */
export function worldScreenRayFromView(pos: RingPos, yaw: number, pitch: number): WorldScreenRay {
  return { origin: pos, dir: worldScreenViewDirection(yaw, pitch) };
}

/** Picture basis at the screen: `normal` toward the viewer, `right` and `up` along its edges. */
export function worldScreenBasis(yawRad: number, pitchRad = 0): WorldScreenBasis {
  const n = worldScreenViewDirection(yawRad, pitchRad);
  // right = n x up(0, 0, 1) = (n.y, -n.x, 0); straight up/down falls back to the yaw.
  let rx = n[1];
  let ry = -n[0];
  let rl = Math.hypot(rx, ry);
  if (rl < 1e-6) {
    const y = finiteOr(yawRad, 0);
    rx = Math.sin(y);
    ry = -Math.cos(y);
    rl = 1;
  }
  rx /= rl;
  ry /= rl;
  // up = right x n
  const ux = ry * n[2];
  const uy = -rx * n[2];
  const uz = rx * n[1] - ry * n[0];
  return { normal: n, right: [rx, ry, 0], up: [ux, uy, uz] };
}

/** Fade multiplier on the emissive picture at `distM` for a screen whose larger side is `sizeM`. */
export function worldScreenEmissiveFade(distM: number, sizeM: number): number {
  const size = clampSize(sizeM);
  const start = size * WORLD_SCREEN_FADE_START_PER_M;
  const end = Math.min(size * WORLD_SCREEN_CULL_PER_M, WORLD_SCREEN_MAX_DISTANCE_M);
  if (!(distM > start)) return 1;
  if (!(end > start)) return WORLD_SCREEN_FAR_EMISSIVE;
  const t = Math.min(1, (distM - start) / (end - start));
  const s = t * t * (3 - 2 * t);
  return 1 + (WORLD_SCREEN_FAR_EMISSIVE - 1) * s;
}

/** Distance past which a screen whose larger side is `sizeM` is not drawn, metres. */
export function worldScreenCullDistanceM(sizeM: number): number {
  return Math.min(clampSize(sizeM) * WORLD_SCREEN_CULL_PER_M, WORLD_SCREEN_MAX_DISTANCE_M);
}

/** Bezel width for a picture of `w x h` metres. */
export function worldScreenBezelM(widthM: number, heightM: number): number {
  return Math.min(WORLD_SCREEN_BEZEL_M, 0.04 * Math.min(clampSize(widthM), clampSize(heightM)));
}

/** Reused per-pass scratch so packing allocates nothing. */
export interface WorldScreenPackScratch {
  readonly dist: Float64Array;
  readonly order: Int32Array;
  /** Index into the input array of each packed slot, nearest first. */
  readonly slotInput: Int32Array;
  count: number;
}

export function createWorldScreenPackScratch(): WorldScreenPackScratch {
  return {
    dist: new Float64Array(MAX_WORLD_SCREENS),
    order: new Int32Array(MAX_WORLD_SCREENS),
    slotInput: new Int32Array(MAX_WORLD_SCREENS).fill(-1),
    count: 0,
  };
}

function ringCircumference(ring: Readonly<RingSpec>): number {
  return Number.isFinite(ring.circumferenceM) && ring.circumferenceM > 0 ? ring.circumferenceM : 1e6;
}

function ringRadius(ring: Readonly<RingSpec>): number {
  return Number.isFinite(ring.radiusM) && ring.radiusM > 1000 ? ring.radiusM : 1e5;
}

/** True when the screen can be drawn at all (finite pose, usable texture). */
function isUsable(s: WorldScreenInput | undefined): s is WorldScreenInput {
  return !!s && typeof s.id === 'string' && !!s.pose?.pos && !!s.texture && Array.isArray(s.sizeM);
}

/**
 * Chooses the nearest `MAX_WORLD_SCREENS` screens inside their cull distance and writes them,
 * nearest first (best for early depth), into `out` (`WORLD_SCREENS_UNIFORM_FLOATS`). Returns
 * the number packed; `scratch.slotInput[i]` is the input index of slot `i`. Allocates nothing.
 *
 * Per screen (camera-relative, camera frame): centre.xyz + emissive fade; right * halfW + bezel
 * expansion x; up * halfH + bezel expansion y; unit normal + distance.
 */
export function packWorldScreensInto(
  out: Float32Array,
  scratch: WorldScreenPackScratch,
  ring: Readonly<RingSpec>,
  camPos: Readonly<RingPos>,
  screens: readonly WorldScreenInput[],
): number {
  scratch.count = 0;
  scratch.slotInput.fill(-1);
  if (!out || !ring || !camPos || !Array.isArray(screens) || screens.length === 0) return 0;
  const circM = ringCircumference(ring);
  const radiusM = ringRadius(ring);
  const camH = finiteOr(camPos.h, 0);
  const camU = finiteOr(camPos.u, 0);

  // Keep the nearest MAX_WORLD_SCREENS by insertion into a sorted (ascending) list.
  let kept = 0;
  for (let i = 0; i < screens.length; i++) {
    const s = screens[i];
    if (!isUsable(s)) continue;
    const ds = deltaPosS(camPos, s.pose.pos, circM);
    const du = finiteOr(s.pose.pos.u, Number.NaN) - camU;
    const dh = finiteOr(s.pose.pos.h, Number.NaN) - camH;
    if (!Number.isFinite(ds) || !Number.isFinite(du) || !Number.isFinite(dh)) continue;
    const dist = Math.sqrt(ds * ds + du * du + dh * dh);
    const big = Math.max(clampSize(s.sizeM[0]), clampSize(s.sizeM[1]));
    if (!(dist <= worldScreenCullDistanceM(big))) continue;
    if (kept === MAX_WORLD_SCREENS && dist >= (scratch.dist[kept - 1] as number)) continue;
    let j = kept === MAX_WORLD_SCREENS ? kept - 1 : kept;
    while (j > 0 && (scratch.dist[j - 1] as number) > dist) {
      scratch.dist[j] = scratch.dist[j - 1] as number;
      scratch.order[j] = scratch.order[j - 1] as number;
      j--;
    }
    scratch.dist[j] = dist;
    scratch.order[j] = i;
    if (kept < MAX_WORLD_SCREENS) kept++;
  }

  out[0] = kept;
  out[1] = WORLD_SCREEN_FAR_EMISSIVE;
  out[2] = 0;
  out[3] = 0;
  for (let k = 0; k < kept; k++) {
    const idx = scratch.order[k] as number;
    const s = screens[idx] as WorldScreenInput;
    const dist = scratch.dist[k] as number;
    const ds = deltaPosS(camPos, s.pose.pos, circM);
    const du = s.pose.pos.u - camU;
    const [cx, cy, cz] = cylinderCamRelPos(ds, du, s.pose.pos.h, camH, radiusM);
    const b = worldScreenBasis(s.pose.yawRad, s.pose.pitchRad ?? 0);
    const [nx, ny, nz] = cylinderRotateNormal(b.normal[0], b.normal[1], b.normal[2], ds, radiusM);
    const [rx, ry, rz] = cylinderRotateNormal(b.right[0], b.right[1], b.right[2], ds, radiusM);
    const [ux, uy, uz] = cylinderRotateNormal(b.up[0], b.up[1], b.up[2], ds, radiusM);
    const w = clampSize(s.sizeM[0]);
    const h = clampSize(s.sizeM[1]);
    const halfW = 0.5 * w;
    const halfH = 0.5 * h;
    const bezel = worldScreenBezelM(w, h);
    const o = (WORLD_SCREENS_HEADER_VEC4S + k * WORLD_SCREENS_ITEM_VEC4S) * 4;
    out[o] = cx;
    out[o + 1] = cy;
    out[o + 2] = cz;
    out[o + 3] = worldScreenEmissiveFade(dist, Math.max(w, h));
    out[o + 4] = rx * halfW;
    out[o + 5] = ry * halfW;
    out[o + 6] = rz * halfW;
    out[o + 7] = 1 + bezel / halfW;
    out[o + 8] = ux * halfH;
    out[o + 9] = uy * halfH;
    out[o + 10] = uz * halfH;
    out[o + 11] = 1 + bezel / halfH;
    out[o + 12] = nx;
    out[o + 13] = ny;
    out[o + 14] = nz;
    out[o + 15] = dist;
    scratch.slotInput[k] = idx;
  }
  scratch.count = kept;
  return kept;
}

/**
 * Casts `ray` at `screens` and returns the nearest front-side hit inside a picture (the bezel and
 * the back do not count), or `null`. Pure: same frame and maths as the pass, so what you point at
 * is what is drawn. `maxDistanceM` lets the caller stop at terrain the survey ray already hit.
 */
export function hitWorldScreen(
  ring: Readonly<RingSpec>,
  ray: WorldScreenRay,
  screens: readonly WorldScreenInput[],
  maxDistanceM = Number.POSITIVE_INFINITY,
): WorldScreenHit | null {
  if (!ring || !ray?.origin || !Array.isArray(ray.dir) || !Array.isArray(screens)) return null;
  let dx = finiteOr(ray.dir[0], 0);
  let dy = finiteOr(ray.dir[1], 0);
  let dz = finiteOr(ray.dir[2], 0);
  const dl = Math.hypot(dx, dy, dz);
  if (!(dl > 1e-12)) return null;
  dx /= dl;
  dy /= dl;
  dz /= dl;
  const circM = ringCircumference(ring);
  const radiusM = ringRadius(ring);
  const oH = finiteOr(ray.origin.h, 0);
  const oU = finiteOr(ray.origin.u, 0);
  let best: WorldScreenHit | null = null;
  let bestT = Number.isFinite(maxDistanceM) && maxDistanceM > 0 ? maxDistanceM : Infinity;
  for (let i = 0; i < screens.length; i++) {
    const s = screens[i];
    if (!s || typeof s.id !== 'string' || !s.pose?.pos || !Array.isArray(s.sizeM)) continue;
    const ds = deltaPosS(ray.origin, s.pose.pos, circM);
    const du = finiteOr(s.pose.pos.u, Number.NaN) - oU;
    const sh = finiteOr(s.pose.pos.h, Number.NaN);
    if (!Number.isFinite(ds) || !Number.isFinite(du) || !Number.isFinite(sh)) continue;
    const [cx, cy, cz] = cylinderCamRelPos(ds, du, sh, oH, radiusM);
    const b = worldScreenBasis(s.pose.yawRad, s.pose.pitchRad ?? 0);
    const [nx, ny, nz] = cylinderRotateNormal(b.normal[0], b.normal[1], b.normal[2], ds, radiusM);
    const denom = dx * nx + dy * ny + dz * nz;
    // Front side only: the ray must travel against the facing direction.
    if (!(denom < -1e-6)) continue;
    const t = (cx * nx + cy * ny + cz * nz) / denom;
    if (!(t > 0) || !(t < bestT)) continue;
    const [rx, ry, rz] = cylinderRotateNormal(b.right[0], b.right[1], b.right[2], ds, radiusM);
    const [ux, uy, uz] = cylinderRotateNormal(b.up[0], b.up[1], b.up[2], ds, radiusM);
    const px = dx * t - cx;
    const py = dy * t - cy;
    const pz = dz * t - cz;
    const halfW = 0.5 * clampSize(s.sizeM[0]);
    const halfH = 0.5 * clampSize(s.sizeM[1]);
    const x = (px * rx + py * ry + pz * rz) / halfW;
    const y = (px * ux + py * uy + pz * uz) / halfH;
    if (!(Math.abs(x) <= 1) || !(Math.abs(y) <= 1)) continue;
    bestT = t;
    best = { id: s.id, u: 0.5 + 0.5 * x, v: 0.5 - 0.5 * y, distanceM: t };
  }
  return best;
}

/** True when the texture can be sampled straight away (full mip chain, sRGB view format). */
export function worldScreenTextureIsDirect(tex: Pick<GPUTexture, 'format' | 'mipLevelCount'>): boolean {
  return (
    !!tex &&
    tex.mipLevelCount > 1 &&
    (tex.format === 'rgba8unorm-srgb' || tex.format === 'bgra8unorm-srgb')
  );
}

/** Full mip chain length for a `w x h` picture. */
export function worldScreenMipLevels(w: number, h: number): number {
  const m = Math.max(1, Math.floor(finiteOr(w, 1)), Math.floor(finiteOr(h, 1)));
  return Math.floor(Math.log2(m)) + 1;
}
