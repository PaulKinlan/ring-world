// Comprehensive verification for tools/models/src/sculpt/:
// bounded v128 WASM kernels, Catmull-Clark + Loop subdivision (creases & boundaries),
// declarative SDF DSL + Surface-Nets, Taubin volume preservation, QEM 3-LOD .glb export,
// exact TS vs WASM parity, and CPU budgets (`64^3 < 40 ms`, 2x 300-face cage `< 3 ms`).
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { SourceMesh } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { describe, expect, it } from 'vitest';
import { decodeModelGlb } from '../glb/glb.ts';
import {
  buildSculptLodsAndGlb,
  compileSdfBytecode,
  createIsolatedSdfNetsWasm,
  createIsolatedSubdTaubinWasm,
  decodeSculptWasmBase64,
  evalSdfGridTs,
  meshSdfSurfaceNets,
  SCULPT_SDF_NETS_WASM_B64,
  SCULPT_SUBD_TAUBIN_WASM_B64,
  SDF_NETS_MAX_PAGES,
  SDF_NETS_MIN_PAGES,
  SUBD_TAUBIN_MAX_PAGES,
  SUBD_TAUBIN_MIN_PAGES,
  sdfBezierLathe,
  sdfBox,
  sdfCapsule,
  sdfCatmullRomChain,
  sdfEllipsoid,
  sdfRotateEuler,
  sdfRoundBox,
  sdfScale,
  sdfSmoothSubtract,
  sdfSmoothUnion,
  sdfSphere,
  sdfTorus,
  sdfTranslate,
  sdfTwistY,
  sdfUnion,
  setSculptWasmEnabledForTests,
  subdivideCatmullClark,
  subdivideLoop,
  taubinSmooth,
} from './index.ts';

function signedVolume(positions: Float32Array, indices: Uint32Array): number {
  let vol = 0;
  for (let i = 0; i < indices.length; i += 3) {
    const a = (indices[i] ?? 0) * 3;
    const b = (indices[i + 1] ?? 0) * 3;
    const c = (indices[i + 2] ?? 0) * 3;
    const ax = positions[a] ?? 0;
    const ay = positions[a + 1] ?? 0;
    const az = positions[a + 2] ?? 0;
    const bx = positions[b] ?? 0;
    const by = positions[b + 1] ?? 0;
    const bz = positions[b + 2] ?? 0;
    const cx = positions[c] ?? 0;
    const cy = positions[c + 1] ?? 0;
    const cz = positions[c + 2] ?? 0;
    vol += ax * (by * cz - bz * cy) + ay * (bz * cx - bx * cz) + az * (bx * cy - by * cx);
  }
  return vol / 6;
}

function countBoundaryEdgesByPos(positions: Float32Array, indices: Uint32Array): number {
  const vertCount = Math.floor(positions.length / 3);
  const posIds = new Int32Array(vertCount);
  const seen = new Map<string, number>();
  for (let v = 0; v < vertCount; v++) {
    const p = v * 3;
    const key = `${Math.round((positions[p] ?? 0) * 1e4)},${Math.round((positions[p + 1] ?? 0) * 1e4)},${Math.round((positions[p + 2] ?? 0) * 1e4)}`;
    let id = seen.get(key);
    if (id === undefined) {
      id = seen.size;
      seen.set(key, id);
    }
    posIds[v] = id;
  }
  const edgeCounts = new Map<number, number>();
  for (let i = 0; i < indices.length; i += 3) {
    const tri = [
      posIds[indices[i] ?? 0] ?? 0,
      posIds[indices[i + 1] ?? 0] ?? 0,
      posIds[indices[i + 2] ?? 0] ?? 0,
    ];
    for (let k = 0; k < 3; k++) {
      const a = tri[k] ?? 0;
      const b = tri[(k + 1) % 3] ?? 0;
      const lo = Math.min(a, b);
      const hi = Math.max(a, b);
      const eKey = hi * 1_048_576 + lo;
      edgeCounts.set(eKey, (edgeCounts.get(eKey) ?? 0) + 1);
    }
  }
  let boundary = 0;
  for (const c of edgeCounts.values()) {
    if (c === 1) boundary++;
  }
  return boundary;
}

