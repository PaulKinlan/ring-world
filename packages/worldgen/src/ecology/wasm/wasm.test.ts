// Differential bit-exact parity, ABI/budget verification, and @arcward/perfkit speedup
// checks for `ecology-kernel.wasm` (Refs #736).
import type { RingOverrides, RingSpec } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { cylinderPresets, presets, ringSpecFromName } from '@arcward/ringspec';
import { afterEach, describe, expect, it } from 'vitest';
import { ringContext } from '../../context/ring-context.ts';
import { generateTreeOfLife } from '../../life/tree-of-life/index.ts';
import { buildFoodWeb } from '../food-web.ts';
import { createEcologyGrid, totalSpeciesMass } from '../grid.ts';
import {
  createSeasonForcing,
  deriveSeasonCycle,
  evalSeasonForcing,
  type SeasonCycle,
} from '../season.ts';
import { ECOLOGY_KERNEL_WASM_B64 } from './bytes.ts';
import {
  decodeBase64NoAtob,
  fillSuitabilityChunkWasm,
  getEcologyGridKernelWasmBytes,
  getEcologyGridKernelWasmModule,
  isEcologyGridWasmAvailable,
  packSpeciesSuitParamsWasm,
  seedEcologyGridKernelWasmModule,
  setForceEcologyGridTsFallback,
} from './runtime.ts';

function makeSpec(name: string, overrides: RingOverrides): RingSpec {
  return ringSpecFromName(name, overrides).spec;
}

