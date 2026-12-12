import { dcos, dsin, dsqrt } from '@arcward/detmath';
import { tryEmitTubeWasm } from './wasm/runtime.ts';

export const TWO_PI = 2 * Math.PI;
export const DEG_TO_RAD = Math.PI / 180;

export interface Vec3 {
  readonly x: number;
  readonly y: number;
  readonly z: number;
}

export function v3(x: number, y: number, z: number): Vec3 {
  return { x, y, z };
}

export function add3(a: Vec3, b: Vec3): Vec3 {
  return { x: a.x + b.x, y: a.y + b.y, z: a.z + b.z };
}

export function sub3(a: Vec3, b: Vec3): Vec3 {
  return { x: a.x - b.x, y: a.y - b.y, z: a.z - b.z };
}

export function scale3(a: Vec3, s: number): Vec3 {
  return { x: a.x * s, y: a.y * s, z: a.z * s };
}

export function dot3(a: Vec3, b: Vec3): number {
  return a.x * b.x + a.y * b.y + a.z * b.z;
}

export function cross3(a: Vec3, b: Vec3): Vec3 {
  return {
    x: a.y * b.z - a.z * b.y,
    y: a.z * b.x - a.x * b.z,
    z: a.x * b.y - a.y * b.x,
  };
}

export function lenSq3(a: Vec3): number {
  return a.x * a.x + a.y * a.y + a.z * a.z;
}

export function norm3(a: Vec3): Vec3 {
  const lSq = lenSq3(a);
  if (!Number.isFinite(lSq) || lSq <= 1e-16) return { x: 0, y: 1, z: 0 };
  const inv = 1 / dsqrt(lSq);
  return { x: a.x * inv, y: a.y * inv, z: a.z * inv };
}

export function lerp3(a: Vec3, b: Vec3, t: number): Vec3 {
  return {
    x: a.x + (b.x - a.x) * t,
    y: a.y + (b.y - a.y) * t,
    z: a.z + (b.z - a.z) * t,
  };
}

/** Rotate vector `v` around unit vector `axis` by `angleRad` (right-handed). */
export function rotateAroundAxis(v: Vec3, axis: Vec3, angleRad: number): Vec3 {
  const c = dcos(angleRad);
  const s = dsin(angleRad);
  const kCrossV = cross3(axis, v);
  const kDotV = dot3(axis, v);
  const scaleK = kDotV * (1 - c);
  return {
    x: v.x * c + kCrossV.x * s + axis.x * scaleK,
    y: v.y * c + kCrossV.y * s + axis.y * scaleK,
    z: v.z * c + kCrossV.z * s + axis.z * scaleK,
  };
}

export interface Frame3 {
  readonly u: Vec3;
  readonly v: Vec3;
  readonly dir: Vec3;
}

/**
 * Right-handed frame `{ u, v, dir }` with `cross(dir, u) = v` and `cross(v, dir) = u`.
 * Parallel-transports `hintU` when nearly orthogonal to `dir` so tubes never twist unexpectedly.
 */
export function orthonormalFrame(dirInput: Vec3, hintU?: Vec3): Frame3 {
  const dir = norm3(dirInput);
  let u: Vec3;
  if (hintU) {
    const proj = sub3(hintU, scale3(dir, dot3(hintU, dir)));
    if (lenSq3(proj) > 1e-8) {
      u = norm3(proj);
      const v = norm3(cross3(dir, u));
      return { u, v, dir };
    }
  }
  const ref = Math.abs(dir.y) < 0.9 ? { x: 0, y: 1, z: 0 } : { x: 1, y: 0, z: 0 };
  u = norm3(cross3(ref, dir));
  const v = norm3(cross3(dir, u));
  return { u, v, dir };
}

export interface TubeRing {
  readonly pos: Vec3;
  readonly dir: Vec3;
  readonly u: Vec3;
  readonly v: Vec3;
  readonly radius: number;
  readonly slope: number;
  readonly sway: number;
  readonly lockGround?: boolean;
  readonly fluteLobes?: number;
  readonly fluteAmp?: number;
  readonly flutePhase?: number;
}

