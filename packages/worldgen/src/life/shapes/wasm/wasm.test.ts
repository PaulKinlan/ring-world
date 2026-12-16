import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { type PlantLeaf, plantSpecies, type TreeSpecies } from '@arcward/content';
import { TREE_VARIANTS } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { Pcg32, seedFromName } from '@arcward/rng';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  emitFoliageSites,
  type LeafBounds,
  type LeafSite,
  mergeLeafSitesForLod1,
} from '../foliage.ts';
import { MeshBuilder, type TubeRing, v3 } from '../geom.ts';
import { fingerprintTreeMesh } from '../golden-cases.ts';
import { growTree } from '../grow.ts';
import { FROND_KERNEL_WASM_B64, SHAPES_KERNEL_WASM_B64 } from './bytes.ts';
import {
  disposeShapesWasmInstances,
  getShapesWasmModules,
  isShapesWasmEnabled,
  isShapesWasmSupported,
  setShapesWasmEnabled,
  tryEmitFoliageSitesWasm,
  tryEmitTubeWasm,
} from './runtime.ts';

function decodeLength(b64: string): number {
  return atob(b64).length;
}

function assertBufferBytesEqual(
  actual: Float32Array | Uint32Array,
  expected: Float32Array | Uint32Array,
  label: string,
): void {
  expect(actual.length, `${label} length`).toBe(expected.length);
  const aBytes = new Uint8Array(actual.buffer, actual.byteOffset, actual.byteLength);
  const eBytes = new Uint8Array(expected.buffer, expected.byteOffset, expected.byteLength);
  for (let i = 0; i < aBytes.length; i++) {
    if (aBytes[i] !== eBytes[i]) {
      throw new Error(
        `${label} byte mismatch at byte ${i} (elem ${i >> 2}): got ${actual[i >> 2]} vs expected ${expected[i >> 2]}`,
      );
    }
  }
}

afterEach(() => {
  vi.resetModules();
});

