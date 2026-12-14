// Pure procedural tree geometry primitives for the synthetic trees workbench & tests:
// cached subdivided icospheres, area-weighted smooth hull normal accumulation, parallel-transported
// fluted spline tubes, organic canopy lobes, and beveled conifer bough tiers.

export const TAU = Math.PI * 2;

export function hashU32(a: number, b: number, c: number): number {
  let h =
    (Math.imul(a | 0, 374761393) + Math.imul(b | 0, 668265263) + Math.imul(c | 0, 2147483647)) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return (h ^ (h >>> 16)) >>> 0;
}

export function hash01(a: number, b: number, c: number): number {
  return hashU32(a, b, c) / 4294967296;
}

export interface SplineRing {
  readonly x: number;
  readonly y: number;
  readonly z: number;
  readonly r: number;
  readonly sway: number;
  readonly fluteAmp?: number;
}

interface IcosphereTemplate {
  readonly dirs: Float32Array;
  readonly tris: Uint16Array;
}

const ICOSPHERE_CACHE: Partial<Record<1 | 2, IcosphereTemplate>> = {};

function getIcosphereTemplate(subdiv: 1 | 2): IcosphereTemplate {
  const cached = ICOSPHERE_CACHE[subdiv];
  if (cached) return cached;

  const t = (1 + Math.sqrt(5)) * 0.5;
  const rawVerts: [number, number, number][] = [
    [-1, t, 0],
    [1, t, 0],
    [-1, -t, 0],
    [1, -t, 0],
    [0, -1, t],
    [0, 1, t],
    [0, -1, -t],
    [0, 1, -t],
    [t, 0, -1],
    [t, 0, 1],
    [-t, 0, -1],
    [-t, 0, 1],
  ];
  const dirs: number[] = [];
  for (const [x, y, z] of rawVerts) {
    const inv = 1 / Math.hypot(x, y, z);
    dirs.push(x * inv, y * inv, z * inv);
  }

  let tris: number[] = [
    0, 11, 5, 0, 5, 1, 0, 1, 7, 0, 7, 10, 0, 10, 11, 1, 5, 9, 5, 11, 4, 11, 10, 2, 10, 7, 6, 7, 1,
    8, 3, 9, 4, 3, 4, 2, 3, 2, 6, 3, 6, 8, 3, 8, 9, 4, 9, 5, 2, 4, 11, 6, 2, 10, 8, 6, 7, 9, 8, 1,
  ];
  // Enforce outward CCW winding on base icosahedron triangles once.
  for (let i = 0; i < tris.length; i += 3) {
    const t1 = tris[i + 1] ?? 0;
    const t2 = tris[i + 2] ?? 0;
    const a = (tris[i] ?? 0) * 3;
    const b = t1 * 3;
    const c = t2 * 3;
    const da0 = dirs[a] ?? 0;
    const da1 = dirs[a + 1] ?? 0;
    const da2 = dirs[a + 2] ?? 0;
    const db0 = dirs[b] ?? 0;
    const db1 = dirs[b + 1] ?? 0;
    const db2 = dirs[b + 2] ?? 0;
    const dc0 = dirs[c] ?? 0;
    const dc1 = dirs[c + 1] ?? 0;
    const dc2 = dirs[c + 2] ?? 0;
    const e1x = db0 - da0;
    const e1y = db1 - da1;
    const e1z = db2 - da2;
    const e2x = dc0 - da0;
    const e2y = dc1 - da1;
    const e2z = dc2 - da2;
    const fx = e1y * e2z - e1z * e2y;
    const fy = e1z * e2x - e1x * e2z;
    const fz = e1x * e2y - e1y * e2x;
    const cx = da0 + db0 + dc0;
    const cy = da1 + db1 + dc1;
    const cz = da2 + db2 + dc2;
    if (fx * cx + fy * cy + fz * cz < 0) {
      tris[i + 1] = t2;
      tris[i + 2] = t1;
    }
  }

  for (let s = 0; s < subdiv; s++) {
    const midpointCache = new Map<number, number>();
    const nextTris: number[] = [];
    const midpoint = (i0: number, i1: number): number => {
      const lo = Math.min(i0, i1);
      const hi = Math.max(i0, i1);
      const key = (lo << 16) | hi;
      const hit = midpointCache.get(key);
      if (hit !== undefined) return hit;
      const p0 = lo * 3;
      const p1 = hi * 3;
      const mx = (dirs[p0] ?? 0) + (dirs[p1] ?? 0);
      const my = (dirs[p0 + 1] ?? 0) + (dirs[p1 + 1] ?? 0);
      const mz = (dirs[p0 + 2] ?? 0) + (dirs[p1 + 2] ?? 0);
      const inv = 1 / Math.max(1e-8, Math.hypot(mx, my, mz));
      const idx = dirs.length / 3;
      dirs.push(mx * inv, my * inv, mz * inv);
      midpointCache.set(key, idx);
      return idx;
    };
    for (let i = 0; i < tris.length; i += 3) {
      const a = tris[i] ?? 0;
      const b = tris[i + 1] ?? 0;
      const c = tris[i + 2] ?? 0;
      const ab = midpoint(a, b);
      const bc = midpoint(b, c);
      const ca = midpoint(c, a);
      nextTris.push(a, ab, ca, b, bc, ab, c, ca, bc, ab, bc, ca);
    }
    tris = nextTris;
  }

  const tpl: IcosphereTemplate = {
    dirs: new Float32Array(dirs),
    tris: new Uint16Array(tris),
  };
  ICOSPHERE_CACHE[subdiv] = tpl;
  return tpl;
}