/**
 * Growable typed-array mesh builder shared by LOD 0 and LOD 1 slices.
 */
export class MeshBuilder {
  private pos: Float32Array;
  private norm: Float32Array;
  private attr: Float32Array;
  private idx: Uint32Array;
  private vCap: number;
  private iCap: number;
  vCount = 0;
  iCount = 0;

  constructor(initialVerts = 4096, initialIndices = 16384) {
    const vCap =
      Number.isFinite(initialVerts) && initialVerts >= 1 ? Math.trunc(initialVerts) : 4096;
    const iCap =
      Number.isFinite(initialIndices) && initialIndices >= 1 ? Math.trunc(initialIndices) : 16384;
    this.vCap = vCap;
    this.iCap = iCap;
    this.pos = new Float32Array(vCap * 3);
    this.norm = new Float32Array(vCap * 3);
    this.attr = new Float32Array(vCap * 2);
    this.idx = new Uint32Array(iCap);
  }

  private ensureVerts(extra: number): void {
    if (!Number.isFinite(extra) || extra <= 0) return;
    const needed = this.vCount + extra;
    if (needed <= this.vCap) return;
    let nextCap = Math.max(1, this.vCap) * 2;
    while (nextCap < needed) nextCap *= 2;
    const nextPos = new Float32Array(nextCap * 3);
    nextPos.set(this.pos.subarray(0, this.vCount * 3));
    const nextNorm = new Float32Array(nextCap * 3);
    nextNorm.set(this.norm.subarray(0, this.vCount * 3));
    const nextAttr = new Float32Array(nextCap * 2);
    nextAttr.set(this.attr.subarray(0, this.vCount * 2));
    this.pos = nextPos;
    this.norm = nextNorm;
    this.attr = nextAttr;
    this.vCap = nextCap;
  }

  private ensureIndices(extra: number): void {
    if (!Number.isFinite(extra) || extra <= 0) return;
    const needed = this.iCount + extra;
    if (needed <= this.iCap) return;
    let nextCap = Math.max(1, this.iCap) * 2;
    while (nextCap < needed) nextCap *= 2;
    const nextIdx = new Uint32Array(nextCap);
    nextIdx.set(this.idx.subarray(0, this.iCount));
    this.idx = nextIdx;
    this.iCap = nextCap;
  }

  /**
   * Append a pre-packed batch of vertices and indices emitted by a WASM kernel.
   */
  appendWasmBatch(
    vDelta: number,
    srcPos: Float32Array,
    srcNorm: Float32Array,
    srcAttr: Float32Array,
    iDelta: number,
    srcIdx: Uint32Array,
  ): void {
    if (
      !Number.isInteger(vDelta) ||
      vDelta < 0 ||
      !Number.isInteger(iDelta) ||
      iDelta < 0 ||
      (vDelta === 0 && iDelta === 0)
    ) {
      return;
    }
    const vLen3 = vDelta * 3;
    const vLen2 = vDelta * 2;
    if (
      srcPos.length < vLen3 ||
      srcNorm.length < vLen3 ||
      srcAttr.length < vLen2 ||
      srcIdx.length < iDelta
    ) {
      return;
    }
    this.ensureVerts(vDelta);
    this.ensureIndices(iDelta);
    const vStart = this.vCount;
    const pStart = vStart * 3;
    const aStart = vStart * 2;
    const iStart = this.iCount;
    if (vDelta <= 96) {
      const { pos, norm, attr, idx } = this;
      for (let i = 0; i < vLen3; i++) {
        pos[pStart + i] = srcPos[i] ?? 0;
        norm[pStart + i] = srcNorm[i] ?? 0;
      }
      for (let i = 0; i < vLen2; i++) {
        attr[aStart + i] = srcAttr[i] ?? 0;
      }
      for (let i = 0; i < iDelta; i++) {
        idx[iStart + i] = srcIdx[i] ?? 0;
      }
    } else {
      this.pos.set(srcPos.subarray(0, vLen3), pStart);
      this.norm.set(srcNorm.subarray(0, vLen3), pStart);
      this.attr.set(srcAttr.subarray(0, vLen2), aStart);
      this.idx.set(srcIdx.subarray(0, iDelta), iStart);
    }
    this.vCount = vStart + vDelta;
    this.iCount = iStart + iDelta;
  }

