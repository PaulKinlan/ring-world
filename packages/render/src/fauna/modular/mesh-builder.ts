// Zero-allocation reusable flat typed-array geometry builder for modular fauna (`#5675`).
// Emits smooth-normal welded, crease-split, outward-CW (`frontFace: 'cw'`) 48 B interleaved
// vertices (`FAUNA_VERTEX_FLOATS = 12`) well within the <= 1.2 ms 3-LOD compile budget.
import { FAUNA_MATERIAL_ID, FAUNA_VERTEX_FLOATS, type FaunaMaterialId } from '../types.ts';

export type Vec3 = readonly [number, number, number];

const DEG = Math.PI / 180;
const MAT = FAUNA_MATERIAL_ID;
const RAW_STRIDE = 9; // x, y, z, tone, part, u, v, ao, mat
const TRI_F32_STRIDE = 6; // nx, ny, nz, areaNx, areaNy, areaNz
const AO_STRIDE = 5; // x, y, z, invTwoRSq, strength

export function clamp(x: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, x));
}

export function clamp01(x: number): number {
  return Math.max(0, Math.min(1, x));
}

export function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

export function smoothstep(e0: number, e1: number, x: number): number {
  const t = clamp01((x - e0) / (e1 - e0));
  return t * t * (3 - 2 * t);
}

export function normalize3(x: number, y: number, z: number): Vec3 {
  const l = Math.hypot(x, y, z);
  return l > 1e-10 ? [x / l, y / l, z / l] : [0, 0, 1];
}

export function cross3(a: Vec3, b: Vec3): Vec3 {
  return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
}

export function dot3(a: Vec3, b: Vec3): number {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}

export function catmullRom(p0: number, p1: number, p2: number, p3: number, t: number): number {
  const t2 = t * t;
  const t3 = t2 * t;
  return (
    0.5 *
    (2 * p1 +
      (-p0 + p2) * t +
      (2 * p0 - 5 * p1 + 4 * p2 - p3) * t2 +
      (-p0 + 3 * p1 - 3 * p2 + p3) * t3)
  );
}

export function superPow(v: number, exp: number): number {
  const a = Math.abs(v);
  if (a <= 1e-8) return 0;
  const p = exp === 1 ? a : a ** exp;
  return v < 0 ? -p : p;
}

export function rotatePoint(
  x: number,
  y: number,
  z: number,
  yaw: number,
  pitch: number,
  roll: number,
): Vec3 {
  let rx = x;
  let ry = y;
  let rz = z;
  if (roll !== 0) {
    const cr = Math.cos(roll);
    const sr = Math.sin(roll);
    const ny = ry * cr - rz * sr;
    const nz = ry * sr + rz * cr;
    ry = ny;
    rz = nz;
  }
  if (pitch !== 0) {
    const cp = Math.cos(pitch);
    const sp = Math.sin(pitch);
    const nx = rx * cp + rz * sp;
    const nz = -rx * sp + rz * cp;
    rx = nx;
    rz = nz;
  }
  if (yaw !== 0) {
    const cy = Math.cos(yaw);
    const sy = Math.sin(yaw);
    const nx = rx * cy - ry * sy;
    const ny = rx * sy + ry * cy;
    rx = nx;
    ry = ny;
  }
  return [rx, ry, rz];
}

function growF32(buf: Float32Array<ArrayBuffer>, needed: number): Float32Array<ArrayBuffer> {
  if (needed <= buf.length) return buf;
  let cap = buf.length || 1024;
  while (cap < needed) cap *= 2;
  const next = new Float32Array(cap);
  next.set(buf);
  return next;
}

function growU32(buf: Uint32Array<ArrayBuffer>, needed: number): Uint32Array<ArrayBuffer> {
  if (needed <= buf.length) return buf;
  let cap = buf.length || 1024;
  while (cap < needed) cap *= 2;
  const next = new Uint32Array(cap);
  next.set(buf);
  return next;
}

function growI32(buf: Int32Array<ArrayBuffer>, needed: number): Int32Array<ArrayBuffer> {
  if (needed <= buf.length) return buf;
  let cap = buf.length || 256;
  while (cap < needed) cap *= 2;
  return new Int32Array(cap);
}

