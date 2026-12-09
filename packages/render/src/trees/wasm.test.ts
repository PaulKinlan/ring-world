// Synchronous zero-import WAT/WASM parity, edge-case, workerd-fallback, and budget tests
// for `packages/render/src/trees/` (0 raw performance.now() calls).
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  PLANT_FIELD,
  PLANT_INSTANCE_FLOATS,
  PLANT_TILE_LEVEL,
  type PlantTile,
  TREE_VARIANTS,
  type TreeMesh,
} from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { describe, expect, it } from 'vitest';
import { interleaveTreeVertices, interleaveTreeVerticesTs, TREE_VERTEX_FLOATS } from './meshes.ts';
import { PACKED_TREE_INSTANCE_U32S, packPlantTile, packPlantTileTs } from './residency.ts';
import { resolveWat2Wasm } from './wasm/build.ts';
import { TREES_KERNEL_WASM_B64, TREES_KERNEL_WASM_BYTES } from './wasm/bytes.ts';
import { getTreesWasmModule, isTreesWasmSupported, setTreesWasmEnabledForTests } from './wasm.ts';

function makeMixedTile(count: number): PlantTile {
  const instances = new Float32Array(count * PLANT_INSTANCE_FLOATS);
  for (let i = 0; i < count; i++) {
    const o = i * PLANT_INSTANCE_FLOATS;
    instances[o + PLANT_FIELD.ds] = ((i * 73.125) % 270) - 5; // tests < 0 and > 256 clamping
    instances[o + PLANT_FIELD.du] = ((i * 41.375) % 270) - 5;
    instances[o + PLANT_FIELD.h] = -12 + ((i * 19.5) % 240);
    instances[o + PLANT_FIELD.yaw] = ((i * 2.13) % 20) - 10; // tests negative floorMod
    instances[o + PLANT_FIELD.scale] = 0.25 + ((i * 0.37) % 18); // tests > 16 clamping
    instances[o + PLANT_FIELD.species] = i % 16; // includes high slots (> 31 for maskHi)
    instances[o + PLANT_FIELD.variant] = i % TREE_VARIANTS;
    instances[o + PLANT_FIELD.tint] = ((i % 25) - 2) / 20; // tests < 0 and > 1 tint
  }
  return {
    key: { level: PLANT_TILE_LEVEL, ts: 4, tu: -1 },
    ringKey: 'trees-wasm-parity',
    count,
    instances,
  };
}

function makeMesh(verts: number, normVerts = verts, attrVerts = verts): TreeMesh {
  const positions = new Float32Array(verts * 3);
  const normals = new Float32Array(normVerts * 3);
  const attrs = new Float32Array(attrVerts * 2);
  for (let i = 0; i < positions.length; i++) positions[i] = Math.sin(i * 0.13) * 12;
  for (let i = 0; i < normals.length; i++) normals[i] = Math.cos(i * 0.07);
  for (let i = 0; i < attrs.length; i++) attrs[i] = (i % 97) / 97;
  return {
    species: 1,
    variant: 2,
    positions,
    normals,
    attrs,
    indices: new Uint32Array(3),
    lods: [
      { first: 0, count: 3 },
      { first: 0, count: 3 },
    ],
    heightM: 18,
    radiusM: 6,
  };
}