describe('worldgen-life-shapes-wasm', () => {
  it('compiles shapes-kernel and frond-kernel synchronously within 4096 bytes each with fixed-width SIMD (0 relaxed), bounded memory, and clean dispose re-instantiation', () => {
    const modules = [
      { name: 'shapes-kernel', b64: SHAPES_KERNEL_WASM_B64 },
      { name: 'frond-kernel', b64: FROND_KERNEL_WASM_B64 },
    ] as const;
    for (const mod of modules) {
      expect(decodeLength(mod.b64), `${mod.name} <= 4096 B`).toBeLessThanOrEqual(4096);
      const watSrc = readFileSync(resolve(import.meta.dirname, `${mod.name}.wat`), 'utf8');
      const watCodeOnly = watSrc.replace(/;;.*$/gm, '');
      expect(watCodeOnly, `${mod.name}.wat zero memory.grow`).not.toMatch(/\bmemory\.grow\b/);
      expect(watCodeOnly, `${mod.name}.wat uses fixed-width SIMD`).toMatch(
        /\b(v128|f64x2|f32x4|i32x4|i64x2|i8x16)\b/,
      );
      expect(watCodeOnly, `${mod.name}.wat zero Relaxed SIMD`).not.toMatch(/\brelaxed\b/i);

      const diskBytes = new Uint8Array(
        readFileSync(resolve(import.meta.dirname, `${mod.name}.wasm`)),
      );
      expect(diskBytes.byteLength, `${mod.name}.wasm <= 4096 B`).toBeLessThanOrEqual(4096);
      expect(diskBytes.includes(0xfd), `${mod.name}.wasm emits 0xfd SIMD opcodes`).toBe(true);
      expect(Buffer.from(diskBytes).toString('base64'), `${mod.name} matches bytes.ts`).toBe(
        mod.b64,
      );

      const wasmMod = new WebAssembly.Module(diskBytes);
      expect(WebAssembly.Module.imports(wasmMod), `${mod.name} 0 imports`).toEqual([]);
      const inst = new WebAssembly.Instance(wasmMod);
      const mem = inst.exports.mem as WebAssembly.Memory;
      expect(() => mem.grow(1), `${mod.name} bounded memory`).toThrow(RangeError);
    }

    expect(isShapesWasmSupported()).toBe(true);
    expect(isShapesWasmEnabled()).toBe(true);
    const { shapes, frond } = getShapesWasmModules();
    expect(shapes).toBeInstanceOf(WebAssembly.Module);
    expect(frond).toBeInstanceOf(WebAssembly.Module);

    const treeSpecies = plantSpecies().find((s): s is TreeSpecies => s.kind === 'tree');
    expect(treeSpecies).toBeDefined();
    if (!treeSpecies) return;
    const seed = seedFromName('dispose-reinit-parity');
    const before = growTree(treeSpecies, 0, seed, 0);
    disposeShapesWasmInstances();
    const after = growTree(treeSpecies, 0, seed, 0);
    assertBufferBytesEqual(after.positions, before.positions, 'dispose.positions');
    assertBufferBytesEqual(after.normals, before.normals, 'dispose.normals');
    assertBufferBytesEqual(after.attrs, before.attrs, 'dispose.attrs');
    assertBufferBytesEqual(after.indices, before.indices, 'dispose.indices');
  });

  it('produces 0-ULP bit-for-bit identical TreeMesh across every species and variant', () => {
    const trees = plantSpecies()
      .map((species, index) => ({ species, index }))
      .filter((e): e is { species: TreeSpecies; index: number } => e.species.kind === 'tree');
    const seed = seedFromName('parity-trees');

    for (const { species, index } of trees) {
      for (let variant = 0; variant < TREE_VARIANTS; variant++) {
        setShapesWasmEnabled(false);
        const tsMesh = growTree(species, index, seed, variant);
        setShapesWasmEnabled(true);
        let wasmMesh: ReturnType<typeof growTree>;
        try {
          wasmMesh = growTree(species, index, seed, variant);
        } finally {
          setShapesWasmEnabled(true);
        }

        const label = `${species.id}#${variant}`;
        expect(wasmMesh.lods, `${label} lods`).toEqual(tsMesh.lods);
        expect(wasmMesh.heightM, `${label} heightM`).toBe(tsMesh.heightM);
        expect(wasmMesh.radiusM, `${label} radiusM`).toBe(tsMesh.radiusM);
        assertBufferBytesEqual(wasmMesh.positions, tsMesh.positions, `${label}.positions`);
        assertBufferBytesEqual(wasmMesh.normals, tsMesh.normals, `${label}.normals`);
        assertBufferBytesEqual(wasmMesh.attrs, tsMesh.attrs, `${label}.attrs`);
        assertBufferBytesEqual(wasmMesh.indices, tsMesh.indices, `${label}.indices`);
        expect(fingerprintTreeMesh(wasmMesh), `${label} hash`).toBe(fingerprintTreeMesh(tsMesh));
      }
    }
  });

  it('matches TS bit-for-bit on multi-chunk foliage, clamping bounds, and tube options', () => {
    const seed = seedFromName('foliage-chunks-bounds');
    const rings: TubeRing[] = Array.from({ length: 8 }, (_, i) => ({
      pos: v3(i * 0.25, i * 1.1, i * -0.15),
      dir: v3(0.1, 0.98, -0.05),
      u: v3(0.99, -0.1, 0),
      v: v3(0, 0.05, 0.998),
      radius: 0.45 * (1 - i * 0.08),
      slope: 0.04,
      sway: i * 0.12,
      lockGround: i === 0,
    }));

    // 260 sites crosses > 2 chunks of MAX_CHUNK (128) and stresses finite/zero clamping bounds.
    const sites: LeafSite[] = Array.from({ length: 260 }, (_, i) => ({
      pos: v3(((i % 13) - 6) * 0.65, 0.2 + (i % 9) * 0.7, (((i * 5) % 13) - 6) * 0.65),
      dir: v3(((i % 5) - 2) * 0.35, 0.7, ((i % 7) - 3) * 0.28),
      upHint: i % 4 === 0 ? v3(0, 1, 0) : v3(0.15, 0.9, -0.2),
      radius: 0.65 + (i % 4) * 0.15,
      sway: 0.2 + (i % 5) * 0.14,
      groupId: Math.floor(i / 6),
      archDrop: 0.15 + (i % 3) * 0.2,
      flattenY: 0.55 + (i % 4) * 0.15,
      widthScale: 0.8 + (i % 3) * 0.25,
    }));

    const boundsCases: LeafBounds[] = [
      { minY: 0.5, maxY: Number.POSITIVE_INFINITY, maxR: Number.POSITIVE_INFINITY },
      { minY: 1.0, maxY: 5.0, maxR: 2.25 },
      { minY: 0.0, maxY: 2.5, maxR: 0 },
    ];
    const leafKinds: PlantLeaf[] = ['card', 'needle', 'frond'];

    const runCase = (
      leafKind: PlantLeaf,
      bounds: LeafBounds,
      simplified: boolean,
      closeTip: boolean,
      radialSides: number,
    ) => {
      const b = new MeshBuilder(2048, 8192);
      b.emitTube(rings, radialSides, closeTip);
      const lod0 = b.iCount;
      emitFoliageSites(b, leafKind, sites, new Pcg32(seed), bounds, simplified);
      return b.finalize(lod0);
    };

    try {
      for (const leafKind of leafKinds) {
        for (const bounds of boundsCases) {
          for (const simplified of [false, true]) {
            const closeTip = !simplified;
            const radialSides = simplified ? 5 : 8;
            setShapesWasmEnabled(false);
            const tsMesh = runCase(leafKind, bounds, simplified, closeTip, radialSides);
            setShapesWasmEnabled(true);
            const wasmMesh = runCase(leafKind, bounds, simplified, closeTip, radialSides);

            const tag = `${leafKind}-simp=${simplified}-maxR=${bounds.maxR}`;
            assertBufferBytesEqual(wasmMesh.positions, tsMesh.positions, `${tag}.pos`);
            assertBufferBytesEqual(wasmMesh.normals, tsMesh.normals, `${tag}.norm`);
            assertBufferBytesEqual(wasmMesh.attrs, tsMesh.attrs, `${tag}.attr`);
            assertBufferBytesEqual(wasmMesh.indices, tsMesh.indices, `${tag}.idx`);
          }
        }
      }
    } finally {
      setShapesWasmEnabled(true);
    }
  });

  it('measures TS vs WASM performance across growTree and foliage+tube kernels (Rule 9)', async () => {
    const trees = plantSpecies()
      .map((species, index) => ({ species, index }))
      .filter((e): e is { species: TreeSpecies; index: number } => e.species.kind === 'tree');
    const seed = seedFromName('perf-trees');

    const rings: TubeRing[] = Array.from({ length: 6 }, (_, i) => ({
      pos: v3(0, i * 1.5, 0),
      dir: v3(0, 1, 0),
      u: v3(1, 0, 0),
      v: v3(0, 0, 1),
      radius: 0.4 * (1 - i * 0.12),
      slope: 0.05,
      sway: i * 0.15,
    }));
    const sites: LeafSite[] = Array.from({ length: 300 }, (_, i) => ({
      pos: v3((i % 10) * 0.4, 3 + (i % 7) * 0.5, ((i * 3) % 10) * 0.4),
      dir: v3(0.4, 0.8, 0.4),
      upHint: v3(0, 1, 0),
      radius: 0.9,
      sway: 0.5,
      groupId: Math.floor(i / 8),
      archDrop: 0.3,
      flattenY: 0.7,
      widthScale: 1,
    }));
    const bounds = { minY: 0.5, maxY: Number.POSITIVE_INFINITY, maxR: Number.POSITIVE_INFINITY };

    let sink = 0;
    const runGrowAll = () => {
      for (const { species, index } of trees) {
        for (let variant = 0; variant < TREE_VARIANTS; variant++) {
          sink += growTree(species, index, seed, variant).indices.length;
        }
      }
    };
    const runKernelBatch = () => {
      const b = new MeshBuilder(4096, 16384);
      for (let r = 0; r < 40; r++) b.emitTube(rings, 6, true);
      emitFoliageSites(b, 'card', sites, new Pcg32(seed), bounds, false);
      const merged = mergeLeafSitesForLod1(sites, 4, 'card');
      emitFoliageSites(b, 'card', merged, new Pcg32(seed), bounds, true);
      sink += b.finalize(12).indices.length;
    };

    let mGrowTs: Awaited<ReturnType<typeof measureBudget>>;
    let mGrowWasm: Awaited<ReturnType<typeof measureBudget>>;
    let mGeomTs: Awaited<ReturnType<typeof measureBudget>>;
    let mGeomWasm: Awaited<ReturnType<typeof measureBudget>>;

    try {
      setShapesWasmEnabled(false);
      mGrowTs = await measureBudget(runGrowAll, { rounds: 5, warmups: 1 });
      mGeomTs = await measureBudget(runKernelBatch, { rounds: 5, warmups: 1 });

      setShapesWasmEnabled(true);
      mGrowWasm = await measureBudget(runGrowAll, { rounds: 5, warmups: 1 });
      mGeomWasm = await measureBudget(runKernelBatch, { rounds: 5, warmups: 1 });
    } finally {
      setShapesWasmEnabled(true);
    }

    const totalTrees = trees.length * TREE_VARIANTS;
    // Real worker budget per tree variant is 20 ms (`perf.browser.test.ts`); 10x ceiling guards CI flakiness.
    const TREE_BUDGET_MS = 20;
    expect(sink).toBeGreaterThan(0);
    expect(mGrowWasm.normalisedMs / totalTrees).toBeLessThan(TREE_BUDGET_MS * 10);

    console.log(
      `life-shapes growTree (32 trees): TS=${(mGrowTs.ms / totalTrees).toFixed(4)}ms/tree | WASM=${(mGrowWasm.ms / totalTrees).toFixed(4)}ms/tree (${(mGrowTs.ms / mGrowWasm.ms).toFixed(2)}x) | kernel(40tubes+300cards): TS=${mGeomTs.ms.toFixed(4)}ms | WASM=${mGeomWasm.ms.toFixed(4)}ms (${(mGeomTs.ms / mGeomWasm.ms).toFixed(2)}x)`,
    );
  });

  it('rejects non-integer radialSides, unknown leafKind, null inputs & u32 overflow without advancing RNG (#1889)', () => {
    const rings: TubeRing[] = Array.from({ length: 4 }, (_, i) => ({
      pos: v3(0, i, 0),
      dir: v3(0, 1, 0),
      u: v3(1, 0, 0),
      v: v3(0, 0, 1),
      radius: 0.3,
      slope: 0,
      sway: 0,
      lockGround: i === 0,
    }));
    const sink = new MeshBuilder(64, 128);
    expect(tryEmitTubeWasm(sink, rings, Number.NaN, true)).toBe(false);
    expect(tryEmitTubeWasm(sink, rings, 4.5, true)).toBe(false);
    expect(
      tryEmitTubeWasm({ vCount: 0xffff_fffe, appendWasmBatch: () => {} }, rings, 6, true),
    ).toBe(false);
    expect(sink.vCount).toBe(0);

    const seed = seedFromName('shapes-guards-1889');
    const rng = new Pcg32(seed);
    const refRng = new Pcg32(seed);
    const site: LeafSite = {
      pos: v3(0, 1, 0),
      dir: v3(0, 1, 0),
      upHint: v3(0, 1, 0),
      radius: 0.5,
      sway: 0.2,
      groupId: 0,
      archDrop: 0.1,
      flattenY: 0.6,
      widthScale: 1,
    };
    const bounds: LeafBounds = { minY: 0, maxY: 10, maxR: 5 };
    expect(
      tryEmitFoliageSitesWasm(sink, 'invalid' as unknown as PlantLeaf, [site], rng, bounds, false),
    ).toBe(false);
    expect(
      tryEmitFoliageSitesWasm(
        sink,
        'card',
        [site, null as unknown as LeafSite],
        rng,
        bounds,
        false,
      ),
    ).toBe(false);
    expect(
      tryEmitFoliageSitesWasm(sink, 'card', [site], rng, null as unknown as LeafBounds, false),
    ).toBe(false);
    // Rejected calls must leave RNG state untouched so TS fallback stays bit-exact.
    expect(rng.nextU32()).toBe(refRng.nextU32());
  });

  it('falls back cleanly to pure-TS without retry storms when WebAssembly.Instance throws OOM (#3686)', async () => {
    const treeSpecies = plantSpecies().find((s): s is TreeSpecies => s.kind === 'tree');
    expect(treeSpecies).toBeDefined();
    if (!treeSpecies) return;

    setShapesWasmEnabled(false);
    const seed = seedFromName('shapes-oom-fallback-3686');
    const refTree = growTree(treeSpecies, 0, seed, 0);
    setShapesWasmEnabled(true);

    const origInstance = WebAssembly.Instance;
    for (const failAtAttempt of [1, 2]) {
      let instanceAttempts = 0;
      WebAssembly.Instance = new Proxy(origInstance, {
        construct(target, args, newTarget) {
          instanceAttempts++;
          if (instanceAttempts >= failAtAttempt) {
            throw new RangeError(
              'WebAssembly.Instance(): Out of memory: Cannot allocate Wasm memory for new instance',
            );
          }
          return Reflect.construct(target, args, newTarget);
        },
      });

      try {
        vi.resetModules();
        const freshRuntime = await import('./runtime.ts');
        const freshGrow = await import('../grow.ts');
        expect(freshRuntime.isShapesWasmSupported()).toBe(false);
        expect(freshRuntime.isShapesWasmSupported()).toBe(false);
        expect(freshRuntime.getShapesWasmModules()).toEqual({ shapes: null, frond: null });
        expect(instanceAttempts).toBe(failAtAttempt);

        // growTree also triggers fresh @arcward/detmath modules under OOM and must stay bit-exact without retry storms.
        const fallbackTree = freshGrow.growTree(treeSpecies, 0, seed, 0);
        expect(fingerprintTreeMesh(fallbackTree)).toBe(fingerprintTreeMesh(refTree));
        const attemptsAfterFirstGrow = instanceAttempts;
        freshGrow.growTree(treeSpecies, 0, seed, 1);
        expect(instanceAttempts).toBe(attemptsAfterFirstGrow);
      } finally {
        WebAssembly.Instance = origInstance;
        vi.resetModules();
      }
    }
  });
});
