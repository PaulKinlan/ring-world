// Local structural mirror matching `#4898` (`PR #5177`: `packages/render/src/world-screens`)
// so `#4899` (`web-world-screen-atlas`) integrates cleanly in parallel until `#4898` merges.
// Delete and swap to `@arcward/render` world-screens imports once `PR #5177` lands on `main`.
import { deltaPosS, type RingPos, type RingSpec } from '@arcward/core';

export interface WorldScreenPose {
  readonly pos: RingPos;
  /** Direction the screen picture faces, using Arcward's look-yaw convention (`0 -> +s`, `+pi/2 -> +u`). */
  readonly yawRad: number;
  /** Upward/downward pitch tilt of the screen facing vector (radians). */
  readonly pitchRad?: number;
}

export interface WorldScreenInput {
  readonly id: string;
  readonly pose: WorldScreenPose;
  readonly sizeM: readonly [number, number];
  readonly texture: unknown | null;
  readonly version?: number;
}

export interface WorldScreenRay {
  readonly origin: RingPos;
  readonly dir: readonly [number, number, number];
}

export interface WorldScreenHit {
  readonly id: string;
  readonly u: number;
  readonly v: number;
  readonly distanceM: number;
}

export interface WorldScreensPassLike {
  setScreens(screens: readonly WorldScreenInput[]): void;
  hitScreen(ray: WorldScreenRay, maxDistanceM?: number): WorldScreenHit | null;
}

function normalize3(v: readonly [number, number, number]): readonly [number, number, number] {
  const len = Math.hypot(v[0], v[1], v[2]);
  if (!(len > 1e-8) || !Number.isFinite(len)) return [1, 0, 0];
  return [v[0] / len, v[1] / len, v[2] / len];
}

function basisForFacing(
  yawRad: number,
  pitchRad = 0,
): {
  readonly normal: readonly [number, number, number];
  readonly right: readonly [number, number, number];
  readonly up: readonly [number, number, number];
} {
  const y = Number.isFinite(yawRad) ? yawRad : 0;
  const p = Number.isFinite(pitchRad) ? Math.max(-1.45, Math.min(1.45, pitchRad)) : 0;
  const cy = Math.cos(y);
  const sy = Math.sin(y);
  const cp = Math.cos(p);
  const sp = Math.sin(p);
  // Viewer facing into the screen looks along `-normal`, so viewer horizontal right is `(+sin y, -cos y, 0)`.
  return {
    normal: [cp * cy, cp * sy, sp],
    right: [sy, -cy, 0],
    up: [-sp * cy, -sp * sy, cp],
  };
}

/** Pure ray builder matching `@render-post`'s `worldScreenRayFromView(pos, yaw, pitch)` signature. */
export function worldScreenRayFromView(
  pos: RingPos,
  yawRad: number,
  pitchRad: number,
): WorldScreenRay {
  const cy = Math.cos(yawRad);
  const sy = Math.sin(yawRad);
  const cp = Math.cos(pitchRad);
  const sp = Math.sin(pitchRad);
  return {
    origin: pos,
    dir: normalize3([cp * cy, cp * sy, sp]),
  };
}

/** Pure ray-quad intersection matching `@render-post`'s `hitWorldScreen(ring, ray, screens, maxDistanceM?)`. */
export function hitWorldScreen(
  ring: Pick<RingSpec, 'circumferenceM'>,
  ray: WorldScreenRay,
  screens: readonly WorldScreenInput[],
  maxDistanceM = Number.POSITIVE_INFINITY,
): WorldScreenHit | null {
  if (screens.length === 0) return null;
  let best: WorldScreenHit | null = null;

  for (const item of screens) {
    const [widthM, heightM] = item.sizeM;
    if (!(widthM > 0) || !(heightM > 0)) continue;

    // `deltaPosS(a, b, C)` returns shortest `b - a` along s.
    const ds = deltaPosS(ray.origin, item.pose.pos, ring.circumferenceM);
    const du = item.pose.pos.u - ray.origin.u;
    const dh = item.pose.pos.h - ray.origin.h;

    const { normal, right, up } = basisForFacing(item.pose.yawRad, item.pose.pitchRad ?? 0);
    const denom = normal[0] * ray.dir[0] + normal[1] * ray.dir[1] + normal[2] * ray.dir[2];
    if (Math.abs(denom) < 1e-6) continue;

    const t = (ds * normal[0] + du * normal[1] + dh * normal[2]) / denom;
    if (!(t > 0) || !Number.isFinite(t) || t > maxDistanceM) continue;
    if (best && t >= best.distanceM) continue;

    const hx = ray.dir[0] * t - ds;
    const hy = ray.dir[1] * t - du;
    const hz = ray.dir[2] * t - dh;

    const projRight = hx * right[0] + hy * right[1] + hz * right[2];
    const projUp = hx * up[0] + hy * up[1] + hz * up[2];
    const u = projRight / widthM + 0.5;
    const v = 0.5 - projUp / heightM;
    if (u < 0 || u > 1 || v < 0 || v > 1) continue;

    best = { id: item.id, u, v, distanceM: t };
  }

  return best;
}

/** Local mirror of `WorldScreensPass` storing up to 8 active screens (`0` items -> `0` hits/draws). */
export function createLocalWorldScreensPassMirror(
  ring: Pick<RingSpec, 'circumferenceM'>,
): WorldScreensPassLike & { readonly screens: readonly WorldScreenInput[] } {
  let activeScreens: readonly WorldScreenInput[] = [];

  return {
    get screens(): readonly WorldScreenInput[] {
      return activeScreens;
    },

    setScreens(screens: readonly WorldScreenInput[]): void {
      activeScreens = screens.slice(0, 8);
    },

    hitScreen(ray: WorldScreenRay, maxDistanceM?: number): WorldScreenHit | null {
      return hitWorldScreen(ring, ray, activeScreens, maxDistanceM);
    },
  };
}
