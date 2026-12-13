// Geometry/mesh builders & intermittent cold one-shot atlas/GLB builders in @arcward/render (#5640).
// Explicitly evaluates Design 70 lifecycle & RAM/code ROI on top residency offenders:
// world-markings/atlas (22 pg), building (16 pg), models/glb (979 B / 16 pg = 1,071x bloat),
// atmosphere/lut (12 pg, tree-shaken), inscriptions/atlas (8 pg), digging/surface-nets,
// ambient/horizon (663 B / 2 pg), and water/tiles.
import { BUDGETS, type RingSpec } from '@arcward/core';
import { expect, test } from 'vitest';
import { bakeHorizonOcclusionCpu, bakeHorizonOcclusionCpuTs } from './ambient/horizon.ts';
import { setHorizonWasmFallbackForTest } from './ambient/wasm/index.ts';
import { buildAtmosLutsCpu, buildAtmosLutsCpuTs } from './atmosphere/lut.ts';
import {
  createBuildingPackScratch,
  generateProceduralSettlementBatch,
  packBuildingBatchInto,
} from './building/batch.ts';
import { buildAllBuildingMeshes } from './building/meshes.ts';
import { setBuildingWasmDisabled } from './building/wasm.ts';
import { DigMesherScratch, meshDensityChunk, meshDensityChunkTs } from './digging/surface-nets.ts';
import {
  buildFallbackGlyphScript,
  rasterizeGlyphAtlasInto,
  rasterizeGlyphAtlasIntoTs,
} from './inscriptions/atlas.ts';
import { GLYPH_ATLAS_HEIGHT, GLYPH_ATLAS_WIDTH } from './inscriptions/types.ts';
import { setForceAtlasWasmFallback } from './inscriptions/wasm.ts';
import {
  scanTightGlbPositionBounds,
  scanTightGlbPositionBoundsTs,
  setGlbWasmDisabled,
  unpackInterleavedGlbVertices,
  unpackInterleavedGlbVerticesTs,
  verifyGlbIndicesRange,
  verifyGlbIndicesRangeTs,
} from './models/glb-wasm.ts';
import { skyPresetById } from './sky/presets.ts';
import { buildStampAtlasTexture, buildStampAtlasTextureTs } from './world-markings/atlas.ts';

const RING: RingSpec = skyPresetById('tuned').spec;
let sink = 0;

test('render-cold: models/glb-kernel (979 B / 16 pg = 1,071x RAM/code) pure-TS vs WASM', async ({
  bench,
}) => {
  const VERT_N = 16_384;
  const INTER_N = 8_192;
  const IDX_N = 49_152;
  const positions = new Float32Array(VERT_N * 3);
  const interleaved = new ArrayBuffer(INTER_N * 24);
  const dv = new DataView(interleaved);
  const indices = new Uint16Array(IDX_N);
  for (let i = 0; i < VERT_N; i++) {
    positions[i * 3] = Math.sin(i * 0.13) * 12;
    positions[i * 3 + 1] = Math.cos(i * 0.17) * 8;
    positions[i * 3 + 2] = ((i & 255) - 128) * 0.05;
  }
  for (let i = 0; i < INTER_N; i++) {
    const b = i * 24;
    dv.setFloat32(b, positions[i * 3] as number, true);
    dv.setFloat32(b + 4, positions[i * 3 + 1] as number, true);
    dv.setFloat32(b + 8, positions[i * 3 + 2] as number, true);
    dv.setInt16(b + 12, 1000, true);
    dv.setInt16(b + 14, -1000, true);
    dv.setUint16(b + 16, i & 0xffff, true);
    dv.setUint16(b + 18, (i * 3) & 0xffff, true);
  }
  for (let i = 0; i < IDX_N; i++) indices[i] = i % VERT_N;

  const outPos = new Float32Array(INTER_N * 3);
  const outNorm = new Int16Array(INTER_N * 2);
  const outUv = new Uint16Array(INTER_N * 2);
  const outMask = new Uint8Array(INTER_N * 4);

  setGlbWasmDisabled(false);
  const boundsTs = scanTightGlbPositionBoundsTs(positions);
  const boundsW = scanTightGlbPositionBounds(positions);
  expect(boundsW.radius).toBeCloseTo(boundsTs.radius, 5);

  const r = await bench.compare(
    bench('glb.scanBounds 16k (TS)', () => {
      sink += scanTightGlbPositionBoundsTs(positions).radius;
    }),
    bench('glb.scanBounds 16k (WASM)', () => {
      sink += scanTightGlbPositionBounds(positions).radius;
    }),
    bench('glb.unpackInterleaved 8k (TS)', () => {
      sink += unpackInterleavedGlbVerticesTs(
        interleaved,
        0,
        INTER_N,
        outPos,
        outNorm,
        outUv,
        outMask,
      ).radius;
    }),
    bench('glb.unpackInterleaved 8k (WASM)', () => {
      sink += unpackInterleavedGlbVertices(
        interleaved,
        0,
        INTER_N,
        outPos,
        outNorm,
        outUv,
        outMask,
      ).radius;
    }),
    bench('glb.verifyIndices 49k (TS)', () => {
      verifyGlbIndicesRangeTs(indices, VERT_N);
      sink += 1;
    }),
    bench('glb.verifyIndices 49k (WASM)', () => {
      verifyGlbIndicesRange(indices, VERT_N);
      sink += 1;
    }),
    { time: 80, warmupTime: 25, iterations: 6 },
  );

  for (const label of [
    'glb.scanBounds 16k',
    'glb.unpackInterleaved 8k',
    'glb.verifyIndices 49k',
  ] as const) {
    const tsMs = r.get(`${label} (TS)`).latency.mean;
    const wMs = r.get(`${label} (WASM)`).latency.mean;
    console.log(
      `[render-glb] ${label.padEnd(26)} ts=${tsMs.toFixed(4)}ms wasm=${wMs.toFixed(4)}ms speedup=${(tsMs / wMs).toFixed(2)}x (budget modelLoadMs=${BUDGETS.modelLoadMs}ms, 16pg=1.00MiB permanent)`,
    );
  }
  expect(Number.isFinite(sink)).toBe(true);
});

