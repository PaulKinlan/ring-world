// Outward clockwise (`frontFace: 'cw'`) triangle orientation helpers matching Ringworld WebGPU passes.
import type {
  MeshInput,
  OrientOutwardCwOptions,
  OrientOutwardCwResult,
  Vec3,
  VerifyOutwardCwResult,
} from './types.ts';

/** Clamps `x` cleanly into `[lo, hi]`. */
export function clamp(x: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, x));
}

/** Computes average vertex centroid `(cx, cy, cz)` of a position buffer. */
export function computeVertexCentroid(positions: Float32Array): Vec3 {
  const vertCount = Math.floor(positions.length / 3);
  if (vertCount === 0) return [0, 0, 0];
  let sx = 0;
  let sy = 0;
  let sz = 0;
  for (let i = 0; i < vertCount; i++) {
    const p = i * 3;
    sx += positions[p] ?? 0;
    sy += positions[p + 1] ?? 0;
    sz += positions[p + 2] ?? 0;
  }
  const inv = 1 / vertCount;
  return [sx * inv, sy * inv, sz * inv];
}

/**
 * Signed volume under Ringworld's outward CW convention (`dot(cross(B - A, C - A), outward) > 0`).
 * A closed outward-CW mesh has strictly positive signed volume (`> 0`).
 */
export function computeSignedVolume(
  positions: Float32Array,
  indices: Uint32Array | Uint16Array,
): number {
  const triCount = Math.floor(indices.length / 3);
  let sum = 0;
  for (let ti = 0; ti < triCount; ti++) {
    const o = ti * 3;
    const p0 = (indices[o] ?? 0) * 3;
    const p1 = (indices[o + 1] ?? 0) * 3;
    const p2 = (indices[o + 2] ?? 0) * 3;
    const ax = positions[p0] ?? 0;
    const ay = positions[p0 + 1] ?? 0;
    const az = positions[p0 + 2] ?? 0;
    const bx = positions[p1] ?? 0;
    const by = positions[p1 + 1] ?? 0;
    const bz = positions[p1 + 2] ?? 0;
    const cx = positions[p2] ?? 0;
    const cy = positions[p2 + 1] ?? 0;
    const cz = positions[p2 + 2] ?? 0;
    const crossX = by * cz - bz * cy;
    const crossY = bz * cx - bx * cz;
    const crossZ = bx * cy - by * cx;
    sum += ax * crossX + ay * crossY + az * crossZ;
  }
  return sum / 6;
}

/**
 * Orients triangles strictly outward CW (`dot(cross(P1 - P0, P2 - P0), outward) > 0`)
 * matching Ringworld WebGPU passes (`frontFace: 'cw', cullMode: 'back'`).
 */
export function orientOutwardCw(
  mesh: Pick<MeshInput, 'positions' | 'indices'>,
  options: OrientOutwardCwOptions = {},
): OrientOutwardCwResult {
  const positions = mesh.positions;
  const triCount = Math.floor(mesh.indices.length / 3);
  const outIndices =
    options.inPlace && mesh.indices instanceof Uint32Array
      ? mesh.indices
      : new Uint32Array(mesh.indices);
  if (triCount === 0) {
    return { indices: outIndices, flippedCount: 0 };
  }

  const mode = options.mode ?? (options.hints ? 'hints' : 'centroid');
  if (mode === 'closed-volume') {
    const vol = computeSignedVolume(positions, outIndices);
    if (vol < 0) {
      for (let ti = 0; ti < triCount; ti++) {
        const o = ti * 3;
        const b = outIndices[o + 1] ?? 0;
        const c = outIndices[o + 2] ?? 0;
        outIndices[o + 1] = c;
        outIndices[o + 2] = b;
      }
      return { indices: outIndices, flippedCount: triCount };
    }
    return { indices: outIndices, flippedCount: 0 };
  }

  const hints = options.hints;
  const useHints = mode === 'hints' && hints !== undefined;
  const [cx, cy, cz] = options.center ?? computeVertexCentroid(positions);
  let flippedCount = 0;

  for (let ti = 0; ti < triCount; ti++) {
    const o = ti * 3;
    const i0 = outIndices[o] ?? 0;
    const i1 = outIndices[o + 1] ?? 0;
    const i2 = outIndices[o + 2] ?? 0;
    const p0 = i0 * 3;
    const p1 = i1 * 3;
    const p2 = i2 * 3;

    const ax = positions[p0] ?? 0;
    const ay = positions[p0 + 1] ?? 0;
    const az = positions[p0 + 2] ?? 0;
    const bx = positions[p1] ?? 0;
    const by = positions[p1 + 1] ?? 0;
    const bz = positions[p1 + 2] ?? 0;
    const p2x = positions[p2] ?? 0;
    const p2y = positions[p2 + 1] ?? 0;
    const p2z = positions[p2 + 2] ?? 0;

    const e1x = bx - ax;
    const e1y = by - ay;
    const e1z = bz - az;
    const e2x = p2x - ax;
    const e2y = p2y - ay;
    const e2z = p2z - az;

    const nx = e1y * e2z - e1z * e2y;
    const ny = e1z * e2x - e1x * e2z;
    const nz = e1x * e2y - e1y * e2x;

    let hx: number;
    let hy: number;
    let hz: number;
    if (useHints) {
      hx = hints[o] ?? 0;
      hy = hints[o + 1] ?? 0;
      hz = hints[o + 2] ?? 0;
    } else {
      hx = (ax + bx + p2x) / 3 - cx;
      hy = (ay + by + p2y) / 3 - cy;
      hz = (az + bz + p2z) / 3 - cz;
    }

    if (nx * hx + ny * hy + nz * hz < 0) {
      outIndices[o + 1] = i2;
      outIndices[o + 2] = i1;
      flippedCount++;
    }
  }

  return { indices: outIndices, flippedCount };
}

