// Procedural 3D CW-wound geometry for M4 Physical Artifacts (`buildArtifactMesh`, `buildArtifactLodBuffers`).
// High tier uses 36 radial lathe sides (`24`-side chime rods, `5,208` tris);
// Low tier uses 16 radial lathe sides (`8`-side chime rods, `~1.1k` tris) for mobile/low GPU budgets (#6298).
import type { Quality } from '@arcward/core';
import { addLatheSurface, SmoothMeshBuilder, sampleBezierProfile } from './lathe.ts';
import { ARTIFACT_VERTEX_FLOATS } from './types.ts';

export interface ArtifactMeshData {
  readonly vertices: Float32Array;
  readonly indices: Uint16Array;
  readonly vertexCount: number;
  readonly indexCount: number;
}

export interface ArtifactLodSlice {
  readonly indexOffset: number;
  readonly indexCount: number;
}

export interface ArtifactLodBuffers {
  readonly vertices: Float32Array;
  readonly indices: Uint16Array;
  readonly low: ArtifactLodSlice;
  readonly high: ArtifactLodSlice;
}

/**
 * Builds a single welded, CW-wound 3D procedural artifact mesh with 3 semantic parts in `posPart.w`:
 * - `0`: smooth Bezier-lathed curved body / bottle hull / relic plinth (`z in [0, 1.18]`)
 * - `1`: 4 turned cylindrical resonant chime tubes / astrolabe crown spires (`z in [0.64, 1.98]`)
 * - `2`: turned alloy waist ring + curved collar lip & domed finial (`z in [0.90, 1.48]`)
 * High tier preserves `36` radial body/collar sides (`24`-side chimes, `5,208` tris);
 * Low tier uses `16` radial sides (`8`-side chimes, `~1.1k` tris) for mobile/low GPU budgets (#6298).
 * Vertex shader morphs proportions cleanly per `kindIdx` (`0=bottle`, `1=chime`, `2=relic`).
 */
