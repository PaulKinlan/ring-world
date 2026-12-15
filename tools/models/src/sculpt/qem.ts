// Fast flat typed-array Garland-Heckbert Quadric Error Metric (QEM) mesh decimator.
// Collapses edges onto existing vertices so LOD0/LOD1/LOD2 share one vertex buffer
// compatible with `MODEL_VERTEX_LAYOUT` `.glb` encoding (`encodeModelGlb`).
import type { SourceMesh } from '@arcward/core';

export interface QemResult {
  readonly mesh: SourceMesh;
  readonly triangles: number;
  readonly maxError: number;
}

function nextPow2(n: number): number {
  let p = 1;
  while (p < n) p <<= 1;
  return p;
}

function evalQuadricError(Q: Float64Array, qOff: number, x: number, y: number, z: number): number {
  const q00 = Q[qOff] ?? 0;
  const q01 = Q[qOff + 1] ?? 0;
  const q02 = Q[qOff + 2] ?? 0;
  const q03 = Q[qOff + 3] ?? 0;
  const q11 = Q[qOff + 4] ?? 0;
  const q12 = Q[qOff + 5] ?? 0;
  const q13 = Q[qOff + 6] ?? 0;
  const q22 = Q[qOff + 7] ?? 0;
  const q23 = Q[qOff + 8] ?? 0;
  const q33 = Q[qOff + 9] ?? 0;
  const val =
    q00 * x * x +
    2 * q01 * x * y +
    2 * q02 * x * z +
    2 * q03 * x +
    q11 * y * y +
    2 * q12 * y * z +
    2 * q13 * y +
    q22 * z * z +
    2 * q23 * z +
    q33;
  return Math.max(val, 0);
}

function addPlaneQuadric(
  Q: Float64Array,
  qOff: number,
  nx: number,
  ny: number,
  nz: number,
  d: number,
  weight: number,
): void {
  Q[qOff] = (Q[qOff] ?? 0) + weight * nx * nx;
  Q[qOff + 1] = (Q[qOff + 1] ?? 0) + weight * nx * ny;
  Q[qOff + 2] = (Q[qOff + 2] ?? 0) + weight * nx * nz;
  Q[qOff + 3] = (Q[qOff + 3] ?? 0) + weight * nx * d;
  Q[qOff + 4] = (Q[qOff + 4] ?? 0) + weight * ny * ny;
  Q[qOff + 5] = (Q[qOff + 5] ?? 0) + weight * ny * nz;
  Q[qOff + 6] = (Q[qOff + 6] ?? 0) + weight * ny * d;
  Q[qOff + 7] = (Q[qOff + 7] ?? 0) + weight * nz * nz;
  Q[qOff + 8] = (Q[qOff + 8] ?? 0) + weight * nz * d;
  Q[qOff + 9] = (Q[qOff + 9] ?? 0) + weight * d * d;
}

/**
 * Decimates `mesh` down to at most `targetTriangles` using flat typed-array QEM edge collapses.
 * Preserves the input vertex buffers unchanged; only `indices` is rebuilt.
 */
