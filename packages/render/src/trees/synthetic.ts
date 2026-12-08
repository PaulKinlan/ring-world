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

  addTaperedCylinder(
    x0: number,
    y0: number,
    z0: number,
    r0: number,
    x1: number,
    y1: number,
    z1: number,
    r1: number,
    sides: number,
    isLeaf: number,
    sway0: number,
    sway1: number,
  ): void {
    const dx = x1 - x0;
    const dy = y1 - y0;
    const dz = z1 - z0;
    const len = Math.max(1e-4, Math.hypot(dx, dy, dz));
    const ax = dx / len;
    const ay = dy / len;
    const az = dz / len;
    const refX = Math.abs(ay) < 0.9 ? 0 : 1;
    const refY = Math.abs(ay) < 0.9 ? 1 : 0;
    let tx = refY * az;
    let ty = -refX * az;
    let tz = refX * ay - refY * ax;
    const tLen = Math.max(1e-4, Math.hypot(tx, ty, tz));
    tx /= tLen;
    ty /= tLen;
    tz /= tLen;
    const bx = ay * tz - az * ty;
    const by = az * tx - ax * tz;
    const bz = ax * ty - ay * tx;

    const slope = (r0 - r1) / len;
    const base = this.pos.length / 3;
    for (let s = 0; s < sides; s++) {
      const ang = (s / sides) * TAU;
      const ca = Math.cos(ang);
      const sa = Math.sin(ang);
      const rx = tx * ca + bx * sa;
      const ry = ty * ca + by * sa;
      const rz = tz * ca + bz * sa;
      const nx = rx + ax * slope;
      const ny = ry + ay * slope;
      const nz = rz + az * slope;
      this.addVertex(x0 + rx * r0, y0 + ry * r0, z0 + rz * r0, nx, ny, nz, isLeaf, sway0);
      this.addVertex(x1 + rx * r1, y1 + ry * r1, z1 + rz * r1, nx, ny, nz, isLeaf, sway1);
    }
    for (let s = 0; s < sides; s++) {
      const sNext = (s + 1) % sides;
      const b0 = base + s * 2;
      const t0 = b0 + 1;
      const b1 = base + sNext * 2;
      const t1 = b1 + 1;
      this.tri(b0, b1, t0);
      this.tri(b1, t1, t0);
    }
    if (r1 > 1e-4) {
      const tip = this.addVertex(x1, y1, z1, ax, ay, az, isLeaf, sway1);
      for (let s = 0; s < sides; s++) {
        const sNext = (s + 1) % sides;
        this.tri(base + s * 2 + 1, base + sNext * 2 + 1, tip);
      }
    }
  }

  addCanopyBlob(
    cx: number,
    cy: number,
    cz: number,
    rx: number,
    ry: number,
    rz: number,
    segs: number,
    rings: number,
    heightRef: number,
    seed: number,
  ): void {
    const start = this.pos.length / 3;
    for (let r = 0; r <= rings; r++) {
      const v = r / rings;
      const phi = (v - 0.5) * Math.PI;
      const cp = Math.cos(phi);
      const sp = Math.sin(phi);
      for (let s = 0; s < segs; s++) {
        const ang = (s / segs) * TAU;
        const ca = Math.cos(ang);
        const sa = Math.sin(ang);
        const jitter = r === 0 || r === rings ? 1 : 0.84 + 0.3 * hash01(seed + r * 31, s * 17, 9);
        const lx = cp * ca * rx * jitter;
        const ly = sp * ry * jitter;
        const lz = cp * sa * rz * jitter;
        const py = Math.max(0.4, cy + ly);
        const sway = Math.max(0.15, Math.min(1, (py / Math.max(1, heightRef)) ** 1.15));
        this.addVertex(
          cx + lx,
          py,
          cz + lz,
          (cp * ca) / rx,
          (sp + 0.25) / ry,
          (cp * sa) / rz,
          1,
          sway,
        );
      }
    }
    for (let r = 0; r < rings; r++) {
      const row0 = start + r * segs;
      const row1 = start + (r + 1) * segs;
      for (let s = 0; s < segs; s++) {
        const sn = (s + 1) % segs;
        this.tri(row0 + s, row1 + s, row0 + sn);
        this.tri(row0 + sn, row1 + s, row1 + sn);
      }
    }
  }

  addConeTier(
    cx: number,
    yBase: number,
    cz: number,
    radius: number,
    tierH: number,
    sides: number,
    heightRef: number,
  ): void {
    const sway0 = Math.max(0.15, Math.min(1, yBase / Math.max(1, heightRef)));
    const sway1 = Math.max(0.2, Math.min(1, (yBase + tierH) / Math.max(1, heightRef)));
    this.addTaperedCylinder(
      cx,
      yBase,
      cz,
      radius,
      cx,
      yBase + tierH,
      cz,
      0.08,
      sides,
      1,
      sway0,
      sway1,
    );
    const bot = this.addVertex(cx, yBase, cz, 0, -1, 0, 1, sway0);
    const ringStart = this.pos.length / 3;
    for (let s = 0; s < sides; s++) {
      const ang = (s / sides) * TAU;
      this.addVertex(
        cx + Math.cos(ang) * radius,
        yBase,
        cz + Math.sin(ang) * radius,
        0,
        -1,
        0,
        1,
        sway0,
      );
    }
    for (let s = 0; s < sides; s++) {
      this.tri(bot, ringStart + s, ringStart + ((s + 1) % sides));
    }
  }
}

