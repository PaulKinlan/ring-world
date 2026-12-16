import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { type ProvinceStyleData, provinceStyles } from '@arcward/content';
import type { RingSpec } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { presets, ringSpecFromSeed } from '@arcward/ringspec';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  deriveLineage,
  deriveSpecies,
  generateBiosphere,
  generateTreeOfLife,
  provinceAssemblage,
} from '../index.ts';
import {
  ASSEMBLAGE_KERNEL_WASM_B64,
  LINEAGE_KERNEL_WASM_B64,
  SPECIES_KERNEL_WASM_B64,
} from './bytes.ts';
import {
  computeAssemblageAbundances,
  disposeTreeOfLifeWasmInstances,
  getTreeOfLifeRuntime,
  isTreeOfLifeWasmActive,
  setTreeOfLifeWasmEnabled,
  tryDeriveLineagesWasm,
  tryDeriveSingleSpeciesWasm,
  tryDeriveSpeciesBatchWasm,
  tryScoreAssemblageWasm,
} from './runtime.ts';

const wasmDir = dirname(fileURLToPath(import.meta.url));

function makeSpec(seed = 42n, preset = presets.small, over: Partial<RingSpec> = {}): RingSpec {
  return {
    ...ringSpecFromSeed(seed, `tol-wasm-${seed}`, preset).spec,
    ...over,
  };
}

function serialize(value: unknown): string {
  return JSON.stringify(value, (_key, v) => (typeof v === 'bigint' ? `${v.toString()}n` : v));
}