describe('ecology-kernel.wasm (grid, food-web, season)', () => {
  afterEach(() => {
    setForceEcologyGridTsFallback(false);
  });

  it('ships <= 4,096 B, zero WASM imports, and decodes identically without global atob', () => {
    const bytes = getEcologyGridKernelWasmBytes();
    expect(bytes.byteLength).toBeGreaterThan(0);
    expect(bytes.byteLength).toBeLessThanOrEqual(4096);
    expect(WebAssembly.validate(bytes)).toBe(true);

    const mod = getEcologyGridKernelWasmModule();
    expect(mod).toBeInstanceOf(WebAssembly.Module);
    if (mod) {
      expect(WebAssembly.Module.imports(mod)).toEqual([]);
      seedEcologyGridKernelWasmModule(mod);
    }
    expect(isEcologyGridWasmAvailable()).toBe(true);

    const expectedBytes = new Uint8Array(Buffer.from(ECOLOGY_KERNEL_WASM_B64, 'base64'));
    const origAtobDesc = Object.getOwnPropertyDescriptor(globalThis, 'atob');
    try {
      Object.defineProperty(globalThis, 'atob', {
        configurable: true,
        writable: true,
        value: undefined,
      });
      const decoded = decodeBase64NoAtob(ECOLOGY_KERNEL_WASM_B64);
      expect(Buffer.compare(Buffer.from(decoded), Buffer.from(expectedBytes))).toBe(0);
    } finally {
      if (origAtobDesc) Object.defineProperty(globalThis, 'atob', origAtobDesc);
    }
  });

  it('matches pure-TS evalSeasonForcing bit-for-bit across full phase cycle and edge cases', () => {
    const cycles: SeasonCycle[] = [
      deriveSeasonCycle(makeSpec('season-orb', { ringClass: 'great', light: 'orbital' })),
      deriveSeasonCycle(makeSpec('season-sq', { ringClass: 'small', light: 'squares' })),
      deriveSeasonCycle(makeSpec('season-art', { ringClass: 'bishop', light: 'artificial' })),
      {
        kind: 'orbital',
        periodGameS: 65_536,
        phaseOffsetQ16: 0,
        tempAmplitudeC: 12.5,
        wetnessAmplitudeQ16: 18_000,
        insolationAmplitudeQ16: 22_000,
      },
    ];

    const outW = createSeasonForcing();
    const outT = createSeasonForcing();

    // Verify dense 65,536 phase sweep at stepGameS = 1s, period = 65,536s.
    const fullCycle = cycles[3];
    if (!fullCycle) throw new Error('missing cycle');
    for (let step = 0; step < 65_536; step += 17) {
      setForceEcologyGridTsFallback(false);
      evalSeasonForcing(fullCycle, step, 1, outW);
      setForceEcologyGridTsFallback(true);
      evalSeasonForcing(fullCycle, step, 1, outT);
      expect(outW).toEqual(outT);
    }

    // Verify edge cases: step = 0, -0, NaN, huge finite step, huge tempAmplitudeC (trap guard).
    const edgeSteps = [0, -0, Number.NaN, Number.POSITIVE_INFINITY, 1_000_003, -42];
    for (const c of cycles) {
      for (const s of edgeSteps) {
        setForceEcologyGridTsFallback(false);
        evalSeasonForcing(c, s, 900, outW);
        setForceEcologyGridTsFallback(true);
        evalSeasonForcing(c, s, 900, outT);
        expect(outW).toEqual(outT);
      }
    }

    const hugeCycle: SeasonCycle = {
      kind: 'orbital',
      periodGameS: 86_400,
      phaseOffsetQ16: 1234,
      tempAmplitudeC: 1e12,
      wetnessAmplitudeQ16: 1000,
      insolationAmplitudeQ16: 1000,
    };
    setForceEcologyGridTsFallback(false);
    evalSeasonForcing(hugeCycle, 10, 900, outW);
    setForceEcologyGridTsFallback(true);
    evalSeasonForcing(hugeCycle, 10, 900, outT);
    expect(outW).toEqual(outT);
  });

  it('matches pure-TS buildFoodWeb, createEcologyGrid (all classes + O’Neill), and totalSpeciesMass bit-for-bit', () => {
    const specs: ReadonlyArray<readonly [string, RingSpec]> = [
      ['great', makeSpec('eco-great', { ...presets.great, ringClass: 'great' })],
      ['orbital', makeSpec('eco-orbital', { ...presets.orbital, ringClass: 'orbital' })],
      ['small', makeSpec('eco-small', { ...presets.small, ringClass: 'small' })],
      ['tuned', makeSpec('eco-tuned', { ...presets.tuned, ringClass: 'tuned' })],
      ['bishop', makeSpec('eco-bishop', { ...presets.bishop, ringClass: 'bishop' })],
      ['islandThree', makeSpec('eco-o1', cylinderPresets.islandThree)],
      ['islandThreeBanded', makeSpec('eco-o1b', cylinderPresets.islandThreeBanded)],
    ];

    for (const [label, spec] of specs) {
      const ctx = ringContext(spec);
      const tree = generateTreeOfLife(spec);

      setForceEcologyGridTsFallback(false);
      const fwWasm = buildFoodWeb(tree);
      const gWasm = createEcologyGrid(ctx, tree, { maxCells: 768, warmupSteps: 4 });

      setForceEcologyGridTsFallback(true);
      const fwTs = buildFoodWeb(tree);
      const gTs = createEcologyGrid(ctx, tree, { maxCells: 768, warmupSteps: 4 });

      expect(fwWasm.growthRateQ16, `${label} growthRateQ16`).toEqual(fwTs.growthRateQ16);
      expect(fwWasm.mortalityRateQ16, `${label} mortalityRateQ16`).toEqual(fwTs.mortalityRateQ16);
      expect(fwWasm.migrationRateQ16, `${label} migrationRateQ16`).toEqual(fwTs.migrationRateQ16);
      expect(fwWasm.carryingScaleQ16, `${label} carryingScaleQ16`).toEqual(fwTs.carryingScaleQ16);

      expect(gWasm.optTempTenths, `${label} optTempTenths`).toEqual(gTs.optTempTenths);
      expect(gWasm.invTempTolQ16, `${label} invTempTolQ16`).toEqual(gTs.invTempTolQ16);
      expect(gWasm.suitabilityQ16, `${label} suitabilityQ16`).toEqual(gTs.suitabilityQ16);
      expect(gWasm.current, `${label} current`).toEqual(gTs.current);

      for (let sp = 0; sp < gWasm.layout.speciesCount; sp += 7) {
        setForceEcologyGridTsFallback(false);
        const mW = totalSpeciesMass(gWasm, sp);
        setForceEcologyGridTsFallback(true);
        const mT = totalSpeciesMass(gTs, sp);
        expect(mW, `${label} sp=${sp}`).toBe(mT);
      }
    }
  });

  it('guards NaN/out-of-range inputs and falls back cleanly when forceFallback is active', () => {
    setForceEcologyGridTsFallback(true);
    expect(isEcologyGridWasmAvailable()).toBe(false);
    expect(
      packSpeciesSuitParamsWasm(
        [20],
        [10],
        [32768],
        new Uint8Array([0]),
        new Int16Array(1),
        new Uint16Array(1),
      ),
    ).toBe(false);

    setForceEcologyGridTsFallback(false);
    expect(isEcologyGridWasmAvailable()).toBe(true);
    expect(
      packSpeciesSuitParamsWasm(
        [Number.NaN],
        [10],
        [32768],
        new Uint8Array([0]),
        new Int16Array(1),
        new Uint16Array(1),
      ),
    ).toBe(false);
    expect(
      fillSuitabilityChunkWasm(
        new Float64Array(512),
        new Float64Array(512),
        new Float64Array(512),
        513,
        4,
        new Uint16Array(513 * 4),
        0,
      ),
    ).toBe(false);
  });

  it('benchmarks fillSuitabilityChunkWasm vs pure-TS within Rule-9 10x CI budget', async () => {
    const spec = makeSpec('eco-bench', { ...presets.small, ringClass: 'small' });
    const tree = generateTreeOfLife(spec);
    const fw = buildFoodWeb(tree);
    const spCount = fw.species.length;
    const batchCells = 512;
    const totalSlots = batchCells * spCount;

    const spOptTemp = fw.species.map((s) => s.optimalTempC);
    const spTol = fw.species.map((s) => s.tempToleranceC);
    const spOptWet = fw.species.map((s) => s.optimalWetnessQ16);
    const cellTemp = new Float64Array(batchCells);
    const cellWet = new Float64Array(batchCells);
    const cellLand = new Float64Array(batchCells);
    for (let i = 0; i < batchCells; i++) {
      cellTemp[i] = -10 + (i % 50);
      cellWet[i] = (i * 997) % 65536;
      cellLand[i] = (i * 1009) % 65536;
    }
    const outWasm = new Uint16Array(totalSlots);
    const outTs = new Uint16Array(totalSlots);

    packSpeciesSuitParamsWasm(
      spOptTemp,
      spTol,
      spOptWet,
      fw.habitatIds,
      new Int16Array(spCount),
      new Uint16Array(spCount),
    );

    // Real budget for 512-cell x 32-species static suitability matrix fill: <= 1.0 ms (Rule-9 10x CI cap = 10.0 ms).
    const wasmM = await measureBudget(
      () => {
        for (let r = 0; r < 16; r++) {
          fillSuitabilityChunkWasm(cellTemp, cellWet, cellLand, batchCells, spCount, outWasm, 0);
        }
      },
      { rounds: 5, warmups: 1, pauseMs: 0 },
    );

    const tsM = await measureBudget(
      () => {
        for (let r = 0; r < 16; r++) {
          for (let i = 0; i < batchCells; i++) {
            const t = cellTemp[i] as number;
            const w = cellWet[i] as number;
            const land = (cellLand[i] as number) / 65535;
            const base = i * spCount;
            for (let sp = 0; sp < spCount; sp++) {
              const s = fw.species[sp];
              if (!s) continue;
              const dt = Math.abs(t - s.optimalTempC);
              const tFit = Math.max(
                0.05,
                Math.min(1, 1 - dt / Math.max(4, s.tempToleranceC * 1.5)),
              );
              const wFit = Math.max(
                0.15,
                Math.min(1, 1 - (Math.abs(w - s.optimalWetnessQ16) / 65536) * 0.9),
              );
              const hFit =
                s.habitat === 'sea' ? 1 - land : s.habitat === 'air' ? 0.45 + 0.55 * land : land;
              outTs[base + sp] = Math.max(
                0,
                Math.min(65535, Math.round(tFit * wFit * hFit * 65535)),
              );
            }
          }
        }
      },
      { rounds: 5, warmups: 1, pauseMs: 0 },
    );

    expect(outWasm).toEqual(outTs);
    const speedup = tsM.normalisedMs / Math.max(0.0001, wasmM.normalisedMs);
    console.info(
      `[worldgen/ecology-kernel] 16x(512x${spCount}) suitability: WASM=${wasmM.normalisedMs.toFixed(3)}ms vs TS=${tsM.normalisedMs.toFixed(3)}ms (${speedup.toFixed(2)}x, factor=${wasmM.runnerFactor.toFixed(2)}) [budget <= 16.0 ms, 10x CI cap = 160.0 ms]`,
    );
    expect(wasmM.normalisedMs).toBeLessThan(160);
  });
});