function buildTreeLod(
  b: MeshBuilder,
  crown: PlantCrown,
  heightM: number,
  seed: number,
  simple: boolean,
): void {
  const trunkSides = simple ? 5 : 8;
  const trunkBaseR = heightM * (crown === 'column' ? 0.036 : 0.044);
  const leanX = (hash01(seed, 1, 2) - 0.5) * heightM * 0.06;
  const leanZ = (hash01(seed, 3, 4) - 0.5) * heightM * 0.06;
  const trunkTopY =
    crown === 'cone' ? heightM * 0.88 : crown === 'umbrella' ? heightM * 0.72 : heightM * 0.62;
  const midX = leanX * 0.45;
  const midZ = leanZ * 0.45;
  b.addTaperedCylinder(
    0,
    0,
    0,
    trunkBaseR,
    midX,
    trunkTopY * 0.5,
    midZ,
    trunkBaseR * 0.68,
    trunkSides,
    0,
    0,
    0.25,
  );
  b.addTaperedCylinder(
    midX,
    trunkTopY * 0.5,
    midZ,
    trunkBaseR * 0.68,
    leanX,
    trunkTopY,
    leanZ,
    trunkBaseR * 0.24,
    Math.max(4, trunkSides - 1),
    0,
    0.25,
    0.6,
  );

  if (crown === 'cone') {
    const tiers = simple ? 3 : 6;
    const sides = simple ? 6 : 9;
    const baseR = heightM * 0.27;
    for (let t = 0; t < tiers; t++) {
      const f = t / tiers;
      const y = heightM * (0.2 + f * 0.64);
      const r = baseR * (1 - f * 0.78) * (0.92 + 0.16 * hash01(seed, t, 11));
      const th = (heightM / tiers) * 1.48;
      b.addConeTier(leanX * f, y, leanZ * f, r, th, sides, heightM);
    }
    return;
  }

  if (crown === 'umbrella') {
    const branches = simple ? 3 : 5;
    for (let i = 0; i < branches; i++) {
      const ang = (i / branches) * TAU + hash01(seed, i, 21) * 0.5;
      const reach = heightM * (0.26 + 0.12 * hash01(seed, i, 22));
      const bx = leanX + Math.cos(ang) * reach;
      const bz = leanZ + Math.sin(ang) * reach;
      const by = heightM * (0.76 + 0.1 * hash01(seed, i, 23));
      b.addTaperedCylinder(
        leanX,
        trunkTopY * 0.84,
        leanZ,
        trunkBaseR * 0.34,
        bx,
        by,
        bz,
        trunkBaseR * 0.12,
        4,
        0,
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
        simple ? 6 : 9,
        simple ? 3 : 4,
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
      simple ? 6 : 10,
      simple ? 3 : 4,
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
        simple ? 6 : 8,
        simple ? 3 : 4,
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
      b.addTaperedCylinder(
        leanX,
        trunkTopY * 0.78,
        leanZ,
        trunkBaseR * 0.36,
        bx,
        by,
        bz,
        trunkBaseR * 0.12,
        4,
        0,
        0.42,
        0.76,
      );
    }
    const r = heightM * (0.19 + 0.06 * hash01(seed, i, 34));
    b.addCanopyBlob(
      bx,
      by,
      bz,
      r,
      r * 0.84 * droop,
      r,
      simple ? 6 : 8,
      simple ? 3 : 4,
      heightM,
      seed + i * 97,
    );
  }
  b.addCanopyBlob(
    leanX,
    heightM * 0.78,
    leanZ,
    heightM * 0.25,
    heightM * 0.21 * droop,
    heightM * 0.25,
    simple ? 6 : 9,
    simple ? 3 : 4,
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
