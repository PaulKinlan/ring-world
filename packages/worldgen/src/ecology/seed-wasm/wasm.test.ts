import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { measureBudget } from '@arcward/perfkit';
import { presets, ringSpecFromName } from '@arcward/ringspec';
import { afterEach, describe, expect, it } from 'vitest';
import { ringContext } from '../../context/ring-context.ts';
import { generateTreeOfLife } from '../../life/tree-of-life/index.ts';
import { createEcologyGrid, createEcologyGridTs } from '../grid.ts';
import {
  disposeEcologySeedWasmInstance,
  getEcologySeedWasmBytes,
  getEcologySeedWasmModule,
  isEcologySeedWasmAvailable,
  setForceEcologySeedWasmFallback,
} from './runtime.ts';

const testDir = dirname(fileURLToPath(import.meta.url));
const buildScript = join(testDir, 'build.ts');
const watPath = join(testDir, 'ecology-seed-kernel.wat');

describe('ecology-seed Fixed-Width v128 SIMD WAT/WASM kernel (#6124)', () => {
  afterEach(() => {
    setForceEcologySeedWasmFallback(false);
  });

  it('stays <= 4,096 B with 0 imports, bounded memory, Fixed-Width SIMD only, and matching build.ts', async () => {
    const bytes = getEcologySeedWasmBytes();
    expect(bytes.byteLength).toBeGreaterThan(0);
    expect(bytes.byteLength).toBeLessThanOrEqual(4096);
    expect(WebAssembly.validate(bytes)).toBe(true);

    const mod = getEcologySeedWasmModule();
    expect(mod).toBeInstanceOf(WebAssembly.Module);
    if (mod) {
      expect(WebAssembly.Module.imports(mod)).toEqual([]);
      expect(WebAssembly.Module.exports(mod).map((e) => e.name)).toEqual(
        expect.arrayContaining([
          'mem',
          'elemKeyStr',
          'setStyleAsmBase',
          'selectUniqueChunk',
          'finishUniqueChunk',
        ]),
      );
      const inst = new WebAssembly.Instance(mod);
      expect((inst.exports.mem as WebAssembly.Memory).buffer.byteLength).toBe(655_360);
    }

    const watText = readFileSync(watPath, 'utf8');
    expect(watText).toContain('(memory (export "mem") 10 10)');
    expect(watText).not.toMatch(/relaxed_/);
    expect(watText).not.toContain('memory.grow');

    const mCompile = await measureBudget(
      () => {
        const m = new WebAssembly.Module(bytes);
        new WebAssembly.Instance(m);
      },
      { rounds: 3, warmups: 1, pauseMs: 5 },
    );
    console.log(
      `[ecology-seed-wasm] binary=${bytes.byteLength} B (<= 4096), sync compile+init=${mCompile.normalisedMs.toFixed(3)} ms`,
    );
    expect(mCompile.normalisedMs).toBeLessThan(15.0);

    expect(isEcologySeedWasmAvailable()).toBe(true);
    setForceEcologySeedWasmFallback(true);
    expect(isEcologySeedWasmAvailable()).toBe(false);
    setForceEcologySeedWasmFallback(false);

    const out = execFileSync(process.execPath, [buildScript, '--check'], { encoding: 'utf8' });
    expect(out).toContain('wasm check passed');

    const envNoWat = { ...process.env, ARCWARD_WAT2WASM: join(testDir, 'missing-wat2wasm') };
    const outNoWat = execFileSync(process.execPath, [buildScript, '--check'], {
      encoding: 'utf8',
      env: envNoWat,
    });
    expect(outNoWat).toContain('wat2wasm absent');
  });

  it('matches pure-TS createEcologyGridTs 0-ULP bit-for-bit across presets, custom generators, warmup, and dispose', () => {
    const cases: Array<{
      label: string;
      preset: keyof typeof presets;
      overrides?: Record<string, unknown>;
      maxCells?: number;
      warmupSteps: number;
    }> = [
      { label: 'small maxCells=512 warmup=16', preset: 'small', maxCells: 512, warmupSteps: 16 },
      { label: 'tuned maxCells=512 warmup=16', preset: 'tuned', maxCells: 512, warmupSteps: 16 },
      { label: 'bishop warmup=4', preset: 'bishop', maxCells: 1024, warmupSteps: 4 },
      { label: 'orbital warmup=4', preset: 'orbital', maxCells: 1024, warmupSteps: 4 },
      { label: 'great warmup=0', preset: 'great', maxCells: 2048, warmupSteps: 0 },
      {
        label: 'mangrove-deltas-v1 custom',
        preset: 'tuned',
        overrides: { generator: 'mangrove-deltas-v1' },
        maxCells: 512,
        warmupSteps: 16,
      },
      {
        label: 'archipelago-v1 custom',
        preset: 'small',
        overrides: { generator: 'archipelago-v1' },
        maxCells: 512,
        warmupSteps: 16,
      },
    ];

    for (const c of cases) {
      const { spec } = ringSpecFromName(`seed-parity-${c.label}`, {
        ...presets[c.preset],
        ...c.overrides,
      });
      const ctx = ringContext(spec);
      const tree = generateTreeOfLife(spec);

      setForceEcologySeedWasmFallback(false);
      const gWasm = createEcologyGrid(ctx, tree, {
        maxCells: c.maxCells,
        warmupSteps: c.warmupSteps,
      });

      const gTs = createEcologyGridTs(ctx, tree, {
        maxCells: c.maxCells,
        warmupSteps: c.warmupSteps,
      });

      expect(gWasm.current, `${c.label} current`).toEqual(gTs.current);
      expect(gWasm.next, `${c.label} next`).toEqual(gTs.next);
      expect(gWasm.damageQ16, `${c.label} damageQ16`).toEqual(gTs.damageQ16);
      expect(gWasm.configHash, `${c.label} configHash`).toBe(gTs.configHash);

      setForceEcologySeedWasmFallback(true);
      const gFallback = createEcologyGrid(ctx, tree, {
        maxCells: c.maxCells,
        warmupSteps: c.warmupSteps,
      });
      expect(gFallback.current, `${c.label} forced fallback`).toEqual(gTs.current);
      setForceEcologySeedWasmFallback(false);
    }

    const { spec } = ringSpecFromName('seed-dispose-parity', presets.small);
    const ctx = ringContext(spec);
    const tree = generateTreeOfLife(spec);
    const g1 = createEcologyGrid(ctx, tree, { maxCells: 512, warmupSteps: 16 });
    disposeEcologySeedWasmInstance();
    const g2 = createEcologyGrid(ctx, tree, { maxCells: 512, warmupSteps: 16 });
    expect(g2.current).toEqual(g1.current);
    expect(g2.next).toEqual(g1.next);
  });

  it('meets Rule-9 budget for small maxCells=512 (warmupSteps=16)', async () => {
    const { spec } = ringSpecFromName('seed-budget-512', presets.small);
    const ctx = ringContext(spec);
    const tree = generateTreeOfLife(spec);

    const mTs = await measureBudget(
      () => {
        createEcologyGridTs(ctx, tree, { maxCells: 512 });
      },
      { rounds: 4, warmups: 1, pauseMs: 2 },
    );
    const mWasm = await measureBudget(
      () => {
        createEcologyGrid(ctx, tree, { maxCells: 512 });
      },
      { rounds: 8, warmups: 2, pauseMs: 2 },
    );
    const speedup = mTs.normalisedMs / Math.max(1e-6, mWasm.normalisedMs);
    console.log(
      `[ecology-seed-wasm] small maxCells=512 (warmup=16): ts=${mTs.normalisedMs.toFixed(2)} ms -> wasm=${mWasm.normalisedMs.toFixed(2)} ms (${speedup.toFixed(2)}x)`,
    );
    // Real 512-cell budget <= 5 ms; Rule-9 10x CI cap = 50 ms.
    expect(mWasm.normalisedMs).toBeLessThan(50);
  });
});
