// Orbit/pan/zoom camera, turnaround view presets, WebGPU column-major matrix math, and
// exact orthonormal screen-to-world ray & projection helpers for `/wb/sculpt/` (#5860).
import type { ModelBounds } from '@arcward/core';

export type TurnaroundViewId = 'front' | 'side' | 'back' | 'three-quarter' | 'top' | 'close-up';

export interface SculptCameraState {
  readonly target: readonly [number, number, number];
  readonly yaw: number;
  readonly pitch: number;
  readonly distance: number;
  readonly fovRad: number;
  readonly autoTurntable: boolean;
}

interface TurnaroundPreset {
  readonly id: TurnaroundViewId;
  readonly label: string;
  readonly yaw: number;
  readonly pitch: number;
  readonly distanceScale: number;
  readonly targetYBias: number;
}

export const TURNAROUND_PRESETS: readonly TurnaroundPreset[] = [
  { id: 'front', label: 'Front', yaw: 0, pitch: 0.06, distanceScale: 1.0, targetYBias: 0 },
  {
    id: 'side',
    label: 'Side (+X)',
    yaw: Math.PI * 0.5,
    pitch: 0.06,
    distanceScale: 1.0,
    targetYBias: 0,
  },
  { id: 'back', label: 'Back', yaw: Math.PI, pitch: 0.06, distanceScale: 1.0, targetYBias: 0 },
  {
    id: 'three-quarter',
    label: '3/4 Hero',
    yaw: 0.62,
    pitch: 0.3,
    distanceScale: 1.05,
    targetYBias: 0,
  },
  {
    id: 'top',
    label: 'Top',
    yaw: 0.0,
    pitch: 1.42,
    distanceScale: 1.1,
    targetYBias: 0,
  },
  {
    id: 'close-up',
    label: 'Close-Up',
    yaw: 0.42,
    pitch: 0.22,
    distanceScale: 0.56,
    targetYBias: 0.25,
  },
];

export interface CameraBasis {
  readonly eye: readonly [number, number, number];
  readonly target: readonly [number, number, number];
  readonly forward: readonly [number, number, number];
  readonly right: readonly [number, number, number];
  readonly up: readonly [number, number, number];
}

function normalize3(x: number, y: number, z: number): readonly [number, number, number] {
  const l = Math.hypot(x, y, z) || 1;
  return [x / l, y / l, z / l];
}

function cross3(
  a: readonly [number, number, number],
  b: readonly [number, number, number],
): readonly [number, number, number] {
  return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
}

/** Computes a clean default camera framing centered on `bounds` (+Z nose facing Front camera). */
export function frameCameraForBounds(
  bounds: ModelBounds,
  presetId: TurnaroundViewId = 'three-quarter',
): SculptCameraState {
  const cx = (bounds.min[0] + bounds.max[0]) * 0.5;
  const cy = (bounds.min[1] + bounds.max[1]) * 0.5;
  const cz = (bounds.min[2] + bounds.max[2]) * 0.5;
  const extentY = Math.max(0.4, bounds.max[1] - bounds.min[1]);
  const r = Math.max(0.5, bounds.radius || 1);
  const preset = TURNAROUND_PRESETS.find((p) => p.id === presetId) ?? TURNAROUND_PRESETS[3];
  const targetYBias = preset?.targetYBias ?? 0;
  return {
    target: [cx, cy + extentY * 0.3 * targetYBias, cz],
    yaw: preset?.yaw ?? 0.62,
    pitch: preset?.pitch ?? 0.3,
    distance: Math.max(1.1, r * 2.55 * (preset?.distanceScale ?? 1.05)),
    fovRad: 0.78,
    autoTurntable: false,
  };
}

export function applyTurnaroundPreset(
  bounds: ModelBounds,
  presetId: TurnaroundViewId,
  prevFovRad = 0.78,
): SculptCameraState {
  const base = frameCameraForBounds(bounds, presetId);
  return { ...base, fovRad: prevFovRad, autoTurntable: false };
}

/** Returns camera eye and orthonormal `(right, up, forward)` vectors in right-handed +Y-up glTF space. */
export function computeCameraBasis(cam: SculptCameraState): CameraBasis {
  const cp = Math.cos(cam.pitch);
  const sp = Math.sin(cam.pitch);
  const sy = Math.sin(cam.yaw);
  const cy = Math.cos(cam.yaw);

  // yaw = 0 puts eye along +Z looking at origin (nose +Z faces front camera).
  const offsetX = Math.sin(cam.yaw) * cp * cam.distance;
  const offsetY = sp * cam.distance;
  const offsetZ = cy * cp * cam.distance;
  const eye: readonly [number, number, number] = [
    cam.target[0] + offsetX,
    cam.target[1] + offsetY,
    cam.target[2] + offsetZ,
  ];
  const forward = normalize3(
    cam.target[0] - eye[0],
    cam.target[1] - eye[1],
    cam.target[2] - eye[2],
  );
  // Blend world up smoothly if camera approaches vertical top pole.
  const worldUp: readonly [number, number, number] =
    Math.abs(forward[1]) > 0.995 ? [-sy, 0, -cy] : [0, 1, 0];
  const right = normalize3(...cross3(forward, worldUp));
  const up = normalize3(...cross3(right, forward));
  return { eye, target: cam.target, forward, right, up };
}