  addVertex(p: Vec3, n: Vec3, kind: 0 | 1, sway: number): number {
    this.ensureVerts(1);
    const i = this.vCount++;
    const p3 = i * 3;
    this.pos[p3] = p.x;
    this.pos[p3 + 1] = p.y;
    this.pos[p3 + 2] = p.z;
    this.norm[p3] = n.x;
    this.norm[p3 + 1] = n.y;
    this.norm[p3 + 2] = n.z;
    const a2 = i * 2;
    this.attr[a2] = kind;
    this.attr[a2 + 1] = sway;
    return i;
  }

  addTri(a: number, b: number, c: number): void {
    this.ensureIndices(3);
    const k = this.iCount;
    this.idx[k] = a;
    this.idx[k + 1] = b;
    this.idx[k + 2] = c;
    this.iCount = k + 3;
  }

  /**
   * Append a tapered bark tube with outward CCW triangles (`kind = 0`).
   * Optional `closeTip` caps the end cleanly with a short conical tip.
   */
  emitTube(rings: readonly TubeRing[], radialSides: number, closeTip: boolean): void {
    if (!rings || rings.length < 2 || !Number.isInteger(radialSides) || radialSides < 3) return;
    let hasFlutes = false;
    for (let r = 0; r < rings.length; r++) {
      const amp = rings[r]?.fluteAmp ?? 0;
      if (amp !== 0) {
        hasFlutes = true;
        break;
      }
    }
    if (!hasFlutes && tryEmitTubeWasm(this, rings, radialSides, closeTip)) return;
    const ringStarts: number[] = new Array(rings.length);

    for (let r = 0; r < rings.length; r++) {
      const ring = rings[r] as TubeRing;
      const start = this.vCount;
      ringStarts[r] = start;
      const yPos = ring.lockGround ? 0 : ring.pos.y;
      const sway = ring.lockGround ? 0 : ring.sway;
      const fluteAmp = ring.fluteAmp ?? 0;
      const fluteLobes = ring.fluteLobes ?? 4;
      const flutePhase = ring.flutePhase ?? 0;

      for (let k = 0; k < radialSides; k++) {
        const theta = (k / radialSides) * TWO_PI;
        const cs = dcos(theta);
        const sn = dsin(theta);
        const rx = ring.u.x * cs + ring.v.x * sn;
        const ry = ring.u.y * cs + ring.v.y * sn;
        const rz = ring.u.z * cs + ring.v.z * sn;

        let effRadius = ring.radius;
        let nxTilt = 0;
        let nyTilt = 0;
        let nzTilt = 0;
        if (fluteAmp !== 0) {
          const a1 = fluteLobes * theta + flutePhase;
          const a2 = 3 * theta - flutePhase * 0.7;
          const wave = 0.72 * dcos(a1) + 0.28 * dsin(a2);
          const dWave = -0.72 * fluteLobes * dsin(a1) + 0.84 * dcos(a2);
          const rScale = Math.max(0.25, 1 + fluteAmp * wave);
          effRadius = ring.radius * rScale;
          const fluteSlope = -(fluteAmp * dWave) / rScale;
          const tx = -ring.u.x * sn + ring.v.x * cs;
          const ty = -ring.u.y * sn + ring.v.y * cs;
          const tz = -ring.u.z * sn + ring.v.z * cs;
          nxTilt = fluteSlope * tx;
          nyTilt = fluteSlope * ty;
          nzTilt = fluteSlope * tz;
        }

        const px = ring.pos.x + rx * effRadius;
        const py = ring.lockGround ? 0 : yPos + ry * effRadius;
        const pz = ring.pos.z + rz * effRadius;

        const n = norm3({
          x: rx + ring.slope * ring.dir.x + nxTilt,
          y: ry + ring.slope * ring.dir.y + nyTilt,
          z: rz + ring.slope * ring.dir.z + nzTilt,
        });
        this.addVertex({ x: px, y: py, z: pz }, n, 0, sway);
      }
    }

    for (let r = 0; r < rings.length - 1; r++) {
      const aBase = ringStarts[r] as number;
      const bBase = ringStarts[r + 1] as number;
      for (let k = 0; k < radialSides; k++) {
        const next = (k + 1) % radialSides;
        const a0 = aBase + k;
        const a1 = aBase + next;
        const b0 = bBase + k;
        const b1 = bBase + next;
        this.addTri(a0, a1, b1);
        this.addTri(a0, b1, b0);
      }
    }

    if (closeTip) {
      const lastRing = rings[rings.length - 1] as TubeRing;
      const lastBase = ringStarts[rings.length - 1] as number;
      const tipPos = add3(
        lastRing.pos,
        scale3(lastRing.dir, Math.max(0.02, lastRing.radius * 1.4)),
      );
      const tipIdx = this.addVertex(tipPos, lastRing.dir, 0, lastRing.sway);
      for (let k = 0; k < radialSides; k++) {
        const next = (k + 1) % radialSides;
        this.addTri(lastBase + k, lastBase + next, tipIdx);
      }
    }
  }

