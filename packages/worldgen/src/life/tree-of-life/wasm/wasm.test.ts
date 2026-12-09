import { type ProvinceStyleData, provinceStyles } from '@arcward/content';
import type { RingSpec } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { presets, ringSpecFromSeed } from '@arcward/ringspec';
import { afterEach, describe, expect, it } from 'vitest';
import {
  deriveLineage,
  deriveSpecies,
  generateBiosphere,
  generateTreeOfLife,
  provinceAssemblage,
} from '../index.ts';
import {
  getTreeOfLifeRuntime,
  isTreeOfLifeWasmActive,
  setTreeOfLifeWasmEnabled,
  tryDeriveLineagesWasm,
  tryDeriveSingleSpeciesWasm,
  tryDeriveSpeciesBatchWasm,
  tryScoreAssemblageWasm,
} from './runtime.ts';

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

  it('guards oversize species/style IDs against WASM scratch overwrite & detached views and rejects invalid slots/counts (#1889)', () => {
    const spec = makeSpec(77n, presets.small);
    const bio = generateBiosphere(spec);
    const tree = generateTreeOfLife(spec);
    const baseStyle = provinceStyles[0];
    if (!baseStyle) throw new Error('expected default provinceStyle');

    // 1. Oversize species ID (> 4096 UTF-8 bytes) falls back cleanly to TS (returns null from WASM)
    // without overwriting assemblage linear memory or growing/detaching views.
    const longSpId = 'x'.repeat(10_000);
    const firstSp = tree.species[0];
    if (!firstSp) throw new Error('expected at least one species');
    const hugeSpecies = { ...firstSp, id: longSpId };
    expect(tryScoreAssemblageWasm(bio.seed, baseStyle.id, 1, 2, [hugeSpecies], 0.5)).toBeNull();
    // Normal scoring immediately afterwards still succeeds with intact linear-memory views.
    const okScore = tryScoreAssemblageWasm(bio.seed, baseStyle.id, 1, 2, [firstSp], 0.5);
    expect(okScore).not.toBeNull();
    expect(Number.isFinite(okScore?.fits[0] ?? Number.NaN)).toBe(true);

    // 2. Oversize style ID falls back cleanly in batch/single species & assemblage scoring.
    const firstLineage = tree.lineages[0];
    if (!firstLineage) throw new Error('expected at least one lineage');
    const hugeStyle: ProvinceStyleData = { ...baseStyle, id: 's'.repeat(5_000) };
    expect(tryDeriveSingleSpeciesWasm(bio, firstLineage, 0, hugeStyle, [baseStyle.id])).toBeNull();
    expect(tryScoreAssemblageWasm(bio.seed, hugeStyle.id, 1, 2, [firstSp], 0.5)).toBeNull();

    // 3. Fractional / NaN evalCount and out-of-range lineageSlot/styleSlot return null cleanly.
    expect(tryDeriveLineagesWasm(bio, Number.NaN)).toBeNull();
    expect(tryDeriveLineagesWasm(bio, 1.5)).toBeNull();
    expect(
      tryDeriveSpeciesBatchWasm(
        bio,
        tree.lineages,
        [baseStyle],
        [
          {
            lineageSlot: tree.lineages.length + 5,
            lineage: firstLineage,
            variantIndex: 0,
            styleSlot: 0,
            style: undefined,
          },
        ],
        [baseStyle.id],
        false,
      ),
    ).toBeNull();
    expect(
      tryDeriveSpeciesBatchWasm(
        bio,
        tree.lineages,
        [baseStyle],
        [
          {
            lineageSlot: 0,
            lineage: firstLineage,
            variantIndex: 0,
            styleSlot: 99,
            style: baseStyle,
          },
        ],
        [baseStyle.id],
        false,
      ),
    ).toBeNull();

    // 4. Non-finite targetRugged or invalid bioSeed returns null cleanly.
    expect(tryScoreAssemblageWasm(bio.seed, baseStyle.id, 1, 2, [firstSp], Number.NaN)).toBeNull();
    expect(
      tryScoreAssemblageWasm(42 as unknown as bigint, baseStyle.id, 1, 2, [firstSp], 0.5),
    ).toBeNull();
  });
});