export function buildArtifactMesh(quality: Quality = 'high'): ArtifactMeshData {
  const isHigh = quality === 'high';
  const radialSides = isHigh ? 36 : 16;
  const tubeSides = isHigh ? 24 : 8;
  const bodySteps: readonly [number, number, number, number] = isHigh ? [4, 6, 6, 5] : [2, 4, 4, 3];
  const ringSteps = isHigh ? 5 : 3;
  const tubeSteps = isHigh ? 4 : 2;

  const mb = new SmoothMeshBuilder();
  const verts: number[] = [];
  const indices: number[] = [];

  // Part 0: Smooth cubic-Bezier lathed belly -> shoulder -> tapered neck silhouette.
  const bodyStations = sampleBezierProfile([
    {
      r0: 0.34,
      z0: 0.0,
      r1: 0.39,
      z1: 0.02,
      r2: 0.43,
      z2: 0.05,
      r3: 0.44,
      z3: 0.1,
      steps: bodySteps[0],
    },
    {
      r0: 0.44,
      z0: 0.1,
      r1: 0.46,
      z1: 0.24,
      r2: 0.45,
      z2: 0.42,
      r3: 0.39,
      z3: 0.58,
      steps: bodySteps[1],
    },
    {
      r0: 0.39,
      z0: 0.58,
      r1: 0.31,
      z1: 0.74,
      r2: 0.2,
      z2: 0.86,
      r3: 0.18,
      z3: 1.0,
      steps: bodySteps[2],
    },
    {
      r0: 0.18,
      z0: 1.0,
      r1: 0.175,
      z1: 1.07,
      r2: 0.19,
      z2: 1.13,
      r3: 0.22,
      z3: 1.18,
      steps: bodySteps[3],
    },
  ]);
  addLatheSurface(mb, {
    sides: radialSides,
    stations: bodyStations,
    tagA: 0,
    tagB: 0.32,
    capBottom: true,
    capTop: true,
  });
  mb.flush(verts, indices, 58);

  // Part 2: Turned alloy waist ring & curved collar lip / domed crown cap.
  const waistRingStations = sampleBezierProfile([
    {
      r0: 0.23,
      z0: 0.91,
      r1: 0.28,
      z1: 0.915,
      r2: 0.28,
      z2: 0.965,
      r3: 0.23,
      z3: 0.97,
      steps: ringSteps,
    },
  ]);
  addLatheSurface(mb, {
    sides: radialSides,
    stations: waistRingStations,
    tagA: 2,
    tagB: 0.16,
    capBottom: true,
    capTop: true,
  });
  const collarStations = sampleBezierProfile([
    {
      r0: 0.2,
      z0: 1.15,
      r1: 0.28,
      z1: 1.155,
      r2: 0.32,
      z2: 1.19,
      r3: 0.315,
      z3: 1.24,
      steps: ringSteps,
    },
    {
      r0: 0.315,
      z0: 1.24,
      r1: 0.31,
      z1: 1.31,
      r2: 0.335,
      z2: 1.37,
      r3: 0.295,
      z3: 1.42,
      steps: ringSteps,
      creaseEnd: true,
    },
    {
      r0: 0.295,
      z0: 1.42,
      r1: 0.24,
      z1: 1.465,
      r2: 0.12,
      z2: 1.48,
      r3: 0.0,
      z3: 1.48,
      steps: ringSteps,
    },
  ]);
  addLatheSurface(mb, {
    sides: radialSides,
    stations: collarStations,
    tagA: 2,
    tagB: 0.16,
    capBottom: true,
    capTop: false,
  });
  mb.flush(verts, indices, 58);

  // Part 1: Four suspended turned cylindrical chime rods / harmonic crown spires.
  const tubeOffsets: readonly (readonly [number, number, number])[] = [
    [0.24, 0.0, 0.72],
    [-0.24, 0.0, 0.84],
    [0.0, 0.24, 0.64],
    [0.0, -0.24, 0.92],
  ];
  for (let t = 0; t < tubeOffsets.length; t++) {
    const entry = tubeOffsets[t];
    if (!entry) continue;
    const [tx, ty, zBot] = entry;
    const zTop = 1.98 - t * 0.08;
    const tubeStations = sampleBezierProfile([
      {
        r0: 0.0,
        z0: zBot,
        r1: 0.036,
        z1: zBot + 0.005,
        r2: 0.056,
        z2: zBot + 0.025,
        r3: 0.056,
        z3: zBot + 0.06,
        steps: tubeSteps,
      },
      {
        r0: 0.056,
        z0: zBot + 0.06,
        r1: 0.054,
        z1: (zBot + zTop) * 0.5,
        r2: 0.048,
        z2: zTop - 0.12,
        r3: 0.045,
        z3: zTop - 0.04,
        steps: tubeSteps,
      },
      {
        r0: 0.045,
        z0: zTop - 0.04,
        r1: 0.052,
        z1: zTop - 0.02,
        r2: 0.034,
        z2: zTop,
        r3: 0.0,
        z3: zTop,
        steps: tubeSteps,
      },
    ]);
    addLatheSurface(mb, {
      cx: tx,
      cy: ty,
      sides: tubeSides,
      stations: tubeStations,
      tagA: 1,
      tagB: 0.18,
      capBottom: false,
      capTop: false,
    });
  }
  mb.flush(verts, indices, 58);

  return {
    vertices: new Float32Array(verts),
    indices: new Uint16Array(indices),
    vertexCount: verts.length / ARTIFACT_VERTEX_FLOATS,
    indexCount: indices.length,
  };
}

/** Packs both `low` (16-side) and `high` (36-side) artifact LODs into one shared GPU buffer pair. */
export function buildArtifactLodBuffers(): ArtifactLodBuffers {
  const low = buildArtifactMesh('low');
  const high = buildArtifactMesh('high');
  const vertices = new Float32Array(low.vertices.length + high.vertices.length);
  vertices.set(low.vertices, 0);
  vertices.set(high.vertices, low.vertices.length);

  const indices = new Uint16Array(low.indices.length + high.indices.length);
  indices.set(low.indices, 0);
  const vertBase = low.vertexCount;
  const highStart = low.indices.length;
  for (let i = 0; i < high.indices.length; i++) {
    indices[highStart + i] = (high.indices[i] as number) + vertBase;
  }

  return {
    vertices,
    indices,
    low: { indexOffset: 0, indexCount: low.indexCount },
    high: { indexOffset: highStart, indexCount: high.indexCount },
  };
}