/**
 * Reusable flat-buffer welded smooth-normal & crease-split geometry builder emitting exact
 * 48 B (`12`-float) vertices with outward CW winding (`dot(cross(e1, e2), n) > 0`) and baked AO.
 */
export class SplineMeshBuilder {
  verts = new Float32Array(65_536);
  vertFloatCount = 0;
  indices = new Uint32Array(16_384);
  indexCount = 0;

  #rawF32 = new Float32Array(4096 * RAW_STRIDE);
  #rawCount = 0;
  #triI32 = new Int32Array(4096 * 3);
  #triF32 = new Float32Array(4096 * TRI_F32_STRIDE);
  #triCount = 0;
  #csrCounts = new Int32Array(4096);
  #csrOffsets = new Int32Array(4097);
  #csrCursor = new Int32Array(4097);
  #csrAdj = new Int32Array(16_384);
  #firstOut = new Int32Array(4096);
  #extraHead = new Int32Array(4096);
  #extraVert = new Int32Array(1024);
  #extraNext = new Int32Array(1024);
  #extraCount = 0;
  #aoF32 = new Float32Array(64 * AO_STRIDE);
  #aoCount = 0;
  #lodStartVert = 0;

  get vertexCount(): number {
    return this.vertFloatCount / FAUNA_VERTEX_FLOATS;
  }

  /** Resets output cursors while retaining scratch buffers for zero-GC reuse across compiles. */
  reset(): void {
    this.vertFloatCount = 0;
    this.indexCount = 0;
    this.#rawCount = 0;
    this.#triCount = 0;
    this.#aoCount = 0;
    this.#lodStartVert = 0;
  }

  beginLod(): void {
    this.#aoCount = 0;
    this.#lodStartVert = this.vertexCount;
  }

  addAoAnchor(pos: Vec3, radius: number, strength = 0.45): void {
    const r = Math.max(1e-4, radius);
    const off = this.#aoCount * AO_STRIDE;
    this.#aoF32 = growF32(this.#aoF32, off + AO_STRIDE);
    this.#aoF32[off] = pos[0];
    this.#aoF32[off + 1] = pos[1];
    this.#aoF32[off + 2] = pos[2];
    this.#aoF32[off + 3] = 1 / (2 * r * r);
    this.#aoF32[off + 4] = strength;
    this.#aoCount++;
  }

  /**
   * Grounds terrestrial geometry cleanly to `z = 0` (uniform vertical shift preserving foot
   * proportions) and bakes sky-hemisphere + joint-crevice + ground-contact AO.
   */
  finishLod(groundContactStrength: number, groundMinZ: boolean): void {
    const endVert = this.vertexCount;
    const start = this.#lodStartVert;
    const verts = this.verts;
    let zShift = 0;
    if (groundMinZ && endVert > start) {
      let minZ = Number.POSITIVE_INFINITY;
      for (let v = start; v < endVert; v++) {
        const z = verts[v * FAUNA_VERTEX_FLOATS + 2] as number;
        if (z < minZ) minZ = z;
      }
      if (Number.isFinite(minZ)) {
        zShift = -minZ;
        for (let v = start; v < endVert; v++) {
          const idx = v * FAUNA_VERTEX_FLOATS + 2;
          const shifted = (verts[idx] as number) + zShift;
          verts[idx] = Math.abs(shifted) < 1e-6 ? 0 : shifted;
        }
      }
    }

    const aoCount = this.#aoCount;
    const aoF32 = this.#aoF32;
    for (let v = start; v < endVert; v++) {
      const base = v * FAUNA_VERTEX_FLOATS;
      const mat = verts[base + 11] as number;
      if (mat === MAT.emissive) {
        verts[base + 10] = 1;
        continue;
      }
      const x = verts[base] as number;
      const y = verts[base + 1] as number;
      const z = verts[base + 2] as number;
      const nz = verts[base + 6] as number;
      let ao = (verts[base + 10] as number) * (0.66 + 0.34 * smoothstep(-0.9, 0.35, nz));

      for (let i = 0; i < aoCount; i++) {
        const ab = i * AO_STRIDE;
        const dx = x - (aoF32[ab] as number);
        const dy = y - (aoF32[ab + 1] as number);
        const dz = z - ((aoF32[ab + 2] as number) + zShift);
        const inv2r2 = aoF32[ab + 3] as number;
        const exponent = (dx * dx + dy * dy + dz * dz) * inv2r2;
        if (exponent < 2.0) {
          ao *= 1 - (aoF32[ab + 4] as number) * Math.exp(-exponent);
        }
      }
      if (groundContactStrength > 0 && z < 0.14) {
        const nearGround = 1 - smoothstep(0.0, 0.14, Math.max(0, z));
        ao *= 1 - groundContactStrength * nearGround * (0.4 + 0.6 * clamp01(-nz * 0.5 + 0.5));
      }
      verts[base + 10] = clamp(ao, 0.18, 1);
    }
  }

