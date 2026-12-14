// Static instanced blade-clump geometry shared by all ground cover cells.
// One cell instance expands into a fanned tuft of curved, tapered blades:
//   - Low quality draws 4 slender blades, 2 quads + tip each (12 triangles per clump).
//   - High quality draws 5 slender blades, 3 quads + tip each (25 triangles per clump).
// Both share one GPU vertex buffer + one GPU index buffer, switched by drawIndexedIndirect slice.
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
  verts.push(bladeIndex, 1, 0, radialScale);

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

/** Builds the shared blade-clump vertex and index buffers for low (3x2) and high (5x3) LODs. */
export function buildClumpMesh(): ClumpMeshData {
  const verts: number[] = [];
  const inds: number[] = [];

  // Region A (low): 3 fanned blades x 2 segments + tip = 15 verts, 27 indices (9 tris)
  const lowStart = 0;
  for (let b = 0; b < 3; b++) {
    appendBladeStrip(verts, inds, b, 2, b === 0 ? 0.15 : 1.0);
  }
  const lowCount = inds.length - lowStart;
  const lowVertCount = verts.length / BLADE_VERTEX_FLOATS;

  // Region B (high): 5 blades x 3 segments + tip = 35 verts, 75 indices (25 tris)
  const highStart = inds.length;
  const highVertOffset = verts.length / BLADE_VERTEX_FLOATS;
  for (let b = 0; b < 5; b++) {
    appendBladeStrip(verts, inds, b, 3, b === 0 ? 0.12 : 1.0);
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

export const ROCK_VERTEX_FLOATS = 4;
export const ROCK_VERTEX_STRIDE_BYTES = ROCK_VERTEX_FLOATS * 4;
export const MAX_ROCK_INSTANCES = 8_192;
export const MAX_LOW_BOULDERS = 2_048;
export const MAX_LOW_PEBBLES = MAX_ROCK_INSTANCES - MAX_LOW_BOULDERS;
export const LOW_ROCK_SMOOTH_MIN_RADIUS_M = 0.25;
export const LOW_ROCK_SMOOTH_MAX_DIST_M = 18.0;

export interface RockPipelineBundle {
  readonly render: GPURenderPipeline;
  readonly equal: GPURenderPipeline;
  readonly prepass: GPURenderPipeline;
  readonly pebbleRender: GPURenderPipeline;
  readonly pebbleEqual: GPURenderPipeline;
  readonly pebblePrepass: GPURenderPipeline;
}

export interface RockMeshData {
  /** Interleaved float32x4 per vertex: [nx, ny, nz, bottomFlatten] on a unit Z-up sphere. */
  readonly vertices: Float32Array;
  readonly indices: Uint16Array;
  readonly pebble: ClumpDrawSlice;
  readonly low: ClumpDrawSlice;
  readonly high: ClumpDrawSlice;
}

function appendRockShell(
  verts: number[],
  inds: number[],
  subdivisions: number,
): { indexOffset: number; indexCount: number; vertexCountPerInstance: number } {
  const indexOffset = inds.length;
  const vertBase = verts.length / ROCK_VERTEX_FLOATS;

  // Regular icosahedron vertices (Z-up) normalized to unit radius.
  const phi = (1 + Math.sqrt(5)) * 0.5;
  const rawPts: [number, number, number][] = [
    [-1, phi, 0],
    [1, phi, 0],
    [-1, -phi, 0],
    [1, -phi, 0],
    [0, -1, phi],
    [0, 1, phi],
    [0, -1, -phi],
    [0, 1, -phi],
    [phi, 0, -1],
    [phi, 0, 1],
    [-phi, 0, -1],
    [-phi, 0, 1],
  ];
  const pts: [number, number, number][] = rawPts.map(([x, y, z]) => {
    const inv = 1 / Math.hypot(x, y, z);
    return [x * inv, y * inv, z * inv];
  });

  // 20 faces; oriented strictly outward CCW (dot(cross(b-a, c-a), a+b+c) > 0).
  const rawFaces: [number, number, number][] = [
    [0, 11, 5],
    [0, 5, 1],
    [0, 1, 7],
    [0, 7, 10],
    [0, 10, 11],
    [1, 5, 9],
    [5, 11, 4],
    [11, 10, 2],
    [10, 7, 6],
    [7, 1, 8],
    [3, 9, 4],
    [3, 4, 2],
    [3, 2, 6],
    [3, 6, 8],
    [3, 8, 9],
    [4, 9, 5],
    [2, 4, 11],
    [6, 2, 10],
    [8, 6, 7],
    [9, 8, 1],
  ];

  let faces: [number, number, number][] = rawFaces;
  for (let s = 0; s < subdivisions; s++) {
    const midCache = new Map<number, number>();
    const midpoint = (a: number, b: number): number => {
      const lo = Math.min(a, b);
      const hi = Math.max(a, b);
      const key = (lo << 16) | hi;
      const existing = midCache.get(key);
      if (existing !== undefined) return existing;
      const pa = pts[a] as [number, number, number];
      const pb = pts[b] as [number, number, number];
      const mx = pa[0] + pb[0];
      const my = pa[1] + pb[1];
      const mz = pa[2] + pb[2];
      const inv = 1 / Math.hypot(mx, my, mz);
      const idx = pts.length;
      pts.push([mx * inv, my * inv, mz * inv]);
      midCache.set(key, idx);
      return idx;
    };
    const next: [number, number, number][] = [];
    for (const [a, b, c] of faces) {
      const ab = midpoint(a, b);
      const bc = midpoint(b, c);
      const ca = midpoint(c, a);
      next.push([a, ab, ca], [b, bc, ab], [c, ca, bc], [ab, bc, ca]);
    }
    faces = next;
  }

  for (const [x, y, z] of pts) {
    // Smooth bottom-flattening weight [0, 1] over [-0.9, -0.1] keeps d(z * fz)/dz strictly positive.
    const t = Math.max(0, Math.min(1, (-z - 0.1) / 0.8));
    const bottomFlatten = t * t * (3 - 2 * t);
    verts.push(x, y, z, bottomFlatten);
  }

  for (const [a, b, c] of faces) {
    const pa = pts[a] as [number, number, number];
    const pb = pts[b] as [number, number, number];
    const pc = pts[c] as [number, number, number];
    const ux = pb[0] - pa[0];
    const uy = pb[1] - pa[1];
    const uz = pb[2] - pa[2];
    const vx = pc[0] - pa[0];
    const vy = pc[1] - pa[1];
    const vz = pc[2] - pa[2];
    const cx = uy * vz - uz * vy;
    const cy = uz * vx - ux * vz;
    const cz = ux * vy - uy * vx;
    const dotOut =
      cx * (pa[0] + pb[0] + pc[0]) + cy * (pa[1] + pb[1] + pc[1]) + cz * (pa[2] + pb[2] + pc[2]);
    if (dotOut >= 0) {
      inds.push(vertBase + a, vertBase + b, vertBase + c);
    } else {
      inds.push(vertBase + a, vertBase + c, vertBase + b);
    }
  }

  return {
    indexOffset,
    indexCount: inds.length - indexOffset,
    vertexCountPerInstance: pts.length,
  };
}

/** Builds the shared procedural rock buffers for pebble (20 tris, 12 verts), low (80 tris, 42 verts), and high (320 tris, 162 verts) LODs. */
export function buildRockMesh(): RockMeshData {
  const verts: number[] = [];
  const inds: number[] = [];
  const pebble = appendRockShell(verts, inds, 0);
  const low = appendRockShell(verts, inds, 1);
  const high = appendRockShell(verts, inds, 2);
  return {
    vertices: new Float32Array(verts),
    indices: new Uint16Array(inds),
    pebble,
    low,
    high,
  };
}

export function rockSliceForQuality(mesh: RockMeshData, quality: Quality): ClumpDrawSlice {
  return quality === 'high' ? mesh.high : mesh.low;
}

/** Packs two DrawIndexedIndirectArgs slots ([0] boulder low/high, [1] low-tier 20-tri pebble). */
export function packRockIndirectResetArgs(
  outArgs: Uint32Array,
  mesh: RockMeshData,
  quality: Quality,
): void {
  const boulder = rockSliceForQuality(mesh, quality);
  outArgs[0] = boulder.indexCount;
  outArgs[2] = boulder.indexOffset;
  outArgs[5] = mesh.pebble.indexCount;
  outArgs[7] = mesh.pebble.indexOffset;
}

/** Creates the smooth (80/320-tri) and fast-pebble (20-tri) rock pipelines sharing compiled modules. */
export async function buildRockPipelines(
  device: GPUDevice,
  renderLayout: GPUPipelineLayout,
  prepassLayout: GPUPipelineLayout,
  renderModule: GPUShaderModule,
  prepassModule: GPUShaderModule,
  buffers: readonly GPUVertexBufferLayout[],
  primitive: GPUPrimitiveState,
  depthFormat: GPUTextureFormat,
  normalFormat: GPUTextureFormat,
  motionFormat: GPUTextureFormat,
): Promise<RockPipelineBundle> {
  const mkLit = (label: string, entryPoint: string, equal: boolean) =>
    device.createRenderPipelineAsync({
      label,
      layout: renderLayout,
      vertex: { module: renderModule, entryPoint, buffers },
      fragment: {
        module: renderModule,
        entryPoint: 'fsRock',
        targets: [{ format: 'rgba16float' }],
      },
      primitive,
      depthStencil: {
        format: depthFormat,
        depthWriteEnabled: !equal,
        depthCompare: equal ? 'equal' : 'greater',
      },
    });
  const mkPrepass = (label: string, entryPoint: string) =>
    device.createRenderPipelineAsync({
      label,
      layout: prepassLayout,
      vertex: { module: prepassModule, entryPoint, buffers },
      fragment: {
        module: prepassModule,
        entryPoint: 'fsRockPrepass',
        targets: [{ format: normalFormat }, { format: motionFormat }],
      },
      primitive,
      depthStencil: { format: depthFormat, depthWriteEnabled: true, depthCompare: 'greater' },
    });
  const [render, equal, prepass, pebbleRender, pebbleEqual, pebblePrepass] = await Promise.all([
    mkLit('groundcover rock render', 'vsRock', false),
    mkLit('groundcover rock.equal', 'vsRock', true),
    mkPrepass('groundcover rock.prepass', 'vsRockPrepass'),
    mkLit('groundcover rock pebble render', 'vsRockFast', false),
    mkLit('groundcover rock pebble.equal', 'vsRockFast', true),
    mkPrepass('groundcover rock pebble.prepass', 'vsRockPrepassFast'),
  ]);
  return { render, equal, prepass, pebbleRender, pebbleEqual, pebblePrepass };
}
