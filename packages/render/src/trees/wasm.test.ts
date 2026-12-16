// Synchronous zero-import WAT/WASM parity, edge-case, workerd-fallback, and budget tests
// for `packages/render/src/trees/` (0 raw performance.now() calls).
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  PLANT_FIELD,
  PLANT_INSTANCE_FLOATS,
  PLANT_TILE_LEVEL,
  type PlantTile,
  type RingSpec,
  TILE_BASE_M,
  TREE_VARIANTS,
  type TreeMesh,
} from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { debugRing } from '../debug/ring.ts';
import { RENDER_WASM_TIER1_IDLE_MS } from '../wasm-idle.ts';
import { interleaveTreeVertices, interleaveTreeVerticesTs, TREE_VERTEX_FLOATS } from './meshes.ts';
import {
  createPlantSelectScratch,
  PACKED_TREE_INSTANCE_U32S,
  packPlantTile,
  packPlantTileTs,
  selectPlantTilesInto,
  selectPlantTilesTs,
} from './residency.ts';
import { resolveWat2Wasm } from './wasm/build.ts';
import { TREES_KERNEL_WASM_B64, TREES_KERNEL_WASM_BYTES } from './wasm/bytes.ts';
import {
  disposeTreesWasmInstance,
  getTreesWasmMemoryBytesForTest,
  getTreesWasmModule,
  interleaveTreeVerticesWasm,
  isTreesWasmSupported,
  resetTreesWasmForTests,
  setTreesWasmEnabledForTests,
} from './wasm.ts';

function stripWatComments(src: string): string {
  return src.replace(/;;.*$/gm, '');
}

