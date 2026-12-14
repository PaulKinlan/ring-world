// Deterministic synthetic TreeMesh and level-2 PlantTile builders for the render-trees workbench,
// WebGPU browser tests, and offline verification without importing @arcward/worldgen (layer 6 rule).
// Meshes use right-handed Y-up coordinates, origin at trunk base (y = 0, attrs.y = 0), unit outward
// normals, strict outward CCW triangle winding, and dual LOD buffers (lods[0] full, lods[1] simple).
import { type PlantCrown, plantSpecies } from '@arcward/content';
import {
  floorMod,
  PLANT_FIELD,
  PLANT_INSTANCE_FLOATS,
  PLANT_TILE_LEVEL,
  type PlantTile,
  type RingKey,
  type RingSpec,
  type TileKey,
  TREE_VARIANTS,
  type TreeMesh,
  tileEdgeM,
  tilesAround,
} from '@arcward/core';
import { syntheticHeightAt, syntheticMaterial } from '../terrain/synthetic.ts';

const TAU = Math.PI * 2;

function hashU32(a: number, b: number, c: number): number {
  let h =
    (Math.imul(a | 0, 374761393) + Math.imul(b | 0, 668265263) + Math.imul(c | 0, 2147483647)) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return (h ^ (h >>> 16)) >>> 0;
}

function hash01(a: number, b: number, c: number): number {
  return hashU32(a, b, c) / 4294967296;
}

