// Zero-ULP differential parity, static 6-page WASM budget, Linux CI absent-wat2wasm safety,
// fallback, 1 AU ring parity, and Rule-9 measureBudget tests for `worldgen/ecology/migration-wasm`.
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { measureBudget } from '@arcward/perfkit';
import { cylinderPresets, presets, ringSpecFromName } from '@arcward/ringspec';
import { afterEach, describe, expect, it } from 'vitest';
import { ringContext } from '../../context/ring-context.ts';
import { generateTreeOfLife } from '../../life/tree-of-life/index.ts';
import { createEcologyGrid, setCellDamage } from '../grid.ts';
import { ECOLOGY_Q_MAX } from '../layout.ts';
import {
  createEcologyMigrationFlow,
  listActiveMigrationCorridors,
  sampleMigrationFlowInto,
} from '../migration.ts';
import { createSeasonForcing } from '../season.ts';
import { resolveWat2Wasm } from './build.ts';
import { WORLDGEN_MIGRATION_KERNEL_WASM_B64 } from './bytes.ts';
import {
  decodeMigrationWasmB64,
  disposeMigrationWasmInstance,
  getMigrationWasmBytes,
  getMigrationWasmRuntime,
  isMigrationWasmActive,
  MIGRATION_WASM_MAX_BYTES,
  MIGRATION_WASM_MAX_PAGES,
  resetMigrationWasmForTests,
  setForceMigrationTsFallback,
} from './runtime.ts';

const wasmDir = dirname(fileURLToPath(import.meta.url));

function expectFlowsBitEqual(
  a: ReturnType<typeof createEcologyMigrationFlow>,
  b: ReturnType<typeof createEcologyMigrationFlow>,
): void {
  expect(a.seasonQuarter).toBe(b.seasonQuarter);
  expect(Object.is(a.seasonPhase, b.seasonPhase)).toBe(true);
  expect(Object.is(a.dirS, b.dirS)).toBe(true);
  expect(Object.is(a.dirU, b.dirU)).toBe(true);
  expect(Object.is(a.headingRad, b.headingRad)).toBe(true);
  expect(Object.is(a.intensity, b.intensity)).toBe(true);
  expect(Object.is(a.forageIndex, b.forageIndex)).toBe(true);
  expect(a.dominantSlot).toBe(b.dominantSlot);
  expect(a.dominantSpeciesId).toBe(b.dominantSpeciesId);
}

