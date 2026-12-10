// Bakes the per-vertex masks of a runtime model: material id, ambient occlusion, edge wear.
// Plain loops over the mesh in index order, so the same mesh always gives the same bytes.
//
// Vertices that share a position exactly (hard edges, uv seams) are welded for both bakes, so
// a cube's split corners see each other's faces.
//
// - Ambient occlusion (byte 1): 255 is fully open, lower is more occluded (the glTF occlusion
//   convention). For each vertex, the mean over its welded neighbours of how far each one rises
//   above the vertex's own tangent plane: max(0, dot(normal, direction to neighbour)).
//   Open = 1 - that mean. Flat and convex places stay 255; inside corners and creases darken.
// - Edge wear (byte 2): 0 is unworn, 255 fully worn. For each welded edge shared by exactly two
//   triangles, the dihedral angle between them if the crease is convex, as a fraction of 90°
//   (capped at 1). A vertex takes the largest over its edges. Concave creases, open edges and
//   non-manifold edges do not wear.
import { MODEL_MASK, MODEL_MASK_BYTES, type SourceMesh } from '@arcward/core';

function weld(positions: Float32Array): { ids: Uint32Array; count: number } {
  const n = Math.floor(positions.length / 3);
  const ids = new Uint32Array(n);
  const seen = new Map<string, number>();
  for (let i = 0; i < n; i++) {
    // `+ 0` folds -0 into 0 so the two weld together.
    const key = `${(positions[i * 3] ?? 0) + 0},${(positions[i * 3 + 1] ?? 0) + 0},${(positions[i * 3 + 2] ?? 0) + 0}`;
    let id = seen.get(key);
    if (id === undefined) {
      id = seen.size;
      seen.set(key, id);
    }
    ids[i] = id;
  }
  return { ids, count: seen.size };
}

function toByte(v: number): number {
  if (!Number.isFinite(v)) return 0;
  return Math.round(Math.max(0, Math.min(1, v)) * 255);
}