  beginPart(): void {
    this.#rawCount = 0;
    this.#triCount = 0;
  }

  pushRaw(
    x: number,
    y: number,
    z: number,
    tone: number,
    part: number,
    u: number,
    v: number,
    ao: number,
    mat: FaunaMaterialId,
  ): number {
    const id = this.#rawCount++;
    const off = id * RAW_STRIDE;
    this.#rawF32 = growF32(this.#rawF32, off + RAW_STRIDE);
    const rf = this.#rawF32;
    rf[off] = x;
    rf[off + 1] = y;
    rf[off + 2] = z;
    rf[off + 3] = clamp01(tone);
    rf[off + 4] = part;
    rf[off + 5] = clamp01(u);
    rf[off + 6] = clamp01(v);
    rf[off + 7] = clamp01(ao);
    rf[off + 8] = mat;
    return id;
  }

  addTri(i0: number, i1: number, i2: number, hint: Vec3): void {
    this.addTriHint(i0, i1, i2, hint[0], hint[1], hint[2]);
  }

  /** Zero-allocation outward-oriented triangle emitter using scalar hint vector `(hx, hy, hz)`. */
  addTriHint(i0: number, i1: number, i2: number, hx: number, hy: number, hz: number): void {
    const rf = this.#rawF32;
    const o0 = i0 * RAW_STRIDE;
    const o1 = i1 * RAW_STRIDE;
    const o2 = i2 * RAW_STRIDE;
    const p0x = rf[o0] as number;
    const p0y = rf[o0 + 1] as number;
    const p0z = rf[o0 + 2] as number;
    const e1x = (rf[o1] as number) - p0x;
    const e1y = (rf[o1 + 1] as number) - p0y;
    const e1z = (rf[o1 + 2] as number) - p0z;
    const e2x = (rf[o2] as number) - p0x;
    const e2y = (rf[o2 + 1] as number) - p0y;
    const e2z = (rf[o2 + 2] as number) - p0z;
    let cx = e1y * e2z - e1z * e2y;
    let cy = e1z * e2x - e1x * e2z;
    let cz = e1x * e2y - e1y * e2x;
    const len = Math.hypot(cx, cy, cz);
    if (len <= 1e-10) return;

    const flip = cx * hx + cy * hy + cz * hz < 0;
    const b = flip ? i2 : i1;
    const c = flip ? i1 : i2;
    if (flip) {
      cx = -cx;
      cy = -cy;
      cz = -cz;
    }
    const tid = this.#triCount++;
    const iOff = tid * 3;
    const fOff = tid * TRI_F32_STRIDE;
    if (iOff + 3 > this.#triI32.length) {
      const next = new Int32Array(this.#triI32.length * 2);
      next.set(this.#triI32);
      this.#triI32 = next;
    }
    this.#triF32 = growF32(this.#triF32, fOff + TRI_F32_STRIDE);
    const inv = 1 / len;
    this.#triI32[iOff] = i0;
    this.#triI32[iOff + 1] = b;
    this.#triI32[iOff + 2] = c;
    this.#triF32[fOff] = cx * inv;
    this.#triF32[fOff + 1] = cy * inv;
    this.#triF32[fOff + 2] = cz * inv;
    this.#triF32[fOff + 3] = cx;
    this.#triF32[fOff + 4] = cy;
    this.#triF32[fOff + 5] = cz;
  }

  addQuad(i0: number, i1: number, i2: number, i3: number, hint: Vec3): void {
    this.addTriHint(i0, i1, i2, hint[0], hint[1], hint[2]);
    this.addTriHint(i0, i2, i3, hint[0], hint[1], hint[2]);
  }

  /** Zero-allocation outward quad oriented away from reference center `(mx, my, mz)`. */
  addQuadFromCenter(
    i0: number,
    i1: number,
    i2: number,
    i3: number,
    mx: number,
    my: number,
    mz: number,
  ): void {
    const rf = this.#rawF32;
    const o0 = i0 * RAW_STRIDE;
    const o2 = i2 * RAW_STRIDE;
    const hx = ((rf[o0] as number) + (rf[o2] as number)) * 0.5 - mx;
    const hy = ((rf[o0 + 1] as number) + (rf[o2 + 1] as number)) * 0.5 - my;
    const hz = ((rf[o0 + 2] as number) + (rf[o2 + 2] as number)) * 0.5 - mz;
    this.addTriHint(i0, i1, i2, hx, hy, hz);
    this.addTriHint(i0, i2, i3, hx, hy, hz);
  }

  /** Zero-allocation outward triangle oriented away from reference center `(mx, my, mz)`. */
  addTriFromCenter(i0: number, i1: number, i2: number, mx: number, my: number, mz: number): void {
    const rf = this.#rawF32;
    const o0 = i0 * RAW_STRIDE;
    const o2 = i2 * RAW_STRIDE;
    const hx = ((rf[o0] as number) + (rf[o2] as number)) * 0.5 - mx;
    const hy = ((rf[o0 + 1] as number) + (rf[o2 + 1] as number)) * 0.5 - my;
    const hz = ((rf[o0 + 2] as number) + (rf[o2 + 2] as number)) * 0.5 - mz;
    this.addTriHint(i0, i1, i2, hx, hy, hz);
  }

  #emitCorner(rawIdx: number, triIdx: number, creaseCos: number): number {
    const triF32 = this.#triF32;
    const tf = triIdx * TRI_F32_STRIDE;
    const tnx = triF32[tf] as number;
    const tny = triF32[tf + 1] as number;
    const tnz = triF32[tf + 2] as number;
    const start = this.#csrOffsets[rawIdx] as number;
    const end = this.#csrOffsets[rawIdx + 1] as number;
    const adj = this.#csrAdj;

    let sx = 0;
    let sy = 0;
    let sz = 0;
    for (let p = start; p < end; p++) {
      const of = (adj[p] as number) * TRI_F32_STRIDE;
      if (
        tnx * (triF32[of] as number) +
          tny * (triF32[of + 1] as number) +
          tnz * (triF32[of + 2] as number) >=
        creaseCos
      ) {
        sx += triF32[of + 3] as number;
        sy += triF32[of + 4] as number;
        sz += triF32[of + 5] as number;
      }
    }
    let len = Math.hypot(sx, sy, sz);
    if (len <= 1e-10 || sx * tnx + sy * tny + sz * tnz <= 1e-4) {
      sx = tnx;
      sy = tny;
      sz = tnz;
      len = 1;
    }
    const inv = 1 / len;
    const nx = sx * inv;
    const ny = sy * inv;
    const nz = sz * inv;

    const verts = this.verts;
    const fIdx = this.#firstOut[rawIdx] as number;
    if (fIdx !== -1) {
      const fb = fIdx * FAUNA_VERTEX_FLOATS;
      if (
        nx * (verts[fb + 4] as number) +
          ny * (verts[fb + 5] as number) +
          nz * (verts[fb + 6] as number) >=
        0.9998
      ) {
        return fIdx;
      }
      let node = this.#extraHead[rawIdx] as number;
      while (node !== -1) {
        const cIdx = this.#extraVert[node] as number;
        const cb = cIdx * FAUNA_VERTEX_FLOATS;
        if (
          nx * (verts[cb + 4] as number) +
            ny * (verts[cb + 5] as number) +
            nz * (verts[cb + 6] as number) >=
          0.9998
        ) {
          return cIdx;
        }
        node = this.#extraNext[node] as number;
      }
    }

    const outBase = this.vertFloatCount;
    const outIdx = outBase / FAUNA_VERTEX_FLOATS;
    const rf = this.#rawF32;
    const ro = rawIdx * RAW_STRIDE;
    verts[outBase] = rf[ro] as number;
    verts[outBase + 1] = rf[ro + 1] as number;
    verts[outBase + 2] = rf[ro + 2] as number;
    verts[outBase + 3] = rf[ro + 3] as number;
    verts[outBase + 4] = nx;
    verts[outBase + 5] = ny;
    verts[outBase + 6] = nz;
    verts[outBase + 7] = rf[ro + 4] as number;
    verts[outBase + 8] = rf[ro + 5] as number;
    verts[outBase + 9] = rf[ro + 6] as number;
    verts[outBase + 10] = rf[ro + 7] as number;
    verts[outBase + 11] = rf[ro + 8] as number;
    this.vertFloatCount = outBase + FAUNA_VERTEX_FLOATS;

    if (fIdx === -1) {
      this.#firstOut[rawIdx] = outIdx;
    } else {
      const eIdx = this.#extraCount++;
      if (eIdx >= this.#extraVert.length) {
        const cap = this.#extraVert.length * 2;
        const nv = new Int32Array(cap);
        nv.set(this.#extraVert);
        this.#extraVert = nv;
        const nn = new Int32Array(cap);
        nn.set(this.#extraNext);
        this.#extraNext = nn;
      }
      this.#extraVert[eIdx] = outIdx;
      this.#extraNext[eIdx] = this.#extraHead[rawIdx] as number;
      this.#extraHead[rawIdx] = eIdx;
    }
    return outIdx;
  }

  /** Zero-allocation flat-array smooth-normal weld & crease-angle splitter. */
  flushPart(creaseDeg = 52): void {
    const nRaw = this.#rawCount;
    const nTri = this.#triCount;
    if (nTri === 0 || nRaw === 0) return;

    const creaseCos = Math.cos(clamp(creaseDeg, 1, 179) * DEG);
    this.#csrCounts = growI32(this.#csrCounts, nRaw);
    this.#csrOffsets = growI32(this.#csrOffsets, nRaw + 1);
    this.#csrCursor = growI32(this.#csrCursor, nRaw + 1);
    this.#firstOut = growI32(this.#firstOut, nRaw);
    this.#extraHead = growI32(this.#extraHead, nRaw);
    const counts = this.#csrCounts;
    const offsets = this.#csrOffsets;
    const cursor = this.#csrCursor;
    counts.fill(0, 0, nRaw);
    this.#firstOut.fill(-1, 0, nRaw);
    this.#extraHead.fill(-1, 0, nRaw);
    this.#extraCount = 0;

    const triI32 = this.#triI32;
    for (let ti = 0; ti < nTri; ti++) {
      const o = ti * 3;
      const a = triI32[o] as number;
      const b = triI32[o + 1] as number;
      const c = triI32[o + 2] as number;
      counts[a] = (counts[a] as number) + 1;
      counts[b] = (counts[b] as number) + 1;
      counts[c] = (counts[c] as number) + 1;
    }
    offsets[0] = 0;
    for (let i = 0; i < nRaw; i++) {
      const off = offsets[i] as number;
      cursor[i] = off;
      offsets[i + 1] = off + (counts[i] as number);
    }
    const totalAdj = offsets[nRaw] as number;
    this.#csrAdj = growI32(this.#csrAdj, totalAdj);
    const adj = this.#csrAdj;
    for (let ti = 0; ti < nTri; ti++) {
      const o = ti * 3;
      adj[(cursor[triI32[o] as number] as number)++] = ti;
      adj[(cursor[triI32[o + 1] as number] as number)++] = ti;
      adj[(cursor[triI32[o + 2] as number] as number)++] = ti;
    }

    this.verts = growF32(this.verts, this.vertFloatCount + nTri * 3 * FAUNA_VERTEX_FLOATS);
    this.indices = growU32(this.indices, this.indexCount + nTri * 3);
    const indices = this.indices;

    for (let ti = 0; ti < nTri; ti++) {
      const o = ti * 3;
      const idxBase = this.indexCount;
      indices[idxBase] = this.#emitCorner(triI32[o] as number, ti, creaseCos);
      indices[idxBase + 1] = this.#emitCorner(triI32[o + 1] as number, ti, creaseCos);
      indices[idxBase + 2] = this.#emitCorner(triI32[o + 2] as number, ti, creaseCos);
      this.indexCount = idxBase + 3;
    }
    this.#rawCount = 0;
    this.#triCount = 0;
  }
}