interface SplineRing {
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

class MeshBuilder {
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
        1 +
        0.13 * Math.sin(ux * 3.1 + p1) * Math.cos(uz * 2.9 + p2) +
        0.07 * Math.cos(uy * 3.6 - ux * 2.4 + p3);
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

function buildTreeLod(
  b: MeshBuilder,
  crown: PlantCrown,
  heightM: number,
  seed: number,
  simple: boolean,
): void {
  const trunkSides = simple ? 6 : 10;
  const branchSides = simple ? 4 : 6;
  const canopySubdiv: 1 | 2 = simple ? 1 : 2;
  const trunkBaseR = heightM * (crown === 'column' ? 0.036 : 0.044);
  const leanX = (hash01(seed, 1, 2) - 0.5) * heightM * 0.06;
  const leanZ = (hash01(seed, 3, 4) - 0.5) * heightM * 0.06;
  const trunkTopY =
    crown === 'cone' ? heightM * 0.88 : crown === 'umbrella' ? heightM * 0.72 : heightM * 0.62;

  const trunkFracs = [0, 0.24, 0.5, 0.76, 1] as const;
  const trunkRings: SplineRing[] = [
    {
      x: 0,
      y: -0.22,
      z: 0,
      r: trunkBaseR * 1.44,
      sway: 0,
      fluteAmp: 0.16,
    },
  ];
  for (let i = 0; i < trunkFracs.length; i++) {
    const f = trunkFracs[i] ?? 0;
    const curve = f * (0.65 + 0.35 * f);
    const taper = 1 - 0.76 * f ** 0.85;
    trunkRings.push({
      x: leanX * curve,
      y: trunkTopY * f,
      z: leanZ * curve,
      r: trunkBaseR * (i === 0 ? 1.3 : Math.max(0.24, taper)),
      sway: i === 0 ? 0 : 0.6 * f ** 1.25,
      ...(i === 0 ? { fluteAmp: 0.14 } : i === 1 ? { fluteAmp: 0.05 } : {}),
    });
  }
  b.addSplineTube(trunkRings, trunkSides, 0, true, true);

  if (crown === 'cone') {
    const tiers = simple ? 3 : 6;
    const sides = simple ? 8 : 12;
    const baseR = heightM * 0.27;
    for (let t = 0; t < tiers; t++) {
      const f = t / tiers;
      const y = heightM * (0.2 + f * 0.64);
      const r = baseR * (1 - f * 0.78) * (0.92 + 0.16 * hash01(seed, t, 11));
      const th = (heightM / tiers) * 1.48;
      const curve = f * (0.65 + 0.35 * f);
      b.addConeTier(
        leanX * curve,
        y,
        leanZ * curve,
        r,
        th,
        sides,
        heightM,
        hash01(seed, t, 19) * TAU,
      );
    }
    return;
  }

  const emitCurvedBranch = (
    sx: number,
    sy: number,
    sz: number,
    ex: number,
    ey: number,
    ez: number,
    r0: number,
    r1: number,
    liftY: number,
    sway0: number,
    sway1: number,
  ): void => {
    const branchRings: SplineRing[] = [];
    for (let step = 0; step <= 3; step++) {
      const t = step / 3;
      const arc = Math.sin(t * Math.PI) * liftY;
      branchRings.push({
        x: sx + (ex - sx) * t,
        y: sy + (ey - sy) * t + arc,
        z: sz + (ez - sz) * t,
        r: r0 + (r1 - r0) * t ** 0.85,
        sway: sway0 + (sway1 - sway0) * t,
      });
    }
    b.addSplineTube(branchRings, branchSides, 0, true, true);
  };

  if (crown === 'umbrella') {
    const branches = simple ? 3 : 5;
    for (let i = 0; i < branches; i++) {
      const ang = (i / branches) * TAU + hash01(seed, i, 21) * 0.5;
      const reach = heightM * (0.26 + 0.12 * hash01(seed, i, 22));
      const bx = leanX + Math.cos(ang) * reach;
      const bz = leanZ + Math.sin(ang) * reach;
      const by = heightM * (0.76 + 0.1 * hash01(seed, i, 23));
      emitCurvedBranch(
        leanX * 0.84,
        trunkTopY * 0.84,
        leanZ * 0.84,
        bx,
        by,
        bz,
        trunkBaseR * 0.36,
        trunkBaseR * 0.13,
        heightM * 0.045,
        0.45,
        0.8,
      );
      b.addCanopyBlob(
        bx,
        by + heightM * 0.05,
        bz,
        heightM * 0.24,
        heightM * 0.085,
        heightM * 0.24,
        canopySubdiv,
        heightM,
        seed + i * 71,
      );
    }
    b.addCanopyBlob(
      leanX,
      heightM * 0.86,
      leanZ,
      heightM * 0.34,
      heightM * 0.11,
      heightM * 0.34,
      canopySubdiv,
      heightM,
      seed + 503,
    );
    return;
  }

  if (crown === 'column') {
    const blobs = simple ? 3 : 5;
    for (let i = 0; i < blobs; i++) {
      const f = i / Math.max(1, blobs - 1);
      const y = heightM * (0.3 + f * 0.58);
      const r = heightM * (0.145 * Math.sin(f * Math.PI * 0.85 + 0.25));
      b.addCanopyBlob(
        leanX * f,
        y,
        leanZ * f,
        r,
        heightM * 0.16,
        r,
        canopySubdiv,
        heightM,
        seed + i * 43,
      );
    }
    return;
  }

  // 'round' and 'weeping' broadleaf silhouettes.
  const droop = crown === 'weeping' ? 1.38 : 1.0;
  const lobes = simple ? 3 : 7;
  for (let i = 0; i < lobes; i++) {
    const ang = (i / lobes) * TAU + hash01(seed, i, 31) * 0.6;
    const reach = heightM * (0.16 + 0.14 * hash01(seed, i, 32));
    const bx = leanX + Math.cos(ang) * reach;
    const bz = leanZ + Math.sin(ang) * reach;
    const by = heightM * (0.58 + 0.2 * hash01(seed, i, 33));
    if (!simple) {
      emitCurvedBranch(
        leanX * 0.78,
        trunkTopY * 0.78,
        leanZ * 0.78,
        bx,
        by,
        bz,
        trunkBaseR * 0.36,
        trunkBaseR * 0.13,
        crown === 'weeping' ? heightM * 0.055 : heightM * 0.03,
        0.42,
        0.76,
      );
    }
    const r = heightM * (0.19 + 0.06 * hash01(seed, i, 34));
    b.addCanopyBlob(bx, by, bz, r, r * 0.84 * droop, r, canopySubdiv, heightM, seed + i * 97);
  }
  b.addCanopyBlob(
    leanX,
    heightM * 0.78,
    leanZ,
    heightM * 0.25,
    heightM * 0.21 * droop,
    heightM * 0.25,
    canopySubdiv,
    heightM,
    seed + 701,
  );
}

/** Builds a deterministic procedural stand-in `TreeMesh` matching the `@arcward/content` species style. */
export function generateSyntheticTreeMesh(
  ringSeed: bigint,
  speciesIndex: number,
  variant: number,
): TreeMesh {
  const list = plantSpecies();
  const sp = list[speciesIndex];
  const crown: PlantCrown = sp?.kind === 'tree' ? sp.shape.crown : 'round';
  const [minH, maxH] = sp ? sp.heightM : ([14, 24] as const);
  const seed = hashU32(Number(ringSeed & 0xffffffffn), speciesIndex, variant % TREE_VARIANTS);
  const targetH = minH + (maxH - minH) * (0.2 + 0.6 * hash01(seed, 5, 6));

  const b = new MeshBuilder();
  buildTreeLod(b, crown, targetH, seed, false);
  const lod0Count = b.idx.length;
  buildTreeLod(b, crown, targetH, seed, true);
  const lod1Count = b.idx.length - lod0Count;

  let maxY = 0.1;
  let maxR = 0.1;
  for (let i = 0; i < b.pos.length; i += 3) {
    const x = b.pos[i] ?? 0;
    const y = b.pos[i + 1] ?? 0;
    const z = b.pos[i + 2] ?? 0;
    if (y > maxY) maxY = y;
    const r = Math.hypot(x, z);
    if (r > maxR) maxR = r;
  }

  return {
    species: speciesIndex,
    variant: floorMod(variant, TREE_VARIANTS),
    positions: new Float32Array(b.pos),
    normals: new Float32Array(b.norm),
    attrs: new Float32Array(b.attr),
    indices: new Uint32Array(b.idx),
    lods: [
      { first: 0, count: lod0Count },
      { first: lod0Count, count: lod1Count },
    ],
    heightM: maxY,
    radiusM: maxR,
  };
}

/** Active tree species palette subsets for showcasing two visually distinct workbench presets. */
export type SyntheticForestBiome = 'redwold' | 'frost';

function biomeTreeIndices(biome: SyntheticForestBiome): number[] {
  const list = plantSpecies();
  const preferred =
    biome === 'frost'
      ? ['frost-larch', 'glacier-cone', 'mirror-willow']
      : ['crimson-dome', 'ember-parasol', 'sunburst-crown'];
  const indices: number[] = [];
  for (const id of preferred) {
    const idx = list.findIndex((s) => s.id === id && s.kind === 'tree');
    if (idx >= 0) indices.push(idx);
  }
  if (indices.length > 0) return indices;
  return list
    .map((s, i) => (s.kind === 'tree' ? i : -1))
    .filter((i) => i >= 0)
    .slice(0, 3);
}

/**
 * Generates a deterministic rank-sorted level-2 (256 m) synthetic `PlantTile` planted onto
 * `syntheticHeightAt(ring, ...)` with natural clearings and realistic forest density.
 */
export function generateSyntheticPlantTile(
  ring: RingSpec,
  ringKey: RingKey,
  key: TileKey,
  biome: SyntheticForestBiome = 'redwold',
  densityMultiplier = 1,
): PlantTile {
  const edgeM = tileEdgeM(PLANT_TILE_LEVEL);
  const nAround = tilesAround(PLANT_TILE_LEVEL, ring.circumferenceM);
  const wrappedTs = floorMod(key.ts, nAround);
  const baseTs0 = wrappedTs * (1 << PLANT_TILE_LEVEL);
  const baseU = key.tu * edgeM;
  const halfW = ring.widthM * 0.5;
  const speciesChoices = biomeTreeIndices(biome);
  const seed32 = Number(ring.seed & 0xffffffffn) ^ (biome === 'frost' ? 0x517cc1b7 : 0x1b873593);

  const cellM = 8; // 32 x 32 = 1024 candidate slots per 256 m tile (~350-550 trees in dense woodland)
  const cells = edgeM / cellM;
  const acceptProb = Math.min(0.95, 0.56 * Math.max(0.05, densityMultiplier));

  const cands: {
    rank: number;
    ds: number;
    du: number;
    h: number;
    yaw: number;
    scale: number;
    species: number;
    variant: number;
    tint: number;
  }[] = [];

  for (let cy = 0; cy < cells; cy++) {
    const gy = key.tu * cells + cy;
    for (let cx = 0; cx < cells; cx++) {
      const gx = wrappedTs * cells + cx;
      const h0 = hashU32(seed32, gx, gy);
      const ds = cx * cellM + 0.6 + ((h0 & 0xffff) / 65536) * (cellM - 1.2);
      const du = cy * cellM + 0.6 + (((h0 >>> 16) & 0xffff) / 65536) * (cellM - 1.2);
      const u = baseU + du;
      if (Math.abs(u) >= halfW - 4) continue;

      // Broad organic clearings so forests form readable groves from 200 m to 2 km up.
      const grove =
        0.55 + 0.28 * Math.sin(gx * 0.095 + gy * 0.062) + 0.22 * Math.cos(gx * 0.053 - gy * 0.118);
      const uAccept = hash01(seed32 ^ 0x9e3779b9, gx, gy);
      if (uAccept > acceptProb * Math.max(0, grove)) continue;

      const h = syntheticHeightAt(ring, baseTs0, ds, u, 0);
      const hx = syntheticHeightAt(ring, baseTs0, ds + 2, u, 0);
      const hu = syntheticHeightAt(ring, baseTs0, ds, u + 2, 0);
      const slope = Math.hypot((hx - h) * 0.5, (hu - h) * 0.5);
      const mat = syntheticMaterial(h, slope);
      if (mat === 0 || slope > 0.52) continue;
      if (biome === 'redwold' && h > 340) continue;

      const h1 = hashU32(seed32 ^ 0x85ebca6b, gx, gy);
      const h2 = hashU32(seed32 ^ 0xc2b2ae35, gx, gy);
      cands.push({
        rank: hashU32(seed32 ^ 0x27d4eb2f, gx, gy),
        ds,
        du,
        h: h - 0.25, // slight root sink prevents uphill root gaps on steeper slopes
        yaw: ((h1 & 0xffff) / 65536) * TAU,
        scale: 0.72 + ((h1 >>> 16) / 65536) * 0.52,
        species: speciesChoices[h2 % speciesChoices.length] ?? 0,
        variant: (h2 >>> 8) & (TREE_VARIANTS - 1),
        tint: ((h2 >>> 16) & 0xffff) / 65535,
      });
    }
  }

  cands.sort((a, b) => a.rank - b.rank);
  const count = cands.length;
  const instances = new Float32Array(count * PLANT_INSTANCE_FLOATS);
  for (let i = 0; i < count; i++) {
    const c = cands[i];
    if (!c) continue;
    const o = i * PLANT_INSTANCE_FLOATS;
    instances[o + PLANT_FIELD.ds] = c.ds;
    instances[o + PLANT_FIELD.du] = c.du;
    instances[o + PLANT_FIELD.h] = c.h;
    instances[o + PLANT_FIELD.yaw] = c.yaw;
    instances[o + PLANT_FIELD.scale] = c.scale;
    instances[o + PLANT_FIELD.species] = c.species;
    instances[o + PLANT_FIELD.variant] = c.variant;
    instances[o + PLANT_FIELD.tint] = c.tint;
  }

  return {
    key: { level: PLANT_TILE_LEVEL, ts: wrappedTs, tu: key.tu },
    ringKey,
    count,
    instances,
  };
}