  /**
   * Append a closed leaf hull (`kind = 1`) from local vertices + CCW outward triangle indices,
   * deriving smooth area-weighted unit vertex normals directly from its faces.
   */
  emitLeafHull(
    verts: readonly Vec3[],
    localTris: readonly number[],
    sways: readonly number[],
  ): void {
    const nVerts = verts.length;
    const nx = new Float64Array(nVerts);
    const ny = new Float64Array(nVerts);
    const nz = new Float64Array(nVerts);

    for (let t = 0; t < localTris.length; t += 3) {
      const i0 = localTris[t] as number;
      const i1 = localTris[t + 1] as number;
      const i2 = localTris[t + 2] as number;
      const a = verts[i0] as Vec3;
      const b = verts[i1] as Vec3;
      const c = verts[i2] as Vec3;

      const e1x = b.x - a.x;
      const e1y = b.y - a.y;
      const e1z = b.z - a.z;
      const e2x = c.x - a.x;
      const e2y = c.y - a.y;
      const e2z = c.z - a.z;

      const fx = e1y * e2z - e1z * e2y;
      const fy = e1z * e2x - e1x * e2z;
      const fz = e1x * e2y - e1y * e2x;

      nx[i0] = (nx[i0] ?? 0) + fx;
      ny[i0] = (ny[i0] ?? 0) + fy;
      nz[i0] = (nz[i0] ?? 0) + fz;
      nx[i1] = (nx[i1] ?? 0) + fx;
      ny[i1] = (ny[i1] ?? 0) + fy;
      nz[i1] = (nz[i1] ?? 0) + fz;
      nx[i2] = (nx[i2] ?? 0) + fx;
      ny[i2] = (ny[i2] ?? 0) + fy;
      nz[i2] = (nz[i2] ?? 0) + fz;
    }

    const base = this.vCount;
    for (let i = 0; i < nVerts; i++) {
      const p = verts[i] as Vec3;
      const n = norm3({
        x: nx[i] ?? 0,
        y: ny[i] ?? 0,
        z: nz[i] ?? 0,
      });
      this.addVertex(p, n, 1, sways[i] ?? 0.5);
    }

    for (let t = 0; t < localTris.length; t += 3) {
      this.addTri(
        base + (localTris[t] as number),
        base + (localTris[t + 1] as number),
        base + (localTris[t + 2] as number),
      );
    }
  }

