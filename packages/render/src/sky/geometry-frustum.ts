// Zero-allocation conservative camera-frustum visibility test for open-ring rim walls and shadow plates.

/** Bit 0 of `skyFrustumVisibilityMask`: camera frustum may intersect a rim wall (`SKY_HAS_WALL`). */
export const SKY_FRUSTUM_WALL_BIT = 1;
/** Bit 1 of `skyFrustumVisibilityMask`: camera frustum may intersect the shadow-plate cylinder (`SKY_HAS_PLATES`). */
export const SKY_FRUSTUM_PLATES_BIT = 2;

/**
 * Zero-allocation, mathematically conservative camera-frustum visibility test for open-ring rim
 * walls (`SKY_HAS_WALL`) and inner shadow plates (`SKY_HAS_PLATES`).
 *
 * Computes the exact global `[min, max]` extrema of `dir.y` and `dir.z` across the padded
 * perspective frustum pyramid (`+2% + 0.005` margin on `tanHalfX`/`tanHalfY` covering sub-pixel
 * TAA jitter and edge AA) by checking all 4 corners plus exact analytical edge stationary points.
 * Returns `SKY_FRUSTUM_WALL_BIT | SKY_FRUSTUM_PLATES_BIT` conservatively on any non-finite,
 * out-of-band, capped, or ultra-wide camera input.
 */