test('render-cold: atlases (world-markings 22pg, inscriptions 8pg, horizon 2pg, tree-shaken atmos/lut 12pg)', async ({
  bench,
}) => {
  const glyphSpec = buildFallbackGlyphScript(42n);
  const glyphOutTs = new Uint8Array(GLYPH_ATLAS_WIDTH * GLYPH_ATLAS_HEIGHT);
  const glyphOutW = new Uint8Array(GLYPH_ATLAS_WIDTH * GLYPH_ATLAS_HEIGHT);

  const H_SIDE = 65;
  const heights = new Float32Array(H_SIDE * H_SIDE);
  for (let y = 0; y < H_SIDE; y++) {
    for (let x = 0; x < H_SIDE; x++) {
      heights[y * H_SIDE + x] = Math.sin(x * 0.25) * 40 + Math.cos(y * 0.19) * 35;
    }
  }
  const horOutTs = new Float32Array(H_SIDE * H_SIDE);
  const horOutW = new Float32Array(H_SIDE * H_SIDE);

  const r = await bench.compare(
    bench('worldMarkings.atlas 128px (TS)', () => {
      sink += buildStampAtlasTextureTs(128).data[0] as number;
    }),
    bench('worldMarkings.atlas 128px (WASM)', () => {
      sink += buildStampAtlasTexture(128).data[0] as number;
    }),
    bench('inscriptions.glyphAtlas 768x512 (TS)', () => {
      rasterizeGlyphAtlasIntoTs(glyphSpec.glyphs, glyphOutTs);
      sink += glyphOutTs[100] as number;
    }),
    bench('inscriptions.glyphAtlas 768x512 (WASM)', () => {
      setForceAtlasWasmFallback(false);
      rasterizeGlyphAtlasInto(glyphSpec.glyphs, glyphOutW);
      sink += glyphOutW[100] as number;
    }),
    bench('ambient.horizon 65x65 (TS)', () => {
      bakeHorizonOcclusionCpuTs(heights, H_SIDE, H_SIDE, 4, horOutTs);
      sink += horOutTs[0] as number;
    }),
    bench('ambient.horizon 65x65 (WASM)', () => {
      setHorizonWasmFallbackForTest(false);
      bakeHorizonOcclusionCpu(heights, H_SIDE, H_SIDE, 4, horOutW);
      sink += horOutW[0] as number;
    }),
    bench('atmosphere.lut legacy 12pg tree-shaken (TS)', () => {
      sink += buildAtmosLutsCpuTs(RING).transmittance[0] as number;
    }),
    bench('atmosphere.lut legacy 12pg tree-shaken (WASM)', () => {
      sink += buildAtmosLutsCpu(RING).transmittance[0] as number;
    }),
    { time: 80, warmupTime: 25, iterations: 5 },
  );

  for (const label of [
    'worldMarkings.atlas 128px',
    'inscriptions.glyphAtlas 768x512',
    'ambient.horizon 65x65',
    'atmosphere.lut legacy 12pg tree-shaken',
  ] as const) {
    const tsMs = r.get(`${label} (TS)`).latency.mean;
    const wMs = r.get(`${label} (WASM)`).latency.mean;
    console.log(
      `[render-atlas] ${label.padEnd(40)} ts=${tsMs.toFixed(4)}ms wasm=${wMs.toFixed(4)}ms speedup=${(tsMs / wMs).toFixed(2)}x`,
    );
  }
  expect(Number.isFinite(sink)).toBe(true);
});

