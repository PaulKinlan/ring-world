// Pure camera-relative tablet pose and pointer ray projection in Arcward's `(s, u, h)` local frame
// (yaw=0 -> +s, yaw=+pi/2 -> +u, pitch>0 -> +h, matching `packages/render/src/frame/camera.ts` and
// `WorldScreenInput.pose` from `#4898`).
import { normalisePos, type RingPos, type RingSpec } from '@arcward/core';
import type { WorldScreenPose, WorldScreenRay } from './pass-mirror.ts';

export const ATLAS_TABLET_WIDTH_M = 0.42;
export const ATLAS_TABLET_HEIGHT_M = 0.315;
export const ATLAS_RAISE_DURATION_MS = 220;

const LOWERED_POSE = {
  forwardM: 0.24,
  downM: 0.56,
  tiltUpRad: -0.35,
} as const;

const RAISED_POSE = {
  forwardM: 0.62,
  downM: 0.12,
  tiltUpRad: 0.18,
} as const;

export interface CameraBasis {
  readonly forward: readonly [number, number, number];
  readonly right: readonly [number, number, number];
  readonly up: readonly [number, number, number];
}

export function clamp01(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.max(0, Math.min(1, value));
}

export function smoothstep01(t: number): number {
  const x = clamp01(t);
  return x * x * (3 - 2 * x);
}

/**
 * Computes orthonormal camera basis vectors in local tangent `(s, u, h)` coordinates.
 * Matches `camera.ts`: yaw 0 faces `+s`, yaw +pi/2 faces `+u`, positive pitch looks toward `+h`.
 */
export function basisFromCameraLook(look: readonly [number, number]): CameraBasis {
  const yaw = Number.isFinite(look[0]) ? look[0] : 0;
  const pitch = Number.isFinite(look[1]) ? Math.max(-1.45, Math.min(1.45, look[1])) : 0;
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

function normalize3(v: readonly [number, number, number]): readonly [number, number, number] {
  const len = Math.hypot(v[0], v[1], v[2]);
  if (!(len > 1e-8) || !Number.isFinite(len)) return [1, 0, 0];
  return [v[0] / len, v[1] / len, v[2] / len];
}

/**
 * Computes the hand-held atlas tablet pose relative to the camera view position & orientation.
 * Picture faces back toward the viewer (`yawRad = lookYaw + pi`) tilted gently upward.
 */
export function computeAtlasTabletPose(
  spec: Pick<RingSpec, 'circumferenceM'>,
  viewPos: RingPos,
  look: readonly [number, number],
  raiseProgress: number,
): WorldScreenPose & { readonly progress: number } {
  const k = smoothstep01(raiseProgress);
  const forwardM = LOWERED_POSE.forwardM + (RAISED_POSE.forwardM - LOWERED_POSE.forwardM) * k;
  const downM = LOWERED_POSE.downM + (RAISED_POSE.downM - LOWERED_POSE.downM) * k;
  const tiltUpRad = LOWERED_POSE.tiltUpRad + (RAISED_POSE.tiltUpRad - LOWERED_POSE.tiltUpRad) * k;

  const lookYaw = Number.isFinite(look[0]) ? look[0] : 0;
  const lookPitch = Number.isFinite(look[1]) ? Math.max(-1.45, Math.min(1.45, look[1])) : 0;
  const basis = basisFromCameraLook([lookYaw, lookPitch]);

  const ds = basis.forward[0] * forwardM - basis.up[0] * downM;
  const du = basis.forward[1] * forwardM - basis.up[1] * downM;
  const dh = basis.forward[2] * forwardM - basis.up[2] * downM;

  const pos = normalisePos(
    {
      ts0: viewPos.ts0,
      s: viewPos.s + ds,
      u: viewPos.u + du,
      h: viewPos.h + dh,
    },
    spec.circumferenceM,
  );

  return {
    pos,
    yawRad: lookYaw + Math.PI,
    pitchRad: -lookPitch + tiltUpRad,
    progress: clamp01(raiseProgress),
  };
}

/**
 * Casts a pointer ray originating at `viewPos` along the clicked screen pixel in local `(s, u, h)`
 * direction, matching `#4898` `WorldScreenRay` (`{ origin: RingPos, dir: [ds, du, dh] }`).
 */
export function buildScreenRay(
  clientX: number,
  clientY: number,
  rect: {
    readonly left: number;
    readonly top: number;
    readonly width: number;
    readonly height: number;
  },
  origin: RingPos,
  look: readonly [number, number],
  fovDeg = 80,
): WorldScreenRay {
  const w = rect.width > 0 ? rect.width : 1;
  const h = rect.height > 0 ? rect.height : 1;
  const aspect = w / h;
  const ndcX = ((clientX - rect.left) / w) * 2 - 1;
  const ndcY = 1 - ((clientY - rect.top) / h) * 2;

  const clampedFov = Math.max(20, Math.min(140, Number.isFinite(fovDeg) ? fovDeg : 80));
  const tanHalfX = Math.tan(((clampedFov * Math.PI) / 180) * 0.5);
  const tanHalfY = tanHalfX / Math.max(0.1, aspect);

  const basis = basisFromCameraLook(look);
  const sx = ndcX * tanHalfX;
  const sy = ndcY * tanHalfY;

  const dir = normalize3([
    basis.forward[0] + basis.right[0] * sx + basis.up[0] * sy,
    basis.forward[1] + basis.right[1] * sx + basis.up[1] * sy,
    basis.forward[2] + basis.right[2] * sx + basis.up[2] * sy,
  ]);

  return { origin, dir };
}
