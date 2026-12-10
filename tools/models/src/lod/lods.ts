import { MODEL_LIMITS, MODEL_LOD_COUNT, type ModelKind, type SourceMesh } from '@arcward/core';
import { simplifyMeshDetailed } from './simplify.ts';

export type ModelLods = [SourceMesh, SourceMesh, SourceMesh];

/**
 * Builds the three levels of detail of a model, finest first, each at or under the triangle
 * ceiling `MODEL_LIMITS[kind].maxTrianglesPerLod` sets for its level. Each level is simplified
 * from the one before, and all three share the input's vertex arrays, so the import tool can
 * write one vertex buffer and three index ranges. A level already under its ceiling is kept
 * as it is. Throws if a level cannot be brought under its ceiling.
 */
export function buildLods(mesh: SourceMesh, kind: ModelKind): ModelLods {
  if (typeof kind !== 'string' || !Object.hasOwn(MODEL_LIMITS, kind)) {
    throw new RangeError(`buildLods: unknown model kind '${String(kind)}'`);
  }
  const ceilings = MODEL_LIMITS[kind].maxTrianglesPerLod;
  const lods: SourceMesh[] = [];
  let prev = mesh;
  for (let level = 0; level < MODEL_LOD_COUNT; level++) {
    const ceiling = ceilings[level] as number;
    const r = simplifyMeshDetailed(prev, ceiling);
    if (r.triangles > ceiling) {
      throw new Error(
        `${kind} level of detail ${level}: could not simplify ${prev.indices.length / 3} triangles to the ceiling of ${ceiling} (reached ${r.triangles})`,
      );
    }
    lods.push(r.mesh);
    prev = r.mesh;
  }
  return lods as ModelLods;
}