export function simplifyQemFast(mesh: SourceMesh, targetTriangles: number): QemResult {
  const pos = mesh.positions;
  const inIdx = mesh.indices;
  const vertCount = Math.floor(pos.length / 3);
  const triCount = Math.floor(inIdx.length / 3);
  const target = Math.max(4, Math.floor(targetTriangles));

  if (vertCount === 0 || triCount <= target) {
    return { mesh, triangles: triCount, maxError: 0 };
  }

  // 1. Quadrics (10 doubles per vertex) + dynamic vertex -> triangle linked lists
  const Q = new Float64Array(vertCount * 10);
  const workTri = new Int32Array(inIdx);
  const triAlive = new Uint8Array(triCount);
  triAlive.fill(1);
  const triNorm = new Float32Array(triCount * 3);

  // Dynamic singly-linked list of incident triangle-corners per vertex (avoids CSR rebuild)
  const vHead = new Int32Array(vertCount);
  vHead.fill(-1);
  const maxNodes = triCount * 3;
  const nodeTri = new Int32Array(maxNodes);
  const nodeNext = new Int32Array(maxNodes);
  let nodeLen = 0;

  const linkTriVert = (v: number, ti: number): void => {
    const id = nodeLen++;
    nodeTri[id] = ti;
    nodeNext[id] = vHead[v] ?? -1;
    vHead[v] = id;
  };

  // Edge deduplication open-addressing hash table
  const tableSize = nextPow2(Math.max(32, triCount * 6));
  const mask = tableSize - 1;
  const edgeHead = new Int32Array(tableSize);
  edgeHead.fill(-1);
  const maxEdges = triCount * 3;
  const eA = new Int32Array(maxEdges);
  const eB = new Int32Array(maxEdges);
  const eCount = new Uint8Array(maxEdges);
  let edgeLen = 0;

  const touchEdge = (aIn: number, bIn: number): void => {
    const lo = Math.min(aIn, bIn);
    const hi = Math.max(aIn, bIn);
    let slot = ((Math.imul(lo, 73856093) ^ Math.imul(hi, 19349663)) >>> 0) & mask;
    while (true) {
      const idx = edgeHead[slot] ?? -1;
      if (idx === -1) {
        const eid = edgeLen++;
        eA[eid] = lo;
        eB[eid] = hi;
        eCount[eid] = 1;
        edgeHead[slot] = eid;
        break;
      }
      if (eA[idx] === lo && eB[idx] === hi) {
        eCount[idx] = Math.min(255, (eCount[idx] ?? 0) + 1);
        break;
      }
      slot = (slot + 1) & mask;
    }
  };

  let initialLiveTris = 0;
  for (let ti = 0; ti < triCount; ti++) {
    const o = ti * 3;
    const i0 = workTri[o] ?? 0;
    const i1 = workTri[o + 1] ?? 0;
    const i2 = workTri[o + 2] ?? 0;
    if (i0 === i1 || i1 === i2 || i2 === i0) {
      triAlive[ti] = 0;
      continue;
    }
    initialLiveTris++;
    linkTriVert(i0, ti);
    linkTriVert(i1, ti);
    linkTriVert(i2, ti);
    touchEdge(i0, i1);
    touchEdge(i1, i2);
    touchEdge(i2, i0);

    const p0 = i0 * 3;
    const p1 = i1 * 3;
    const p2 = i2 * 3;
    const ax = pos[p0] ?? 0;
    const ay = pos[p0 + 1] ?? 0;
    const az = pos[p0 + 2] ?? 0;
    const e1x = (pos[p1] ?? 0) - ax;
    const e1y = (pos[p1 + 1] ?? 0) - ay;
    const e1z = (pos[p1 + 2] ?? 0) - az;
    const e2x = (pos[p2] ?? 0) - ax;
    const e2y = (pos[p2 + 1] ?? 0) - ay;
    const e2z = (pos[p2 + 2] ?? 0) - az;
    const nx = e1y * e2z - e1z * e2y;
    const ny = e1z * e2x - e1x * e2z;
    const nz = e1x * e2y - e1y * e2x;
    const len = Math.hypot(nx, ny, nz);
    if (len > 1e-10) {
      const inv = 1 / len;
      const ux = nx * inv;
      const uy = ny * inv;
      const uz = nz * inv;
      triNorm[o] = ux;
      triNorm[o + 1] = uy;
      triNorm[o + 2] = uz;
      const d = -(ux * ax + uy * ay + uz * az);
      const area = len * 0.5;
      addPlaneQuadric(Q, i0 * 10, ux, uy, uz, d, area);
      addPlaneQuadric(Q, i1 * 10, ux, uy, uz, d, area);
      addPlaneQuadric(Q, i2 * 10, ux, uy, uz, d, area);
    }
  }

  // Detect boundary vertices & add high-weight border planes
  const isBoundary = new Uint8Array(vertCount);
  for (let e = 0; e < edgeLen; e++) {
    if ((eCount[e] ?? 0) === 1) {
      const a = eA[e] ?? 0;
      const b = eB[e] ?? 0;
      isBoundary[a] = 1;
      isBoundary[b] = 1;
      const dx = (pos[b * 3] ?? 0) - (pos[a * 3] ?? 0);
      const dy = (pos[b * 3 + 1] ?? 0) - (pos[a * 3 + 1] ?? 0);
      const dz = (pos[b * 3 + 2] ?? 0) - (pos[a * 3 + 2] ?? 0);
      const elen = Math.hypot(dx, dy, dz);
      if (elen > 1e-8) {
        const w = 10 * elen;
        const ax = pos[a * 3] ?? 0;
        const ay = pos[a * 3 + 1] ?? 0;
        const az = pos[a * 3 + 2] ?? 0;
        // Orthogonal guard planes perpendicular to edge direction through vertex a / b
        const ux = dx / elen;
        const uy = dy / elen;
        const uz = dz / elen;
        const nxA = 1 - ux * ux;
        const nyA = -ux * uy;
        const nzA = -ux * uz;
        const dA = -(nxA * ax + nyA * ay + nzA * az);
        const nxB = -ux * uy;
        const nyB = 1 - uy * uy;
        const nzB = -uy * uz;
        const dB = -(nxB * ax + nyB * ay + nzB * az);
        addPlaneQuadric(Q, a * 10, nxA, nyA, nzA, dA, w);
        addPlaneQuadric(Q, b * 10, nxB, nyB, nzB, dB, w);
      }
    }
  }

  // 2. Min-heap of edge collapses with lazy vertex versions
  const vertVer = new Int32Array(vertCount);
  const remap = new Int32Array(vertCount);
  for (let v = 0; v < vertCount; v++) remap[v] = v;

  const findRoot = (v: number): number => {
    let r = v;
    while (remap[r] !== r) r = remap[r] ?? r;
    let cur = v;
    while (cur !== r) {
      const next = remap[cur] ?? r;
      remap[cur] = r;
      cur = next;
    }
    return r;
  };

  let heapCap = Math.max(64, edgeLen * 2);
  let hA = new Int32Array(heapCap);
  let hB = new Int32Array(heapCap);
  let hVerA = new Int32Array(heapCap);
  let hVerB = new Int32Array(heapCap);
  let hKeepB = new Uint8Array(heapCap);
  let hErr = new Float64Array(heapCap);
  let heapLen = 0;

  const growHeap = (): void => {
    const nc = heapCap * 2;
    const growI = (src: Int32Array): Int32Array<ArrayBuffer> => {
      const n = new Int32Array(new ArrayBuffer(nc * 4));
      n.set(src);
      return n;
    };
    hA = growI(hA);
    hB = growI(hB);
    hVerA = growI(hVerA);
    hVerB = growI(hVerB);
    const nkb = new Uint8Array(nc);
    nkb.set(hKeepB);
    hKeepB = nkb;
    const ne = new Float64Array(nc);
    ne.set(hErr);
    hErr = ne;
    heapCap = nc;
  };

  const swapHeap = (i: number, j: number): void => {
    const ta = hA[i] ?? 0;
    const tb = hB[i] ?? 0;
    const tva = hVerA[i] ?? 0;
    const tvb = hVerB[i] ?? 0;
    const tk = hKeepB[i] ?? 0;
    const te = hErr[i] ?? 0;
    hA[i] = hA[j] ?? 0;
    hB[i] = hB[j] ?? 0;
    hVerA[i] = hVerA[j] ?? 0;
    hVerB[i] = hVerB[j] ?? 0;
    hKeepB[i] = hKeepB[j] ?? 0;
    hErr[i] = hErr[j] ?? 0;
    hA[j] = ta;
    hB[j] = tb;
    hVerA[j] = tva;
    hVerB[j] = tvb;
    hKeepB[j] = tk;
    hErr[j] = te;
  };

  const pushHeap = (a: number, b: number, err: number, keepB: number): void => {
    if (heapLen >= heapCap) growHeap();
    let idx = heapLen++;
    hA[idx] = a;
    hB[idx] = b;
    hVerA[idx] = vertVer[a] ?? 0;
    hVerB[idx] = vertVer[b] ?? 0;
    hKeepB[idx] = keepB;
    hErr[idx] = err;
    while (idx > 0) {
      const p = (idx - 1) >> 1;
      if ((hErr[p] ?? 0) <= (hErr[idx] ?? 0)) break;
      swapHeap(idx, p);
      idx = p;
    }
  };

  const evalEdge = (a: number, b: number): { err: number; keepB: number } => {
    const ba = isBoundary[a] ?? 0;
    const bb = isBoundary[b] ?? 0;
    const qa = a * 10;
    const qb = b * 10;
    const pa = a * 3;
    const pb = b * 3;
    const errKeepA =
      evalQuadricError(Q, qa, pos[pa] ?? 0, pos[pa + 1] ?? 0, pos[pa + 2] ?? 0) +
      evalQuadricError(Q, qb, pos[pa] ?? 0, pos[pa + 1] ?? 0, pos[pa + 2] ?? 0);
    const errKeepB =
      evalQuadricError(Q, qa, pos[pb] ?? 0, pos[pb + 1] ?? 0, pos[pb + 2] ?? 0) +
      evalQuadricError(Q, qb, pos[pb] ?? 0, pos[pb + 1] ?? 0, pos[pb + 2] ?? 0);

    if (ba !== bb) {
      return bb ? { err: errKeepB, keepB: 1 } : { err: errKeepA, keepB: 0 };
    }
    return errKeepB < errKeepA ? { err: errKeepB, keepB: 1 } : { err: errKeepA, keepB: 0 };
  };

  for (let e = 0; e < edgeLen; e++) {
    const a = eA[e] ?? 0;
    const b = eB[e] ?? 0;
    const { err, keepB } = evalEdge(a, b);
    pushHeap(a, b, err, keepB);
  }

  let liveTris = initialLiveTris;
  let maxError = 0;
  let maxRequeues = edgeLen * 8;

  while (liveTris > target && heapLen > 0 && maxRequeues > 0) {
    const rawA = hA[0] ?? 0;
    const rawB = hB[0] ?? 0;
    const va = hVerA[0] ?? 0;
    const vb = hVerB[0] ?? 0;
    const keepB = hKeepB[0] ?? 0;
    const err = hErr[0] ?? 0;

    // Pop min
    heapLen--;
    if (heapLen > 0) {
      hA[0] = hA[heapLen] ?? 0;
      hB[0] = hB[heapLen] ?? 0;
      hVerA[0] = hVerA[heapLen] ?? 0;
      hVerB[0] = hVerB[heapLen] ?? 0;
      hKeepB[0] = hKeepB[heapLen] ?? 0;
      hErr[0] = hErr[heapLen] ?? 0;
      let i = 0;
      while (true) {
        const l = i * 2 + 1;
        if (l >= heapLen) break;
        const r = l + 1;
        let sm = l;
        if (r < heapLen && (hErr[r] ?? 0) < (hErr[l] ?? 0)) sm = r;
        if ((hErr[i] ?? 0) <= (hErr[sm] ?? 0)) break;
        swapHeap(i, sm);
        i = sm;
      }
    }

    const a = findRoot(rawA);
    const b = findRoot(rawB);
    if (a === b) continue;

    if (va !== (vertVer[a] ?? 0) || vb !== (vertVer[b] ?? 0)) {
      maxRequeues--;
      const updated = evalEdge(a, b);
      pushHeap(a, b, updated.err, updated.keepB);
      continue;
    }

    const keep = keepB ? b : a;
    const drop = keepB ? a : b;
    const kp = keep * 3;
    const kx = pos[kp] ?? 0;
    const ky = pos[kp + 1] ?? 0;
    const kz = pos[kp + 2] ?? 0;

    // Check normal flip across surviving triangles incident to `drop`
    let fold = false;
    let node = vHead[drop] ?? -1;
    while (node !== -1) {
      const ti = nodeTri[node] ?? 0;
      if ((triAlive[ti] ?? 0) !== 0) {
        const to = ti * 3;
        const t0 = findRoot(workTri[to] ?? 0);
        const t1 = findRoot(workTri[to + 1] ?? 0);
        const t2 = findRoot(workTri[to + 2] ?? 0);
        if (t0 !== keep && t1 !== keep && t2 !== keep) {
          const n0 = t0 === drop ? keep : t0;
          const n1 = t1 === drop ? keep : t1;
          const n2 = t2 === drop ? keep : t2;
          const p0 = n0 * 3;
          const p1 = n1 * 3;
          const p2 = n2 * 3;
          const ax = n0 === keep ? kx : (pos[p0] ?? 0);
          const ay = n0 === keep ? ky : (pos[p0 + 1] ?? 0);
          const az = n0 === keep ? kz : (pos[p0 + 2] ?? 0);
          const bx = n1 === keep ? kx : (pos[p1] ?? 0);
          const by = n1 === keep ? ky : (pos[p1 + 1] ?? 0);
          const bz = n1 === keep ? kz : (pos[p1 + 2] ?? 0);
          const cx = n2 === keep ? kx : (pos[p2] ?? 0);
          const cy = n2 === keep ? ky : (pos[p2 + 1] ?? 0);
          const cz = n2 === keep ? kz : (pos[p2 + 2] ?? 0);
          const e1x = bx - ax;
          const e1y = by - ay;
          const e1z = bz - az;
          const e2x = cx - ax;
          const e2y = cy - ay;
          const e2z = cz - az;
          const nx = e1y * e2z - e1z * e2y;
          const ny = e1z * e2x - e1x * e2z;
          const nz = e1x * e2y - e1y * e2x;
          const nl = Math.hypot(nx, ny, nz);
          if (nl <= 1e-10) {
            fold = true;
            break;
          }
          const ox = triNorm[to] ?? 0;
          const oy = triNorm[to + 1] ?? 0;
          const oz = triNorm[to + 2] ?? 0;
          if (ox * ox + oy * oy + oz * oz > 1e-12 && (nx * ox + ny * oy + nz * oz) / nl < 0.25) {
            fold = true;
            break;
          }
        }
      }
      node = nodeNext[node] ?? -1;
    }
    if (fold) continue;

    // Commit collapse drop -> keep
    remap[drop] = keep;
    vertVer[keep] = (vertVer[keep] ?? 0) + 1;
    if ((isBoundary[drop] ?? 0) !== 0) isBoundary[keep] = 1;
    const qk = keep * 10;
    const qd = drop * 10;
    for (let k = 0; k < 10; k++) {
      Q[qk + k] = (Q[qk + k] ?? 0) + (Q[qd + k] ?? 0);
    }
    if (err > maxError) maxError = err;

    // Splice `drop`'s surviving incident nodes directly into `keep`'s list in-place (reusing the
    // initial `triCount * 3` pool with zero extra allocations) and mark collapsed triangles dead.
    let commitNode = vHead[drop] ?? -1;
    vHead[drop] = -1;
    while (commitNode !== -1) {
      const nextNode = nodeNext[commitNode] ?? -1;
      const ti = nodeTri[commitNode] ?? 0;
      if ((triAlive[ti] ?? 0) !== 0) {
        const to = ti * 3;
        const t0 = findRoot(workTri[to] ?? 0);
        const t1 = findRoot(workTri[to + 1] ?? 0);
        const t2 = findRoot(workTri[to + 2] ?? 0);
        if (t0 === t1 || t1 === t2 || t2 === t0) {
          triAlive[ti] = 0;
          liveTris--;
        } else {
          workTri[to] = t0;
          workTri[to + 1] = t1;
          workTri[to + 2] = t2;
          const p0 = t0 * 3;
          const p1 = t1 * 3;
          const p2 = t2 * 3;
          const ax = pos[p0] ?? 0;
          const ay = pos[p0 + 1] ?? 0;
          const az = pos[p0 + 2] ?? 0;
          const e1x = (pos[p1] ?? 0) - ax;
          const e1y = (pos[p1 + 1] ?? 0) - ay;
          const e1z = (pos[p1 + 2] ?? 0) - az;
          const e2x = (pos[p2] ?? 0) - ax;
          const e2y = (pos[p2 + 1] ?? 0) - ay;
          const e2z = (pos[p2 + 2] ?? 0) - az;
          const nx = e1y * e2z - e1z * e2y;
          const ny = e1z * e2x - e1x * e2z;
          const nz = e1x * e2y - e1y * e2x;
          const nl = Math.hypot(nx, ny, nz);
          if (nl > 1e-10) {
            const inv = 1 / nl;
            triNorm[to] = nx * inv;
            triNorm[to + 1] = ny * inv;
            triNorm[to + 2] = nz * inv;
          }
          nodeNext[commitNode] = vHead[keep] ?? -1;
          vHead[keep] = commitNode;
        }
      }
      commitNode = nextNode;
    }
  }

  const outIndices = new Uint32Array(liveTris * 3);
  let w = 0;
  for (let ti = 0; ti < triCount; ti++) {
    if ((triAlive[ti] ?? 0) === 0) continue;
    const to = ti * 3;
    const a = findRoot(workTri[to] ?? 0);
    const b = findRoot(workTri[to + 1] ?? 0);
    const c = findRoot(workTri[to + 2] ?? 0);
    if (a === b || b === c || c === a) continue;
    if (w + 3 <= outIndices.length) {
      outIndices[w++] = a;
      outIndices[w++] = b;
      outIndices[w++] = c;
    }
  }

  const finalIndices = w === outIndices.length ? outIndices : outIndices.slice(0, w);
  return {
    mesh: {
      positions: mesh.positions,
      normals: mesh.normals,
      uvs: mesh.uvs,
      materialIds: mesh.materialIds,
      indices: finalIndices,
    },
    triangles: (finalIndices.length / 3) | 0,
    maxError,
  };
}