test('render-geo: digging/surface-nets & building-kernel (16 pg) pure-TS vs WASM', async ({
  bench,
}) => {
  // 18^3 padded (16^3 interior + pad=1) signed-distance sphere chunk for Surface Nets.
  const SIZE = 18;
  const sdf = new Float32Array(SIZE * SIZE * SIZE);
  const mat = new Uint8Array(SIZE * SIZE * SIZE);
  for (let z = 0; z < SIZE; z++) {
    for (let y = 0; y < SIZE; y++) {
      for (let x = 0; x < SIZE; x++) {
        const dx = x - 8.5;
        const dy = y - 8.5;
        const dz = z - 8.5;
        const idx = (z * SIZE + y) * SIZE + x;
        sdf[idx] = Math.hypot(dx, dy, dz) - 5.75;
        mat[idx] = 1;
      }
    }
  }
  const chunk = { size: SIZE, pad: 1, voxelSizeM: 1, sdf, material: mat };
  const digScratch = new DigMesherScratch();
  const meshTs = meshDensityChunkTs(chunk, digScratch);
  const meshW = meshDensityChunk(chunk, digScratch);
  expect(meshW.vertexCount).toBe(meshTs.vertexCount);
  expect(meshW.vertexCount).toBeGreaterThan(0);

  // Building batch (procedural settlement) + static building mesh kit.
  const camPos = { ts0: 128, s: 12, u: 0, h: 10 };
  const batch = generateProceduralSettlementBatch(RING, 'bench-ring-key', camPos, 64);
  const bScratch = createBuildingPackScratch(4096);

  const runBuildingPack = (disabled: boolean): void => {
    try {
      setBuildingWasmDisabled(disabled);
      sink += packBuildingBatchInto(batch, camPos, RING.circumferenceM, bScratch, 1500, RING);
    } finally {
      setBuildingWasmDisabled(false);
    }
  };

  const runBuildingMeshes = (disabled: boolean): void => {
    try {
      setBuildingWasmDisabled(disabled);
      const m = buildAllBuildingMeshes();
      sink += m.vertices.length;
    } finally {
      setBuildingWasmDisabled(false);
    }
  };

  const r = await bench.compare(
    bench('digging.surfaceNets 16^3 (TS)', () => {
      sink += meshDensityChunkTs(chunk, digScratch).vertexCount;
    }),
    bench('digging.surfaceNets 16^3 (WASM)', () => {
      sink += meshDensityChunk(chunk, digScratch).vertexCount;
    }),
    bench('building.packBatch (TS)', () => runBuildingPack(true)),
    bench('building.packBatch (WASM)', () => runBuildingPack(false)),
    bench('building.buildAllMeshes (TS)', () => runBuildingMeshes(true)),
    bench('building.buildAllMeshes (WASM)', () => runBuildingMeshes(false)),
    { time: 80, warmupTime: 25, iterations: 6 },
  );

  for (const label of [
    'digging.surfaceNets 16^3',
    'building.packBatch',
    'building.buildAllMeshes',
  ] as const) {
    const tsMs = r.get(`${label} (TS)`).latency.mean;
    const wMs = r.get(`${label} (WASM)`).latency.mean;
    console.log(
      `[render-geo] ${label.padEnd(26)} ts=${tsMs.toFixed(4)}ms wasm=${wMs.toFixed(4)}ms speedup=${(tsMs / wMs).toFixed(2)}x`,
    );
  }
  expect(Number.isFinite(sink)).toBe(true);
});