/** Builds a column-major 4x4 WebGPU view-projection matrix (`Z in [0, 1]`, right-handed). */
export function buildViewProjMatrix(
  cam: SculptCameraState,
  aspect: number,
  near = 0.05,
  far = 500,
): Float32Array {
  const { eye, forward, right, up } = computeCameraBasis(cam);
  const safeAspect = Math.max(0.1, aspect);
  const f = 1 / Math.tan(cam.fovRad * 0.5);
  const nf = 1 / (near - far);

  // View matrix V (column-major): rows are right, up, -forward, [0,0,0,1].
  const tx = -(right[0] * eye[0] + right[1] * eye[1] + right[2] * eye[2]);
  const ty = -(up[0] * eye[0] + up[1] * eye[1] + up[2] * eye[2]);
  const tz = -(-forward[0] * eye[0] - forward[1] * eye[1] - forward[2] * eye[2]);

  const v = [
    right[0],
    up[0],
    -forward[0],
    0,
    right[1],
    up[1],
    -forward[1],
    0,
    right[2],
    up[2],
    -forward[2],
    0,
    tx,
    ty,
    tz,
    1,
  ];

  // WebGPU clip-space perspective P (column-major, Z in [0, 1]).
  const p = [f / safeAspect, 0, 0, 0, 0, f, 0, 0, 0, 0, far * nf, -1, 0, 0, far * near * nf, 0];

  const out = new Float32Array(16);
  for (let c = 0; c < 4; c++) {
    for (let r = 0; r < 4; r++) {
      out[c * 4 + r] =
        (p[0 * 4 + r] ?? 0) * (v[c * 4 + 0] ?? 0) +
        (p[1 * 4 + r] ?? 0) * (v[c * 4 + 1] ?? 0) +
        (p[2 * 4 + r] ?? 0) * (v[c * 4 + 2] ?? 0) +
        (p[3 * 4 + r] ?? 0) * (v[c * 4 + 3] ?? 0);
    }
  }
  return out;
}

/** Casts a world-space ray through CSS pixel `(px, py)` in a `(width x height)` viewport. */
export function screenPointToWorldRay(
  cam: SculptCameraState,
  px: number,
  py: number,
  width: number,
  height: number,
): {
  readonly origin: readonly [number, number, number];
  readonly dir: readonly [number, number, number];
} {
  const safeW = Math.max(1, width);
  const safeH = Math.max(1, height);
  const aspect = safeW / safeH;
  const { eye, forward, right, up } = computeCameraBasis(cam);
  const ndcX = (px / safeW) * 2 - 1;
  const ndcY = 1 - (py / safeH) * 2;
  const tanHalf = Math.tan(cam.fovRad * 0.5);
  const sx = ndcX * aspect * tanHalf;
  const sy = ndcY * tanHalf;
  const dir = normalize3(
    forward[0] + right[0] * sx + up[0] * sy,
    forward[1] + right[1] * sx + up[1] * sy,
    forward[2] + right[2] * sx + up[2] * sy,
  );
  return { origin: eye, dir };
}

/** Projects a 3D model point onto viewport pixel coordinates `(x, y)` (`visible: false` if behind camera). */
export function projectWorldPointToScreen(
  worldPos: readonly [number, number, number],
  viewProj: Float32Array,
  width: number,
  height: number,
): { readonly x: number; readonly y: number; readonly visible: boolean; readonly depth: number } {
  const x = worldPos[0];
  const y = worldPos[1];
  const z = worldPos[2];
  const clipX =
    (viewProj[0] ?? 0) * x + (viewProj[4] ?? 0) * y + (viewProj[8] ?? 0) * z + (viewProj[12] ?? 0);
  const clipY =
    (viewProj[1] ?? 0) * x + (viewProj[5] ?? 0) * y + (viewProj[9] ?? 0) * z + (viewProj[13] ?? 0);
  const clipZ =
    (viewProj[2] ?? 0) * x + (viewProj[6] ?? 0) * y + (viewProj[10] ?? 0) * z + (viewProj[14] ?? 0);
  const clipW =
    (viewProj[3] ?? 0) * x + (viewProj[7] ?? 0) * y + (viewProj[11] ?? 0) * z + (viewProj[15] ?? 0);

  if (clipW <= 1e-4) {
    return { x: -9999, y: -9999, visible: false, depth: 1 };
  }
  const ndcX = clipX / clipW;
  const ndcY = clipY / clipW;
  const ndcZ = clipZ / clipW;
  const visible = ndcZ >= 0 && ndcZ <= 1 && Math.abs(ndcX) <= 1.25 && Math.abs(ndcY) <= 1.25;
  return {
    x: (ndcX * 0.5 + 0.5) * width,
    y: (0.5 - ndcY * 0.5) * height,
    visible,
    depth: ndcZ,
  };
}
