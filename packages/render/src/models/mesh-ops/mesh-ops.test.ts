// Unit, WASM v128 parity, memory-bound, CW winding, Bézier lathe, chamfer/bevel,
// and paired ABBA measureBudget benchmark tests for packages/render/src/models/mesh-ops/.
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { measureBudget } from '@arcward/perfkit';
import { describe, expect, it } from 'vitest';
import {
  buildBeveledPolygonRing,
  buildBeveledPrism,
  chamferBox,
  computeCornerNormalsTs,
  computeCreaseNormals,
  computeCreaseNormalsTs,
  computeCreaseNormalsWasm,
  computeSignedVolume,
  createIsolatedMeshOpsWasmKernel,
  decodeMeshOpsWasmBase64,
  getMeshOpsWasmKernel,
  latheBezierProfile,
  MESH_OPS_KERNEL_WASM_B64,
  MESH_OPS_WASM_MAX_BYTES,
  MESH_OPS_WASM_MAX_PAGES,
  MESH_OPS_WASM_MIN_PAGES,
  type MeshGeometry,
  orientOutwardCw,
  packMeshVec4Pair,
  sampleBezierProfile2D,
  sampleCubicBezier2D,
  setMeshOpsWasmEnabledForTests,
  verifyOutwardCw,
  weldVertices,
} from './index.ts';

function assertUnitNormals(mesh: MeshGeometry): void {
  expect(mesh.normals.length).toBe(mesh.vertexCount * 3);
  for (let i = 0; i < mesh.vertexCount; i++) {
    const o = i * 3;
    const nx = mesh.normals[o] ?? 0;
    const ny = mesh.normals[o + 1] ?? 0;
    const nz = mesh.normals[o + 2] ?? 0;
    const len = Math.hypot(nx, ny, nz);
    expect(Math.abs(len - 1)).toBeLessThan(1e-4);
  }
}

