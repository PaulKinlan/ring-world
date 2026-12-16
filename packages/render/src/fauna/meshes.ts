// High-detail procedural organic & industrial multi-LOD triangle meshes for all 5 ring-native
// fauna body plans (`render-fauna-meshes-v2`, #5228, `?flags=fauna`).
//
// Builds smooth-normal welded spline lofts, cambered airfoils, sculpted ellipsoids, and beveled
// armor/chassis plates in camera-tangent space (`+x` forward, `+y` right, `+z` up, normalized to
// `bodyLength ≈ 1.0`, grounded feet at `z = 0` for `grazer` & `burrower`) with:
//   - verified outward CW winding (`frontFace: 'cw'`)
//   - area-weighted smooth vertex normals with configurable crease-angle hard-edge splits
//   - baked per-vertex ambient occlusion (sky hemisphere + joint/crevice occluders)
//   - body-space `(u, v)` coordinates and anatomical `FAUNA_MATERIAL_ID` regions (`0..7`)
//   - 3 detail levels per species (`LOD0: 1,200–2,800 tris`, `LOD1: ~450`, `LOD2: ~150`)

import { buildBurrower } from './meshes/burrower.ts';
import { buildConstruct } from './meshes/construct.ts';
import { buildGlider } from './meshes/glider.ts';
import { buildGrazer } from './meshes/grazer.ts';
import { SculptMeshBuilder } from './meshes/sculpt-builder.ts';
import { buildShoaler } from './meshes/shoaler.ts';
import {
  FAUNA_BODY_PLANS,
  FAUNA_LOD_COUNT,
  type FaunaLodLevel,
  type FaunaMeshAtlas,
  type FaunaMeshRange,
} from './types.ts';

const BUILDERS: readonly ((b: SculptMeshBuilder, lod: FaunaLodLevel) => void)[] = [
  buildGrazer,
  buildGlider,
  buildShoaler,
  buildBurrower,
  buildConstruct,
];

let cachedAtlas: FaunaMeshAtlas | null = null;

/**
 * Builds (and caches) the shared multi-LOD indexed vertex/index atlas covering all 5 ring-native
 * fauna body plans (`LOD0: 1,200–2,800 tris/species`, `LOD1: ~450`, `LOD2: ~150`) with welded
 * smooth normals, crease splits, baked vertex AO, body UVs, and anatomical material regions.
 */
export function buildAllFaunaMeshes(): FaunaMeshAtlas {
  if (cachedAtlas) return cachedAtlas;
  const builder = new SculptMeshBuilder();
  const ranges: FaunaMeshRange[] = [];
  const lodRanges: [FaunaMeshRange, FaunaMeshRange, FaunaMeshRange][] = [];

  for (let planId = 0; planId < FAUNA_BODY_PLANS.length; planId++) {
    const fn = BUILDERS[planId];
    if (!fn) throw new Error(`missing fauna mesh builder for planId=${planId}`);

    const planLods: FaunaMeshRange[] = [];
    for (let lod = 0; lod < FAUNA_LOD_COUNT; lod++) {
      const startVert = builder.vertexCount;
      const firstIndex = builder.indexCount;
      fn(builder, lod as FaunaLodLevel);
      const endVert = builder.vertexCount;
      const endIndex = builder.indexCount;
      planLods.push({
        planId,
        lod: lod as FaunaLodLevel,
        firstIndex,
        indexCount: endIndex - firstIndex,
        baseVertex: 0,
        vertexCount: endVert - startVert,
      });
    }
    const tuple = planLods as [FaunaMeshRange, FaunaMeshRange, FaunaMeshRange];
    lodRanges.push(tuple);
    ranges.push(tuple[0]);
  }

  cachedAtlas = {
    vertices: new Float32Array(builder.verts),
    indices: new Uint32Array(builder.indices),
    ranges,
    lodRanges,
  };
  return cachedAtlas;
}
