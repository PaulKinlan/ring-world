// Static instanced blade-clump geometry shared by all ground cover cells.
// One cell instance expands into a fanned tuft of curved, tapered blades:
//   - Low quality draws BLADES_LOW (3) blades, 2 quads + tip each (9 triangles per clump).
//   - High quality draws BLADES_HIGH (4) blades, 3 quads + tip each (20 triangles per clump).
// Both share one GPU vertex buffer + one GPU index buffer, switched by drawIndexed count.
import type { Quality } from '@arcward/core';

export const BLADE_VERTEX_FLOATS = 4;
export const BLADE_VERTEX_STRIDE_BYTES = BLADE_VERTEX_FLOATS * 4;

export interface ClumpDrawSlice {
  readonly indexOffset: number;
  readonly indexCount: number;
  readonly vertexCountPerInstance: number;
}

export interface ClumpMeshData {
  /** Interleaved float32x4 per vertex: [bladeIndex, verticalFrac, side(-1|0|1), radialScale]. */
  readonly vertices: Float32Array;
  readonly indices: Uint16Array;
  readonly low: ClumpDrawSlice;
  readonly high: ClumpDrawSlice;
}

function appendBladeStrip(
  verts: number[],
  inds: number[],
  bladeIndex: number,
  segments: number,
  radialScale: number,
): void {
  const baseVertex = verts.length / BLADE_VERTEX_FLOATS;
  for (let seg = 0; seg < segments; seg++) {
    const lv = seg / segments;
    verts.push(bladeIndex, lv, -1, radialScale);
    verts.push(bladeIndex, lv, 1, radialScale);
  }
  // Pointed blade tip at lv = 1.0, side = 0.0
  verts.push(bladeIndex, 1, 0, radialScale);

  // Quad segments up to (segments - 1), then terminating triangle at the tip.
  for (let seg = 0; seg < segments - 1; seg++) {
    const i0 = baseVertex + seg * 2;
    const i1 = i0 + 1;
    const i2 = i0 + 2;
    const i3 = i0 + 3;
    inds.push(i0, i1, i2, i1, i3, i2);
  }
  const topLeft = baseVertex + (segments - 1) * 2;
  const topRight = topLeft + 1;
  const tip = topLeft + 2;
  inds.push(topLeft, topRight, tip);
}

/** Builds the shared blade-clump vertex and index buffers for low (3x2) and high (4x3) LODs. */
export function buildClumpMesh(): ClumpMeshData {
  const verts: number[] = [];
  const inds: number[] = [];

  // Region A (low): 3 blades x 2 segments + tip = 15 verts, 27 indices (9 tris)
  const lowStart = 0;
  for (let b = 0; b < 3; b++) {
    appendBladeStrip(verts, inds, b, 2, b === 0 ? 0.0 : 1.0);
  }
  const lowCount = inds.length - lowStart;
  const lowVertCount = verts.length / BLADE_VERTEX_FLOATS;

  // Region B (high): 4 blades x 3 segments + tip = 28 verts, 60 indices (20 tris)
  const highStart = inds.length;
  const highVertOffset = verts.length / BLADE_VERTEX_FLOATS;
  for (let b = 0; b < 4; b++) {
    appendBladeStrip(verts, inds, b, 3, b === 0 ? 0.0 : 1.0);
  }
  const highCount = inds.length - highStart;
  const highVertCount = verts.length / BLADE_VERTEX_FLOATS - highVertOffset;

  return {
    vertices: new Float32Array(verts),
    indices: new Uint16Array(inds),
    low: {
      indexOffset: lowStart,
      indexCount: lowCount,
      vertexCountPerInstance: lowVertCount,
    },
    high: {
      indexOffset: highStart,
      indexCount: highCount,
      vertexCountPerInstance: highVertCount,
    },
  };
}

export function clumpSliceForQuality(mesh: ClumpMeshData, quality: Quality): ClumpDrawSlice {
  return quality === 'high' ? mesh.high : mesh.low;
}
