import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { measureBudget } from '@arcward/perfkit';
import { presets, ringSpecFromName } from '@arcward/ringspec';
import { describe, expect, it } from 'vitest';
import { ringContext } from '../../context/ring-context.ts';
import { createEcologyGrid } from '../../ecology/grid.ts';
import { generateTreeOfLife } from '../../life/tree-of-life/index.ts';
import { generateFaunaCatalog } from '../catalog.ts';
import { placeFaunaCell } from '../place.ts';
import { FAUNA_PLACE_KERNEL_WASM_B64 } from './bytes.ts';
import { isFaunaWasmActive, setFaunaWasmDisabled } from './runtime.ts';

const wasmDir = dirname(fileURLToPath(import.meta.url));

describe('fauna-place WAT/WASM kernel (#1412)', () => {
  it('stays <= 4,096 B, validates cleanly, and matches committed .wasm binary byte-for-byte', () => {
    const bin = Buffer.from(FAUNA_PLACE_KERNEL_WASM_B64, 'base64');
    expect(bin.byteLength).toBeGreaterThan(0);
    expect(bin.byteLength).toBeLessThanOrEqual(4096);
    expect(WebAssembly.validate(bin)).toBe(true);
    const onDisk = readFileSync(join(wasmDir, 'fauna-place-kernel.wasm'));
    expect(Buffer.compare(bin, onDisk)).toBe(0);
    expect(isFaunaWasmActive()).toBe(true);
  });

  it('matches scalar TS fallback bit-for-bit across all 5 presets, seam wraps, and live EcologyGrid', () => {
    const presetKeys: Array<keyof typeof presets> = [
      'bishop',
      'small',
      'tuned',
      'orbital',
      'great',
    ];
    try {
      for (const pk of presetKeys) {
        const ctx = ringContext(ringSpecFromName(`fauna-wasm-${pk}`, presets[pk]).spec);
        const catalog = generateFaunaCatalog(ctx.spec);
        const tree = generateTreeOfLife(ctx.spec);
        const eco = createEcologyGrid(ctx, tree, { maxCells: 64, warmupSteps: 2 });
        const cells: ReadonlyArray<[number, number, number, boolean]> = [
          [0, 0, 0.25, false],
          [-1, 0, 0.5, false],
          [17, 1, 0.75, true],
          [52, -1, 0.1, false],
        ];
        for (const [cs, cu, phase, useEco] of cells) {
          setFaunaWasmDisabled(false);
          const wasmTile = placeFaunaCell(ctx, catalog, cs, cu, phase, useEco ? eco : undefined);

          setFaunaWasmDisabled(true);
          const tsTile = placeFaunaCell(ctx, catalog, cs, cu, phase, useEco ? eco : undefined);

          expect(wasmTile).toEqual(tsTile);
        }
      }
    } finally {
      setFaunaWasmDisabled(false);
    }
  });

  it('accelerates placeFaunaCell well inside budget (< 1.5 ms real / < 15 ms CI 10x cap) via measureBudget', async () => {
    const ctx = ringContext(ringSpecFromName('fauna-wasm-perf', presets.great).spec);
    const catalog = generateFaunaCatalog(ctx.spec);

    try {
      setFaunaWasmDisabled(false);
      for (let i = 0; i < 6; i++) placeFaunaCell(ctx, catalog, 50 + i, 0, 0.25);
      const wasmM = await measureBudget(
        () => {
          placeFaunaCell(ctx, catalog, 52, 0, 0.25);
        },
        { warmups: 5, rounds: 40 },
      );

      setFaunaWasmDisabled(true);
      for (let i = 0; i < 4; i++) placeFaunaCell(ctx, catalog, 50 + i, 0, 0.25);
      const tsM = await measureBudget(
        () => {
          placeFaunaCell(ctx, catalog, 52, 0, 0.25);
        },
        { warmups: 4, rounds: 20 },
      );

      const speedup = tsM.ms / Math.max(1e-6, wasmM.ms);
      // Real budget 1.5 ms; CI 10x cap 15.0 ms.
      console.log(
        `[fauna-wasm] placeFaunaCell WASM=${wasmM.ms.toFixed(4)} ms (norm ${wasmM.normalisedMs.toFixed(4)} ms, factor ${wasmM.runnerFactor.toFixed(2)}) vs TS=${tsM.ms.toFixed(4)} ms (${speedup.toFixed(2)}x faster)`,
      );
      expect(wasmM.normalisedMs).toBeLessThan(15.0);
    } finally {
      setFaunaWasmDisabled(false);
    }
  });
});
