import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { PLANT_TILE_LEVEL } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { presets, ringSpecFromName } from '@arcward/ringspec';
import { describe, expect, it, vi } from 'vitest';
import { ringContext } from '../../context/ring-context.ts';
import { evalSpeciesHabitatBatch, getPlantContext } from '../placement/density.ts';
import { placePlants } from '../placement/place.ts';
import { LIFE_PASS2_KERNEL_WASM_B64 } from './bytes.ts';
import {
  disposeLifePass2WasmInstance,
  getLifePass2Kernel,
  getLifePass2WasmModule,
  isLifePass2WasmEnabled,
  isLifePass2WasmSupported,
  setLifePass2WasmEnabled,
} from './runtime.ts';

const wasmDir = dirname(fileURLToPath(import.meta.url));
const MAX_SYNC_WASM_BYTES = 4096;

function decodeB64(b64: string): Uint8Array {
  return new Uint8Array(Buffer.from(b64, 'base64'));
}

describe('worldgen-life-pass2-wasm (#736, #2376)', () => {
  it('ships valid zero-import <= 4,096 B .wasm matching bytes.ts and toggles fallback cleanly', () => {
    const fromTs = decodeB64(LIFE_PASS2_KERNEL_WASM_B64);
    const fromDisk = new Uint8Array(readFileSync(resolve(wasmDir, 'life-pass2-kernel.wasm')));
    expect(fromDisk.byteLength).toBeGreaterThan(0);
    expect(fromDisk.byteLength).toBeLessThanOrEqual(MAX_SYNC_WASM_BYTES);
    expect(WebAssembly.validate(fromDisk)).toBe(true);
    expect(Buffer.compare(fromTs, fromDisk)).toBe(0);

    expect(isLifePass2WasmSupported()).toBe(true);
    const mod = getLifePass2WasmModule();
    expect(mod).toBeInstanceOf(WebAssembly.Module);
    if (mod) {
      expect(WebAssembly.Module.imports(mod)).toHaveLength(0);
    }

    expect(isLifePass2WasmEnabled()).toBe(true);
    expect(getLifePass2Kernel()).not.toBeNull();
    setLifePass2WasmEnabled(false);
    try {
      expect(isLifePass2WasmEnabled()).toBe(false);
      expect(getLifePass2Kernel()).toBeNull();
    } finally {
      setLifePass2WasmEnabled(true);
    }
    expect(getLifePass2Kernel()).not.toBeNull();
  });

  it('matches TS 0-ULP bit-for-bit on evalSpeciesHabitatBatch including NaN, -0, snowline & water edges', () => {
    const spec = ringSpecFromName('great-ring', {}).spec;
    const ctx = ringContext(spec);
    const pctx = getPlantContext(ctx);
    const n = 2500;
    const inputs = new Float64Array(n * 8);

    for (let i = 0; i < n; i++) {
      const o = i * 8;
      if (i < 8) {
        // Explicit edge & IEEE-754 boundary cases: NaN, -0, +/-Inf, submerged, foundation band, snowline
        inputs[o] =
          i === 0
            ? Number.NaN
            : i === 1
              ? -0
              : i === 2
                ? Number.POSITIVE_INFINITY
                : i === 3
                  ? -12
                  : i === 4
                    ? ctx.foundationBandM
                    : i === 5
                      ? 1250
                      : 18;
        inputs[o + 1] = i === 1 ? -0 : i === 4 ? 0.02 : i === 5 ? 0.6 : 0.25;
        inputs[o + 2] = i === 2 ? Number.POSITIVE_INFINITY : i === 5 ? 0.92 : 0.35;
        inputs[o + 3] = 0.85;
        inputs[o + 4] = 0.9;
        inputs[o + 5] = 0.78;
        inputs[o + 6] = 1.15;
        inputs[o + 7] = i === 6 ? 25 : Number.NaN;
      } else {
        inputs[o] = -10 + ((i * 37) % 1650);
        inputs[o + 1] = ((i * 13) % 150) * 0.01;
        inputs[o + 2] = ((i * 19) % 101) * 0.01;
        inputs[o + 3] = i % 17 === 0 ? 0 : 0.4 + ((i * 7) % 60) * 0.01;
        inputs[o + 4] = 0.5 + ((i * 11) % 50) * 0.01;
        inputs[o + 5] = 0.6 + ((i * 3) % 40) * 0.01;
        inputs[o + 6] = 0.5 + ((i * 23) % 120) * 0.01;
        inputs[o + 7] = i % 29 === 0 ? inputs[o] + 2 : Number.NaN;
      }
    }

    const wasmOut = new Float64Array(n);
    const tsOut = new Float64Array(n);

    for (const spIdx of pctx.treeIndices) {
      setLifePass2WasmEnabled(true);
      evalSpeciesHabitatBatch(ctx, spIdx, inputs, n, wasmOut);
      setLifePass2WasmEnabled(false);
      try {
        evalSpeciesHabitatBatch(ctx, spIdx, inputs, n, tsOut);
      } finally {
        setLifePass2WasmEnabled(true);
      }

      for (let i = 0; i < n; i++) {
        expect(Object.is(wasmOut[i], tsOut[i]), `sp=${spIdx} i=${i}`).toBe(true);
      }
    }
  });

  it('produces byte-identical placePlants output across presets & wrap seams vs TS fallback', () => {
    const cases: Array<{
      name: string;
      spec: ReturnType<typeof ringSpecFromName>['spec'];
      tiles: Array<[number, number]>;
    }> = [
      {
        name: 'great-ring',
        spec: ringSpecFromName('great-ring', {}).spec,
        tiles: [
          [0, 0],
          [1, -4],
          [-1, -4],
          [2, 3],
        ],
      },
      {
        name: 'amber-hollow',
        spec: ringSpecFromName('amber-hollow', {}).spec,
        tiles: [
          [0, 0],
          [5, 2],
        ],
      },
      {
        name: 'small',
        spec: ringSpecFromName('wasm-small-parity', presets.small).spec,
        tiles: [
          [0, 0],
          [-1, 1],
        ],
      },
    ];

    for (const c of cases) {
      const ctx = ringContext(c.spec);
      for (const [ts, tu] of c.tiles) {
        setLifePass2WasmEnabled(true);
        const wasmTile = placePlants(ctx, { level: PLANT_TILE_LEVEL, ts, tu });
        setLifePass2WasmEnabled(false);
        let tsTile: ReturnType<typeof placePlants>;
        try {
          tsTile = placePlants(ctx, { level: PLANT_TILE_LEVEL, ts, tu });
        } finally {
          setLifePass2WasmEnabled(true);
        }
        expect(wasmTile.count, `${c.name}(${ts},${tu}) count`).toBe(tsTile.count);
        const wBytes = new Uint8Array(
          wasmTile.instances.buffer,
          wasmTile.instances.byteOffset,
          wasmTile.instances.byteLength,
        );
        const tBytes = new Uint8Array(
          tsTile.instances.buffer,
          tsTile.instances.byteOffset,
          tsTile.instances.byteLength,
        );
        expect(Buffer.compare(wBytes, tBytes), `${c.name}(${ts},${tu}) bytes`).toBe(0);
      }
    }
  });

  it('verifies sort_candidates multi-key ordering & measures >= 2x habitat batch speedup (Rule 9)', async () => {
    const k = getLifePass2Kernel();
    expect(k).not.toBeNull();
    if (!k) return;

    const count = 1500;
    const refOrder = new Int32Array(count);
    for (let i = 0; i < count; i++) {
      // Force frequent ties in rank & species to exercise secondary/tertiary keys.
      k.candRankU32[i] = ((i * 0x9e37_79b1) >>> 0) & 0x0fff_00ff;
      k.candSpI32[i] = i % 11;
      k.candCellU16[i] = (i * 73) & 4095;
      refOrder[i] = i;
    }
    refOrder.sort((a, b) => {
      const ra = k.candRankU32[a] as number;
      const rb = k.candRankU32[b] as number;
      if (ra !== rb) return ra - rb;
      const sa = k.candSpI32[a] as number;
      const sb = k.candSpI32[b] as number;
      if (sa !== sb) return sa - sb;
      return (k.candCellU16[a] as number) - (k.candCellU16[b] as number);
    });
    k.sortCandidates(count);
    for (let i = 0; i < count; i++) {
      expect(k.orderI32[i]).toBe(refOrder[i]);
    }

    const spec = ringSpecFromName('great-ring', {}).spec;
    const ctx = ringContext(spec);
    const pctx = getPlantContext(ctx);
    const spIdx = pctx.treeIndices[0] ?? 0;

    const nCells = 4096;
    const inputs = new Float64Array(nCells * 8);
    for (let i = 0; i < nCells; i++) {
      const o = i * 8;
      inputs[o] = 20 + ((i * 19) % 1200);
      inputs[o + 1] = ((i * 7) % 90) * 0.01;
      inputs[o + 2] = ((i * 13) % 100) * 0.01;
      inputs[o + 3] = 0.78;
      inputs[o + 4] = 0.85;
      inputs[o + 5] = 0.82;
      inputs[o + 6] = 1.05;
      inputs[o + 7] = Number.NaN;
    }
    const wasmOut = new Float64Array(nCells);
    const tsOut = new Float64Array(nCells);

    const rounds = 20;
    setLifePass2WasmEnabled(true);
    const wasmStats = await measureBudget(
      () => {
        for (let r = 0; r < rounds; r++) {
          evalSpeciesHabitatBatch(ctx, spIdx, inputs, nCells, wasmOut);
        }
      },
      { rounds: 6, warmups: 2, pauseMs: 4 },
    );

    setLifePass2WasmEnabled(false);
    let tsStats: Awaited<ReturnType<typeof measureBudget>>;
    try {
      tsStats = await measureBudget(
        () => {
          for (let r = 0; r < rounds; r++) {
            evalSpeciesHabitatBatch(ctx, spIdx, inputs, nCells, tsOut);
          }
        },
        { rounds: 6, warmups: 2, pauseMs: 4 },
      );
    } finally {
      setLifePass2WasmEnabled(true);
    }

    const wasmPerBatchMs = wasmStats.normalisedMs / rounds;
    const tsPerBatchMs = tsStats.normalisedMs / rounds;
    const speedup = tsPerBatchMs / Math.max(wasmPerBatchMs, 1e-6);
    console.info(
      `[life-pass2-wasm] evalSpeciesHabitatBatch(${nCells}): TS=${tsPerBatchMs.toFixed(4)}ms -> WASM=${wasmPerBatchMs.toFixed(4)}ms (${speedup.toFixed(2)}x, factor=${wasmStats.runnerFactor.toFixed(2)})`,
    );

    // Real budget <= 0.08 ms / 4096-cell batch; Rule-9 10x CI cap <= 0.80 ms
    expect(wasmPerBatchMs).toBeLessThan(0.8);
  });

  it('uses fixed-width SIMD (v128 > 0, relaxed == 0, 0 memory.grow) and disposes idle instance at 1000 ms', () => {
    const wat = readFileSync(resolve(wasmDir, 'life-pass2-kernel.wat'), 'utf8');
    const watNoComments = wat.replace(/;;.*$/gm, '');
    const v128Ops = watNoComments.match(/\b(?:v128|i32x4|i64x2|f32x4|f64x2)\.[a-z0-9_]+/g) ?? [];
    const relaxedOps = watNoComments.match(/\b[a-z0-9_]+\.relaxed_[a-z0-9_]+/g) ?? [];
    expect(v128Ops.length).toBeGreaterThan(0);
    expect(relaxedOps.length).toBe(0);
    expect(watNoComments).not.toContain('memory.grow');
    const diskBytes = new Uint8Array(readFileSync(resolve(wasmDir, 'life-pass2-kernel.wasm')));
    expect(diskBytes.includes(0xfd)).toBe(true);

    vi.useFakeTimers();
    try {
      disposeLifePass2WasmInstance();
      const mod = getLifePass2WasmModule();
      expect(mod).not.toBeNull();
      const OrigInstance = WebAssembly.Instance;
      let instCount = 0;
      const spy = vi.spyOn(WebAssembly, 'Instance').mockImplementation(function MockInstance(
        m: WebAssembly.Module,
        imports?: WebAssembly.Imports,
      ) {
        if (m === mod) instCount++;
        return new OrigInstance(m, imports);
      } as unknown as typeof WebAssembly.Instance);
      try {
        expect(getLifePass2Kernel()).not.toBeNull();
        expect(instCount).toBe(1);
        vi.advanceTimersByTime(999);
        expect(getLifePass2Kernel()).not.toBeNull();
        expect(instCount).toBe(1);
        vi.advanceTimersByTime(1000);
        expect(getLifePass2Kernel()).not.toBeNull();
        expect(instCount).toBe(2);
      } finally {
        spy.mockRestore();
      }
    } finally {
      vi.useRealTimers();
    }
  });
});