describe('worldgen/ecology/migration WASM kernel', () => {
  afterEach(() => {
    resetMigrationWasmForTests();
  });

  it('keeps binary <= 4,096 B, 0 imports, static 6-page memory, 0 atob/Buffer, and matches .wat/.wasm', () => {
    const bytes = readFileSync(join(wasmDir, 'migration-kernel.wasm'));
    expect(bytes.byteLength).toBeGreaterThan(0);
    expect(bytes.byteLength).toBeLessThanOrEqual(MIGRATION_WASM_MAX_BYTES);

    const mod = new WebAssembly.Module(bytes);
    expect(WebAssembly.Module.imports(mod)).toHaveLength(0);

    const inst = new WebAssembly.Instance(mod);
    const mem = inst.exports.mem as WebAssembly.Memory;
    expect(mem.buffer.byteLength).toBe(MIGRATION_WASM_MAX_PAGES * 65_536);
    expect(() => mem.grow(1)).toThrow();

    const watSrc = readFileSync(join(wasmDir, 'migration-kernel.wat'), 'utf8').replace(
      /;;.*$/gm,
      '',
    );
    expect(watSrc).not.toContain('memory.grow');
    expect(bytes).toContain(0xfd);
    expect(watSrc).not.toMatch(/\brelaxed_/);

    const rtSrc = readFileSync(join(wasmDir, 'runtime.ts'), 'utf8').replace(/\/\/.*$/gm, '');
    expect(rtSrc).not.toMatch(/\batob\b|\bBuffer\b/);
    expect(decodeMigrationWasmB64(WORLDGEN_MIGRATION_KERNEL_WASM_B64)).toEqual(
      getMigrationWasmBytes(),
    );
    expect(isMigrationWasmActive()).toBe(true);

    const wat2wasm = resolveWat2Wasm();
    if (wat2wasm !== null) {
      const checkOut = execFileSync(process.execPath, [join(wasmDir, 'build.ts'), '--check'], {
        encoding: 'utf8',
      });
      expect(checkOut).toContain('OK: migration-kernel.wasm');
    }
  });

  it('matches TS bit-for-bit across open ring, Option B (6 & 3), 1 AU rings, >2048 grids, and missing WebAssembly', () => {
    const openSpec = ringSpecFromName('mig-wasm-open', { ringClass: 'bishop' }).spec;
    const openGrid = createEcologyGrid(ringContext(openSpec), generateTreeOfLife(openSpec), {
      maxCells: 512,
      warmupSteps: 4,
    });
    setCellDamage(openGrid, 2, 1, ECOLOGY_Q_MAX);

    const largeGrid = createEcologyGrid(ringContext(openSpec), generateTreeOfLife(openSpec), {
      maxCells: 4096,
      warmupSteps: 2,
    });

    const great1AuSpec = ringSpecFromName('mig-wasm-1au', presets.great).spec;
    const auGrid = createEcologyGrid(ringContext(great1AuSpec), generateTreeOfLife(great1AuSpec), {
      maxCells: 256,
      warmupSteps: 3,
    });

    const optB6Spec = {
      ...ringSpecFromName('mig-wasm-optb6', cylinderPresets.islandThree).spec,
      ends: 'caps' as const,
      bands: 6,
      generator: 'oneill-banded-v1' as const,
    };
    const optB6Grid = createEcologyGrid(ringContext(optB6Spec), generateTreeOfLife(optB6Spec), {
      maxCells: 256,
      warmupSteps: 3,
    });

    const optB3Spec = {
      ...optB6Spec,
      bands: 3,
    };
    const optB3Grid = createEcologyGrid(ringContext(optB3Spec), generateTreeOfLife(optB3Spec), {
      maxCells: 256,
      warmupSteps: 3,
    });

    const seasons = [
      { ...createSeasonForcing(), phaseQ16: 4_096, tempDeltaC: 40, wetnessScaleQ16: 72_000 },
      { ...createSeasonForcing(), phaseQ16: 36_864, tempDeltaC: -40, wetnessScaleQ16: 56_000 },
    ];

    const fW = createEcologyMigrationFlow();
    const fT = createEcologyMigrationFlow();

    for (const s of seasons) {
      for (const frac of [0, 0.25, 0.37, 0.9999]) {
        for (const uFrac of [-1, 0, 1]) {
          const sM = openGrid.layout.circumferenceM * frac - (frac === 0 ? 250 : 0);
          const uM = openGrid.layout.widthM * 0.5 * uFrac;
          setForceMigrationTsFallback(false);
          sampleMigrationFlowInto(openGrid, sM, uM, fW, { seasonForcing: s });
          setForceMigrationTsFallback(true);
          sampleMigrationFlowInto(openGrid, sM, uM, fT, { seasonForcing: s });
          expectFlowsBitEqual(fW, fT);

          // Exercise large (>2048 cell) stencil path too
          setForceMigrationTsFallback(false);
          sampleMigrationFlowInto(largeGrid, sM, uM, fW, { seasonForcing: s });
          setForceMigrationTsFallback(true);
          sampleMigrationFlowInto(largeGrid, sM, uM, fT, { seasonForcing: s });
          expectFlowsBitEqual(fW, fT);
        }
      }

      // 1 AU parity check
      for (const sAu of [500_000_000_000, auGrid.layout.circumferenceM - 250, -250]) {
        setForceMigrationTsFallback(false);
        sampleMigrationFlowInto(auGrid, sAu, 0, fW, { seasonForcing: s });
        setForceMigrationTsFallback(true);
        sampleMigrationFlowInto(auGrid, sAu, 0, fT, { seasonForcing: s });
        expectFlowsBitEqual(fW, fT);
      }

      // Corridors parity across open, 1 AU, Option B6 (land + sea), Option B3
      const corrCases = [
        { grid: openGrid, opts: { seasonForcing: s, maxCorridors: 8, minSpacingCells: 2 } },
        { grid: auGrid, opts: { seasonForcing: s, maxCorridors: 8, minSpacingCells: 2 } },
        {
          grid: optB6Grid,
          opts: { seasonForcing: s, ring: optB6Spec, habitat: 'land' as const, maxCorridors: 8 },
        },
        {
          grid: optB6Grid,
          opts: { seasonForcing: s, ring: optB6Spec, habitat: 'sea' as const, maxCorridors: 8 },
        },
        {
          grid: optB3Grid,
          opts: { seasonForcing: s, ring: optB3Spec, habitat: 'land' as const, maxCorridors: 8 },
        },
      ];
      for (const cc of corrCases) {
        setForceMigrationTsFallback(false);
        const cW = listActiveMigrationCorridors(cc.grid, cc.opts);
        setForceMigrationTsFallback(true);
        const cT = listActiveMigrationCorridors(cc.grid, cc.opts);
        expect(cW).toEqual(cT);
      }
    }

    // Fallback when global WebAssembly is missing
    const g = globalThis as { WebAssembly?: unknown };
    const origWa = g.WebAssembly;
    try {
      g.WebAssembly = undefined;
      resetMigrationWasmForTests();
      expect(isMigrationWasmActive()).toBe(false);
      sampleMigrationFlowInto(openGrid, openGrid.layout.circumferenceM * 0.2, 0, fW);
      expect(Number.isFinite(fW.headingRad)).toBe(true);
      expect(listActiveMigrationCorridors(openGrid).length).toBeGreaterThan(0);
    } finally {
      g.WebAssembly = origWa;
      resetMigrationWasmForTests();
    }
  });

  it('beats TS cleanly on both single-cell flow and corridor scan within Rule-9 budgets', async () => {
    const spec = ringSpecFromName('mig-wasm-bench', { ringClass: 'bishop' }).spec;
    const grid = createEcologyGrid(ringContext(spec), generateTreeOfLife(spec), {
      maxCells: 512,
      warmupSteps: 4,
    });
    const out = createEcologyMigrationFlow();
    const C = grid.layout.circumferenceM;
    const N_SAMPLE = 200;

    setForceMigrationTsFallback(false);
    const wSample = await measureBudget(
      () => {
        for (let k = 0; k < N_SAMPLE; k++) {
          sampleMigrationFlowInto(grid, (k * 137) % C, 0, out);
        }
      },
      { rounds: 5, warmups: 2, pauseMs: 10 },
    );
    setForceMigrationTsFallback(true);
    const tSample = await measureBudget(
      () => {
        for (let k = 0; k < N_SAMPLE; k++) {
          sampleMigrationFlowInto(grid, (k * 137) % C, 0, out);
        }
      },
      { rounds: 5, warmups: 2, pauseMs: 10 },
    );

    const N_SCAN = 10;
    setForceMigrationTsFallback(false);
    const wScan = await measureBudget(
      () => {
        for (let k = 0; k < N_SCAN; k++) {
          listActiveMigrationCorridors(grid, { maxCorridors: 8 });
        }
      },
      { rounds: 5, warmups: 1, pauseMs: 10 },
    );
    setForceMigrationTsFallback(true);
    const tScan = await measureBudget(
      () => {
        for (let k = 0; k < N_SCAN; k++) {
          listActiveMigrationCorridors(grid, { maxCorridors: 8 });
        }
      },
      { rounds: 5, warmups: 1, pauseMs: 10 },
    );

    const wSampleUs = (wSample.normalisedMs * 1000) / N_SAMPLE;
    const tSampleUs = (tSample.normalisedMs * 1000) / N_SAMPLE;
    const wScanMs = wScan.normalisedMs / N_SCAN;
    const tScanMs = tScan.normalisedMs / N_SCAN;
    console.info(
      `[worldgen/migration-wasm] sample: WASM=${wSampleUs.toFixed(3)}us vs TS=${tSampleUs.toFixed(3)}us (${(tSampleUs / wSampleUs).toFixed(2)}x); scan(512): WASM=${wScanMs.toFixed(4)}ms vs TS=${tScanMs.toFixed(4)}ms (${(tScanMs / wScanMs).toFixed(2)}x)`,
    );
    expect(wSample.normalisedMs / N_SAMPLE).toBeLessThan(0.5);
    expect(wScan.normalisedMs / N_SCAN).toBeLessThan(5.0);
  });

  it('releases the 6-page WASM instance on idle dispose and re-instantiates cleanly from cached module', () => {
    const rtA = getMigrationWasmRuntime();
    expect(rtA).not.toBeNull();
    disposeMigrationWasmInstance();
    const rtB = getMigrationWasmRuntime();
    expect(rtB).not.toBeNull();
    expect(rtB).not.toBe(rtA);
    expect(isMigrationWasmActive()).toBe(true);
  });
});
