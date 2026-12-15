// Deterministic vertex welding and crease-angle smooth normal computation for SourceMesh (#6597).
// Welds duplicate corners at shared positions while splitting across > creaseDeg (~42 deg) edges,
// material borders, and UV seams so sharp box edges stay crisp, curved surfaces shade smoothly,
// and material/UV attributes never bleed.
import type { SourceMesh } from '@arcward/core';

/** Default dihedral crease threshold in degrees (~42 deg, matching sculpt crease normals). */
export const DEFAULT_CREASE_ANGLE_DEG = 42;

const DEG_TO_RAD = Math.PI / 180;
// Normals within ~1.15 deg (cos = 0.9998) share one welded vertex output slot.
const DEDUP_NORMAL_QUANT = 1e4;
const COPLANAR_FACE_DOT = 0.9998;
const POS_WELD_QUANT = 1e6;

function posWeldKey(x: number, y: number, z: number): string {
  return `${Math.round(x * POS_WELD_QUANT) + 0},${Math.round(y * POS_WELD_QUANT) + 0},${Math.round(z * POS_WELD_QUANT) + 0}`;
}

export interface WeldCreaseNormalsOptions {
  /** Maximum dihedral angle (degrees) across which vertex normals smooth together (default 42). */
  readonly creaseDeg?: number;
}

function f32Norm(v: number): number {
  const r = Math.fround(v);
  return Object.is(r, -0) ? 0 : r;
}

function validateSourceMesh(mesh: SourceMesh): void {
  if (!mesh || typeof mesh !== 'object' || Array.isArray(mesh)) {
    throw new RangeError('weldAndSmoothSourceMesh: mesh must be an object');
  }
  if (
    !(mesh.positions instanceof Float32Array) ||
    !(mesh.normals instanceof Float32Array) ||
    !(mesh.uvs instanceof Float32Array) ||
    !(mesh.materialIds instanceof Uint8Array) ||
    !(mesh.indices instanceof Uint32Array)
  ) {
    throw new RangeError('weldAndSmoothSourceMesh: mesh arrays must be typed arrays');
  }
}

function cornerAngleRad(
  ax: number,
  ay: number,
  az: number,
  bx: number,
  by: number,
  bz: number,
  cx: number,
  cy: number,
  cz: number,
): number {
  const ux = bx - ax;
  const uy = by - ay;
  const uz = bz - az;
  const vx = cx - ax;
  const vy = cy - ay;
  const vz = cz - az;
  const lu = Math.hypot(ux, uy, uz);
  const lv = Math.hypot(vx, vy, vz);
  if (lu <= 1e-12 || lv <= 1e-12) return 0;
  const cos = Math.max(-1, Math.min(1, (ux * vx + uy * vy + uz * vz) / (lu * lv)));
  return Math.acos(cos);
}

/**
 * Returns `true` when `mesh` already uses shared vertices (`v/t < 1.5`) with genuinely blended
 * smooth vertex normals across non-coplanar faces, so its authored seams can stay intact.
 */
export function hasAuthoredSmoothNormals(mesh: SourceMesh): boolean {
  validateSourceMesh(mesh);
  const rawVerts = Math.floor(mesh.positions.length / 3);
  const triCount = Math.floor(mesh.indices.length / 3);
  if (rawVerts === 0 || triCount === 0) return false;
  if (rawVerts / triCount >= 1.5) return false;

  const p = mesh.positions;
  const n = mesh.normals;
  const idx = mesh.indices;
  const triRefs = new Int32Array(rawVerts);
  const maxDot = new Float64Array(rawVerts).fill(-1);
  const minDot = new Float64Array(rawVerts).fill(1);

  for (let t = 0; t < triCount; t++) {
    const a = idx[t * 3] ?? 0;
    const b = idx[t * 3 + 1] ?? 0;
    const c = idx[t * 3 + 2] ?? 0;
    if (a >= rawVerts || b >= rawVerts || c >= rawVerts || a === b || b === c || a === c) continue;
    const ax = p[a * 3] ?? 0;
    const ay = p[a * 3 + 1] ?? 0;
    const az = p[a * 3 + 2] ?? 0;
    const e1x = (p[b * 3] ?? 0) - ax;
    const e1y = (p[b * 3 + 1] ?? 0) - ay;
    const e1z = (p[b * 3 + 2] ?? 0) - az;
    const e2x = (p[c * 3] ?? 0) - ax;
    const e2y = (p[c * 3 + 1] ?? 0) - ay;
    const e2z = (p[c * 3 + 2] ?? 0) - az;
    const nx = e1y * e2z - e1z * e2y;
    const ny = e1z * e2x - e1x * e2z;
    const nz = e1x * e2y - e1y * e2x;
    const len = Math.hypot(nx, ny, nz);
    if (len <= 1e-10) continue;
    const ux = nx / len;
    const uy = ny / len;
    const uz = nz / len;
    for (const v of [a, b, c]) {
      triRefs[v] = (triRefs[v] ?? 0) + 1;
      const d = (n[v * 3] ?? 0) * ux + (n[v * 3 + 1] ?? 0) * uy + (n[v * 3 + 2] ?? 0) * uz;
      if (d > (maxDot[v] ?? -1)) maxDot[v] = d;
      if (d < (minDot[v] ?? 1)) minDot[v] = d;
    }
  }

  let smoothShared = 0;
  for (let v = 0; v < rawVerts; v++) {
    if (
      (triRefs[v] ?? 0) >= 2 &&
      (minDot[v] ?? 1) < COPLANAR_FACE_DOT &&
      (maxDot[v] ?? -1) < COPLANAR_FACE_DOT
    ) {
      smoothShared++;
    }
  }
  return smoothShared / rawVerts >= 0.1;
}