/** Per-vertex masks, `MODEL_MASK_BYTES` a vertex, laid out as `MODEL_MASK` says. */
export function bakeMasks(mesh: SourceMesh): Uint8Array {
  if (!mesh || typeof mesh !== 'object' || Array.isArray(mesh)) {
    throw new RangeError('bakeMasks: mesh must be an object');
  }
  const { positions: p, normals, indices, materialIds } = mesh;
  if (
    !(p instanceof Float32Array) ||
    !(normals instanceof Float32Array) ||
    !(indices instanceof Uint32Array) ||
    !(materialIds instanceof Uint8Array)
  ) {
    throw new RangeError('bakeMasks: mesh arrays must be typed arrays');
  }
  const vertexCount = Math.floor(p.length / 3);
  const { ids: weldId, count: weldCount } = weld(p);
  // A representative source vertex for each welded position.
  const weldPos = new Float32Array(weldCount * 3);
  for (let i = vertexCount - 1; i >= 0; i--) {
    const w = weldId[i] ?? 0;
    weldPos[w * 3] = (p[i * 3] ?? 0) + 0;
    weldPos[w * 3 + 1] = (p[i * 3 + 1] ?? 0) + 0;
    weldPos[w * 3 + 2] = (p[i * 3 + 2] ?? 0) + 0;
  }

  // Welded neighbours of every welded position, and welded edges with their triangles.
  const neighbours: Set<number>[] = Array.from({ length: weldCount }, () => new Set<number>());
  const edges = new Map<number, number[]>(); // key lo * weldCount + hi -> triangle starts
  const triCount = Math.floor(indices.length / 3);
  for (let t = 0; t < triCount; t++) {
    const i0 = indices[t * 3] ?? 0;
    const i1 = indices[t * 3 + 1] ?? 0;
    const i2 = indices[t * 3 + 2] ?? 0;
    if (i0 >= vertexCount || i1 >= vertexCount || i2 >= vertexCount) continue;
    const w = [weldId[i0] ?? 0, weldId[i1] ?? 0, weldId[i2] ?? 0] as const;
    for (let k = 0; k < 3; k++) {
      const a = w[k] as number;
      const b = w[(k + 1) % 3] as number;
      if (a === b) continue;
      neighbours[a]?.add(b);
      neighbours[b]?.add(a);
      const key = a < b ? a * weldCount + b : b * weldCount + a;
      const list = edges.get(key);
      if (list) list.push(t);
      else edges.set(key, [t]);
    }
  }

  // Geometric face normals (unit, or zero for a degenerate triangle).
  const faceN = new Float64Array(triCount * 3);
  for (let t = 0; t < triCount; t++) {
    const i0 = indices[t * 3] ?? 0;
    const i1 = indices[t * 3 + 1] ?? 0;
    const i2 = indices[t * 3 + 2] ?? 0;
    if (i0 >= vertexCount || i1 >= vertexCount || i2 >= vertexCount) continue;
    const a = i0 * 3;
    const b = i1 * 3;
    const c = i2 * 3;
    const e1x = (p[b] ?? 0) - (p[a] ?? 0);
    const e1y = (p[b + 1] ?? 0) - (p[a + 1] ?? 0);
    const e1z = (p[b + 2] ?? 0) - (p[a + 2] ?? 0);
    const e2x = (p[c] ?? 0) - (p[a] ?? 0);
    const e2y = (p[c + 1] ?? 0) - (p[a + 1] ?? 0);
    const e2z = (p[c + 2] ?? 0) - (p[a + 2] ?? 0);
    const nx = e1y * e2z - e1z * e2y;
    const ny = e1z * e2x - e1x * e2z;
    const nz = e1x * e2y - e1y * e2x;
    const len = Math.hypot(nx, ny, nz);
    if (len > 0 && Number.isFinite(len)) {
      faceN[t * 3] = nx / len;
      faceN[t * 3 + 1] = ny / len;
      faceN[t * 3 + 2] = nz / len;
    }
  }

  // Edge wear per welded position: largest convex dihedral over its manifold edges.
  const wear = new Float64Array(weldCount);
  for (const [key, tris] of edges) {
    if (tris.length !== 2) continue;
    const t1 = tris[0] ?? 0;
    const t2 = tris[1] ?? 0;
    const lo = Math.floor(key / weldCount);
    const hi = key - lo * weldCount;
    const d =
      (faceN[t1 * 3] ?? 0) * (faceN[t2 * 3] ?? 0) +
      (faceN[t1 * 3 + 1] ?? 0) * (faceN[t2 * 3 + 1] ?? 0) +
      (faceN[t1 * 3 + 2] ?? 0) * (faceN[t2 * 3 + 2] ?? 0);
    if (!Number.isFinite(d)) continue;
    const angle = Math.acos(Math.max(-1, Math.min(1, d)));
    if (!Number.isFinite(angle) || angle <= 0) continue;
    // The corner of t2 that is not on the edge lies below t1's plane on a convex crease.
    let opposite = -1;
    for (let k = 0; k < 3; k++) {
      const w = weldId[indices[t2 * 3 + k] ?? 0] ?? 0;
      if (w !== lo && w !== hi) opposite = w;
    }
    if (opposite < 0) continue;
    const side =
      (faceN[t1 * 3] ?? 0) * ((weldPos[opposite * 3] ?? 0) - (weldPos[lo * 3] ?? 0)) +
      (faceN[t1 * 3 + 1] ?? 0) * ((weldPos[opposite * 3 + 1] ?? 0) - (weldPos[lo * 3 + 1] ?? 0)) +
      (faceN[t1 * 3 + 2] ?? 0) * ((weldPos[opposite * 3 + 2] ?? 0) - (weldPos[lo * 3 + 2] ?? 0));
    if (!(side < 0)) continue;
    const amount = Math.min(1, angle / (Math.PI / 2));
    wear[lo] = Math.max(wear[lo] ?? 0, amount);
    wear[hi] = Math.max(wear[hi] ?? 0, amount);
  }

  const masks = new Uint8Array(vertexCount * MODEL_MASK_BYTES);
  for (let i = 0; i < vertexCount; i++) {
    const w = weldId[i] ?? 0;
    const px = weldPos[w * 3] ?? 0;
    const py = weldPos[w * 3 + 1] ?? 0;
    const pz = weldPos[w * 3 + 2] ?? 0;
    const nx = normals[i * 3] ?? 0;
    const ny = normals[i * 3 + 1] ?? 0;
    const nz = normals[i * 3 + 2] ?? 0;
    const validPos = Number.isFinite(px) && Number.isFinite(py) && Number.isFinite(pz);
    const validNormal = Number.isFinite(nx) && Number.isFinite(ny) && Number.isFinite(nz);
    let occluded = 0;
    let count = 0;
    if (validPos && validNormal) {
      for (const q of neighbours[w] ?? []) {
        const dx = (weldPos[q * 3] ?? 0) - px;
        const dy = (weldPos[q * 3 + 1] ?? 0) - py;
        const dz = (weldPos[q * 3 + 2] ?? 0) - pz;
        const len = Math.hypot(dx, dy, dz);
        if (len === 0 || !Number.isFinite(len)) continue;
        const dot = (nx * dx + ny * dy + nz * dz) / len;
        if (!Number.isFinite(dot)) continue;
        occluded += Math.max(0, dot);
        count++;
      }
    }
    const base = i * MODEL_MASK_BYTES;
    masks[base + MODEL_MASK.materialId] = materialIds[i] ?? 0;
    masks[base + MODEL_MASK.ambientOcclusion] = toByte(1 - (count > 0 ? occluded / count : 0));
    masks[base + MODEL_MASK.edgeWear] = toByte(wear[w] ?? 0);
    masks[base + MODEL_MASK.spare] = 0;
  }
  return masks;
}