function stripTsComments(src: string): string {
  return src.replace(/\/\/.*$/gm, '').replace(/\/\*[\s\S]*?\*\//g, '');
}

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
  afterEach(() => {
    vi.useRealTimers();
    resetTreesWasmForTests();
  });

  it('validates compiled <= 4,096 B zero-import fixed-width SIMD WASM module parity with committed bytes', () => {
    expect(TREES_KERNEL_WASM_BYTES).toBeGreaterThan(0);
    expect(TREES_KERNEL_WASM_BYTES).toBeLessThanOrEqual(4096);

    const decoded = Buffer.from(TREES_KERNEL_WASM_B64, 'base64');
    expect(decoded.byteLength).toBe(TREES_KERNEL_WASM_BYTES);
    expect(decoded.includes(0xfd)).toBe(true);
    expect(decoded[0]).toBe(0x00);
    expect(decoded[1]).toBe(0x61);
    expect(decoded[2]).toBe(0x73);
    expect(decoded[3]).toBe(0x6d);

    const dir = dirname(fileURLToPath(import.meta.url));
    const watSrc = stripWatComments(readFileSync(join(dir, 'wasm', 'trees-kernel.wat'), 'utf8'));
    expect(watSrc).not.toContain('memory.grow');
    expect(watSrc).toContain('(memory (export "memory") 2 64)');
    expect(watSrc).toMatch(/\b(i32x4|i64x2|f32x4|f64x2|i8x16|v128)\./);
    expect(watSrc).not.toMatch(/\brelaxed_/);

    const wasmTsSrc = stripTsComments(readFileSync(join(dir, 'wasm.ts'), 'utf8'));
    expect(wasmTsSrc).not.toMatch(/\batob\b|\bBuffer\b|\bDate\.now\b/);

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
    if (resolveWat2Wasm()) {
      execFileSync(process.execPath, [join(dir, 'wasm', 'build.ts'), '--check'], {
        stdio: 'pipe',
      });
    }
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

      const small: RingSpec = { ...debugRing(2 * Math.PI * 5e6), ringClass: 'small', widthM: 1024 };
      const scW = createPlantSelectScratch();
      const scF = createPlantSelectScratch();
      setTreesWasmEnabledForTests(true);
      const nW = selectPlantTilesInto(
        {
          ring: small,
          cam: { ts0: 0, s: 12, u: 10, h: 5 },
          maxDistM: 1200,
          yaw: 0.4,
          pitch: -0.1,
          fovRad: 1.05,
          aspect: 16 / 9,
          frustumCull: true,
        },
        scW,
      );
      setTreesWasmEnabledForTests(false);
      const nF = selectPlantTilesInto(
        {
          ring: small,
          cam: { ts0: 0, s: 12, u: 10, h: 5 },
          maxDistM: 1200,
          yaw: 0.4,
          pitch: -0.1,
          fovRad: 1.05,
          aspect: 16 / 9,
          frustumCull: true,
        },
        scF,
      );
      expect(nF).toBe(nW);
      for (let i = 0; i < nW; i++) {
        expect(scF.tiles[i]?.keyStr).toBe(scW.tiles[i]?.keyStr);
        expect(scF.tiles[i]?.inView).toBe(scW.tiles[i]?.inView);
      }
    } finally {
      setTreesWasmEnabledForTests(true);
    }
  });

  it('matches TS selectPlantTilesInto across seam wrap, great ring (> 2^31 tiles), tiny wrap, and bad inputs', () => {
    const small: RingSpec = { ...debugRing(2 * Math.PI * 5e6), ringClass: 'small', widthM: 16384 };
    const great: RingSpec = { ...debugRing(9.6e11), ringClass: 'great', widthM: 1_000_000 };
    const tiny: RingSpec = { ...debugRing(2048), ringClass: 'small', widthM: 1024 };
    const halfGreatTs0 = Math.floor(great.circumferenceM / TILE_BASE_M / 2);

    const cases = [
      {
        ring: small,
        cam: { ts0: 0, s: 12.3, u: 120, h: 45 },
        maxDistM: 3000,
        yaw: 0.4,
        pitch: -0.1,
        fovRad: 1.05,
        aspect: 16 / 9,
        frustumCull: true,
      },
      {
        ring: great,
        cam: { ts0: halfGreatTs0, s: 8, u: -400_000, h: 20 },
        maxDistM: 1500,
        yaw: -1.1,
        pitch: 0.15,
        fovRad: 1.1,
        aspect: 16 / 9,
        frustumCull: true,
      },
      {
        ring: tiny,
        cam: { ts0: 2, s: 5, u: 0, h: 10 },
        maxDistM: 2000,
        yaw: 0,
        pitch: 0,
        fovRad: 1.2,
        aspect: 1,
        frustumCull: false,
      },
      {
        ring: small,
        cam: { ts0: 0, s: 0, u: 50_000, h: 10 },
        maxDistM: 500,
        yaw: 0,
        pitch: 0,
        fovRad: 1.2,
        aspect: 1,
        frustumCull: true,
      },
      {
        ring: tiny,
        cam: { ts0: 0, s: 5000, u: 0, h: 10 },
        maxDistM: 1200,
        yaw: 0,
        pitch: 0,
        fovRad: 1.2,
        aspect: 1,
        frustumCull: true,
      },
      {
        ring: tiny,
        cam: { ts0: 18, s: 0, u: 0, h: 10 },
        maxDistM: 1200,
        yaw: 0,
        pitch: 0,
        fovRad: 1.2,
        aspect: 1,
        frustumCull: true,
      },
      {
        ring: small,
        cam: { ts0: Number.NaN, s: 0, u: 0, h: 10 },
        maxDistM: 500,
        yaw: 0,
        pitch: 0,
        fovRad: 1.2,
        aspect: 1,
        frustumCull: true,
      },
    ];

    const scW = createPlantSelectScratch();
    const scT = createPlantSelectScratch();
    for (const c of cases) {
      const nW = selectPlantTilesInto(c, scW);
      const nT = selectPlantTilesTs(c, scT);
      expect(nW).toBe(nT);
      expect(scW.count).toBe(scT.count);
      for (let i = 0; i < nT; i++) {
        const tw = scW.tiles[i];
        const tt = scT.tiles[i];
        expect(tw).toBeDefined();
        expect(tt).toBeDefined();
        if (tw && tt) {
          expect(tw.key.ts).toBe(tt.key.ts);
          expect(tw.key.tu).toBe(tt.key.tu);
          expect(tw.keyStr).toBe(tt.keyStr);
          expect(tw.inView).toBe(tt.inView);
          expect(tw.originCamRelS).toBeCloseTo(tt.originCamRelS, 9);
          expect(tw.originCamRelU).toBeCloseTo(tt.originCamRelU, 9);
          expect(tw.minDistM).toBeCloseTo(tt.minDistM, 9);
          expect(tw.maxDistM).toBeCloseTo(tt.maxDistM, 9);
        }
      }
    }
  });

  it('handles cold WebAssembly === undefined and throwing WebAssembly.Module cleanly', async () => {
    const origWasm = globalThis.WebAssembly;
    try {
      vi.resetModules();
      Object.defineProperty(globalThis, 'WebAssembly', {
        value: undefined,
        configurable: true,
      });
      const modNoWasm = await import('./wasm.ts');
      expect(modNoWasm.getTreesWasmModule()).toBeNull();
      expect(modNoWasm.isTreesWasmSupported()).toBe(false);

      vi.resetModules();
      Object.defineProperty(globalThis, 'WebAssembly', {
        value: {
          Module: () => {
            throw new Error('CSP disallowed');
          },
        },
        configurable: true,
      });
      const modThrow = await import('./wasm.ts');
      expect(modThrow.getTreesWasmModule()).toBeNull();
      expect(modThrow.isTreesWasmSupported()).toBe(false);
    } finally {
      Object.defineProperty(globalThis, 'WebAssembly', {
        value: origWasm,
        configurable: true,
      });
      vi.resetModules();
    }
  });

  it('bounds linear memory at 64 pages (4 MiB) and fails closed on oversized meshes (#5830)', () => {
    const mod = getTreesWasmModule();
    expect(mod).not.toBeNull();
    if (mod) {
      const inst = new WebAssembly.Instance(mod);
      const mem = inst.exports.memory as WebAssembly.Memory;
      expect(mem.buffer.byteLength).toBe(2 * 65_536);
      expect(() => mem.grow(63)).toThrow(RangeError);
    }

    const oversizedMesh = {
      positions: new Float32Array(0),
      normals: new Float32Array(0),
      attrs: new Float32Array(0),
      indices: new Uint16Array(0),
    } as unknown as TreeMesh;
    expect(interleaveTreeVerticesWasm(oversizedMesh, 1_500_000, new Float32Array(0))).toBe(-1);
  });

  it('disposes WASM instance after 1,000 ms idle (retaining Module) and re-instantiates with bit-exact parity', () => {
    vi.useFakeTimers();
    const modBefore = getTreesWasmModule();
    expect(modBefore).not.toBeNull();

    const tile = makeMixedTile(256);
    const outW = new Uint32Array(256 * PACKED_TREE_INSTANCE_U32S);
    const outT = new Uint32Array(256 * PACKED_TREE_INSTANCE_U32S);
    const lookup = (sp: number, v: number): number => (sp * 4 + v) % 64;

    const metaTs = packPlantTileTs(tile, outT, lookup);
    const metaBefore = packPlantTile(tile, outW, lookup);
    expect(metaBefore).toEqual(metaTs);
    expect(outW).toEqual(outT);
    expect(getTreesWasmMemoryBytesForTest()).toBeGreaterThanOrEqual(2 * 65_536);

    vi.advanceTimersByTime(RENDER_WASM_TIER1_IDLE_MS - 1);
    expect(getTreesWasmMemoryBytesForTest()).toBeGreaterThanOrEqual(2 * 65_536);

    vi.advanceTimersByTime(1);
    expect(getTreesWasmMemoryBytesForTest()).toBe(0);
    expect(getTreesWasmModule()).toBe(modBefore);

    const outAfter = new Uint32Array(256 * PACKED_TREE_INSTANCE_U32S);
    const metaAfter = packPlantTile(tile, outAfter, lookup);
    expect(metaAfter).toEqual(metaTs);
    expect(outAfter).toEqual(outT);
    expect(getTreesWasmMemoryBytesForTest()).toBeGreaterThanOrEqual(2 * 65_536);

    disposeTreesWasmInstance();
    expect(getTreesWasmMemoryBytesForTest()).toBe(0);
    expect(getTreesWasmModule()).toBe(modBefore);
  });

  it('meets normalized CPU budgets for 4,096-tree pack, 4,096-vert interleave, and 3,000 m tile select via measureBudget', async () => {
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

    const great: RingSpec = {
      ...debugRing(2 * Math.PI * 21_361_414),
      ringClass: 'great',
      widthM: 16384,
    };
    const scratch = createPlantSelectScratch();
    const selParams = {
      ring: great,
      cam: { ts0: 1000, s: 12.3, u: 120, h: 45 },
      maxDistM: 3000,
      yaw: 0.4,
      pitch: -0.1,
      fovRad: 1.05,
      aspect: 16 / 9,
      frustumCull: true,
    };
    const mSelect = await measureBudget(() => {
      selectPlantTilesInto(selParams, scratch);
    });

    console.log(
      `[render-trees-wasm] packPlantTile(4096): norm=${mPack.normalisedMs.toFixed(4)} ms; interleaveTreeVertices(4096): norm=${mMesh.normalisedMs.toFixed(4)} ms; selectPlantTilesInto(3000m): norm=${mSelect.normalisedMs.toFixed(4)} ms (factor=${mSelect.runnerFactor.toFixed(2)})`,
    );
    // AGENTS.md Rule 9: 10x real 0.5 ms / 0.3 ms / 0.1 ms CI ceilings.
    expect(mPack.normalisedMs).toBeLessThan(5.0);
    expect(mMesh.normalisedMs).toBeLessThan(3.0);
    expect(mSelect.normalisedMs).toBeLessThan(1.0);
  });
});
