// Shared 65 x 65 CDLOD terrain tile mesh with edge skirts on all four sides.
//
// Winding matches render-pass-conventions.md #3 (`frontFace: 'cw'` in the camera-relative
// left-handed mirrored frame):
// - Surface triangles have (v1 - v0) x (v2 - v0) pointing +z (up toward axis).
// - Skirt triangles have outward-pointing normals (-u south, +u north, -s west, +s east).
// - Quads split along the (i, j) -> (i+1, j+1) diagonal so Strugar's CDLOD morph collapses
//   every 2x2 fine block cleanly into the exact two triangles of its coarse parent quad.
import { TILE_QUADS } from '@arcward/core';

/** Floats per mesh vertex: [gridX (0..64), gridY (0..64), skirtFlag (0 or 1), pad]. */
export const GRID_VERTEX_STRIDE_FLOATS = 4;
export const GRID_VERTEX_STRIDE_BYTES = GRID_VERTEX_STRIDE_FLOATS * 4;

export interface TerrainGridMesh {
  vertices: Float32Array;
  indices: Uint16Array;
  vertexCount: number;
  indexCount: number;
}

export function buildTerrainGridMesh(quads = TILE_QUADS): TerrainGridMesh {
  if (!Number.isInteger(quads) || quads < 1) {
    throw new RangeError(`buildTerrainGridMesh: expected positive integer quads, got ${quads}`);
  }
  const vertsPerSide = quads + 1;
  const surfaceVerts = vertsPerSide * vertsPerSide;
  const skirtVerts = 4 * vertsPerSide;
  const vertexCount = surfaceVerts + skirtVerts;
  if (vertexCount > 0xffff) {
    throw new RangeError(
      `buildTerrainGridMesh: quads=${quads} requires ${vertexCount} vertices (> Uint16 max 65535)`,
    );
  }

  const vertices = new Float32Array(vertexCount * GRID_VERTEX_STRIDE_FLOATS);
  let v = 0;
  const pushVertex = (gx: number, gy: number, skirt: number): number => {
    const idx = v++;
    const o = idx * GRID_VERTEX_STRIDE_FLOATS;
    vertices[o] = gx;
    vertices[o + 1] = gy;
    vertices[o + 2] = skirt;
    vertices[o + 3] = 0;
    return idx;
  };

  // Surface grid: row-major along s (i) then u (j).
  for (let j = 0; j <= quads; j++) {
    for (let i = 0; i <= quads; i++) {
      pushVertex(i, j, 0);
    }
  }

  // Skirt vertices along the 4 edges (South j=0, North j=quads, West i=0, East i=quads).
  const southStart = v;
  for (let i = 0; i <= quads; i++) pushVertex(i, 0, 1);
  const northStart = v;
  for (let i = 0; i <= quads; i++) pushVertex(i, quads, 1);
  const westStart = v;
  for (let j = 0; j <= quads; j++) pushVertex(0, j, 1);
  const eastStart = v;
  for (let j = 0; j <= quads; j++) pushVertex(quads, j, 1);

  const surfaceIndices = quads * quads * 6;
  const skirtIndices = 4 * quads * 6;
  const indices = new Uint16Array(surfaceIndices + skirtIndices);
  let k = 0;

  // Surface triangles: diagonal (v00, v11), both pointing +z.
  // Emit in 8-quad-wide vertical strips (9 vertices per strip row) so every quad re-uses its
  // top-edge vertices from the GPU post-transform vertex cache (~1.12x vs ~2.0x ACMR, #5834).
  const stripQuads = 8;
  for (let i0 = 0; i0 < quads; i0 += stripQuads) {
    const iEnd = Math.min(quads, i0 + stripQuads);
    for (let j = 0; j < quads; j++) {
      const row = j * vertsPerSide;
      for (let i = i0; i < iEnd; i++) {
        const v00 = row + i;
        const v10 = v00 + 1;
        const v01 = v00 + vertsPerSide;
        const v11 = v01 + 1;
        indices[k++] = v00;
        indices[k++] = v10;
        indices[k++] = v11;
        indices[k++] = v00;
        indices[k++] = v11;
        indices[k++] = v01;
      }
    }
  }

  // South skirt (j = 0, outward normal -u): (T0, B0, T1) and (T1, B0, B1).
  for (let i = 0; i < quads; i++) {
    const t0 = i;
    const t1 = i + 1;
    const b0 = southStart + i;
    const b1 = southStart + i + 1;
    indices[k++] = t0;
    indices[k++] = b0;
    indices[k++] = t1;
    indices[k++] = t1;
    indices[k++] = b0;
    indices[k++] = b1;
  }

  // North skirt (j = quads, outward normal +u): (T0, T1, B0) and (T1, B1, B0).
  const topRow = quads * vertsPerSide;
  for (let i = 0; i < quads; i++) {
    const t0 = topRow + i;
    const t1 = topRow + i + 1;
    const b0 = northStart + i;
    const b1 = northStart + i + 1;
    indices[k++] = t0;
    indices[k++] = t1;
    indices[k++] = b0;
    indices[k++] = t1;
    indices[k++] = b1;
    indices[k++] = b0;
  }

  // West skirt (i = 0, outward normal -s): (T0, T1, B0) and (T1, B1, B0).
  for (let j = 0; j < quads; j++) {
    const t0 = j * vertsPerSide;
    const t1 = (j + 1) * vertsPerSide;
    const b0 = westStart + j;
    const b1 = westStart + j + 1;
    indices[k++] = t0;
    indices[k++] = t1;
    indices[k++] = b0;
    indices[k++] = t1;
    indices[k++] = b1;
    indices[k++] = b0;
  }

  // East skirt (i = quads, outward normal +s): (T0, B0, T1) and (T1, B0, B1).
  for (let j = 0; j < quads; j++) {
    const t0 = j * vertsPerSide + quads;
    const t1 = (j + 1) * vertsPerSide + quads;
    const b0 = eastStart + j;
    const b1 = eastStart + j + 1;
    indices[k++] = t0;
    indices[k++] = b0;
    indices[k++] = t1;
    indices[k++] = t1;
    indices[k++] = b0;
    indices[k++] = b1;
  }

  return {
    vertices,
    indices,
    vertexCount,
    indexCount: k,
  };
}

