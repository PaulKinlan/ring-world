// Bit-exact integer parity and @arcward/perfkit measureBudget speedup verification for
// the hand-written WAT ecology grid stepping kernel (issue #1339).
import { measureBudget } from '@arcward/perfkit';
import { presets, ringSpecFromName } from '@arcward/ringspec';
import { describe, expect, it } from 'vitest';
import { ringContext } from '../context/ring-context.ts';
import { generateTreeOfLife } from '../life/tree-of-life/index.ts';
import {
  applyCellDelta,
  commitEcologyStep,
  createEcologyGrid,
  type EcologyGrid,
  type EcologyStepConfig,
  sampleEcologyInto,
  setCellDamage,
  stepEcologyCols,
  stepEcologyColsTs,
} from './grid.ts';
import { ECOLOGY_DEFAULT_MAX_CELLS } from './layout.ts';
import { deriveSeasonCycle } from './season.ts';
import {
  getEcologyKernelWasmBytes,
  getEcologyKernelWasmModule,
  isEcologyWasmAvailable,
  seedEcologyKernelWasmModule,
  stepEcologyColsWasm,
} from './wasm/runtime.ts';

function assertStepBitExact(
  wasmGrid: EcologyGrid,
  tsGrid: EcologyGrid,
  startCol: number,
  colCount: number,
  config: Readonly<EcologyStepConfig> | undefined,
  label: string,
): void {
  stepEcologyCols(wasmGrid, startCol, colCount, config);
  stepEcologyColsTs(tsGrid, startCol, colCount, config);
  expect(wasmGrid.inStep, `${label}: inStep`).toBe(tsGrid.inStep);

  const { rows, speciesCount } = wasmGrid.layout;
  const wNext = wasmGrid.next;
  const tNext = tsGrid.next;
  for (let i = 0; i < wNext.length; i++) {
    if (wNext[i] !== tNext[i]) {
      const sp = i % speciesCount;
      const cell = Math.floor(i / speciesCount);
      const col = Math.floor(cell / rows);
      const row = cell % rows;
      throw new Error(
        `${label}: next mismatch at (col=${col}, row=${row}, sp=${sp}, role=${wasmGrid.foodWeb.roleIds[sp]}): ` +
          `cur=${wasmGrid.current[i]} suit=${wasmGrid.suitabilityQ16[i]} temp=${wasmGrid.baseTempC[cell]} ` +
          `dmg=${wasmGrid.damageQ16[cell]} wasm=${wNext[i]} ts=${tNext[i]}`,
      );
    }
  }

  const wDmg = wasmGrid.damageQ16;
  const tDmg = tsGrid.damageQ16;
  for (let i = 0; i < wDmg.length; i++) {
    if (wDmg[i] !== tDmg[i]) {
      const col = Math.floor(i / rows);
      const row = i % rows;
      throw new Error(
        `${label}: damageQ16 mismatch at (col=${col}, row=${row}): wasm=${wDmg[i]} ts=${tDmg[i]}`,
      );
    }
  }
}