describe('packages/render/trees WASM kernel', () => {
  it('validates compiled <= 4,096 B zero-import WASM module parity with committed bytes', () => {
    expect(TREES_KERNEL_WASM_BYTES).toBeGreaterThan(0);
    expect(TREES_KERNEL_WASM_BYTES).toBeLessThanOrEqual(4096);

    const decoded = Buffer.from(TREES_KERNEL_WASM_B64, 'base64');
    expect(decoded.byteLength).toBe(TREES_KERNEL_WASM_BYTES);
    expect(decoded[0]).toBe(0x00);
    expect(decoded[1]).toBe(0x61);
    expect(decoded[2]).toBe(0x73);
    expect(decoded[3]).toBe(0x6d);

    const dir = dirname(fileURLToPath(import.meta.url));
    const committed = readFileSync(join(dir, 'wasm', 'trees-kernel.wasm'));
    expect(Buffer.compare(decoded, committed)).toBe(0);
    expect(WebAssembly.validate(decoded)).toBe(true);

    const mod = getTreesWasmModule();
    expect(mod).not.toBeNull();
    if (mod) {
      expect(WebAssembly.Module.imports(mod)).toHaveLength(0);
    }
    expect(isTreesWasmSupported()).toBe(true);
    expect(typeof resolveWat2Wasm).toBe('function');
  });

  it('matches TS packPlantTile bit-for-bit across full tiles, skip slots, masks, NaNs, and high species', () => {
    const slotLookup = (sp: number, v: number): number => {
      if (sp === 15) return -1; // grass/shrub skip
      if (sp >= 12) return 40 + ((sp - 12) * 4 + v); // exercises maskHi bits (>= 32)
      return (sp * 4 + v) % 64;
    };

    for (const count of [0, 1, 512, 4096]) {
      const tile = makeMixedTile(count);
      const outW = new Uint32Array(Math.max(1, count) * PACKED_TREE_INSTANCE_U32S);
      const outT = new Uint32Array(Math.max(1, count) * PACKED_TREE_INSTANCE_U32S);

      const mW = packPlantTile(tile, outW, slotLookup);
      const mT = packPlantTileTs(tile, outT, slotLookup);
      expect(mW).toEqual(mT);
      for (let i = 0; i < mT.count * PACKED_TREE_INSTANCE_U32S; i++) {
        expect(outW[i]).toBe(outT[i]);
      }
    }

    // Corrupt rows + high species (> 128) + small out buffer cap.
    const tricky = makeMixedTile(16);
    tricky.instances[0 * PLANT_INSTANCE_FLOATS + PLANT_FIELD.h] = Number.NaN;
    tricky.instances[1 * PLANT_INSTANCE_FLOATS + PLANT_FIELD.scale] = 0;
    tricky.instances[2 * PLANT_INSTANCE_FLOATS + PLANT_FIELD.ds] = Number.POSITIVE_INFINITY;
    tricky.instances[3 * PLANT_INSTANCE_FLOATS + PLANT_FIELD.yaw] = Number.NEGATIVE_INFINITY;
    tricky.instances[4 * PLANT_INSTANCE_FLOATS + PLANT_FIELD.tint] = Number.NaN;
    tricky.instances[5 * PLANT_INSTANCE_FLOATS + PLANT_FIELD.species] = -0.2; // Math.round(-0.2) === 0!
    tricky.instances[6 * PLANT_INSTANCE_FLOATS + PLANT_FIELD.species] = -0.6; // skips
    tricky.instances[7 * PLANT_INSTANCE_FLOATS + PLANT_FIELD.variant] = TREE_VARIANTS; // skips
    tricky.instances[8 * PLANT_INSTANCE_FLOATS + PLANT_FIELD.species] = 300; // > LUT_SPECIES_CAP

    const capOutW = new Uint32Array(6 * PACKED_TREE_INSTANCE_U32S);
    const capOutT = new Uint32Array(6 * PACKED_TREE_INSTANCE_U32S);
    const highLookup = (sp: number, v: number): number => (sp === 300 ? 63 : sp * 4 + v);

    const mcW = packPlantTile(tricky, capOutW, highLookup);
    const mcT = packPlantTileTs(tricky, capOutT, highLookup);
    expect(mcW).toEqual(mcT);
    for (let i = 0; i < mcT.count * PACKED_TREE_INSTANCE_U32S; i++) {
      expect(capOutW[i]).toBe(capOutT[i]);
    }
  });

  it('matches TS interleaveTreeVertices bit-for-bit including short/partial arrays', () => {
    for (const [verts, nv, av] of [
      [0, 0, 0],
      [64, 64, 64],
      [4096, 4096, 4096],
      [32, 10, 12], // partial normals & attrs trigger fallback default (0, 1, 0) / (0, 0)
    ] as const) {
      const mesh = makeMesh(verts, nv, av);
      const outW = new Float32Array(Math.max(1, verts) * TREE_VERTEX_FLOATS);
      const outT = new Float32Array(Math.max(1, verts) * TREE_VERTEX_FLOATS);

      const nW = interleaveTreeVertices(mesh, outW);
      const nT = interleaveTreeVerticesTs(mesh, outT);
      expect(nW).toBe(nT);
      for (let i = 0; i < verts * TREE_VERTEX_FLOATS; i++) {
        expect(outW[i]).toBe(outT[i]);
      }
    }
  });

  it('falls back transparently to pure TS when WASM is unavailable (workerd CSP safety)', () => {
    const tile = makeMixedTile(128);
    const mesh = makeMesh(128);
    const pW = new Uint32Array(128 * PACKED_TREE_INSTANCE_U32S);
    const pF = new Uint32Array(128 * PACKED_TREE_INSTANCE_U32S);
    const vW = new Float32Array(128 * TREE_VERTEX_FLOATS);
    const vF = new Float32Array(128 * TREE_VERTEX_FLOATS);

    const lookup = (sp: number, v: number): number => (sp * 4 + v) % 64;
    const metaW = packPlantTile(tile, pW, lookup);
    const vertsW = interleaveTreeVertices(mesh, vW);

    try {
      setTreesWasmEnabledForTests(false);
      const metaF = packPlantTile(tile, pF, lookup);
      const vertsF = interleaveTreeVertices(mesh, vF);
      expect(metaF).toEqual(metaW);
      expect(vertsF).toBe(vertsW);
      expect(Array.from(pF)).toEqual(Array.from(pW));
      expect(Array.from(vF)).toEqual(Array.from(vW));
    } finally {
      setTreesWasmEnabledForTests(true);
    }
  });

  it('meets normalized CPU budgets for 4,096-tree tile pack and 4,096-vert interleave via measureBudget', async () => {
    const tile = makeMixedTile(4096);
    const outPacked = new Uint32Array(4096 * PACKED_TREE_INSTANCE_U32S);
    const lookup = (sp: number, v: number): number => (sp * 4 + v) % 64;
    const mPack = await measureBudget(() => {
      packPlantTile(tile, outPacked, lookup);
    });

    const mesh = makeMesh(4096);
    const outVerts = new Float32Array(4096 * TREE_VERTEX_FLOATS);
    const mMesh = await measureBudget(() => {
      interleaveTreeVertices(mesh, outVerts);
    });

    console.log(
      `[render-trees-wasm] packPlantTile(4096): norm=${mPack.normalisedMs.toFixed(4)} ms; interleaveTreeVertices(4096): norm=${mMesh.normalisedMs.toFixed(4)} ms (factor=${mPack.runnerFactor.toFixed(2)})`,
    );
    // AGENTS.md Rule 9: 10x real 0.5 ms / 0.3 ms CI ceilings.
    expect(mPack.normalisedMs).toBeLessThan(5.0);
    expect(mMesh.normalisedMs).toBeLessThan(3.0);
  });
});