/** Verifies every triangle obeys `dot(cross(P1 - P0, P2 - P0), outward) > 0`. */
export function verifyOutwardCw(
  mesh: Pick<MeshInput, 'positions' | 'indices'>,
  options: Omit<OrientOutwardCwOptions, 'inPlace'> = {},
): VerifyOutwardCwResult {
  const positions = mesh.positions;
  const indices = mesh.indices;
  const triCount = Math.floor(indices.length / 3);
  const signedVolume = computeSignedVolume(positions, indices);
  const mode = options.mode ?? (options.hints ? 'hints' : 'centroid');
  const hints = options.hints;
  const useHints = mode === 'hints' && hints !== undefined;
  const [cx, cy, cz] = options.center ?? computeVertexCentroid(positions);

  let invertedCount = 0;
  let degenerateCount = 0;

  if (mode === 'closed-volume') {
    for (let ti = 0; ti < triCount; ti++) {
      const o = ti * 3;
      const p0 = (indices[o] ?? 0) * 3;
      const p1 = (indices[o + 1] ?? 0) * 3;
      const p2 = (indices[o + 2] ?? 0) * 3;
      const e1x = (positions[p1] ?? 0) - (positions[p0] ?? 0);
      const e1y = (positions[p1 + 1] ?? 0) - (positions[p0 + 1] ?? 0);
      const e1z = (positions[p1 + 2] ?? 0) - (positions[p0 + 2] ?? 0);
      const e2x = (positions[p2] ?? 0) - (positions[p0] ?? 0);
      const e2y = (positions[p2 + 1] ?? 0) - (positions[p0 + 1] ?? 0);
      const e2z = (positions[p2 + 2] ?? 0) - (positions[p0 + 2] ?? 0);
      const nx = e1y * e2z - e1z * e2y;
      const ny = e1z * e2x - e1x * e2z;
      const nz = e1x * e2y - e1y * e2x;
      if (nx * nx + ny * ny + nz * nz <= 1e-20) degenerateCount++;
    }
    if (signedVolume <= 0 && triCount > 0) {
      invertedCount = triCount;
    }
    return {
      valid: invertedCount === 0 && degenerateCount === 0,
      invertedCount,
      degenerateCount,
      signedVolume,
    };
  }

  for (let ti = 0; ti < triCount; ti++) {
    const o = ti * 3;
    const p0 = (indices[o] ?? 0) * 3;
    const p1 = (indices[o + 1] ?? 0) * 3;
    const p2 = (indices[o + 2] ?? 0) * 3;

    const ax = positions[p0] ?? 0;
    const ay = positions[p0 + 1] ?? 0;
    const az = positions[p0 + 2] ?? 0;
    const bx = positions[p1] ?? 0;
    const by = positions[p1 + 1] ?? 0;
    const bz = positions[p1 + 2] ?? 0;
    const p2x = positions[p2] ?? 0;
    const p2y = positions[p2 + 1] ?? 0;
    const p2z = positions[p2 + 2] ?? 0;

    const e1x = bx - ax;
    const e1y = by - ay;
    const e1z = bz - az;
    const e2x = p2x - ax;
    const e2y = p2y - ay;
    const e2z = p2z - az;

    const nx = e1y * e2z - e1z * e2y;
    const ny = e1z * e2x - e1x * e2z;
    const nz = e1x * e2y - e1y * e2x;
    if (nx * nx + ny * ny + nz * nz <= 1e-20) {
      degenerateCount++;
      continue;
    }

    let hx: number;
    let hy: number;
    let hz: number;
    if (useHints) {
      hx = hints[o] ?? 0;
      hy = hints[o + 1] ?? 0;
      hz = hints[o + 2] ?? 0;
    } else {
      hx = (ax + bx + p2x) / 3 - cx;
      hy = (ay + by + p2y) / 3 - cy;
      hz = (az + bz + p2z) / 3 - cz;
    }

    if (nx * hx + ny * hy + nz * hz <= 0) {
      invertedCount++;
    }
  }

  return {
    valid: invertedCount === 0 && degenerateCount === 0,
    invertedCount,
    degenerateCount,
    signedVolume,
  };
}