/**
 * Builds a coarse stride-`step` uint16 index buffer (default `step = 2` -> 33x33 grid + skirts,
 * 2,304 triangles vs 8,704) referencing the same shared 65x65 vertex buffer for distant tiles.
 */
export function buildTerrainCoarseIndices(quads = TILE_QUADS, step = 2): Uint16Array {
  if (!Number.isInteger(quads) || quads < 1) {
    throw new RangeError(
      `buildTerrainCoarseIndices: expected positive integer quads, got ${quads}`,
    );
  }
  if (!Number.isInteger(step) || step < 1 || step > quads || quads % step !== 0) {
    throw new RangeError(
      `buildTerrainCoarseIndices: step (${step}) must be a positive integer divisor of quads (${quads})`,
    );
  }
  const vertsPerSide = quads + 1;
  const surfaceVerts = vertsPerSide * vertsPerSide;
  const vertexCount = surfaceVerts + 4 * vertsPerSide;
  if (vertexCount > 0xffff) {
    throw new RangeError(
      `buildTerrainCoarseIndices: quads=${quads} requires ${vertexCount} vertices (> Uint16 max 65535)`,
    );
  }
  const southStart = surfaceVerts;
  const northStart = southStart + vertsPerSide;
  const westStart = northStart + vertsPerSide;
  const eastStart = westStart + vertsPerSide;

  const coarseQuads = Math.floor(quads / step);
  const indices = new Uint16Array((coarseQuads * coarseQuads * 2 + 4 * coarseQuads * 2) * 3);
  let k = 0;

  // Cache-blocked 8-coarse-quad strips keep row stride at 9 vertices inside the GPU PTVC (#5834).
  const coarseStripSpan = 8 * step;
  for (let i0 = 0; i0 < quads; i0 += coarseStripSpan) {
    const iEnd = Math.min(quads, i0 + coarseStripSpan);
    for (let j = 0; j < quads; j += step) {
      const row = j * vertsPerSide;
      for (let i = i0; i < iEnd; i += step) {
        const v00 = row + i;
        const v10 = v00 + step;
        const v01 = v00 + step * vertsPerSide;
        const v11 = v01 + step;
        indices[k++] = v00;
        indices[k++] = v10;
        indices[k++] = v11;
        indices[k++] = v00;
        indices[k++] = v11;
        indices[k++] = v01;
      }
    }
  }

  // South skirt (j = 0, outward -u).
  for (let i = 0; i < quads; i += step) {
    const t0 = i;
    const t1 = i + step;
    const b0 = southStart + i;
    const b1 = b0 + step;
    indices[k++] = t0;
    indices[k++] = b0;
    indices[k++] = t1;
    indices[k++] = t1;
    indices[k++] = b0;
    indices[k++] = b1;
  }

  // North skirt (j = quads, outward +u).
  const topRow = quads * vertsPerSide;
  for (let i = 0; i < quads; i += step) {
    const t0 = topRow + i;
    const t1 = t0 + step;
    const b0 = northStart + i;
    const b1 = b0 + step;
    indices[k++] = t0;
    indices[k++] = t1;
    indices[k++] = b0;
    indices[k++] = t1;
    indices[k++] = b1;
    indices[k++] = b0;
  }

  // West skirt (i = 0, outward -s).
  for (let j = 0; j < quads; j += step) {
    const t0 = j * vertsPerSide;
    const t1 = (j + step) * vertsPerSide;
    const b0 = westStart + j;
    const b1 = b0 + step;
    indices[k++] = t0;
    indices[k++] = t1;
    indices[k++] = b0;
    indices[k++] = t1;
    indices[k++] = b1;
    indices[k++] = b0;
  }

  // East skirt (i = quads, outward +s).
  for (let j = 0; j < quads; j += step) {
    const t0 = j * vertsPerSide + quads;
    const t1 = (j + step) * vertsPerSide + quads;
    const b0 = eastStart + j;
    const b1 = b0 + step;
    indices[k++] = t0;
    indices[k++] = b0;
    indices[k++] = t1;
    indices[k++] = t1;
    indices[k++] = b0;
    indices[k++] = b1;
  }

  return indices;
}