export function skyFrustumVisibilityMask(
  yaw: number,
  pitch: number,
  fovRad: number,
  width: number,
  height: number,
  camInside: boolean,
  isCapped: boolean,
  rc: number,
  cCyl: number,
  u0Norm: number,
  u0OverR: number,
  halfWOverR: number,
  wallOverR: number,
  pOverR: number,
  starAlpha: number,
): number {
  const all = SKY_FRUSTUM_WALL_BIT | SKY_FRUSTUM_PLATES_BIT;
  if (
    !Number.isFinite(yaw) ||
    !Number.isFinite(pitch) ||
    !Number.isFinite(fovRad) ||
    !(fovRad > 0 && fovRad < Math.PI - 0.02) ||
    !Number.isFinite(width) ||
    !(width >= 1) ||
    !Number.isFinite(height) ||
    !(height >= 1) ||
    !Number.isFinite(rc) ||
    !Number.isFinite(cCyl) ||
    !Number.isFinite(u0Norm) ||
    !Number.isFinite(u0OverR) ||
    !Number.isFinite(halfWOverR) ||
    !Number.isFinite(wallOverR) ||
    !Number.isFinite(pOverR) ||
    !Number.isFinite(starAlpha)
  ) {
    return all;
  }

  const tanHalfYRaw = Math.tan(fovRad * 0.5);
  const aspect = width / height;
  const tanHalfXRaw = tanHalfYRaw * aspect;
  // Padded frustum half-tangents (covers sub-pixel TAA jitter, corner AA, and f32 rounding).
  const tanY = tanHalfYRaw * 1.02 + 0.005;
  const tanX = tanHalfXRaw * 1.02 + 0.005;
  if (!(tanY > 0 && tanY < 10 && tanX > 0 && tanX < 20)) {
    return all;
  }

  // Camera orthonormal basis matching `camera.ts:48-56`.
  const cy = Math.cos(yaw);
  const sy = Math.sin(yaw);
  const cp = Math.cos(pitch);
  const sp = Math.sin(pitch);
  const fx = cp * cy;
  const fy = cp * sy;
  const fz = sp;
  const rx = -sy * tanX;
  const ry = cy * tanX;
  // rz === 0
  const ux = -sp * cy * tanY;
  const uy = -sp * sy * tanY;
  const uz = cp * tanY;

  let minDirY = 1;
  let maxDirY = -1;
  let minDirZ = 1;
  let maxDirZ = -1;

  // Test interior stationary points if +y, -y, +z, or -z axis lies strictly inside the frustum.
  // A unit target `e` lies inside the frustum iff `dot(e, f) > 0`, `|dot(e, rUnit)| <= tanX * dot(e, f)`,
  // and `|dot(e, uUnit)| <= tanY * dot(e, f)`.
  if (fy > 0 && Math.abs(cy) <= tanX * fy && Math.abs(-sp * sy) <= tanY * fy) maxDirY = 1;
  if (-fy > 0 && Math.abs(cy) <= tanX * -fy && Math.abs(-sp * sy) <= tanY * -fy) minDirY = -1;
  if (fz > 0 && cp <= tanY * fz) maxDirZ = 1;
  if (-fz > 0 && cp <= tanY * -fz) minDirZ = -1;

  const sampleRay = (nx: number, ny: number): void => {
    const vx = fx + nx * rx + ny * ux;
    const vy = fy + nx * ry + ny * uy;
    const vz = fz + ny * uz;
    const invL = 1 / Math.hypot(vx, vy, vz);
    const dy = vy * invL;
    const dz = vz * invL;
    if (dy < minDirY) minDirY = dy;
    if (dy > maxDirY) maxDirY = dy;
    if (dz < minDirZ) minDirZ = dz;
    if (dz > maxDirZ) maxDirZ = dz;
  };

  // Sample all 4 corners + 4 edge midpoints (covers exact `dir.z` extrema since `rz === 0`),
  // plus exact analytical stationary point of `dir.y(t) = (ay + t*by) / sqrt(aa + 2*t*ab + t^2*bb)`
  // on each of the 4 boundary edges (`a` = edge midpoint, `b` = edge half-vector).
  const sampleEdge = (
    ax: number,
    ay: number,
    az: number,
    bx: number,
    by: number,
    bz: number,
    nx0: number,
    ny0: number,
    dnx: number,
    dny: number,
  ): void => {
    sampleRay(nx0 - dnx, ny0 - dny);
    sampleRay(nx0, ny0);
    sampleRay(nx0 + dnx, ny0 + dny);
    const aa = ax * ax + ay * ay + az * az;
    const ab = ax * bx + ay * by + az * bz;
    const bb = bx * bx + by * by + bz * bz;
    const denY = ay * bb - by * ab;
    if (Math.abs(denY) > 1e-12) {
      const tY = (by * aa - ay * ab) / denY;
      if (tY > -1 && tY < 1) sampleRay(nx0 + tY * dnx, ny0 + tY * dny);
    }
    const denZ = az * bb - bz * ab;
    if (Math.abs(denZ) > 1e-12) {
      const tZ = (bz * aa - az * ab) / denZ;
      if (tZ > -1 && tZ < 1) sampleRay(nx0 + tZ * dnx, ny0 + tZ * dny);
    }
  };

  // Top & bottom edges (ny = +/-1, nx in [-1, 1])
  sampleEdge(fx + ux, fy + uy, fz + uz, rx, ry, 0, 0, 1, 1, 0);
  sampleEdge(fx - ux, fy - uy, fz - uz, rx, ry, 0, 0, -1, 1, 0);
  // Right & left edges (nx = +/-1, ny in [-1, 1])
  sampleEdge(fx + rx, fy + ry, fz, ux, uy, uz, 1, 0, 0, 1);
  sampleEdge(fx - rx, fy - ry, fz, ux, uy, uz, -1, 0, 0, 1);

  const minAbsDirY =
    minDirY <= 0 && maxDirY >= 0 ? 0 : Math.min(Math.abs(minDirY), Math.abs(maxDirY));
  const maxAbsDirY = Math.max(Math.abs(minDirY), Math.abs(maxDirY));
  const maxPixAng = Math.max((2 * tanHalfYRaw) / height, 1e-5) * 2.0;

  let mask = 0;

  // 1. Open-ring rim wall bound (`sky.wgsl:462-465`).
  //    For rays strictly inside one half-space (`minAbsDirY > 1e-4`, `minDirZ > 1e-4`),
  //    `g(tp) = cCyl + 2*rc*minDirZ*tp - aMax*tp^2` is concave on `[tpMin, tpMax]`, so its minimum
  //    occurs at an endpoint. If that minimum strictly exceeds `2*(wallOverR + maxWallAA)`, no
  //    frustum ray can satisfy `oneMinusRq2 <= 2*(wallOverR + wallAA)`.
  let canHitWall = true;
  if (
    camInside &&
    !isCapped &&
    wallOverR > 0 &&
    rc > 0 &&
    cCyl >= 0 &&
    Math.abs(u0Norm) <= 1 &&
    minDirZ > 1e-4 &&
    minAbsDirY > 1e-4
  ) {
    const dWall = (minDirY > 0 ? 1 - u0Norm : 1 + u0Norm) * halfWOverR;
    if (dWall >= 0) {
      const tpMin = dWall / Math.max(maxAbsDirY, 1e-9);
      const tpMax = dWall / minAbsDirY;
      const aMax = Math.max(0, 1 - minAbsDirY * minAbsDirY);
      const vMin = tpMin * (2 * rc * minDirZ - aMax * tpMin);
      const vMax = tpMax * (2 * rc * minDirZ - aMax * tpMax);
      const minOneMinusRq2 = cCyl + Math.min(vMin, vMax);
      const maxWallAA = Math.max(tpMax * maxPixAng * 0.75, wallOverR * 1e-4);
      if (minOneMinusRq2 > 2 * (wallOverR + maxWallAA) * 1.15) {
        canHitWall = false;
      }
    }
  }
  if (canHitWall) mask |= SKY_FRUSTUM_WALL_BIT;

  // 2. Shadow-plate cylinder bound (`sky.wgsl:780-789`).
  let canHitPlates = true;
  if (pOverR > 0 && rc > pOverR) {
    if (maxDirZ <= -1e-4) {
      canHitPlates = false;
    } else {
      const zp = halfWOverR * pOverR + 1.6 * Math.max(starAlpha, 1e-5) * Math.max(0, 1 - pOverR);
      if ((minAbsDirY - 1.1 * maxPixAng) * (rc - pOverR) > zp + 1e-4 + Math.abs(u0OverR)) {
        canHitPlates = false;
      }
    }
  }
  if (canHitPlates) mask |= SKY_FRUSTUM_PLATES_BIT;

  return mask;
}