export class MeshBuilder {
  readonly pos: number[] = [];
  readonly norm: number[] = [];
  readonly attr: number[] = [];
  readonly idx: number[] = [];

  addVertex(
    x: number,
    y: number,
    z: number,
    nx: number,
    ny: number,
    nz: number,
    isLeaf: number,
    sway: number,
  ): number {
    const i = this.pos.length / 3;
    const len = Math.hypot(nx, ny, nz);
    const inv = len > 1e-6 ? 1 / len : 1;
    this.pos.push(x, y, z);
    this.norm.push(nx * inv, ny * inv, nz * inv);
    this.attr.push(isLeaf, Math.max(0, Math.min(1, sway)));
    return i;
  }

  /** Appends a right-handed outward CCW triangle (v1 - v0) x (v2 - v0) pointing outward. */
  tri(a: number, b: number, c: number): void {
    this.idx.push(a, b, c);
  }

  /**
   * Emits a welded indexed sub-mesh (`isLeaf = 0 | 1`) and derives smooth area-weighted
   * outward vertex normals directly from its displaced triangle faces.
   */
  emitSmoothHull(
    vx: ArrayLike<number>,
    vy: ArrayLike<number>,
    vz: ArrayLike<number>,
    sways: ArrayLike<number>,
    tris: ArrayLike<number>,
    isLeaf: 0 | 1,
  ): void {
    const nVerts = vx.length;
    const nx = new Float64Array(nVerts);
    const ny = new Float64Array(nVerts);
    const nz = new Float64Array(nVerts);
    for (let t = 0; t < tris.length; t += 3) {
      const i0 = tris[t] ?? 0;
      const i1 = tris[t + 1] ?? 0;
      const i2 = tris[t + 2] ?? 0;
      const ax = vx[i0] ?? 0;
      const ay = vy[i0] ?? 0;
      const az = vz[i0] ?? 0;
      const e1x = (vx[i1] ?? 0) - ax;
      const e1y = (vy[i1] ?? 0) - ay;
      const e1z = (vz[i1] ?? 0) - az;
      const e2x = (vx[i2] ?? 0) - ax;
      const e2y = (vy[i2] ?? 0) - ay;
      const e2z = (vz[i2] ?? 0) - az;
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
    const base = this.pos.length / 3;
    for (let i = 0; i < nVerts; i++) {
      this.addVertex(
        vx[i] ?? 0,
        vy[i] ?? 0,
        vz[i] ?? 0,
        nx[i] ?? 0,
        ny[i] ?? 1,
        nz[i] ?? 0,
        isLeaf,
        sways[i] ?? 0,
      );
    }
    for (let t = 0; t < tris.length; t += 3) {
      this.tri(base + (tris[t] ?? 0), base + (tris[t + 1] ?? 0), base + (tris[t + 2] ?? 0));
    }
  }

  /**
   * Emits a continuous parallel-transported organic spline tube with optional 4-lobed root-collar
   * fluting, smooth analytical radial normals, and closed watertight base/tip caps.
   */
  addSplineTube(
    rings: readonly SplineRing[],
    sides: number,
    isLeaf: 0 | 1,
    closeBase = true,
    closeTip = true,
  ): void {
    if (rings.length < 2 || sides < 3) return;
    const baseVertex = this.pos.length / 3;

    let prevUx = 0;
    let prevUy = 0;
    let prevUz = 0;
    let hasPrev = false;
    let firstDirX = 0;
    let firstDirY = 1;
    let firstDirZ = 0;
    let lastDirX = 0;
    let lastDirY = 1;
    let lastDirZ = 0;

    for (let r = 0; r < rings.length; r++) {
      const cur = rings[r];
      if (!cur) continue;
      const prev = (r > 0 ? rings[r - 1] : cur) ?? cur;
      const next = (r + 1 < rings.length ? rings[r + 1] : cur) ?? cur;
      let dx = next.x - prev.x;
      let dy = next.y - prev.y;
      let dz = next.z - prev.z;
      const dLen = Math.max(1e-6, Math.hypot(dx, dy, dz));
      dx /= dLen;
      dy /= dLen;
      dz /= dLen;
      if (r === 0) {
        firstDirX = dx;
        firstDirY = dy;
        firstDirZ = dz;
      }
      if (r === rings.length - 1) {
        lastDirX = dx;
        lastDirY = dy;
        lastDirZ = dz;
      }

      let ux = 0;
      let uy = 0;
      let uz = 0;
      if (hasPrev) {
        const dot = prevUx * dx + prevUy * dy + prevUz * dz;
        ux = prevUx - dx * dot;
        uy = prevUy - dy * dot;
        uz = prevUz - dz * dot;
        const pLen = Math.hypot(ux, uy, uz);
        if (pLen > 1e-4) {
          ux /= pLen;
          uy /= pLen;
          uz /= pLen;
        } else {
          hasPrev = false;
        }
      }
      if (!hasPrev) {
        const refX = Math.abs(dy) < 0.9 ? 0 : 1;
        const refY = Math.abs(dy) < 0.9 ? 1 : 0;
        ux = refY * dz;
        uy = -refX * dz;
        uz = refX * dy - refY * dx;
        const uLen = Math.max(1e-6, Math.hypot(ux, uy, uz));
        ux /= uLen;
        uy /= uLen;
        uz /= uLen;
        hasPrev = true;
      }
      prevUx = ux;
      prevUy = uy;
      prevUz = uz;
      const bx = dy * uz - dz * uy;
      const by = dz * ux - dx * uz;
      const bz = dx * uy - dy * ux;

      const segLen = Math.max(1e-4, Math.hypot(next.x - prev.x, next.y - prev.y, next.z - prev.z));
      let slope = (prev.r - next.r) / segLen;
      if (r === 0 && closeBase) slope = Math.min(slope, -0.32);
      if (r === rings.length - 1 && closeTip) slope = Math.max(slope, 0.35);

      const flute = cur.fluteAmp ?? 0;
      for (let s = 0; s < sides; s++) {
        const ang = (s / sides) * TAU;
        const ca = Math.cos(ang);
        const sa = Math.sin(ang);
        const rx = ux * ca + bx * sa;
        const ry = uy * ca + by * sa;
        const rz = uz * ca + bz * sa;
        let rad = cur.r;
        let tilt = 0;
        if (flute > 0) {
          const wave = 0.72 * Math.cos(4 * ang + 0.4) + 0.28 * Math.sin(3 * ang - 0.5);
          const dWave = -2.88 * Math.sin(4 * ang + 0.4) + 0.84 * Math.cos(3 * ang - 0.5);
          const rScale = 1 + flute * wave;
          rad = cur.r * rScale;
          tilt = -(flute * dWave) / Math.max(0.3, rScale);
        }
        const tx = -ux * sa + bx * ca;
        const ty = -uy * sa + by * ca;
        const tz = -uz * sa + bz * ca;
        this.addVertex(
          cur.x + rx * rad,
          cur.y + ry * rad,
          cur.z + rz * rad,
          rx + dx * slope + tx * tilt,
          ry + dy * slope + ty * tilt,
          rz + dz * slope + tz * tilt,
          isLeaf,
          cur.sway,
        );
      }
    }

    for (let r = 0; r < rings.length - 1; r++) {
      const aBase = baseVertex + r * sides;
      const bBase = baseVertex + (r + 1) * sides;
      for (let s = 0; s < sides; s++) {
        const sNext = (s + 1) % sides;
        this.tri(aBase + s, aBase + sNext, bBase + sNext);
        this.tri(aBase + s, bBase + sNext, bBase + s);
      }
    }

    if (closeBase) {
      const r0 = rings[0];
      if (r0) {
        const baseExt = Math.max(0.04, r0.r * 0.85);
        const baseIdx = this.addVertex(
          r0.x - firstDirX * baseExt,
          r0.y - firstDirY * baseExt,
          r0.z - firstDirZ * baseExt,
          -firstDirX,
          -firstDirY,
          -firstDirZ,
          isLeaf,
          r0.sway,
        );
        for (let s = 0; s < sides; s++) {
          this.tri(baseVertex + ((s + 1) % sides), baseVertex + s, baseIdx);
        }
      }
    }

    if (closeTip) {
      const last = rings[rings.length - 1];
      if (last) {
        const tipExt = Math.max(0.02, last.r * 1.45);
        const tipIdx = this.addVertex(
          last.x + lastDirX * tipExt,
          last.y + lastDirY * tipExt,
          last.z + lastDirZ * tipExt,
          lastDirX,
          lastDirY,
          lastDirZ,
          isLeaf,
          last.sway,
        );
        const lastBase = baseVertex + (rings.length - 1) * sides;
        for (let s = 0; s < sides; s++) {
          this.tri(lastBase + s, lastBase + ((s + 1) % sides), tipIdx);
        }
      }
    }
  }

  /**
   * Emits a welded subdivided icosphere canopy lobe with smooth 3D trigonometric organic
   * modulation and area-weighted smooth outward vertex normals.
   */
  addCanopyBlob(
    cx: number,
    cy: number,
    cz: number,
    rx: number,
    ry: number,
    rz: number,
    subdiv: 1 | 2,
    heightRef: number,
    seed: number,
  ): void {
    const tpl = getIcosphereTemplate(subdiv);
    const nVerts = tpl.dirs.length / 3;
    const vx = new Float32Array(nVerts);
    const vy = new Float32Array(nVerts);
    const vz = new Float32Array(nVerts);
    const sways = new Float32Array(nVerts);
    const p1 = hash01(seed, 11, 3) * TAU;
    const p2 = hash01(seed, 23, 7) * TAU;
    const p3 = hash01(seed, 37, 13) * TAU;

    for (let i = 0; i < nVerts; i++) {
      const d3 = i * 3;
      const ux = tpl.dirs[d3] ?? 0;
      const uy = tpl.dirs[d3 + 1] ?? 0;
      const uz = tpl.dirs[d3 + 2] ?? 0;
      const lobe =
        0.92 +
        0.08 * Math.sin(ux * 3.1 + p1) * Math.cos(uz * 2.9 + p2) +
        0.04 * Math.cos(uy * 3.6 - ux * 2.4 + p3);
      const pyRaw = cy + uy * ry * lobe;
      // Smooth soft-floor above 0.35 m without sharp flat-plane creases.
      const py = pyRaw < 0.45 ? 0.35 + Math.log1p(Math.exp((pyRaw - 0.35) * 4)) * 0.25 : pyRaw;
      vx[i] = cx + ux * rx * lobe;
      vy[i] = py;
      vz[i] = cz + uz * rz * lobe;
      sways[i] = Math.max(0.15, Math.min(1, (py / Math.max(1, heightRef)) ** 1.15));
    }

    this.emitSmoothHull(vx, vy, vz, sways, tpl.tris, 1);
  }

  /**
   * Emits a curved multi-ring drooping conifer bough tier with scalloped bough lobes and
   * smooth area-weighted outward normals across the entire hull.
   */
  addConeTier(
    cx: number,
    yBase: number,
    cz: number,
    radius: number,
    tierH: number,
    sides: number,
    heightRef: number,
    phase: number,
  ): void {
    const hRef = Math.max(1, heightRef);
    const ringSpecs: readonly [number, number, number, number][] = [
      // [yOffset, rScale, scallopAmp, sway] — curved rounded bough lip eliminates rim creases
      [tierH * 0.1, 0.34, 0.03, Math.max(0.15, Math.min(1, yBase / hRef))],
      [0, 0.86, 0.08, Math.max(0.15, Math.min(1, yBase / hRef))],
      [tierH * 0.04, 0.99, 0.09, Math.max(0.15, Math.min(1, (yBase + tierH * 0.04) / hRef))],
      [tierH * 0.08, 1.01, 0.09, Math.max(0.16, Math.min(1, (yBase + tierH * 0.08) / hRef))],
      [tierH * 0.14, 0.95, 0.08, Math.max(0.16, Math.min(1, (yBase + tierH * 0.14) / hRef))],
      [tierH * 0.45, 0.56, 0.05, Math.max(0.18, Math.min(1, (yBase + tierH * 0.45) / hRef))],
      [tierH * 0.82, 0.2, 0.02, Math.max(0.2, Math.min(1, (yBase + tierH * 0.82) / hRef))],
    ];
    const vx: number[] = [];
    const vy: number[] = [];
    const vz: number[] = [];
    const sways: number[] = [];
    const tris: number[] = [];

    for (let r = 0; r < ringSpecs.length; r++) {
      const spec = ringSpecs[r];
      if (!spec) continue;
      const [yOff, rScale, amp, sw] = spec;
      for (let s = 0; s < sides; s++) {
        const ang = (s / sides) * TAU;
        const rad = radius * rScale * (1 + amp * Math.cos(5 * ang + phase));
        vx.push(cx + Math.cos(ang) * rad);
        vy.push(yBase + yOff);
        vz.push(cz + Math.sin(ang) * rad);
        sways.push(sw);
      }
    }

    for (let r = 0; r < ringSpecs.length - 1; r++) {
      const aBase = r * sides;
      const bBase = (r + 1) * sides;
      for (let s = 0; s < sides; s++) {
        const sNext = (s + 1) % sides;
        tris.push(aBase + s, aBase + sNext, bBase + sNext);
        tris.push(aBase + s, bBase + sNext, bBase + s);
      }
    }

    const botIdx = vx.length;
    vx.push(cx);
    vy.push(yBase + tierH * 0.11);
    vz.push(cz);
    sways.push(ringSpecs[0]?.[3] ?? 0.15);
    for (let s = 0; s < sides; s++) {
      tris.push((s + 1) % sides, s, botIdx);
    }

    const tipIdx = vx.length;
    vx.push(cx);
    vy.push(yBase + tierH);
    vz.push(cz);
    sways.push(Math.max(0.2, Math.min(1, (yBase + tierH) / hRef)));
    const topBase = (ringSpecs.length - 1) * sides;
    for (let s = 0; s < sides; s++) {
      tris.push(topBase + s, topBase + ((s + 1) % sides), tipIdx);
    }

    this.emitSmoothHull(vx, vy, vz, sways, tris, 1);
  }
}