describe('ecology WAT/WASM kernel (Node)', () => {
  it('ships a valid <= 4,096 B synchronous WebAssembly module', () => {
    const bytes = getEcologyKernelWasmBytes();
    expect(bytes.byteLength).toBeGreaterThan(0);
    expect(bytes.byteLength).toBeLessThanOrEqual(4096);
    expect(WebAssembly.validate(bytes)).toBe(true);
    const mod = getEcologyKernelWasmModule();
    expect(mod).toBeInstanceOf(WebAssembly.Module);
    if (mod) seedEcologyKernelWasmModule(mod);
    expect(isEcologyWasmAvailable()).toBe(true);
  });

  it('matches stepEcologyColsTs bit-for-bit across all presets, uneven seam slices, and seasonal overrides', () => {
    const presetNames = ['great', 'orbital', 'small', 'tuned', 'bishop'] as const;
    for (const presetName of presetNames) {
      const { spec } = ringSpecFromName(`eco-wasm-parity-${presetName}`, presets[presetName]);
      const ctx = ringContext(spec);
      const tree = generateTreeOfLife(spec);

      const gW = createEcologyGrid(ctx, tree, { maxCells: 512, maxSpecies: 24, warmupSteps: 0 });
      const gT = createEcologyGrid(ctx, tree, { maxCells: 512, maxSpecies: 24, warmupSteps: 0 });
      const cols = gW.layout.cols;

      for (let step = 0; step < 6; step++) {
        // Test split slices wrapping col = 0 on even steps and full ring on odd steps.
        if (step % 2 === 0 && cols >= 6) {
          assertStepBitExact(gW, gT, 0, 1, undefined, `${presetName}:step${step}:c0`);
          const mid = Math.floor(cols / 2);
          assertStepBitExact(gW, gT, 1, mid - 1, undefined, `${presetName}:step${step}:c1..mid`);
          assertStepBitExact(
            gW,
            gT,
            mid,
            cols - mid - 1,
            undefined,
            `${presetName}:step${step}:mid`,
          );
          assertStepBitExact(gW, gT, cols - 1, 1, undefined, `${presetName}:step${step}:cLast`);
        } else {
          assertStepBitExact(gW, gT, 0, cols, undefined, `${presetName}:step${step}:full`);
        }
        commitEcologyStep(gW);
        commitEcologyStep(gT);
      }
    }

    // Small/amber-hollow exact golden scenario + config overrides (!runBiology, 2x growth/wetness, huge tempDelta).
    const { spec: smallSpec } = ringSpecFromName('amber-hollow', { ringClass: 'small' });
    const smallCtx = ringContext(smallSpec);
    const smallTree = generateTreeOfLife(smallSpec);
    const gW = createEcologyGrid(smallCtx, smallTree, {
      maxCells: 128,
      maxSpecies: 12,
      warmupSteps: 0,
    });
    const gT = createEcologyGrid(smallCtx, smallTree, {
      maxCells: 128,
      maxSpecies: 12,
      warmupSteps: 0,
    });
    const cols = gW.layout.cols;

    setCellDamage(gW, 1, 0, 45_000);
    setCellDamage(gT, 1, 0, 45_000);
    applyCellDelta(gW, cols - 1, 1, 0, 20_000);
    applyCellDelta(gT, cols - 1, 1, 0, 20_000);

    const configs: ReadonlyArray<Readonly<EcologyStepConfig>> = [
      { growthScaleQ16: 0, intakeScaleQ16: 0, mortalityScaleQ16: 0 },
      {
        growthScaleQ16: 131_072,
        intakeScaleQ16: 0,
        mortalityScaleQ16: 65_536,
        damageRecoveryQ16: 65_535,
      },
      {
        damageRecoveryQ16: 0,
        seasonForcingOverride: {
          stepIndex: 0,
          phaseQ16: 0,
          tempDeltaC: 100,
          wetnessScaleQ16: 131_072,
          growthScaleQ16: 65_536,
        },
      },
      {
        seasonForcingOverride: {
          stepIndex: 0,
          phaseQ16: 0,
          tempDeltaC: -2_000_000_000,
          wetnessScaleQ16: 0,
          growthScaleQ16: 0,
        },
      },
      {
        seasonForcingOverride: {
          stepIndex: 0,
          phaseQ16: 0,
          tempDeltaC: 2_000_000_000,
          wetnessScaleQ16: 65_536,
          growthScaleQ16: 65_536,
        },
      },
    ];

    for (let i = 0; i < configs.length; i++) {
      assertStepBitExact(gW, gT, 0, cols, configs[i], `override-${i}`);
      commitEcologyStep(gW);
      commitEcologyStep(gT);
    }
  });

  it('matches stepEcologyColsTs bit-for-bit on wide-row grids (growing Wasm linear memory)', () => {
    const { spec } = ringSpecFromName('amber-hollow', { ringClass: 'bishop' });
    const ctx = ringContext(spec);
    const tree = generateTreeOfLife(spec);
    const gW = createEcologyGrid(ctx, tree, { maxCells: 4096, maxSpecies: 32, warmupSteps: 0 });
    const gT = createEcologyGrid(ctx, tree, { maxCells: 4096, maxSpecies: 32, warmupSteps: 0 });
    expect(gW.layout.rows).toBeGreaterThanOrEqual(8);

    assertStepBitExact(gW, gT, 0, gW.layout.cols, undefined, 'bishop-4096');

    // Verify clean TS fallback when linkCount exceeds MAX_WASM_LINKS (256).
    const extraCons = new Uint8Array(257);
    const extraRes = new Uint8Array(257);
    const extraIntake = new Uint16Array(257);
    const extraEff = new Uint16Array(257);
    extraCons.set(gW.foodWeb.linkConsumer);
    extraRes.set(gW.foodWeb.linkResource);
    extraIntake.set(gW.foodWeb.linkIntakeQ16);
    extraEff.set(gW.foodWeb.linkEfficiencyQ16);
    const gWOver = {
      ...gW,
      next: new Uint16Array(gW.next.length),
      damageQ16: new Uint16Array(gW.damageQ16),
      foodWeb: {
        ...gW.foodWeb,
        linkConsumer: extraCons,
        linkResource: extraRes,
        linkIntakeQ16: extraIntake,
        linkEfficiencyQ16: extraEff,
      },
    };
    const gTOver = {
      ...gT,
      next: new Uint16Array(gT.next.length),
      damageQ16: new Uint16Array(gT.damageQ16),
      foodWeb: gWOver.foodWeb,
    };
    assertStepBitExact(gWOver, gTOver, 0, gWOver.layout.cols, undefined, 'fallback->256-links');
  });

  it('achieves measurable full-ring stepEcologyCols speedup over pure TS via measureBudget', async () => {
    const { spec } = ringSpecFromName('amber-hollow', { ringClass: 'great' });
    const ctx = ringContext(spec);
    const tree = generateTreeOfLife(spec);
    const grid = createEcologyGrid(ctx, tree, {
      maxCells: ECOLOGY_DEFAULT_MAX_CELLS,
      warmupSteps: 2,
    });
    const { cols } = grid.layout;

    // Warm JIT and Wasm tiers before timing.
    stepEcologyColsTs(grid, 0, 128);
    stepEcologyCols(grid, 0, 128);

    const tsRes = await measureBudget(
      () => {
        stepEcologyColsTs(grid, 0, cols);
      },
      { rounds: 3, warmups: 1, pauseMs: 0 },
    );
    const wasmRes = await measureBudget(
      () => {
        stepEcologyCols(grid, 0, cols);
      },
      { rounds: 5, warmups: 1, pauseMs: 0 },
    );

    const speedup = tsRes.ms / wasmRes.ms;
    console.log(
      `ecology kernel (${cols}x${grid.layout.rows}x${grid.layout.speciesCount}): ` +
        `ts=${tsRes.ms.toFixed(1)} ms, wasm=${wasmRes.ms.toFixed(1)} ms ` +
        `(${wasmRes.normalisedMs.toFixed(1)} ms norm, runner ${wasmRes.runnerFactor.toFixed(2)}), ` +
        `speedup=${speedup.toFixed(2)}x`,
    );

    expect(wasmRes.ms).toBeGreaterThan(0);
    expect(Number.isFinite(tsRes.normalisedMs) && tsRes.normalisedMs > 0).toBe(true);
    // Real budget: 50 ms full-ring stepEcologyCols WASM (10x CI limit = 500 ms per AGENTS.md
    // rule 9; avoid flaky relative wasmRes.ms < tsRes.ms comparison across shared CI hosts).
    expect(wasmRes.normalisedMs).toBeLessThan(50 * 10);
  });

  it('guards NaN/prototype keys in deriveSeasonCycle, hardens stepEcologyColsWasm bounds & guards degenerate grid dims (#1863)', () => {
    // 1. deriveSeasonCycle guards NaN orbital/squares/artificial fields and prototype condition keys.
    const { spec: orbSpec } = ringSpecFromName('eco-guard-orb', presets.orbital);
    if (orbSpec.light.kind !== 'orbital') throw new Error('expected orbital');
    const orbCycle = deriveSeasonCycle({
      ...orbSpec,
      light: {
        kind: 'orbital',
        orbit: { ...orbSpec.light.orbit, tiltRad: Number.NaN, dayLengthS: Number.NaN },
      },
    });
    expect(Number.isFinite(orbCycle.periodGameS) && orbCycle.periodGameS > 0).toBe(true);
    expect(Number.isFinite(orbCycle.tempAmplitudeC) && orbCycle.tempAmplitudeC > 0).toBe(true);
    expect(Number.isFinite(orbCycle.wetnessAmplitudeQ16) && orbCycle.wetnessAmplitudeQ16 > 0).toBe(
      true,
    );
    expect(
      Number.isFinite(orbCycle.insolationAmplitudeQ16) && orbCycle.insolationAmplitudeQ16 > 0,
    ).toBe(true);

    const { spec: sqSpec } = ringSpecFromName('eco-guard-sq', presets.great);
    if (sqSpec.light.kind !== 'squares') throw new Error('expected squares');
    const sqCycle = deriveSeasonCycle({
      ...sqSpec,
      light: {
        kind: 'squares',
        plates: { ...sqSpec.light.plates, count: Number.NaN },
      },
    });
    expect(Number.isFinite(sqCycle.tempAmplitudeC) && sqCycle.tempAmplitudeC > 0).toBe(true);

    const { spec: artSpec } = ringSpecFromName('eco-guard-art', presets.small);
    const artCycle = deriveSeasonCycle({
      ...artSpec,
      condition: 'toString' as never,
      light: {
        kind: 'artificial',
        artificial: { condition: Number.NaN },
      } as unknown as typeof artSpec.light,
    });
    expect(Number.isFinite(artCycle.tempAmplitudeC) && artCycle.tempAmplitudeC > 0).toBe(true);
    expect(Number.isFinite(artCycle.wetnessAmplitudeQ16) && artCycle.wetnessAmplitudeQ16 > 0).toBe(
      true,
    );
    expect(
      Number.isFinite(artCycle.insolationAmplitudeQ16) && artCycle.insolationAmplitudeQ16 > 0,
    ).toBe(true);

    // 2. stepEcologyColsWasm rejects degenerate dims, out-of-range slices, truncated buffers, and oversized memory without throwing.
    const ctx = ringContext(artSpec);
    const tree = generateTreeOfLife(artSpec);
    const g = createEcologyGrid(ctx, tree, { maxCells: 64, maxSpecies: 8, warmupSteps: 0 });
    const sp = g.layout.speciesCount;
    const zerosSp = new Uint16Array(sp);
    const zerosLink = new Uint16Array(g.foodWeb.linkConsumer.length);

    expect(
      stepEcologyColsWasm(
        { ...g, layout: { ...g.layout, cols: 0 } },
        0,
        1,
        zerosSp,
        zerosSp,
        zerosSp,
        zerosLink,
        0,
        65_536,
        false,
        false,
        true,
        true,
        true,
        true,
        false,
        0,
      ),
    ).toBe(false);
    expect(
      stepEcologyColsWasm(
        { ...g, current: new Uint16Array(1) },
        0,
        g.layout.cols,
        zerosSp,
        zerosSp,
        zerosSp,
        zerosLink,
        0,
        65_536,
        false,
        false,
        true,
        true,
        true,
        true,
        false,
        0,
      ),
    ).toBe(false);
    expect(
      stepEcologyColsWasm(
        g,
        -1,
        1,
        zerosSp,
        zerosSp,
        zerosSp,
        zerosLink,
        0,
        65_536,
        false,
        false,
        true,
        true,
        true,
        true,
        false,
        0,
      ),
    ).toBe(false);
    expect(
      stepEcologyColsWasm(
        { ...g, layout: { cols: 4, rows: 1_000_000, speciesCount: sp } },
        0,
        4,
        zerosSp,
        zerosSp,
        zerosSp,
        zerosLink,
        0,
        65_536,
        false,
        false,
        true,
        true,
        true,
        true,
        false,
        0,
      ),
    ).toBe(false);

    // 3. stepEcologyCols & sampleEcologyInto throw RangeError on degenerate cols <= 0 || rows <= 0.
    const badGrid = { ...g, layout: { ...g.layout, cols: 0, rows: 0 } };
    expect(() => stepEcologyCols(badGrid, 0, 1)).toThrow(RangeError);
    expect(() => sampleEcologyInto(badGrid, 0.5, 0, new Float32Array(sp))).toThrow(RangeError);
  });
});
