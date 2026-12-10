// Cancellation-free inner-cylinder placement and tangent-frame normal rotation in WGSL
// (safe from small rings R ~ 1.6e5 m to great rings R ~ 1.53e11 m; docs/shaders/00-conventions.md).
// Shared by M1/M1.5 geometry passes (terrain, trees, ground cover, water).

export const CYLINDER_MATH_WGSL = /* wgsl */ `
// sin(x) / x without catastrophic cancellation near 0 (exact to f32 precision everywhere).
fn sincSafe(x: f32) -> f32 {
  let ax = abs(x);
  if (!(ax >= 0.0) || !(ax <= 1e20)) {
    return 1.0;
  }
  if (ax < 1e-2) {
    let x2 = x * x;
    return 1.0 - x2 * (1.0 / 6.0 - x2 / 120.0);
  }
  return sin(x) / x;
}

// Exact cancellation-free inner-cylinder position in camera-relative local coordinates:
//   X = (R - h) * sin(theta) = ds * sinc(theta) - h * sin(theta)
//   Y = du
//   Z = (R - camH) - (R - h) * cos(theta)
//     = (h - camH) + ds * sinc(theta/2) * sin(theta/2) - 2 * h * sin^2(theta/2)
fn cylinderCamRelPos(ds: f32, du: f32, h: f32, camH: f32, radiusM: f32) -> vec3<f32> {
  let R = select(1000.0, max(1000.0, radiusM), (radiusM >= 1000.0) && (radiusM <= 1e20));
  let theta = ds / R;
  let halfTheta = 0.5 * theta;
  let s1 = sincSafe(theta);
  let s2 = sincSafe(halfTheta);
  let sinTheta = theta * s1;
  let sinHalf = halfTheta * s2;
  return vec3<f32>(
    ds * s1 - h * sinTheta,
    du,
    (h - camH) + ds * (s2 * sinHalf) - 2.0 * h * (sinHalf * sinHalf),
  );
}

// Rotates a local tangent-frame normal (+x = +s, +y = +u, +z = +h) by arc angle ds / R
// into the camera's local frame.
fn cylinderRotateNormal(localN: vec3<f32>, ds: f32, radiusM: f32) -> vec3<f32> {
  let R = select(1000.0, max(1000.0, radiusM), (radiusM >= 1000.0) && (radiusM <= 1e20));
  let theta = ds / R;
  let halfTheta = 0.5 * theta;
  let sinTheta = theta * sincSafe(theta);
  let sinHalf = halfTheta * sincSafe(halfTheta);
  let cosTheta = 1.0 - 2.0 * sinHalf * sinHalf;
  return vec3<f32>(
    localN.x * cosTheta - localN.z * sinTheta,
    localN.y,
    localN.x * sinTheta + localN.z * cosTheta,
  );
}
`;

/** Pure TypeScript mirror of `sincSafe` in `CYLINDER_MATH_WGSL`. */
export function sincSafe(x: number): number {
  if (!Number.isFinite(x)) return 1;
  const ax = Math.abs(x);
  if (ax < 1e-2) {
    const x2 = x * x;
    return 1 - x2 * (1 / 6 - x2 / 120);
  }
  return Math.sin(x) / x;
}

/** Pure TypeScript mirror of `cylinderCamRelPos` in `CYLINDER_MATH_WGSL`. */
export function cylinderCamRelPos(
  ds: number,
  du: number,
  h: number,
  camH: number,
  radiusM: number,
): [number, number, number] {
  const R = Number.isFinite(radiusM) ? Math.max(1000, radiusM) : 1000;
  const theta = ds / R;
  const halfTheta = 0.5 * theta;
  const s1 = sincSafe(theta);
  const s2 = sincSafe(halfTheta);
  const sinTheta = theta * s1;
  const sinHalf = halfTheta * s2;
  return [ds * s1 - h * sinTheta, du, h - camH + ds * (s2 * sinHalf) - 2 * h * (sinHalf * sinHalf)];
}

/** Pure TypeScript mirror of `cylinderRotateNormal` in `CYLINDER_MATH_WGSL`. */
export function cylinderRotateNormal(
  nx: number,
  ny: number,
  nz: number,
  ds: number,
  radiusM: number,
): [number, number, number] {
  const R = Number.isFinite(radiusM) ? Math.max(1000, radiusM) : 1000;
  const theta = ds / R;
  const halfTheta = 0.5 * theta;
  const sinTheta = theta * sincSafe(theta);
  const sinHalf = halfTheta * sincSafe(halfTheta);
  const cosTheta = 1 - 2 * sinHalf * sinHalf;
  return [nx * cosTheta - nz * sinTheta, ny, nx * sinTheta + nz * cosTheta];
}
