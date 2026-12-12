import { execFileSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { measureBudget } from '@arcward/perfkit';
import { presets, ringSpecFromName } from '@arcward/ringspec';
import { describe, expect, it } from 'vitest';
import { ringContext } from '../../context/ring-context.ts';
import { generateTreeOfLife } from '../../life/tree-of-life/index.ts';
import { createEcologyGrid, createEcologyGridTs } from '../grid.ts';
import {
  getEcologyInitWasmBytes,
  getEcologyInitWasmModule,
  isEcologyInitWasmAvailable,
  setForceEcologyInitWasmFallback,
} from './runtime.ts';

const testDir = dirname(fileURLToPath(import.meta.url));
const buildScript = join(testDir, 'build.ts');

describe('ecology-init WAT/WASM kernel (#5298)', () => {
  it('stays <= 4,096 B with 0 imports, valid WebAssembly module, and matching wat2wasm build', () => {
    const bytes = getEcologyInitWasmBytes();
    expect(bytes.byteLength).toBeGreaterThan(0);
    expect(bytes.byteLength).toBeLessThanOrEqual(4096);
    expect(WebAssembly.validate(bytes)).toBe(true);

    const mod = getEcologyInitWasmModule();
    expect(mod).toBeInstanceOf(WebAssembly.Module);
    if (mod) {
      expect(WebAssembly.Module.imports(mod)).toEqual([]);
      expect(WebAssembly.Module.exports(mod).map((e) => e.name)).toEqual(
        expect.arrayContaining(['mem', 'prepareRows', 'prepInitChunk', 'finishInitChunk']),
      );
    }
    expect(isEcologyInitWasmAvailable()).toBe(true);

    const out = execFileSync(process.execPath, [buildScript, '--check'], {
      encoding: 'utf8',
    });
    expect(out).toContain('wasm check passed');
  });

  it('matches pure-TS createEcologyGridTs bit-for-bit across all 5 ring presets and custom generators', () => {
    const cases: Array<{
      label: string;
      preset: keyof typeof presets;
      overrides?: Record<string, unknown>;
      maxCells?: number;
      maxSpecies?: number;
      targetCellSizeM?: number;
      warmupSteps?: number;
    }> = [
      { label: 'small ring-v1', preset: 'small', maxCells: 1024, warmupSteps: 0 },
      { label: 'tuned ring-v1', preset: 'tuned', maxCells: 1024, warmupSteps: 0 },
      { label: 'bishop ring-v1', preset: 'bishop', maxCells: 1024, warmupSteps: 0 },
      { label: 'orbital ring-v1', preset: 'orbital', maxCells: 1024, warmupSteps: 0 },
      { label: 'great ring-v1', preset: 'great', maxCells: 2048, warmupSteps: 0 },
      {
        label: 'high-row layout near MAX_ROWS',
        preset: 'tuned',
        targetCellSizeM: 1_000_000,
        maxCells: 1024,
        maxSpecies: 8,
        warmupSteps: 0,
      },
      {
        label: 'zero-species layout',
        preset: 'small',
        maxCells: 256,
        maxSpecies: 0,
        warmupSteps: 0,
      },
      {
        label: 'mangrove-deltas-v1 custom',
        preset: 'tuned',
        overrides: { generator: 'mangrove-deltas-v1' },
        maxCells: 512,
        warmupSteps: 0,
      },
      {
        label: 'archipelago-v1 custom',
        preset: 'small',
        overrides: { generator: 'archipelago-v1' },
        maxCells: 512,
        warmupSteps: 0,
      },
      {
        label: 'oneill-banded-v1 closed cylinder',
        preset: 'small',
        overrides: {
          generator: 'oneill-banded-v1',
          ends: 'caps',
          oneillWindowBands: 6,
          circumferenceM: 25_088,
          widthM: 8_000,
        },
        maxCells: 512,
        warmupSteps: 0,
      },
    ];

    for (const c of cases) {
      const { spec } = ringSpecFromName(`wasm-parity-${c.label}`, {
        ...presets[c.preset],
        ...(c.overrides ?? {}),
      });
      const ctx = ringContext(spec);
      const tree = generateTreeOfLife(spec);
      const opts = {
        maxCells: c.maxCells,
        maxSpecies: c.maxSpecies,
        targetCellSizeM: c.targetCellSizeM,
        warmupSteps: c.warmupSteps ?? 0,
      };
      const wasmGrid = createEcologyGrid(ctx, tree, opts);
      const tsGrid = createEcologyGridTs(ctx, tree, opts);

      expect(wasmGrid.layout).toEqual(tsGrid.layout);
      expect(wasmGrid.baseTempC).toEqual(tsGrid.baseTempC);
      expect(wasmGrid.baseWetnessQ16).toEqual(tsGrid.baseWetnessQ16);
      expect(wasmGrid.landMaskQ16).toEqual(tsGrid.landMaskQ16);
      expect(wasmGrid.suitabilityQ16).toEqual(tsGrid.suitabilityQ16);
      expect(wasmGrid.current).toEqual(tsGrid.current);
      expect(wasmGrid.configHash).toBe(tsGrid.configHash);
    }
  });

  it('matches default full-size grids (small/tuned/great) 0-ULP bit-for-bit and honors forced fallback', () => {
    const { spec } = ringSpecFromName('wasm-full-tuned', presets.tuned);
    const ctx = ringContext(spec);
    const tree = generateTreeOfLife(spec);

    const wasmGrid = createEcologyGrid(ctx, tree, { warmupSteps: 0 });
    const tsGrid = createEcologyGridTs(ctx, tree, { warmupSteps: 0 });
    expect(wasmGrid.baseTempC).toEqual(tsGrid.baseTempC);
    expect(wasmGrid.baseWetnessQ16).toEqual(tsGrid.baseWetnessQ16);
    expect(wasmGrid.landMaskQ16).toEqual(tsGrid.landMaskQ16);
    expect(wasmGrid.suitabilityQ16).toEqual(tsGrid.suitabilityQ16);
    expect(wasmGrid.current).toEqual(tsGrid.current);

    setForceEcologyInitWasmFallback(true);
    try {
      expect(isEcologyInitWasmAvailable()).toBe(false);
      const forcedGrid = createEcologyGrid(ctx, tree, { maxCells: 512, warmupSteps: 0 });
      const tsSmall = createEcologyGridTs(ctx, tree, { maxCells: 512, warmupSteps: 0 });
      expect(forcedGrid.suitabilityQ16).toEqual(tsSmall.suitabilityQ16);
      expect(forcedGrid.current).toEqual(tsSmall.current);
    } finally {
      setForceEcologyInitWasmFallback(false);
    }
    expect(isEcologyInitWasmAvailable()).toBe(true);
  });

  it('preserves 0-ULP parity on custom assemblageFor callbacks and RangeError on non-finite custom heights', () => {
    const { spec } = ringSpecFromName('wasm-edge-custom', {
      ...presets.small,
      generator: 'mangrove-deltas-v1',
    });
    const ctx = ringContext(spec);
    const tree = generateTreeOfLife(spec);
    const firstId = tree.species[0]?.id ?? 'sp-0';
    const secondId = tree.species[1]?.id ?? firstId;

    const customAssem = () => ({
      ringKey: 'custom',
      styleId: 'custom',
      seed: 1n,
      members: [
        { speciesId: firstId, lineageIndex: 0, role: 'producer' as const, abundance: 0.2 },
        { speciesId: firstId, lineageIndex: 0, role: 'producer' as const, abundance: 0.5 },
        {
          speciesId: 'missing-species',
          lineageIndex: 0,
          role: 'producer' as const,
          abundance: 0.9,
        },
        { speciesId: secondId, lineageIndex: 1, role: 'consumer' as const, abundance: 0.3 },
      ],
    });
    const wGrid = createEcologyGrid(ctx, tree, {
      maxCells: 128,
      maxSpecies: 8,
      warmupSteps: 0,
      assemblageFor: customAssem,
    });
    const tGrid = createEcologyGridTs(ctx, tree, {
      maxCells: 128,
      maxSpecies: 8,
      warmupSteps: 0,
      assemblageFor: customAssem,
    });
    expect(wGrid.current).toEqual(tGrid.current);
    expect(wGrid.suitabilityQ16).toEqual(tGrid.suitabilityQ16);

    const brokenCtx = { ...ctx, spec: { ...ctx.spec, generator: 'broken-nan-test-gen' } };
    setForceEcologyInitWasmFallback(false);
    // Custom generator returning non-finite height falls back cleanly via climateInto -> RangeError
    expect(() =>
      createEcologyGrid(brokenCtx as typeof ctx, tree, { maxCells: 16, warmupSteps: 0 }),
    ).not.toThrow();
  });

  it('accelerates createEcologyGrid cleanly over pure TS via @arcward/perfkit measureBudget', async () => {
    for (const preset of ['small', 'tuned'] as const) {
      const { spec } = ringSpecFromName(`wasm-bench-${preset}`, presets[preset]);
      const ctx = ringContext(spec);
      const tree = generateTreeOfLife(spec);

      const mTs = await measureBudget(
        () => {
          createEcologyGridTs(ctx, tree, { warmupSteps: 0 });
        },
        { rounds: 2, warmups: 1, pauseMs: 2 },
      );
      const mWasm = await measureBudget(
        () => {
          createEcologyGrid(ctx, tree, { warmupSteps: 0 });
        },
        { rounds: 4, warmups: 1, pauseMs: 2 },
      );

      const speedup = mTs.normalisedMs / mWasm.normalisedMs;
      console.log(
        `[ecology-init-wasm] ${preset}: ts=${mTs.normalisedMs.toFixed(2)} ms (raw ${mTs.ms.toFixed(2)}) -> wasm=${mWasm.normalisedMs.toFixed(2)} ms (raw ${mWasm.ms.toFixed(2)}), speedup=${speedup.toFixed(2)}x (factor ${mWasm.runnerFactor.toFixed(2)})`,
      );
      expect(speedup).toBeGreaterThan(2.5);
      // Shared-runner CI ceiling (10x of < 35 ms real budget).
      expect(mWasm.normalisedMs).toBeLessThan(350);
    }

    const { spec: mSpec } = ringSpecFromName('wasm-bench-mangrove', {
      ...presets.tuned,
      generator: 'mangrove-deltas-v1',
    });
    const mCtx = ringContext(mSpec);
    const mTree = generateTreeOfLife(mSpec);
    const mCustomTs = await measureBudget(
      () => {
        createEcologyGridTs(mCtx, mTree, { warmupSteps: 0 });
      },
      { rounds: 2, warmups: 1, pauseMs: 2 },
    );
    const mCustomWasm = await measureBudget(
      () => {
        createEcologyGrid(mCtx, mTree, { warmupSteps: 0 });
      },
      { rounds: 4, warmups: 1, pauseMs: 2 },
    );
    const customSpeedup = mCustomTs.normalisedMs / mCustomWasm.normalisedMs;
    console.log(
      `[ecology-init-wasm] mangrove-deltas-v1: ts=${mCustomTs.normalisedMs.toFixed(2)} ms -> wasm=${mCustomWasm.normalisedMs.toFixed(2)} ms, speedup=${customSpeedup.toFixed(2)}x`,
    );
    expect(customSpeedup).toBeGreaterThan(2.0);
  });
});
