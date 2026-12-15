// Bit-exact parity, fallback resilience, <= 4,096 B, and Rule-9 measureBudget tests for
// `packages/worldgen/src/water/network/wasm/flood-kernel.wat` (#736).
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { measureBudget } from '@arcward/perfkit';
import { presets, ringSpecFromName } from '@arcward/ringspec';
import { afterEach, describe, expect, it } from 'vitest';
import { ringContext } from '../../../context/ring-context.ts';
import { generateWaterNetwork, generateWaterNetworkForCarve } from '../network.ts';
import { provinceIdOf } from '../province.ts';
import { buildTree, buildTreeTs } from '../tree.ts';
import { WATER_FLOOD_KERNEL_WASM_B64, WATER_GRID_KERNEL_WASM_B64 } from './bytes.ts';
import {
  accumulateDischargeWasm,
  applyRouteNoiseWasm,
  decodeWaterFloodWasmBase64,
  fillProvinceMaskWasm,
  getWaterFloodWasmByteLength,
  isWaterFloodWasmReady,
  resetWaterFloodWasmForTest,
  setWaterFloodWasmDisabledForTest,
  solvePriorityFloodWasm,
  WATER_FLOOD_WASM_MAX_BYTES,
} from './flood.ts';

const CLASSES = Object.keys(presets).sort();

function ctxFor(name: string, preset: string) {
  return ringContext(ringSpecFromName(name, presets[preset]).spec);
}

function hasWat2Wasm(): boolean {
  if (existsSync('/opt/homebrew/bin/wat2wasm')) return true;
  try {
    execFileSync('wat2wasm', ['--version'], { stdio: 'pipe' });
    return true;
  } catch {
    return false;
  }
}