describe('worldgen-tree-of-life-wasm', () => {
  afterEach(() => {
    setTreeOfLifeWasmEnabled(true);
  });

  it('compiles all three kernels synchronously under 4,096 B and activates cleanly', () => {
    setTreeOfLifeWasmEnabled(true);
    const rt = getTreeOfLifeRuntime();
    expect(rt).not.toBeNull();
    expect(isTreeOfLifeWasmActive()).toBe(true);
  });

  it('matches pure TypeScript bit-for-bit across presets, strangeness, variants, Unicode styles, and non-finite inputs', () => {
    const cases: { spec: RingSpec; strangeness?: number }[] = [
      {
        spec: makeSpec(1n, presets.small, { condition: 'weathered', gravityG: 1 }),
        strangeness: 0.2,
      },
      {
        spec: makeSpec(2n, presets.orbital, { condition: 'pristine', gravityG: 0.3 }),
        strangeness: 0.45,
      },
      {
        spec: makeSpec(3n, presets.great, { condition: 'failing', gravityG: 1.5 }),
        strangeness: 0.85,
      },
      {
        spec: makeSpec(7n, presets.small, { condition: 'wrecked', oceanFraction: 0.85 }),
        strangeness: 0.95,
      },
      {
        spec: makeSpec(11n, { ...presets.orbital, light: 'squares' }, { condition: 'weathered' }),
        strangeness: 0.05,
      },
    ];

    const customUnicodeStyle: ProvinceStyleData = {
      ...(provinceStyles[0] as ProvinceStyleData),
      id: 'Alpine Ridge ✨',
    };
    const badStyle: ProvinceStyleData = {
      ...(provinceStyles[0] as ProvinceStyleData),
      ridgeWeight: Number.NaN,
      heightAmplitudeM: Number.POSITIVE_INFINITY,
      paletteOffsets: {
        ...(provinceStyles[0] as ProvinceStyleData).paletteOffsets,
        grass: [Number.NaN, 0.1, Number.NEGATIVE_INFINITY],
      },
    };

    for (const c of cases) {
      setTreeOfLifeWasmEnabled(false);
      const tsBio = generateBiosphere(
        c.spec,
        c.strangeness !== undefined ? { strangenessOverride: c.strangeness } : {},
      );
      const tsTree = generateTreeOfLife(c.spec, {
        ...(c.strangeness !== undefined ? { strangenessOverride: c.strangeness } : {}),
        provinceStyles: [...provinceStyles, customUnicodeStyle],
      });
      const tsLineagesReverse = Array.from({ length: tsBio.lineageCount }, (_, k) =>
        deriveLineage(tsBio, tsBio.lineageCount - 1 - k),
      );
      const tsMultiVariant = tsTree.lineages.flatMap((l) => [
        deriveSpecies(tsBio, l, 2),
        deriveSpecies(tsBio, l, 3, customUnicodeStyle),
      ]);
      const tsRoot = tsTree.lineages[0];
      if (!tsRoot) throw new Error('expected root lineage');
      const tsBadSp = deriveSpecies(tsBio, tsRoot, 0, badStyle);
      const tsAsm = [
        ...provinceStyles.map((st, idx) => provinceAssemblage(tsTree, st, BigInt(idx + 1))),
        provinceAssemblage(tsTree, customUnicodeStyle, (1n << 40n) | 7n),
        provinceAssemblage(tsTree, badStyle, 42n),
      ];

      setTreeOfLifeWasmEnabled(true);
      const wasmBio = generateBiosphere(
        c.spec,
        c.strangeness !== undefined ? { strangenessOverride: c.strangeness } : {},
      );
      const wasmTree = generateTreeOfLife(c.spec, {
        ...(c.strangeness !== undefined ? { strangenessOverride: c.strangeness } : {}),
        provinceStyles: [...provinceStyles, customUnicodeStyle],
      });
      const wasmLineagesReverse = Array.from({ length: wasmBio.lineageCount }, (_, k) =>
        deriveLineage(wasmBio, wasmBio.lineageCount - 1 - k),
      );
      const wasmMultiVariant = wasmTree.lineages.flatMap((l) => [
        deriveSpecies(wasmBio, l, 2),
        deriveSpecies(wasmBio, l, 3, customUnicodeStyle),
      ]);
      const wasmRoot = wasmTree.lineages[0];
      if (!wasmRoot) throw new Error('expected root lineage');
      const wasmBadSp = deriveSpecies(wasmBio, wasmRoot, 0, badStyle);
      const wasmAsm = [
        ...provinceStyles.map((st, idx) => provinceAssemblage(wasmTree, st, BigInt(idx + 1))),
        provinceAssemblage(wasmTree, customUnicodeStyle, (1n << 40n) | 7n),
        provinceAssemblage(wasmTree, badStyle, 42n),
      ];

      expect(serialize(wasmTree)).toBe(serialize(tsTree));
      expect(serialize(wasmLineagesReverse)).toBe(serialize(tsLineagesReverse));
      expect(serialize(wasmMultiVariant)).toBe(serialize(tsMultiVariant));
      expect(serialize(wasmBadSp)).toBe(serialize(tsBadSp));
      expect(serialize(wasmAsm)).toBe(serialize(tsAsm));
    }
  });

  it('falls back cleanly to pure TS when dynamic Wasm is disabled (workerd mode)', () => {
    const spec = makeSpec(42n, presets.orbital);
    setTreeOfLifeWasmEnabled(true);
    const wasmTree = generateTreeOfLife(spec);
    const style = provinceStyles[0];
    if (!style) throw new Error('expected default provinceStyle');
    const wasmAsm = provinceAssemblage(wasmTree, style, 99n);

    setTreeOfLifeWasmEnabled(false);
    expect(isTreeOfLifeWasmActive()).toBe(false);
    const tsTree = generateTreeOfLife(spec);
    const tsAsm = provinceAssemblage(tsTree, style, 99n);

    expect(serialize(tsTree)).toBe(serialize(wasmTree));
    expect(serialize(tsAsm)).toBe(serialize(wasmAsm));
  });

  it('handles > 64 custom styles transparently via TS fallback without clipping', () => {
    const baseStyle = provinceStyles[0];
    if (!baseStyle) throw new Error('expected default provinceStyle');
    const manyStyles: ProvinceStyleData[] = Array.from({ length: 70 }, (_, idx) => ({
      ...baseStyle,
      id: `custom-style-${idx}`,
    }));
    const spec = makeSpec(15n, presets.small);
    setTreeOfLifeWasmEnabled(false);
    const tsTree = generateTreeOfLife(spec, { provinceStyles: manyStyles });
    setTreeOfLifeWasmEnabled(true);
    const wasmTree = generateTreeOfLife(spec, { provinceStyles: manyStyles });
    expect(wasmTree.species.length).toBe(tsTree.species.length);
    expect(serialize(wasmTree)).toBe(serialize(tsTree));
  });

  it('accelerates generateTreeOfLife and provinceAssemblage cleanly against pure TS', async () => {
    const spec = makeSpec(42n, presets.orbital);
    const batch = 100;
    let sink = 0;

    setTreeOfLifeWasmEnabled(false);
    const tsRefTree = generateTreeOfLife(spec);
    for (let i = 0; i < 16; i++) {
      generateTreeOfLife(spec);
      for (const st of provinceStyles) provinceAssemblage(tsRefTree, st, BigInt(i + 1));
    }
    const mTreeTs = await measureBudget(
      () => {
        for (let i = 0; i < batch; i++) sink += generateTreeOfLife(spec).species.length;
      },
      { rounds: 5, warmups: 1 },
    );
    const mAsmTs = await measureBudget(
      () => {
        for (let i = 0; i < batch; i++) {
          for (let s = 0; s < provinceStyles.length; s++) {
            const st = provinceStyles[s];
            if (st) sink += provinceAssemblage(tsRefTree, st, BigInt(i + s + 1)).members.length;
          }
        }
      },
      { rounds: 5, warmups: 1 },
    );

    setTreeOfLifeWasmEnabled(true);
    const wasmRefTree = generateTreeOfLife(spec);
    for (let i = 0; i < 16; i++) {
      generateTreeOfLife(spec);
      for (const st of provinceStyles) provinceAssemblage(wasmRefTree, st, BigInt(i + 1));
    }
    const mTreeWasm = await measureBudget(
      () => {
        for (let i = 0; i < batch; i++) sink += generateTreeOfLife(spec).species.length;
      },
      { rounds: 5, warmups: 1 },
    );
    const mAsmWasm = await measureBudget(
      () => {
        for (let i = 0; i < batch; i++) {
          for (let s = 0; s < provinceStyles.length; s++) {
            const st = provinceStyles[s];
            if (st) sink += provinceAssemblage(wasmRefTree, st, BigInt(i + s + 1)).members.length;
          }
        }
      },
      { rounds: 5, warmups: 1 },
    );

    const treeTsMs = mTreeTs.ms / batch;
    const treeWasmMs = mTreeWasm.ms / batch;
    const asmTsMs = mAsmTs.ms / batch;
    const asmWasmMs = mAsmWasm.ms / batch;
    expect(sink).toBeGreaterThan(0);
    // Real budget for generateTreeOfLife is 2.0 ms; fail only at 10x per AGENTS.md rule 9.
    expect(mTreeWasm.normalisedMs / batch).toBeLessThan(20.0);
    console.log(
      `worldgen-tree-of-life-wasm tree: TS=${treeTsMs.toFixed(4)}ms -> WASM=${treeWasmMs.toFixed(4)}ms (${(treeTsMs / treeWasmMs).toFixed(2)}x) | assemblage(${provinceStyles.length} styles): TS=${asmTsMs.toFixed(4)}ms -> WASM=${asmWasmMs.toFixed(4)}ms (${(asmTsMs / asmWasmMs).toFixed(2)}x, factor=${mTreeWasm.runnerFactor.toFixed(2)})`,
    );
  });

  it('guards oversized scratch strings (no memory overwrite/detachment), non-integer evalCount, OOB slots, and invalid inputs (#1885)', () => {
    const spec = makeSpec(77n, presets.small);
    const tree = generateTreeOfLife(spec);
    const bio = tree.biosphere;
    const lin0 = tree.lineages[0];
    const sp0 = tree.species[0];
    const st0 = provinceStyles[0];
    if (!lin0 || !sp0 || !st0) throw new Error('expected baseline tree-of-life fixtures');

    // 1. Oversized species ID (> 4096 UTF-8 bytes) falls back cleanly to null without corrupting linear memory or growing asm.mem.
    const rtBefore = getTreeOfLifeRuntime();
    const asmBytesBefore = rtBefore?.asm.mem.buffer.byteLength ?? 0;
    const hugeId = 'x'.repeat(10_000);
    const hugeSpecies = { ...sp0, id: hugeId };
    expect(tryScoreAssemblageWasm(bio.seed, st0.id, 1, 2, [sp0, hugeSpecies], 0.5)).toBeNull();
    expect(rtBefore?.asm.mem.buffer.byteLength).toBe(asmBytesBefore);

    // Full provinceAssemblage with oversized species ID seamlessly matches pure TS bit-for-bit!
    const treeWithHuge = { ...tree, species: [...tree.species, hugeSpecies] };
    setTreeOfLifeWasmEnabled(true);
    const asmWasm = provinceAssemblage(treeWithHuge, st0, 99n);
    setTreeOfLifeWasmEnabled(false);
    const asmTs = provinceAssemblage(treeWithHuge, st0, 99n);
    setTreeOfLifeWasmEnabled(true);
    expect(serialize(asmWasm)).toBe(serialize(asmTs));

    // Oversized style.id falls back cleanly to null in tryDeriveSingleSpeciesWasm & tryDeriveSpeciesBatchWasm.
    const hugeStyle: ProvinceStyleData = { ...st0, id: hugeId };
    expect(tryDeriveSingleSpeciesWasm(bio, lin0, 0, hugeStyle, [st0.id])).toBeNull();

    // 2. Non-integer / NaN evalCount returns null instead of throwing RangeError in new Array(NaN).
    expect(tryDeriveLineagesWasm(bio, Number.NaN)).toBeNull();
    expect(tryDeriveLineagesWasm(bio, 1.5)).toBeNull();
    expect(tryDeriveLineagesWasm(bio, 0)).toBeNull();

    // 3. OOB / negative / fractional lineageSlot & styleSlot return null instead of reading arbitrary WASM memory.
    expect(
      tryDeriveSpeciesBatchWasm(
        bio,
        [lin0],
        [st0],
        [{ lineageSlot: 5, lineage: lin0, variantIndex: 0, styleSlot: 0, style: undefined }],
        [st0.id],
        false,
      ),
    ).toBeNull();
    expect(
      tryDeriveSpeciesBatchWasm(
        bio,
        [lin0],
        [st0],
        [{ lineageSlot: 0, lineage: lin0, variantIndex: 0, styleSlot: 99, style: st0 }],
        [st0.id],
        false,
      ),
    ).toBeNull();
    expect(
      tryDeriveSpeciesBatchWasm(
        bio,
        [lin0],
        [st0],
        [{ lineageSlot: -1, lineage: lin0, variantIndex: 0, styleSlot: 0, style: undefined }],
        [st0.id],
        false,
      ),
    ).toBeNull();

    // 4. Non-finite targetRugged / bad bioSeed / empty & NaN exponents in computeAssemblageAbundances degrade cleanly.
    expect(tryScoreAssemblageWasm(bio.seed, st0.id, 1, 2, [sp0], Number.NaN)).toBeNull();
    expect(tryScoreAssemblageWasm(null as unknown as bigint, st0.id, 1, 2, [sp0], 0.5)).toBeNull();
    expect(computeAssemblageAbundances([], 2, -0.5)).toEqual([]);
    expect(computeAssemblageAbundances([0.5, 0.3], Number.NaN, -0.5)).toEqual([]);
  });

  it('uses fixed-width SIMD (v128 > 0, relaxed == 0, 0 memory.grow, 0 imports, <= 4096 B) and preserves idle disposal', () => {
    const specs = [
      { name: 'lineage-kernel', b64: LINEAGE_KERNEL_WASM_B64 },
      { name: 'species-kernel', b64: SPECIES_KERNEL_WASM_B64 },
      { name: 'assemblage-kernel', b64: ASSEMBLAGE_KERNEL_WASM_B64 },
    ] as const;
    for (const s of specs) {
      const wat = readFileSync(join(wasmDir, `${s.name}.wat`), 'utf8');
      const watNoComments = wat.replace(/;;.*$/gm, '');
      const v128Ops = watNoComments.match(/\b(?:v128|i32x4|i64x2|f32x4|f64x2)\.[a-z0-9_]+/g) ?? [];
      const relaxedOps = watNoComments.match(/\b[a-z0-9_]+\.relaxed_[a-z0-9_]+/g) ?? [];
      expect(v128Ops.length, `${s.name} v128 ops`).toBeGreaterThan(0);
      expect(relaxedOps.length, `${s.name} relaxed ops`).toBe(0);
      expect(watNoComments, `${s.name} no memory.grow`).not.toContain('memory.grow');

      const diskBytes = new Uint8Array(readFileSync(join(wasmDir, `${s.name}.wasm`)));
      const b64Bytes = new Uint8Array(Buffer.from(s.b64, 'base64'));
      expect(Buffer.compare(diskBytes, b64Bytes), `${s.name} bytes.ts match`).toBe(0);
      expect(diskBytes.byteLength).toBeLessThanOrEqual(4096);
      expect(diskBytes.includes(0xfd), `${s.name}.wasm 0xfd SIMD prefix`).toBe(true);
      const mod = new WebAssembly.Module(diskBytes);
      expect(WebAssembly.Module.imports(mod)).toHaveLength(0);
    }

    vi.useFakeTimers();
    try {
      disposeTreeOfLifeWasmInstances();
      const spec = makeSpec(91n, presets.small);
      const a = generateTreeOfLife(spec);
      const rtBefore = getTreeOfLifeRuntime();
      expect(rtBefore).not.toBeNull();
      vi.advanceTimersByTime(999);
      expect(getTreeOfLifeRuntime()).toBe(rtBefore);
      vi.advanceTimersByTime(1);
      // Next call after 1,000 ms idle re-instantiates cleanly with bit-exact output.
      const b = generateTreeOfLife(spec);
      expect(serialize(b)).toBe(serialize(a));
    } finally {
      vi.useRealTimers();
    }
  });
});