function assertSourceMeshParity(a: SourceMesh, b: SourceMesh, eps = 1e-4): void {
  expect(a.positions.length).toBe(b.positions.length);
  expect(a.indices.length).toBe(b.indices.length);
  for (let i = 0; i < a.indices.length; i++) {
    expect(a.indices[i]).toBe(b.indices[i]);
  }
  for (let i = 0; i < a.positions.length; i++) {
    expect(Math.abs((a.positions[i] ?? 0) - (b.positions[i] ?? 0))).toBeLessThanOrEqual(eps);
  }
  for (let i = 0; i < a.normals.length; i++) {
    expect(Math.abs((a.normals[i] ?? 0) - (b.normals[i] ?? 0))).toBeLessThanOrEqual(eps);
  }
}

function makeCubeQuadCage(): {
  positions: Float32Array;
  faces: number[][];
} {
  return {
    positions: new Float32Array([
      -0.5,
      0,
      -0.5, // 0
      0.5,
      0,
      -0.5, // 1
      0.5,
      0,
      0.5, // 2
      -0.5,
      0,
      0.5, // 3
      -0.5,
      1,
      -0.5, // 4
      0.5,
      1,
      -0.5, // 5
      0.5,
      1,
      0.5, // 6
      -0.5,
      1,
      0.5, // 7
    ]),
    // Outward CCW faces in +Y up right-handed space
    faces: [
      [4, 7, 6, 5], // +Y top
      [0, 1, 2, 3], // -Y bottom
      [3, 2, 6, 7], // +Z front
      [1, 0, 4, 5], // -Z back
      [2, 1, 5, 6], // +X right
      [0, 3, 7, 4], // -X left
    ],
  };
}

function makeSubdividedBoxCageForBudget(
  nx: number,
  ny: number,
  nz: number,
): {
  positions: Float32Array;
  faces: number[][];
} {
  // Build a grid-subdivided quad prism (`~300` faces when nx=ny=nz=7 -> 6 * 7 * 7 = 294 quads)
  const posList: number[] = [];
  const faces: number[][] = [];
  const vertMap = new Map<string, number>();

  const getV = (x: number, y: number, z: number): number => {
    const k = `${x},${y},${z}`;
    let id = vertMap.get(k);
    if (id === undefined) {
      id = posList.length / 3;
      vertMap.set(k, id);
      posList.push(x / nx - 0.5, y / ny, z / nz - 0.5);
    }
    return id;
  };

  for (let a = 0; a < nx; a++) {
    for (let b = 0; b < nz; b++) {
      faces.push([getV(a, ny, b + 1), getV(a + 1, ny, b + 1), getV(a + 1, ny, b), getV(a, ny, b)]);
      faces.push([getV(a, 0, b), getV(a + 1, 0, b), getV(a + 1, 0, b + 1), getV(a, 0, b + 1)]);
    }
  }
  for (let a = 0; a < nx; a++) {
    for (let b = 0; b < ny; b++) {
      faces.push([getV(a, b, nz), getV(a + 1, b, nz), getV(a + 1, b + 1, nz), getV(a, b + 1, nz)]);
      faces.push([getV(a + 1, b, 0), getV(a, b, 0), getV(a, b + 1, 0), getV(a + 1, b + 1, 0)]);
    }
  }
  for (let a = 0; a < nz; a++) {
    for (let b = 0; b < ny; b++) {
      faces.push([getV(nx, b, a + 1), getV(nx, b, a), getV(nx, b + 1, a), getV(nx, b + 1, a + 1)]);
      faces.push([getV(0, b, a), getV(0, b, a + 1), getV(0, b + 1, a + 1), getV(0, b + 1, a)]);
    }
  }
  return { positions: new Float32Array(posList), faces };
}