function assertMeshParity(a: MeshGeometry, b: MeshGeometry, eps = 1e-5): void {
  expect(a.vertexCount).toBe(b.vertexCount);
  expect(a.triangleCount).toBe(b.triangleCount);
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

function makeWeldedBoxRaw(
  hx: number,
  hy: number,
  hz: number,
): {
  positions: Float32Array;
  indices: Uint32Array;
} {
  // 8 corner vertices, outward CW faces matching dot(cross(B - A, C - A), outward) > 0
  const positions = new Float32Array([
    -hx,
    -hy,
    -hz, // 0
    hx,
    -hy,
    -hz, // 1
    hx,
    hy,
    -hz, // 2
    -hx,
    hy,
    -hz, // 3
    -hx,
    -hy,
    hz, // 4
    hx,
    -hy,
    hz, // 5
    hx,
    hy,
    hz, // 6
    -hx,
    hy,
    hz, // 7
  ]);
  const rawIndices = new Uint32Array([
    // +Z top
    4, 5, 6, 4, 6, 7,
    // -Z bottom
    0, 3, 2, 0, 2, 1,
    // +X
    1, 2, 6, 1, 6, 5,
    // -X
    0, 4, 7, 0, 7, 3,
    // +Y
    2, 3, 7, 2, 7, 6,
    // -Y
    0, 1, 5, 0, 5, 4,
  ]);
  const oriented = orientOutwardCw({ positions, indices: rawIndices }, { mode: 'centroid' });
  return { positions, indices: oriented.indices };
}

describe('packages/render/src/models/mesh-ops', () => {
  it('verifies bounded zero-import v128 WASM binary <= 4,096 B and memory cap enforcement', () => {
    const dir = dirname(fileURLToPath(import.meta.url));
    const committed = new Uint8Array(readFileSync(join(dir, 'wasm', 'mesh-ops-kernel.wasm')));
    const wat = readFileSync(join(dir, 'wasm', 'mesh-ops-kernel.wat'), 'utf8');
    const decoded = decodeMeshOpsWasmBase64(MESH_OPS_KERNEL_WASM_B64);

    expect(Buffer.compare(decoded, committed)).toBe(0);
    expect(decoded.byteLength).toBeGreaterThan(0);
    expect(decoded.byteLength).toBeLessThanOrEqual(4096);
    expect(WebAssembly.validate(decoded)).toBe(true);
    expect(wat).toMatch(/\(memory\s+\(export\s+"memory"\)\s+4\s+256\)/);

    const mod = new WebAssembly.Module(decoded);
    expect(WebAssembly.Module.imports(mod)).toEqual([]);

    const kernel = createIsolatedMeshOpsWasmKernel();
    expect(kernel).not.toBeNull();
    if (!kernel) return;

    expect(kernel.memory.buffer.byteLength).toBe(MESH_OPS_WASM_MIN_PAGES * 65_536);
    expect(() => kernel.memory.grow(MESH_OPS_WASM_MAX_PAGES - MESH_OPS_WASM_MIN_PAGES + 1)).toThrow(
      RangeError,
    );

    // Oversized allocation above 16 MiB fails closed to null without throwing.
    const huge = kernel.runCornerNormals(
      new Float32Array(12),
      4,
      new Uint32Array(300_000 * 3),
      300_000,
      Math.cos((38 * Math.PI) / 180),
      0,
      null,
      [0, 0, 0],
    );
    expect(huge).toBeNull();

    // Corrupt WASM bytes cleanly fail closed to null (CompileError resilience).
    expect(
      createIsolatedMeshOpsWasmKernel(new Uint8Array([0x00, 0x61, 0x73, 0x6d, 0xff])),
    ).toBeNull();
    expect(MESH_OPS_WASM_MAX_BYTES).toBe(256 * 65_536);
  });

  it('welds coincident vertices across grid boundaries while preserving tag splits and dropping degenerates', () => {
    // Place two coincident vertices straddling a 1e-4 cell boundary (0.0000999 vs 0.0001001)
    const positions = new Float32Array([
      0.0000999,
      0,
      0, // 0
      1,
      0,
      0, // 1
      0,
      1,
      0, // 2
      0.0001001,
      0,
      0, // 3 -> welds to 0 within tol=1e-5
      1,
      1,
      0, // 4
      1,
      0,
      0, // 5 -> distinct tag=2 so NOT welded with vertex 1 (tag=0)
    ]);
    const tags = new Float32Array([0, 0, 0, 0, 0, 2]);
    const indices = new Uint32Array([
      0,
      1,
      2, // valid
      3,
      4,
      1, // valid, uses welded vertex 0 instead of 3
      0,
      3,
      1, // collapses to [0, 0, 1] -> dropped
      5,
      4,
      2, // distinct tag=2 on vertex 5 stays separate from vertex 1 (tag=0)
    ]);

    const welded = weldVertices(
      { positions, tags, indices },
      { tolerance: 1e-5, preserveTags: true, dropDegenerate: true },
    );

    expect(welded.vertexCount).toBe(5);
    expect(welded.triangleCount).toBe(3);
    expect(welded.tags?.length).toBe(5);
    expect(welded.indices[6]).not.toBe(welded.indices[1]);
  });

  it('enforces Ringworld outward CW orientation across convex, flipped, and non-convex meshes', () => {
    const { positions, indices } = makeWeldedBoxRaw(1, 2, 3);
    const check = verifyOutwardCw({ positions, indices }, { mode: 'centroid' });
    expect(check.valid).toBe(true);
    expect(check.invertedCount).toBe(0);
    expect(check.signedVolume).toBeCloseTo(48, 3); // 2 * 4 * 6 = 48 m^3
    expect(computeSignedVolume(positions, indices)).toBeCloseTo(48, 3);

    // Intentionally invert all triangles
    const inverted = new Uint32Array(indices);
    for (let t = 0; t < inverted.length; t += 3) {
      const b = inverted[t + 1] ?? 0;
      const c = inverted[t + 2] ?? 0;
      inverted[t + 1] = c;
      inverted[t + 2] = b;
    }
    expect(verifyOutwardCw({ positions, indices: inverted }, { mode: 'closed-volume' }).valid).toBe(
      false,
    );

    const fixed = orientOutwardCw({ positions, indices: inverted }, { mode: 'closed-volume' });
    expect(fixed.flippedCount).toBe(12);
    expect(verifyOutwardCw({ positions, indices: fixed.indices }, { mode: 'centroid' }).valid).toBe(
      true,
    );
  });

  it('splits sharp 90° edges at creaseDeg=38 while smoothing curved/wide-crease geometry with WASM==TS parity', () => {
    const box = makeWeldedBoxRaw(1, 1, 1);

    // 90° box edges split under creaseDeg=38 into 24 hard-edged vertices (6 faces * 4 corners)
    const hardWasm = computeCreaseNormalsWasm(box, { creaseDeg: 38 });
    const hardTs = computeCreaseNormalsTs(box, { creaseDeg: 38 });
    assertUnitNormals(hardWasm);
    assertMeshParity(hardWasm, hardTs, 1e-5);
    expect(hardWasm.vertexCount).toBe(24);
    expect(hardWasm.triangleCount).toBe(12);

    // Increasing creaseDeg=95 above 90° keeps all 8 corners welded with radial normals
    const smoothWasm = computeCreaseNormalsWasm(box, { creaseDeg: 95 });
    const smoothTs = computeCreaseNormalsTs(box, { creaseDeg: 95 });
    assertUnitNormals(smoothWasm);
    assertMeshParity(smoothWasm, smoothTs, 1e-5);
    expect(smoothWasm.vertexCount).toBe(8);

    // Corner angle weighting mode also passes cleanly in TS
    const angleWeighted = computeCreaseNormals(box, {
      creaseDeg: 38,
      weightMode: 'angle',
    });
    assertUnitNormals(angleWeighted);
    expect(angleWeighted.vertexCount).toBe(24);

    // Fallback test when WASM is disabled via setMeshOpsWasmEnabledForTests(false)
    try {
      setMeshOpsWasmEnabledForTests(false);
      expect(getMeshOpsWasmKernel()).toBeNull();
      const fallback = computeCreaseNormals(box, { creaseDeg: 38 });
      assertMeshParity(fallback, hardWasm, 1e-5);
    } finally {
      setMeshOpsWasmEnabledForTests(null);
    }
  });

  it('generates smooth cubic Bézier lathe bottles/chimes with welded 360° seams, hard collars, and outward CW winding', () => {
    const singleSeg = sampleCubicBezier2D(
      {
        p0: { r: 0.3, z: 0 },
        p1: { r: 0.5, z: 0.2 },
        p2: { r: 0.25, z: 0.6 },
        p3: { r: 0.18, z: 0.8 },
      },
      6,
    );
    expect(singleSeg.length).toBe(7);

    const amphoraSegments = [
      // Smooth curved bottle body (tag=0)
      {
        p0: { r: 0.24, z: 0.0 },
        p1: { r: 0.44, z: 0.18 },
        p2: { r: 0.42, z: 0.65 },
        p3: { r: 0.16, z: 0.92 },
        steps: 8,
        tag: 0,
        hardAfter: true,
      },
      // Crisp metallic collar ring (tag=2)
      {
        p0: { r: 0.2, z: 0.92 },
        p1: { r: 0.22, z: 0.98 },
        p2: { r: 0.22, z: 1.06 },
        p3: { r: 0.18, z: 1.12 },
        steps: 3,
        tag: 2,
        hardAfter: true,
      },
      // Flared pouring lip (tag=0)
      {
        p0: { r: 0.15, z: 1.12 },
        p1: { r: 0.16, z: 1.2 },
        p2: { r: 0.23, z: 1.28 },
        p3: { r: 0.25, z: 1.32 },
        steps: 4,
        tag: 0,
      },
    ] as const;

    const sampled = sampleBezierProfile2D(amphoraSegments);
    expect(sampled.length).toBeGreaterThan(14);
    expect(sampled[0]?.v).toBe(0);
    expect(sampled[sampled.length - 1]?.v).toBeCloseTo(1, 5);

    const meshWasm = latheBezierProfile({
      segments: amphoraSegments,
      radialSegments: 20,
      capBottom: true,
      capTop: true,
      creaseDeg: 38,
      useWasm: true,
    });
    const meshTs = latheBezierProfile({
      segments: amphoraSegments,
      radialSegments: 20,
      capBottom: true,
      capTop: true,
      creaseDeg: 38,
      useWasm: false,
    });

    assertUnitNormals(meshWasm);
    assertMeshParity(meshWasm, meshTs, 1e-5);
    expect(meshWasm.vertexCount).toBeGreaterThan(200);
    expect(meshWasm.triangleCount).toBeGreaterThan(400);

    const cw = verifyOutwardCw(meshWasm, { mode: 'closed-volume' });
    expect(cw.valid).toBe(true);
    expect(cw.degenerateCount).toBe(0);
    expect(cw.signedVolume).toBeGreaterThan(0.2);

    // Pack into ArtifactsPass/HeroLandmarksPass 8-float interleaved buffer cleanly
    const packed = packMeshVec4Pair(meshWasm, meshWasm.tags ?? 0, 0.24);
    expect(packed.length).toBe(meshWasm.vertexCount * 8);
  });

  it('generates chamfered prisms and chamfered/filleted boxes with outward CW winding and WASM==TS parity', () => {
    const ringSharp = buildBeveledPolygonRing(4, 1, 1, 0);
    expect(ringSharp.length).toBe(4);
    const ringChamfer = buildBeveledPolygonRing(4, 1, 1, 0.25, 1);
    expect(ringChamfer.length).toBe(8);
    const ringFillet = buildBeveledPolygonRing(4, 1, 1, 0.25, 3);
    expect(ringFillet.length).toBe(16);

    const monolithWasm = buildBeveledPrism({
      sides: 4,
      z0: -2,
      z1: 18,
      rx0: 2.4,
      ry0: 2.4,
      rx1: 1.2,
      ry1: 1.2,
      cornerBevel: 0.35,
      cornerSegments: 2,
      bevelBottom: 0.25,
      bevelTop: 0.25,
      bevelSegments: 2,
      phaseRad: Math.PI / 4,
      creaseDeg: 38,
      useWasm: true,
    });
    const monolithTs = buildBeveledPrism({
      sides: 4,
      z0: -2,
      z1: 18,
      rx0: 2.4,
      ry0: 2.4,
      rx1: 1.2,
      ry1: 1.2,
      cornerBevel: 0.35,
      cornerSegments: 2,
      bevelBottom: 0.25,
      bevelTop: 0.25,
      bevelSegments: 2,
      phaseRad: Math.PI / 4,
      creaseDeg: 38,
      useWasm: false,
    });
    assertUnitNormals(monolithWasm);
    assertMeshParity(monolithWasm, monolithTs, 1e-5);
    expect(verifyOutwardCw(monolithWasm, { mode: 'closed-volume' }).valid).toBe(true);

    const sharpBox = chamferBox({
      width: 2,
      depth: 2,
      height: 2,
      bevel: 0.2,
      bevelSegments: 1,
      creaseDeg: 38,
    });
    assertUnitNormals(sharpBox);
    expect(sharpBox.triangleCount).toBe(44); // 6*2 + 12*2 + 8*1 = 44 tris
    expect(verifyOutwardCw(sharpBox, { mode: 'closed-volume' }).valid).toBe(true);

    const filletBoxWasm = chamferBox({
      width: 2,
      depth: 3,
      height: 4,
      bevel: 0.3,
      bevelSegments: 3,
      creaseDeg: 38,
      useWasm: true,
    });
    const filletBoxTs = chamferBox({
      width: 2,
      depth: 3,
      height: 4,
      bevel: 0.3,
      bevelSegments: 3,
      creaseDeg: 38,
      useWasm: false,
    });
    assertUnitNormals(filletBoxWasm);
    assertMeshParity(filletBoxWasm, filletBoxTs, 1e-5);
    expect(verifyOutwardCw(filletBoxWasm, { mode: 'closed-volume' }).valid).toBe(true);
  });

  it('meets ABBA paired measureBudget comparing TS vs v128 WASM corner-normal solver', async () => {
    // Realistic sculpted high-segment mesh (~6,400 tris) exercising neighbor crease accumulation
    const base = chamferBox({
      width: 4,
      depth: 4,
      height: 8,
      bevel: 0.5,
      bevelSegments: 16,
      creaseDeg: 38,
      useWasm: true,
    });
    expect(base.triangleCount).toBeGreaterThan(5000);

    const kernel = getMeshOpsWasmKernel();
    expect(kernel).not.toBeNull();
    if (!kernel) return;

    const creaseCos = Math.cos((38 * Math.PI) / 180);
    const positions = base.positions;
    const vertCount = base.vertexCount;
    const indices = new Uint32Array(base.indices);
    const triCount = base.triangleCount;
    const center = [0, 0, 0] as const;

    // Warmup both paths once
    const warmTs = computeCornerNormalsTs(
      positions,
      vertCount,
      indices,
      triCount,
      creaseCos,
      'area',
      0,
      null,
      center,
    );
    const warmWasm = kernel.runCornerNormals(
      positions,
      vertCount,
      indices,
      triCount,
      creaseCos,
      0,
      null,
      center,
    );
    expect(warmWasm).not.toBeNull();
    if (warmWasm) {
      expect(warmWasm.length).toBe(warmTs.length);
      for (let i = 0; i < warmTs.length; i++) {
        expect(Math.abs((warmWasm[i] ?? 0) - (warmTs[i] ?? 0))).toBeLessThan(1e-5);
      }
    }

    // Paired ABBA via @arcward/perfkit measureBudget
    const a1 = await measureBudget(() => {
      computeCornerNormalsTs(
        positions,
        vertCount,
        indices,
        triCount,
        creaseCos,
        'area',
        0,
        null,
        center,
      );
    });
    const b1 = await measureBudget(() => {
      kernel.runCornerNormals(positions, vertCount, indices, triCount, creaseCos, 0, null, center);
    });
    const b2 = await measureBudget(() => {
      kernel.runCornerNormals(positions, vertCount, indices, triCount, creaseCos, 0, null, center);
    });
    const a2 = await measureBudget(() => {
      computeCornerNormalsTs(
        positions,
        vertCount,
        indices,
        triCount,
        creaseCos,
        'area',
        0,
        null,
        center,
      );
    });

    const tsMeanMs = (a1.ms + a2.ms) * 0.5;
    const wasmMeanMs = (b1.ms + b2.ms) * 0.5;
    const speedup = tsMeanMs / Math.max(wasmMeanMs, 1e-6);

    console.log(
      `[render-mesh-ops] ABBA (${triCount} tris, ${vertCount} verts): TS=${tsMeanMs.toFixed(4)} ms (${a1.ms.toFixed(4)}/${a2.ms.toFixed(4)}), WASM-v128=${wasmMeanMs.toFixed(4)} ms (${b1.ms.toFixed(4)}/${b2.ms.toFixed(4)}), speedup=${speedup.toFixed(2)}x, normWasm=${b1.normalisedMs.toFixed(4)} ms (factor=${b1.runnerFactor.toFixed(2)})`,
    );

    // End-to-end budget sanity: solving 6k+ tris comfortably stays under 15 ms normalized (CI 10x cap)
    expect(b1.normalisedMs).toBeLessThan(15);
  });
});