/**
 * Welds duplicate vertices at shared positions (`+0` normalized) and computes angle-weighted
 * smooth vertex normals split across dihedral angles exceeding `creaseDeg` (default `42`),
 * material boundaries, and UV seams. Output is deterministic byte-for-byte.
 */
export function weldAndSmoothSourceMesh(
  mesh: SourceMesh,
  opts: WeldCreaseNormalsOptions = {},
): SourceMesh {
  validateSourceMesh(mesh);
  const p = mesh.positions;
  const uvs = mesh.uvs;
  const mats = mesh.materialIds;
  const idx = mesh.indices;
  const rawVerts = Math.floor(p.length / 3);
  const triCount = Math.floor(idx.length / 3);

  if (rawVerts === 0 || triCount === 0) {
    return {
      positions: new Float32Array(0),
      normals: new Float32Array(0),
      uvs: new Float32Array(0),
      materialIds: new Uint8Array(0),
      indices: new Uint32Array(0),
    };
  }

  const creaseDeg = Math.max(0, Math.min(179.99, opts.creaseDeg ?? DEFAULT_CREASE_ANGLE_DEG));
  const cosCrease = Math.cos(creaseDeg * DEG_TO_RAD);

  const posMap = new Map<string, number>();
  const posId = new Uint32Array(rawVerts);
  for (let i = 0; i < rawVerts; i++) {
    const key = posWeldKey(p[i * 3] ?? 0, p[i * 3 + 1] ?? 0, p[i * 3 + 2] ?? 0);
    let id = posMap.get(key);
    if (id === undefined) {
      id = posMap.size;
      posMap.set(key, id);
    }
    posId[i] = id;
  }

  const posCount = posMap.size;
  const counts = new Int32Array(posCount);
  const triUnit = new Float64Array(triCount * 3);
  const cornerAngles = new Float64Array(triCount * 3);
  const triValid = new Uint8Array(triCount);

  for (let t = 0; t < triCount; t++) {
    const a = idx[t * 3] ?? 0;
    const b = idx[t * 3 + 1] ?? 0;
    const c = idx[t * 3 + 2] ?? 0;
    if (a >= rawVerts || b >= rawVerts || c >= rawVerts) continue;
    const pa = posId[a] ?? 0;
    const pb = posId[b] ?? 0;
    const pc = posId[c] ?? 0;
    if (pa === pb || pb === pc || pa === pc) continue;

    triValid[t] = 1;
    counts[pa] = (counts[pa] ?? 0) + 1;
    counts[pb] = (counts[pb] ?? 0) + 1;
    counts[pc] = (counts[pc] ?? 0) + 1;

    const ax = p[a * 3] ?? 0;
    const ay = p[a * 3 + 1] ?? 0;
    const az = p[a * 3 + 2] ?? 0;
    const bx = p[b * 3] ?? 0;
    const by = p[b * 3 + 1] ?? 0;
    const bz = p[b * 3 + 2] ?? 0;
    const cx = p[c * 3] ?? 0;
    const cy = p[c * 3 + 1] ?? 0;
    const cz = p[c * 3 + 2] ?? 0;

    const e1x = bx - ax;
    const e1y = by - ay;
    const e1z = bz - az;
    const e2x = cx - ax;
    const e2y = cy - ay;
    const e2z = cz - az;
    const nx = e1y * e2z - e1z * e2y;
    const ny = e1z * e2x - e1x * e2z;
    const nz = e1x * e2y - e1y * e2x;
    const len = Math.hypot(nx, ny, nz);
    if (len > 1e-10) {
      triUnit[t * 3] = nx / len;
      triUnit[t * 3 + 1] = ny / len;
      triUnit[t * 3 + 2] = nz / len;
      cornerAngles[t * 3] = cornerAngleRad(ax, ay, az, bx, by, bz, cx, cy, cz);
      cornerAngles[t * 3 + 1] = cornerAngleRad(bx, by, bz, cx, cy, cz, ax, ay, az);
      cornerAngles[t * 3 + 2] = cornerAngleRad(cx, cy, cz, ax, ay, az, bx, by, bz);
    }
  }

  const offsets = new Int32Array(posCount + 1);
  for (let i = 0; i < posCount; i++) {
    offsets[i + 1] = (offsets[i] ?? 0) + (counts[i] ?? 0);
  }
  const cursor = offsets.slice(0, posCount);
  const adjCorner = new Int32Array(offsets[posCount] ?? 0);
  for (let t = 0; t < triCount; t++) {
    if (!triValid[t]) continue;
    for (let k = 0; k < 3; k++) {
      const pid = posId[idx[t * 3 + k] ?? 0] ?? 0;
      const slot = cursor[pid] ?? 0;
      adjCorner[slot] = t * 3 + k;
      cursor[pid] = slot + 1;
    }
  }

  const outPos: number[] = [];
  const outNorm: number[] = [];
  const outUvs: number[] = [];
  const outMats: number[] = [];
  const outIdx: number[] = [];
  const bucket = new Map<string, number>();

  for (let t = 0; t < triCount; t++) {
    if (!triValid[t]) continue;
    const tnx = triUnit[t * 3] ?? 0;
    const tny = triUnit[t * 3 + 1] ?? 0;
    const tnz = triUnit[t * 3 + 2] ?? 0;
    const hasFaceNormal = tnx * tnx + tny * tny + tnz * tnz > 1e-12;

    for (let k = 0; k < 3; k++) {
      const rv = idx[t * 3 + k] ?? 0;
      const pid = posId[rv] ?? 0;
      const mat = mats[rv] ?? 0;

      let nx = 0;
      let ny = 1;
      let nz = 0;
      if (hasFaceNormal) {
        let sx = 0;
        let sy = 0;
        let sz = 0;
        const start = offsets[pid] ?? 0;
        const end = offsets[pid + 1] ?? 0;
        for (let q = start; q < end; q++) {
          const nc = adjCorner[q] ?? 0;
          if ((mats[idx[nc] ?? 0] ?? 0) !== mat) continue;
          const nt = (nc / 3) | 0;
          const no = nt * 3;
          const ntx = triUnit[no] ?? 0;
          const nty = triUnit[no + 1] ?? 0;
          const ntz = triUnit[no + 2] ?? 0;
          if (tnx * ntx + tny * nty + tnz * ntz >= cosCrease) {
            const w = cornerAngles[nc] ?? 0;
            sx += ntx * w;
            sy += nty * w;
            sz += ntz * w;
          }
        }
        const sumLen = Math.hypot(sx, sy, sz);
        if (sumLen > 1e-10) {
          nx = sx / sumLen;
          ny = sy / sumLen;
          nz = sz / sumLen;
          if (nx * tnx + ny * tny + nz * tnz <= 1e-4) {
            nx = tnx;
            ny = tny;
            nz = tnz;
          }
        } else {
          nx = tnx;
          ny = tny;
          nz = tnz;
        }
      }

      const u = f32Norm(uvs[rv * 2] ?? 0);
      const v = f32Norm(uvs[rv * 2 + 1] ?? 0);
      const qnx = Math.round(nx * DEDUP_NORMAL_QUANT) + 0;
      const qny = Math.round(ny * DEDUP_NORMAL_QUANT) + 0;
      const qnz = Math.round(nz * DEDUP_NORMAL_QUANT) + 0;
      const key = `${pid}|${mat}|${u},${v}|${qnx},${qny},${qnz}`;

      let outVert = bucket.get(key);
      if (outVert === undefined) {
        outVert = outMats.length;
        bucket.set(key, outVert);
        outPos.push(
          f32Norm(p[rv * 3] ?? 0),
          f32Norm(p[rv * 3 + 1] ?? 0),
          f32Norm(p[rv * 3 + 2] ?? 0),
        );
        outNorm.push(f32Norm(nx), f32Norm(ny), f32Norm(nz));
        outUvs.push(u, v);
        outMats.push(mat);
      }
      outIdx.push(outVert);
    }
  }

  return {
    positions: new Float32Array(outPos),
    normals: new Float32Array(outNorm),
    uvs: new Float32Array(outUvs),
    materialIds: new Uint8Array(outMats),
    indices: new Uint32Array(outIdx),
  };
}

/**
 * Applies `weldAndSmoothSourceMesh` unless `mesh` already uses shared vertices with blended
 * smooth authored normals (`hasAuthoredSmoothNormals`).
 */
export function weldMeshIfNeeded(
  mesh: SourceMesh,
  opts: WeldCreaseNormalsOptions = {},
): SourceMesh {
  return hasAuthoredSmoothNormals(mesh) ? mesh : weldAndSmoothSourceMesh(mesh, opts);
}