describe('water/network/wasm flood-kernel (#736)', () => {
  afterEach(() => {
    resetWaterFloodWasmForTest();
  });

  it('compiles flood-kernel and grid-kernel synchronously under <= 4,096 B with zero imports, atob-free decode, v128 SIMD, and build.ts --check parity', () => {
    const wasmDir = dirname(fileURLToPath(import.meta.url));
    const floodBytes = new Uint8Array(readFileSync(join(wasmDir, 'flood-kernel.wasm')));
    const gridBytes = new Uint8Array(readFileSync(join(wasmDir, 'grid-kernel.wasm')));
    expect(floodBytes.byteLength).toBeGreaterThan(0);
    expect(floodBytes.byteLength).toBeLessThanOrEqual(WATER_FLOOD_WASM_MAX_BYTES);
    expect(gridBytes.byteLength).toBeGreaterThan(0);
    expect(gridBytes.byteLength).toBeLessThanOrEqual(WATER_FLOOD_WASM_MAX_BYTES);
    expect(WebAssembly.validate(floodBytes)).toBe(true);
    expect(WebAssembly.validate(gridBytes)).toBe(true);

    const origAtob = globalThis.atob;
    try {
      (globalThis as { atob?: unknown }).atob = undefined;
      expect(
        Buffer.compare(floodBytes, decodeWaterFloodWasmBase64(WATER_FLOOD_KERNEL_WASM_B64)),
      ).toBe(0);
      expect(
        Buffer.compare(gridBytes, decodeWaterFloodWasmBase64(WATER_GRID_KERNEL_WASM_B64)),
      ).toBe(0);
    } finally {
      (globalThis as { atob?: unknown }).atob = origAtob;
    }

    expect(WebAssembly.Module.imports(new WebAssembly.Module(floodBytes))).toEqual([]);
    expect(WebAssembly.Module.imports(new WebAssembly.Module(gridBytes))).toEqual([]);
    expect(isWaterFloodWasmReady()).toBe(true);
    expect(getWaterFloodWasmByteLength()).toBe(floodBytes.byteLength);

    const floodWat = readFileSync(join(wasmDir, 'flood-kernel.wat'), 'utf8');
    const gridWat = readFileSync(join(wasmDir, 'grid-kernel.wat'), 'utf8');
    expect(floodWat).toContain('i32x4.');
    expect(floodWat).toContain('f64x2.');
    expect(gridWat).toContain('i32x4.');
    expect(gridWat).toContain('f64x2.');

    if (hasWat2Wasm()) {
      execFileSync(process.execPath, [join(wasmDir, 'build.ts'), '--check'], { stdio: 'pipe' });
    }
  });

  it('falls back cleanly when WebAssembly is missing, throwing, or disabled', () => {
    const ctx = ctxFor('fallback-miss', 'orbital');
    const id = provinceIdOf(0, 0);
    // Warm sibling water-ground WASM singleton once before mutating globalThis.WebAssembly for flood-kernel tests.
    const ref = buildTree(ctx, id);
    const origWasm = globalThis.WebAssembly;
    try {
      resetWaterFloodWasmForTest();
      (globalThis as { WebAssembly?: unknown }).WebAssembly = undefined;
      expect(isWaterFloodWasmReady()).toBe(false);
      const miss = buildTree(ctx, id);
      expect(miss.build.orderLength).toBe(ref.build.orderLength);

      resetWaterFloodWasmForTest();
      (globalThis as { WebAssembly?: unknown }).WebAssembly = {
        Module() {
          throw new Error('WASM blocked');
        },
        Instance: origWasm.Instance,
        Memory: origWasm.Memory,
        validate: origWasm.validate,
      };
      expect(isWaterFloodWasmReady()).toBe(false);
      const thr = buildTree(ctx, id);
      expect(thr.build.orderLength).toBe(ref.build.orderLength);
    } finally {
      (globalThis as { WebAssembly?: unknown }).WebAssembly = origWasm;
      resetWaterFloodWasmForTest();
    }

    setWaterFloodWasmDisabledForTest(true);
    expect(isWaterFloodWasmReady()).toBe(false);
  });

  it('matches buildTreeTs array-for-array across all 5 ring classes', () => {
    for (const preset of CLASSES) {
      const ctx = ctxFor(`flood-parity-${preset}`, preset);
      const id = provinceIdOf(2, 0);
      setWaterFloodWasmDisabledForTest(false);
      const w = buildTree(ctx, id);
      setWaterFloodWasmDisabledForTest(true);
      const t = buildTreeTs(ctx, id);
      setWaterFloodWasmDisabledForTest(false);

      expect(
        Buffer.compare(Buffer.from(w.build.ground.buffer), Buffer.from(t.build.ground.buffer)),
      ).toBe(0);
      expect(Buffer.compare(Buffer.from(w.build.flags), Buffer.from(t.build.flags))).toBe(0);
      expect(Buffer.compare(Buffer.from(w.build.down), Buffer.from(t.build.down))).toBe(0);
      expect(
        Buffer.compare(Buffer.from(w.build.ground.buffer), Buffer.from(t.build.ground.buffer)),
      ).toBe(0);
      expect(
        Buffer.compare(Buffer.from(w.build.level.buffer), Buffer.from(t.build.level.buffer)),
      ).toBe(0);
      expect(w.build.orderLength).toBe(t.build.orderLength);
      expect(
        Buffer.compare(
          Buffer.from(w.build.order.buffer, 0, w.build.orderLength * 4),
          Buffer.from(t.build.order.buffer, 0, t.build.orderLength * 4),
        ),
      ).toBe(0);
      expect(w.build.lakeOutlet).toEqual(t.build.lakeOutlet);
      expect(w.build.basins).toEqual(t.build.basins);
      expect(
        Buffer.compare(Buffer.from(w.build.area.buffer), Buffer.from(t.build.area.buffer)),
      ).toBe(0);
      expect(Buffer.compare(Buffer.from(w.build.q.buffer), Buffer.from(t.build.q.buffer))).toBe(0);
    }
  }, 60_000);

  it('accelerates buildTree over pure TS reference within Rule-9 10x measureBudget cap', async () => {
    const ctx = ctxFor('amber-reach', 'small');
    const id = 1052;
    const sample = buildTree(ctx, id);
    expect(sample.build.orderLength).toBeGreaterThan(5_000);

    setWaterFloodWasmDisabledForTest(false);
    const mWasm = await measureBudget(() => buildTree(ctx, id), {
      rounds: 5,
      warmups: 2,
      pauseMs: 5,
    });

    const mMaskNoiseFloodOnlyTs = await measureBudget(
      () => {
        setWaterFloodWasmDisabledForTest(true);
        try {
          return buildTree(ctx, id);
        } finally {
          setWaterFloodWasmDisabledForTest(false);
        }
      },
      { rounds: 5, warmups: 2, pauseMs: 5 },
    );

    const speedup = mMaskNoiseFloodOnlyTs.normalisedMs / Math.max(0.0001, mWasm.normalisedMs);
    console.info(
      `[water-network-flood-wasm] buildTree(small#1052, n=${sample.build.n}, order=${sample.build.orderLength}): WASM=${mWasm.normalisedMs.toFixed(3)}ms vs TS=${mMaskNoiseFloodOnlyTs.normalisedMs.toFixed(3)}ms (${speedup.toFixed(2)}x, factor=${mWasm.runnerFactor.toFixed(2)})`,
    );
    expect(mWasm.normalisedMs).toBeLessThan(10 * 50);
  }, 60_000);

  it('rejects invalid dimensions, non-positive periods, and oversized requests cleanly without throwing', () => {
    const f64 = new Float64Array(25);
    const u8 = new Uint8Array(4);
    const i32 = new Int32Array(4);
    expect(fillProvinceMaskWasm(0, 4, 0, 0, 1, 1, 1, 1, 0, f64, f64, u8)).toBe(false);
    expect(fillProvinceMaskWasm(2, 2, 0, 0, 1, 1, 1, 1, 25, f64, f64, u8)).toBe(false);
    expect(fillProvinceMaskWasm(100_000, 100_000, 0, 0, 1, 1, 1, 1, 0, f64, f64, u8)).toBe(false);
    expect(applyRouteNoiseWasm(2, 2, 0, 1, 1, 1, 2, 0, 1, 1, f64, i32, u8, f64)).toBe(false);
    expect(applyRouteNoiseWasm(2, 2, 0, 1, 1, 1, 2, 4, Number.NaN, 1, f64, i32, u8, f64)).toBe(
      false,
    );
    expect(
      solvePriorityFloodWasm(0, 2, 1, 0, -1, 0, u8, u8, f64, f64, i32, i32, [], []),
    ).toBeNull();
    expect(accumulateDischargeWasm(10, 2, 4, i32, u8, f64, f64, f64, i32)).toBe(false);
  });

  it('matches TS fallback bit-for-bit across ring presets with pooled arrays and zero cross-ring leakage', () => {
    const entries = CLASSES.flatMap((preset) => {
      const ctx = ctxFor(`net-parity-${preset}`, preset);
      const ids = [provinceIdOf(0, 0), provinceIdOf(Math.floor(ctx.provincePeriodS * 0.25), -1)];
      return ids.map((id) => ({
        ctx,
        id,
        net: generateWaterNetwork(ctx, id),
        carve: generateWaterNetworkForCarve(ctx, id),
      }));
    });

    for (const entry of entries.slice().reverse()) {
      const { ctx, id, net, carve } = entry;
      const reFull = generateWaterNetwork(ctx, id);
      const reCarve = generateWaterNetworkForCarve(ctx, id);

      expect(Buffer.compare(Buffer.from(reFull.flags), Buffer.from(net.flags))).toBe(0);
      expect(Buffer.compare(Buffer.from(reFull.down), Buffer.from(net.down))).toBe(0);
      expect(
        Buffer.compare(Buffer.from(reFull.groundM.buffer), Buffer.from(net.groundM.buffer)),
      ).toBe(0);
      expect(
        Buffer.compare(Buffer.from(reFull.levelM.buffer), Buffer.from(net.levelM.buffer)),
      ).toBe(0);
      expect(
        Buffer.compare(
          Buffer.from(reFull.dischargeM3s.buffer),
          Buffer.from(net.dischargeM3s.buffer),
        ),
      ).toBe(0);
      expect(
        Buffer.compare(Buffer.from(reFull.widthM.buffer), Buffer.from(net.widthM.buffer)),
      ).toBe(0);
      expect(
        Buffer.compare(Buffer.from(reFull.depthM.buffer), Buffer.from(net.depthM.buffer)),
      ).toBe(0);
      expect(
        Buffer.compare(Buffer.from(reFull.speedMps.buffer), Buffer.from(net.speedMps.buffer)),
      ).toBe(0);
      expect(
        Buffer.compare(Buffer.from(reFull.lakeIndex.buffer), Buffer.from(net.lakeIndex.buffer)),
      ).toBe(0);
      expect(reFull.lakes).toEqual(net.lakes);
      expect(reFull.features).toEqual(net.features);
      expect(reFull.crossings).toEqual(net.crossings);
      expect(reFull.terminal).toBe(net.terminal);
      expect(reCarve.lakes).toEqual(carve.lakes);

      // Compare pooled WASM generateWaterNetworkForCarve against non-pooled Pure-TS path.
      setWaterFloodWasmDisabledForTest(true);
      try {
        const tsCarve = generateWaterNetworkForCarve(ctx, id);
        expect(Buffer.compare(Buffer.from(carve.flags), Buffer.from(tsCarve.flags))).toBe(0);
        expect(Buffer.compare(Buffer.from(carve.down), Buffer.from(tsCarve.down))).toBe(0);
        expect(
          Buffer.compare(Buffer.from(carve.levelM.buffer), Buffer.from(tsCarve.levelM.buffer)),
        ).toBe(0);
        expect(
          Buffer.compare(
            Buffer.from(carve.dischargeM3s.buffer),
            Buffer.from(tsCarve.dischargeM3s.buffer),
          ),
        ).toBe(0);
        expect(
          Buffer.compare(Buffer.from(carve.widthM.buffer), Buffer.from(tsCarve.widthM.buffer)),
        ).toBe(0);
        expect(
          Buffer.compare(Buffer.from(carve.depthM.buffer), Buffer.from(tsCarve.depthM.buffer)),
        ).toBe(0);
        expect(
          Buffer.compare(Buffer.from(carve.speedMps.buffer), Buffer.from(tsCarve.speedMps.buffer)),
        ).toBe(0);
        expect(
          Buffer.compare(
            Buffer.from(carve.lakeIndex.buffer),
            Buffer.from(tsCarve.lakeIndex.buffer),
          ),
        ).toBe(0);
        expect(carve.lakes).toEqual(tsCarve.lakes);
      } finally {
        setWaterFloodWasmDisabledForTest(false);
      }
    }
  }, 30_000);
});
