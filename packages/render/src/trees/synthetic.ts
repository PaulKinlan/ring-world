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
import { hash01, hashU32, MeshBuilder, type SplineRing, TAU } from './synthetic-geom.ts';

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