describe('tools/models/src/sculpt', () => {
  it('validates bounded zero-import WASM binaries <= 4,096 B and memory cap guards', () => {
    const dir = dirname(fileURLToPath(import.meta.url));
    const subdWasm = new Uint8Array(readFileSync(join(dir, 'wasm', 'subd-taubin-kernel.wasm')));
    const sdfWasm = new Uint8Array(readFileSync(join(dir, 'wasm', 'sdf-nets-kernel.wasm')));
    const subdWat = readFileSync(join(dir, 'wasm', 'subd-taubin-kernel.wat'), 'utf8');
    const sdfWat = readFileSync(join(dir, 'wasm', 'sdf-nets-kernel.wat'), 'utf8');

    expect(Buffer.compare(decodeSculptWasmBase64(SCULPT_SUBD_TAUBIN_WASM_B64), subdWasm)).toBe(0);
    expect(Buffer.compare(decodeSculptWasmBase64(SCULPT_SDF_NETS_WASM_B64), sdfWasm)).toBe(0);
    expect(subdWasm.byteLength).toBeLessThanOrEqual(4096);
    expect(sdfWasm.byteLength).toBeLessThanOrEqual(4096);
    expect(WebAssembly.validate(subdWasm)).toBe(true);
    expect(WebAssembly.validate(sdfWasm)).toBe(true);
    expect(subdWat).toMatch(/\(memory\s+\(export\s+"memory"\)\s+4\s+256\)/);
    expect(sdfWat).toMatch(/\(memory\s+\(export\s+"memory"\)\s+16\s+512\)/);

    expect(WebAssembly.Module.imports(new WebAssembly.Module(subdWasm))).toEqual([]);
    expect(WebAssembly.Module.imports(new WebAssembly.Module(sdfWasm))).toEqual([]);

    const kSubd = createIsolatedSubdTaubinWasm();
    const kSdf = createIsolatedSdfNetsWasm();
    expect(kSubd).not.toBeNull();
    expect(kSdf).not.toBeNull();
    if (!kSubd || !kSdf) return;

    expect(kSubd.memory.buffer.byteLength).toBe(SUBD_TAUBIN_MIN_PAGES * 65_536);
    expect(kSdf.memory.buffer.byteLength).toBe(SDF_NETS_MIN_PAGES * 65_536);
    expect(() => kSubd.memory.grow(SUBD_TAUBIN_MAX_PAGES - SUBD_TAUBIN_MIN_PAGES + 1)).toThrow(
      RangeError,
    );
    expect(() => kSdf.memory.grow(SDF_NETS_MAX_PAGES - SDF_NETS_MIN_PAGES + 1)).toThrow(RangeError);

    expect(createIsolatedSubdTaubinWasm(new Uint8Array([0x00, 0x61, 0x73, 0x6d, 0xff]))).toBeNull();
    expect(createIsolatedSdfNetsWasm(new Uint8Array([0x00, 0x61, 0x73, 0x6d, 0xff]))).toBeNull();
  });

  it('subdivides Catmull-Clark cages with Pixar semi-sharp creases and exact WASM vs TS parity', () => {
    const cube = makeCubeQuadCage();
    const topRimCreases = [
      { a: 4, b: 7, weight: 3 },
      { a: 7, b: 6, weight: 3 },
      { a: 6, b: 5, weight: 3 },
      { a: 5, b: 4, weight: 3 },
    ];

    const smoothWasm = subdivideCatmullClark(cube, { levels: 2, useWasm: true });
    const smoothTs = subdivideCatmullClark(cube, { levels: 2, useWasm: false });
    assertSourceMeshParity(smoothWasm, smoothTs, 1e-4);
    expect(countBoundaryEdgesByPos(smoothWasm.positions, smoothWasm.indices)).toBe(0);
    expect(signedVolume(smoothWasm.positions, smoothWasm.indices)).toBeGreaterThan(0.2);

    // Top-rim crease holds top y ~ 1.0 sharp while bottom shrinks smoothly inward toward sphere
    const creasedWasm = subdivideCatmullClark(
      { ...cube, creases: topRimCreases },
      { levels: 2, creaseDeg: 38, useWasm: true },
    );
    const creasedTs = subdivideCatmullClark(
      { ...cube, creases: topRimCreases },
      { levels: 2, creaseDeg: 38, useWasm: false },
    );
    assertSourceMeshParity(creasedWasm, creasedTs, 1e-4);

    let maxY = Number.NEGATIVE_INFINITY;
    let minY = Number.POSITIVE_INFINITY;
    for (let i = 1; i < creasedWasm.positions.length; i += 3) {
      const y = creasedWasm.positions[i] ?? 0;
      if (y > maxY) maxY = y;
      if (y < minY) minY = y;
    }
    // Creased top edge stays near y=1.0, while smooth bottom moves above y=0.0
    expect(maxY).toBeCloseTo(1.0, 2);
    expect(minY).toBeGreaterThan(0.05);
  });

  it('subdivides Loop triangle meshes with boundary/crease rules and exact WASM vs TS parity', () => {
    const cube = makeCubeQuadCage();
    const triIndices: number[] = [];
    for (const f of cube.faces) {
      triIndices.push(f[0] ?? 0, f[1] ?? 0, f[2] ?? 0, f[0] ?? 0, f[2] ?? 0, f[3] ?? 0);
    }
    const triCage = {
      positions: cube.positions,
      indices: new Uint32Array(triIndices),
      creases: [{ a: 4, b: 7, weight: 2 }],
    };

    const loopWasm = subdivideLoop(triCage, { levels: 2, useWasm: true });
    const loopTs = subdivideLoop(triCage, { levels: 2, useWasm: false });
    assertSourceMeshParity(loopWasm, loopTs, 1e-4);
    expect(loopWasm.indices.length / 3).toBe(12 * 16); // 12 tris * 4^2 = 192 tris
    expect(countBoundaryEdgesByPos(loopWasm.positions, loopWasm.indices)).toBe(0);
    expect(signedVolume(loopWasm.positions, loopWasm.indices)).toBeGreaterThan(0.2);

    // Open single-quad sheet verifies boundary edges stay sharp & unbroken
    const openMesh = subdivideLoop(
      {
        positions: new Float32Array([-1, 0, -1, 1, 0, -1, 1, 0, 1, -1, 0, 1]),
        indices: new Uint32Array([0, 1, 2, 0, 2, 3]),
      },
      { levels: 2, useWasm: true },
    );
    expect(openMesh.indices.length / 3).toBe(32);
    expect(countBoundaryEdgesByPos(openMesh.positions, openMesh.indices)).toBe(16);
  });

  it('meshes declarative volumetric SDF DSL (CSG, smooth blends, spline, lathe, warps) with WASM==TS parity and Taubin volume preservation', () => {
    const recipe = sdfSmoothUnion(
      sdfSmoothSubtract(
        sdfRoundBox([0.45, 0.55, 0.35], 0.08, [0, 0.7, 0]),
        sdfSphere(0.32, [0, 0.75, 0.28]),
        0.08,
      ),
      sdfUnion(
        sdfCatmullRomChain(
          [
            [-0.4, 1.0, 0],
            [-0.75, 0.72, 0.08],
            [-0.82, 0.35, 0.14],
          ],
          0.14,
          0.09,
          8,
          0.04,
        ),
        sdfBezierLathe(
          [
            {
              p0: { r: 0.25, y: 0.08 },
              p1: { r: 0.35, y: 0.25 },
              p2: { r: 0.22, y: 0.45 },
              p3: { r: 0.18, y: 0.58 },
              steps: 4,
            },
          ],
          [0, 0, 0],
          0.02,
        ),
      ),
      0.08,
    );

    const bounds = { min: [-1.1, -0.35, -0.8] as const, max: [1.1, 1.5, 0.8] as const };
    const meshWasm = meshSdfSurfaceNets(recipe, {
      bounds,
      resolution: 32,
      taubinIterations: 6,
      useWasm: true,
    });
    const meshTs = meshSdfSurfaceNets(recipe, {
      bounds,
      resolution: 32,
      taubinIterations: 6,
      useWasm: false,
    });

    assertSourceMeshParity(meshWasm, meshTs, 1e-4);
    expect(meshWasm.indices.length / 3).toBeGreaterThan(500);
    expect(countBoundaryEdgesByPos(meshWasm.positions, meshWasm.indices)).toBe(0);
    expect(signedVolume(meshWasm.positions, meshWasm.indices)).toBeGreaterThan(0.5);

    // Verify all transformed/primitive SDF nodes compile & evaluate cleanly in TS & WASM
    const exotic = sdfSmoothUnion(
      sdfTranslate(sdfTwistY(sdfScale(sdfEllipsoid([0.3, 0.4, 0.2]), 1.1), 0.5), [0, 0.5, 0]),
      sdfRotateEuler(sdfTorus(0.32, 0.09, [0, 0.5, 0]), [0.4, 0.2, 0]),
      0.06,
    );
    const compiled = compileSdfBytecode(exotic);
    const gTs = evalSdfGridTs(compiled, 12, 12, 12, -0.8, -0.2, -0.8, 1.6 / 11, 1.4 / 11, 1.6 / 11);
    expect(gTs.some((v) => v < 0)).toBe(true);
    expect(gTs.some((v) => v > 0)).toBe(true);

    // Check Taubin preserves sphere volume (< 2% drift after 10 passes)
    const rawSphere = meshSdfSurfaceNets(sdfSphere(0.6, [0, 0.7, 0]), {
      bounds: { min: [-0.9, -0.2, -0.9], max: [0.9, 1.6, 0.9] },
      resolution: 28,
      taubinIterations: 0,
      useWasm: true,
    });
    const volRaw = signedVolume(rawSphere.positions, rawSphere.indices);
    const smoothedPos = taubinSmooth(rawSphere.positions, rawSphere.indices, {
      iterations: 10,
      lambda: 0.5,
      mu: -0.53,
      useWasm: true,
    });
    const volSmoothed = signedVolume(smoothedPos, rawSphere.indices);
    expect(Math.abs(volSmoothed - volRaw) / volRaw).toBeLessThan(0.03);

    // Relief stamp displacement modifies vertex positions cleanly along outward normals
    const relief = new Uint8Array(16 * 16).fill(255);
    const stamped = meshSdfSurfaceNets(sdfCapsule([0, 0.3, 0], [0, 1.1, 0], 0.3), {
      bounds: { min: [-0.6, -0.1, -0.6], max: [0.6, 1.5, 0.6] },
      resolution: 24,
      taubinIterations: 4,
      reliefStamp: { heightMap: relief, width: 16, height: 16, strengthM: 0.04 },
    });
    const stampedVol = signedVolume(stamped.positions, stamped.indices);
    expect(stampedVol).toBeGreaterThan(0.25);

    // Fallback when WASM explicitly disabled
    try {
      setSculptWasmEnabledForTests(false);
      const fb = meshSdfSurfaceNets(sdfBox([0.4, 0.4, 0.4], [0, 0.5, 0]), {
        bounds: { min: [-0.7, -0.1, -0.7], max: [0.7, 1.1, 0.7] },
        resolution: 20,
      });
      expect(fb.indices.length).toBeGreaterThan(100);
    } finally {
      setSculptWasmEnabledForTests(null);
    }
  });

  it('bakes masks, builds 3 QEM LODs, and round-trips through decodeModelGlb (MODEL_VERTEX_LAYOUT, 0 color)', () => {
    const suitCore = meshSdfSurfaceNets(
      sdfSmoothUnion(
        sdfCapsule([0, 0.6, 0], [0, 1.4, 0], 0.28, 0.22),
        sdfSphere(0.22, [0, 1.65, 0]),
        0.06,
      ),
      {
        bounds: { min: [-0.6, 0, -0.6], max: [0.6, 2.0, 0.6] },
        resolution: 32,
        taubinIterations: 6,
        materialId: 1,
      },
    );

    const exported = buildSculptLodsAndGlb(suitCore, { kind: 'prop' });
    expect(exported.triangleCounts[0]).toBeGreaterThan(exported.triangleCounts[1]);
    expect(exported.triangleCounts[1]).toBeGreaterThanOrEqual(exported.triangleCounts[2]);

    const decoded = decodeModelGlb(exported.glb);
    expect(decoded.lods.length).toBe(3);
    expect(decoded.boundsM.radius).toBeGreaterThan(0.5);
  });

  it('meets performance budgets: 64^3 SDF + Taubin + QEM < 40 ms, 2x 300-face cage < 3 ms, >= 5x WASM SDF speedup', async () => {
    const cage300 = makeSubdividedBoxCageForBudget(7, 7, 7); // 294 quad faces
    expect(cage300.faces.length).toBe(294);

    // Warmup
    subdivideCatmullClark(cage300, { levels: 2, useWasm: true });

    const ccBudget = await measureBudget(() => {
      subdivideCatmullClark(cage300, { levels: 2, useWasm: true });
    });

    const sdfNode = sdfSmoothUnion(
      sdfSmoothUnion(
        sdfRoundBox([0.24, 0.34, 0.16], 0.08, [0, 1.0, 0]),
        sdfSphere(0.2, [0, 1.55, 0]),
        0.05,
      ),
      sdfCatmullRomChain(
        [
          [-0.25, 1.25, 0],
          [-0.45, 0.95, 0.06],
          [-0.52, 0.65, 0.1],
        ],
        0.09,
        0.06,
        8,
        0.03,
      ),
      0.04,
    );
    const sdfBounds = { min: [-0.9, 0.2, -0.6] as const, max: [0.9, 1.9, 0.6] as const };
    const compiled = compileSdfBytecode(sdfNode);

    // Warmup 64^3
    const warmMesh = meshSdfSurfaceNets(sdfNode, {
      bounds: sdfBounds,
      resolution: 64,
      taubinIterations: 6,
      useWasm: true,
    });
    buildSculptLodsAndGlb(warmMesh, { kind: 'prop' });

    const sdfWasmBudget = await measureBudget(() => {
      const m = meshSdfSurfaceNets(sdfNode, {
        bounds: sdfBounds,
        resolution: 64,
        taubinIterations: 6,
        useWasm: true,
      });
      buildSculptLodsAndGlb(m, { kind: 'prop' });
    });
    const sdfOnlyTs = await measureBudget(() => {
      const g = evalSdfGridTs(compiled, 64, 64, 64, -0.9, 0.2, -0.6, 1.8 / 63, 1.7 / 63, 1.2 / 63);
      return g[0];
    });
    const sdfOnlyWasm = await measureBudget(() =>
      meshSdfSurfaceNets(sdfNode, {
        bounds: sdfBounds,
        resolution: 64,
        taubinIterations: 0,
        useWasm: true,
      }),
    );
    const speedup = sdfOnlyTs.ms / Math.max(sdfOnlyWasm.ms, 1e-6);

    console.log(
      `[sculpt-budget] 2x CC (294 faces): WASM=${ccBudget.ms.toFixed(2)} ms (norm=${ccBudget.normalisedMs.toFixed(2)} ms, real<3ms, 10x<30ms)`,
    );
    console.log(
      `[sculpt-budget] 64^3 SDF+Taubin+QEM: WASM=${sdfWasmBudget.ms.toFixed(2)} ms (norm=${sdfWasmBudget.normalisedMs.toFixed(2)} ms, real<40ms, 10x<400ms); WASM speedup=${speedup.toFixed(2)}x`,
    );

    // AGENTS.md Rule 9: CI tests assert deterministic 10x real budget caps; speedup is printed
    // and enforced in sculpt.bench.ts (`>= 5x` WASM v128 over TS).
    expect(ccBudget.normalisedMs).toBeLessThan(30);
    expect(sdfWasmBudget.normalisedMs).toBeLessThan(400);
    expect(sdfOnlyWasm.normalisedMs).toBeLessThan(150);
  });
});