  /** Highest y and largest horizontal distance from the trunk axis over above-ground vertices (y >= 0). */
  bounds(): { maxY: number; maxR: number } {
    let maxY = 0;
    let maxRSq = 0;
    for (let i = 0; i < this.vCount; i++) {
      const p3 = i * 3;
      const x = this.pos[p3] as number;
      const y = this.pos[p3 + 1] as number;
      const z = this.pos[p3 + 2] as number;
      if (y > maxY) maxY = y;
      if (y >= -1e-5) {
        const rSq = x * x + z * z;
        if (rSq > maxRSq) maxRSq = rSq;
      }
    }
    return { maxY, maxR: maxRSq > 0 ? dsqrt(maxRSq) : 0 };
  }

  /** Pull the vertices from `fromVertex` on back inside the cylinder `y <= maxY`, `r <= maxR`. */
  clampFrom(fromVertex: number, maxY: number, maxR: number): void {
    const start = Number.isFinite(fromVertex) ? Math.max(0, Math.trunc(fromVertex)) : 0;
    const safeMaxY = Number.isFinite(maxY) ? maxY : Number.POSITIVE_INFINITY;
    const safeMaxR = Number.isFinite(maxR) ? Math.max(0, maxR) : Number.POSITIVE_INFINITY;
    const maxRSq = safeMaxR * safeMaxR;
    for (let i = start; i < this.vCount; i++) {
      const p3 = i * 3;
      const x = this.pos[p3] as number;
      const z = this.pos[p3 + 2] as number;
      if ((this.pos[p3 + 1] as number) > safeMaxY) this.pos[p3 + 1] = safeMaxY;
      if (safeMaxR === 0) {
        this.pos[p3] = 0;
        this.pos[p3 + 2] = 0;
      } else if (Number.isFinite(safeMaxR)) {
        const rSq = x * x + z * z;
        if (rSq > maxRSq) {
          const k = safeMaxR / dsqrt(rSq);
          this.pos[p3] = x * k;
          this.pos[p3 + 2] = z * k;
        }
      }
    }
  }

  /**
   * Uniformly scale all vertices to match `targetHeightM` and return trimmed buffers + bounds.
   * Ensures `heightM === maxY` and `radiusM === maxR` exactly after Float32 rounding.
   */
  finalize(targetHeightM: number): {
    positions: Float32Array;
    normals: Float32Array;
    attrs: Float32Array;
    indices: Uint32Array;
    heightM: number;
    radiusM: number;
  } {
    let rawMaxY = 0;
    for (let i = 0; i < this.vCount; i++) {
      const y = this.pos[i * 3 + 1] ?? 0;
      if (y > rawMaxY) rawMaxY = y;
    }
    const scale =
      rawMaxY > 1e-6 && Number.isFinite(targetHeightM) && targetHeightM > 0
        ? targetHeightM / rawMaxY
        : 1;

    let maxY = 0;
    let maxRSq = 0;
    const positions = new Float32Array(this.vCount * 3);
    for (let i = 0; i < this.vCount; i++) {
      const p3 = i * 3;
      const x = (this.pos[p3] ?? 0) * scale;
      const y = (this.pos[p3 + 1] ?? 0) * scale;
      const z = (this.pos[p3 + 2] ?? 0) * scale;
      positions[p3] = x;
      positions[p3 + 1] = y;
      positions[p3 + 2] = z;

      const fx = positions[p3] as number;
      const fy = positions[p3 + 1] as number;
      const fz = positions[p3 + 2] as number;
      if (fy > maxY) maxY = fy;
      if (fy >= -1e-5) {
        const rSq = fx * fx + fz * fz;
        if (rSq > maxRSq) maxRSq = rSq;
      }
    }

    const normals = new Float32Array(this.vCount * 3);
    normals.set(this.norm.subarray(0, this.vCount * 3));
    const attrs = new Float32Array(this.vCount * 2);
    attrs.set(this.attr.subarray(0, this.vCount * 2));
    const indices = new Uint32Array(this.iCount);
    indices.set(this.idx.subarray(0, this.iCount));

    return {
      positions,
      normals,
      attrs,
      indices,
      heightM: maxY,
      radiusM: maxRSq > 0 ? dsqrt(maxRSq) : 0,
    };
  }
}
