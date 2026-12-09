// WAT/WASM parity, binary size, fallback, and Rule-9 measureBudget tests for sim/artifacts (`Refs #736`).
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  CIRC_QUANTUM_M,
  type RingPos,
  TILE_BASE_M,
  type Water,
  type WaterSample,
} from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { cylinderPresets, presets, ringSpecFromName } from '@arcward/ringspec';
import { createWater, ringContext } from '@arcward/worldgen';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_CAIRN_PHRASE } from '../../cairns/phrases.ts';
import { stepRiverBottle } from '../advect.ts';
import {
  ARTIFACT_AUTHOR_LOCAL,
  BOTTLE_CATCHUP_MAX_S,
  BOTTLE_DRIFT_FACTOR,
  BOTTLE_MIN_LAUNCH_DEPTH_M,
  type BottleRecord,
} from '../types.ts';
import { ADVECT_KERNEL_WASM_B64 } from './bytes.ts';
import {
  ADVECT_WASM_MAX_BATCH,
  advectUniformBatch,
  advectUniformBatchTs,
  decodeAdvectWasmB64,
  getAdvectWasmRuntime,
  isAdvectWasmActive,
  setForceAdvectTsFallback,
} from './runtime.ts';

const wasmDir = dirname(fileURLToPath(import.meta.url));
const wasmPath = join(wasmDir, 'advect-kernel.wasm');

function resolveWat2Wasm(): string | null {
  for (const candidate of ['wat2wasm', '/opt/homebrew/bin/wat2wasm']) {
    try {
      execFileSync(candidate, ['--version'], { stdio: 'ignore' });
      return candidate;
    } catch {
      // Try next binary location.
    }
  }
  return null;
}

function makeBottle(id: string, pos: RingPos, traveledM = 0, lastSimS = 0): BottleRecord {
  return {
    id,
    kind: 'bottle',
    originPos: { ...pos },
    pos: { ...pos },
    phrase: DEFAULT_CAIRN_PHRASE,
    state: 'drifting',
    traveledM,
    author: ARTIFACT_AUTHOR_LOCAL,
    createdSimS: 0,
    lastSimS,
    seq: 1,
  };
}

function expectBitExactBottle(actual: BottleRecord, expected: BottleRecord): void {
  expect(actual.state).toBe(expected.state);
  expect(Object.is(actual.pos.ts0, expected.pos.ts0)).toBe(true);
  expect(Object.is(actual.pos.s, expected.pos.s)).toBe(true);
  expect(Object.is(actual.pos.u, expected.pos.u)).toBe(true);
  expect(Object.is(actual.pos.h, expected.pos.h)).toBe(true);
  expect(Object.is(actual.traveledM, expected.traveledM)).toBe(true);
  expect(Object.is(actual.lastSimS, expected.lastSimS)).toBe(true);
}

describe('sim/artifacts zero-import WAT/WASM advection kernel (Refs #736)', () => {
  afterEach(() => {
    setForceAdvectTsFallback(false);
  });

  it('ships a <= 4,096 B zero-import module with static memory, atob-free decode, and WebAssembly fallback', async () => {
    const bytes = new Uint8Array(readFileSync(wasmPath));
    expect(bytes.byteLength).toBeGreaterThan(0);
    expect(bytes.byteLength).toBeLessThanOrEqual(4096);
    expect(WebAssembly.validate(bytes)).toBe(true);

    const mod = new WebAssembly.Module(bytes);
    expect(WebAssembly.Module.imports(mod)).toEqual([]);

    const rt = getAdvectWasmRuntime();
    expect(rt).not.toBeNull();
    expect(rt?.byteLength).toBe(bytes.byteLength);
    expect(rt?.exports.mem.buffer.byteLength).toBe(2 * 65_536);
    expect(isAdvectWasmActive()).toBe(true);

    if (resolveWat2Wasm() !== null) {
      execFileSync(process.execPath, [join(wasmDir, 'build.ts'), '--check'], { stdio: 'pipe' });
    }

    const savedAtob = globalThis.atob;
    const savedWasm = globalThis.WebAssembly;
    try {
      (globalThis as { atob?: unknown }).atob = undefined;
      expect(Buffer.compare(decodeAdvectWasmB64(ADVECT_KERNEL_WASM_B64), bytes)).toBe(0);

      vi.resetModules();
      (globalThis as { WebAssembly?: unknown }).WebAssembly = undefined;
      const cold = await import('./runtime.ts');
      expect(cold.isAdvectWasmActive()).toBe(false);
      expect(cold.getAdvectWasmRuntime()).toBeNull();

      const spec = { circumferenceM: 16 * CIRC_QUANTUM_M, widthM: 1_000 };
      const b = makeBottle('b:fallback', { ts0: 0, s: 10, u: 0, h: 4 });
      expect(cold.advectUniformBatch([b], 4, spec, 1, 2, 0.5, 4)).toBe(1);
      expect(b.traveledM).toBeGreaterThan(0);
    } finally {
      (globalThis as { atob?: unknown }).atob = savedAtob;
      (globalThis as { WebAssembly?: unknown }).WebAssembly = savedWasm;
      vi.resetModules();
    }
  });

  it('matches pure-TS 0-ULP bit-exact across ring/cylinder presets, s=0 seams, edge cases, and real worldgen rivers', () => {
    const smallRing = ringSpecFromName('amber-reach', presets.small).spec;
    const greatRing = ringSpecFromName('great-bench', presets.great).spec;
    const islandThree = ringSpecFromName('island-three', cylinderPresets.islandThree).spec;
    const islandBanded = ringSpecFromName('island-banded', cylinderPresets.islandThreeBanded).spec;
    const specs = [smallRing, greatRing, islandThree, islandBanded];

    // 1. Differential parity across presets, positive/negative s=0 wraps, clamping, and edge cases.
    for (const spec of specs) {
      const lastTile = spec.circumferenceM / TILE_BASE_M - 1;
      const halfW = spec.widthM * 0.5;
      const startPositions: RingPos[] = [
        { ts0: lastTile, s: 61.5, u: halfW - 0.5, h: 9.25 },
        { ts0: 0, s: 1.25, u: -halfW + 0.5, h: 3.5 },
        { ts0: 12.25, s: -1e-15, u: -0, h: 5 },
        { ts0: -2, s: 140, u: halfW + 50, h: 2 },
      ];
      const testWater: Water = {
        waterAt(ts0, s, u) {
          const phase = ((ts0 * 7 + s * 0.13 + u * 0.01) % 6.283185307179586) - 3.14;
          return {
            kind: 'river',
            surfaceM: 5 + 0.25 * phase,
            depthM: 1.5,
            flowS: Math.sin(phase) * 9,
            flowU: Math.cos(phase) * 4,
          };
        },
      };

      for (const p of startPositions) {
        for (const dtS of [1 / 60, 0.5, 4.5, 17]) {
          const wB = makeBottle('b:w', p, Number.NaN, Number.NaN);
          const tB = makeBottle('b:t', p, Number.NaN, Number.NaN);
          setForceAdvectTsFallback(false);
          const wOk = stepRiverBottle(wB, spec, testWater, dtS);
          setForceAdvectTsFallback(true);
          const tOk = stepRiverBottle(tB, spec, testWater, dtS);
          setForceAdvectTsFallback(false);
          expect(wOk).toBe(tOk);
          expectBitExactBottle(wB, tB);
        }
      }
    }

    // 2. Overflow, non-finite inputs, stall recovery, sea & dry shore parity.
    const smallSpec = specs[0];
    expect(smallSpec).toBeDefined();
    if (!smallSpec) return;

    const edgeCases: { pos: RingPos; dt: number; water: Water }[] = [
      {
        pos: { ts0: 0, s: 1e308, u: 0, h: 4 },
        dt: 1,
        water: { waterAt: () => ({ kind: 'river', surfaceM: 4, depthM: 1, flowS: 2, flowU: 0 }) },
      },
      {
        pos: { ts0: Number.NaN, s: 10, u: 0, h: 4 },
        dt: 1,
        water: { waterAt: () => ({ kind: 'river', surfaceM: 4, depthM: 1, flowS: 2, flowU: 0 }) },
      },
      {
        pos: { ts0: 0, s: 10, u: 0, h: 4 },
        dt: Number.NaN,
        water: { waterAt: () => ({ kind: 'river', surfaceM: 4, depthM: 1, flowS: 2, flowU: 0 }) },
      },
      {
        pos: { ts0: 0, s: 10, u: 0, h: 4 },
        dt: 1,
        water: {
          waterAt: () => ({
            kind: 'river',
            surfaceM: Number.NaN,
            depthM: 1,
            flowS: Number.NaN,
            flowU: 0,
          }),
        },
      },
      {
        pos: { ts0: 0, s: 10, u: 0, h: 4 },
        dt: 5,
        water: {
          waterAt: () => ({
            kind: 'river',
            surfaceM: 6,
            depthM: 1,
            flowS: 0.01,
            flowU: 0.01,
          }),
        },
      },
      {
        pos: { ts0: 0, s: 10, u: 0, h: 4 },
        dt: 1,
        water: {
          waterAt: (ts0, s) =>
            ts0 === 0 && s < 11
              ? { kind: 'river', surfaceM: 4.5, depthM: 1, flowS: 3, flowU: 0 }
              : { kind: 'sea', surfaceM: 0, depthM: 12, flowS: 0, flowU: 0 },
        },
      },
      {
        pos: { ts0: 0, s: 10, u: 0, h: 4 },
        dt: 1,
        water: { waterAt: () => undefined as unknown as WaterSample },
      },
    ];

    for (const c of edgeCases) {
      const wB = makeBottle('b:ew', c.pos);
      const tB = makeBottle('b:et', c.pos);
      setForceAdvectTsFallback(false);
      const wOk = stepRiverBottle(wB, smallSpec, c.water, c.dt);
      setForceAdvectTsFallback(true);
      const tOk = stepRiverBottle(tB, smallSpec, c.water, c.dt);
      setForceAdvectTsFallback(false);
      expect(wOk).toBe(tOk);
      expectBitExactBottle(wB, tB);
    }

    // 3. Real worldgen river advection parity.
    const ctx = ringContext(smallRing);
    const riverWater = createWater(ctx);
    const sCenter = Math.floor(smallRing.circumferenceM / 3);
    const uCenter = ctx.halfWidthM * 0.15;
    let launch: RingPos | null = null;
    for (let ds = -40_000; ds <= 40_000 && !launch; ds += 100) {
      for (let du = -40_000; du <= 40_000 && !launch; du += 100) {
        const sAbs =
          (((sCenter + ds) % smallRing.circumferenceM) + smallRing.circumferenceM) %
          smallRing.circumferenceM;
        const ts0 = Math.floor(sAbs / TILE_BASE_M);
        const s = sAbs - ts0 * TILE_BASE_M;
        const u = uCenter + du;
        const sample = riverWater.waterAt(ts0, s, u);
        if (
          (sample.kind === 'river' || sample.kind === 'stream') &&
          sample.depthM >= BOTTLE_MIN_LAUNCH_DEPTH_M &&
          Math.hypot(sample.flowS, sample.flowU) >= 0.2
        ) {
          launch = { ts0, s, u, h: sample.surfaceM };
        }
      }
    }
    expect(launch).not.toBeNull();
    if (launch) {
      const wB = makeBottle('b:rw', launch);
      const tB = makeBottle('b:rt', launch);
      for (let step = 0; step < 120; step++) {
        setForceAdvectTsFallback(false);
        const wOk = stepRiverBottle(wB, smallRing, riverWater, 1 / 3);
        setForceAdvectTsFallback(true);
        const tOk = stepRiverBottle(tB, smallRing, riverWater, 1 / 3);
        setForceAdvectTsFallback(false);
        expect(wOk).toBe(tOk);
        expectBitExactBottle(wB, tB);
      }
    }

    // 4. Batch uniform advection 0-ULP parity across 512 bottles crossing s=0 seam.
    const lastTile = smallSpec.circumferenceM / TILE_BASE_M - 1;
    const wBatch = Array.from({ length: ADVECT_WASM_MAX_BATCH }, (_, i) => {
      const b = makeBottle(`wb:${i}`, {
        ts0: i % 2 === 0 ? lastTile : 0,
        s: 60 + (i % 4),
        u: (i - 256) * 2,
        h: 5,
      });
      if (i % 17 === 0) b.state = 'beached';
      return b;
    });
    const tBatch = wBatch.map((b) => ({
      ...b,
      originPos: { ...b.originPos },
      pos: { ...b.pos },
    }));
    setForceAdvectTsFallback(false);
    expect(advectUniformBatch(wBatch, 12, smallSpec, 1.5, 4.2, -1.3, 6.25)).toBe(
      ADVECT_WASM_MAX_BATCH,
    );
    expect(advectUniformBatchTs(tBatch, 12, smallSpec, 1.5, 4.2, -1.3, 6.25)).toBe(
      ADVECT_WASM_MAX_BATCH,
    );
    for (let i = 0; i < ADVECT_WASM_MAX_BATCH; i++) {
      const wb = wBatch[i];
      const tb = tBatch[i];
      if (wb && tb) expectBitExactBottle(wb, tb);
    }
  });

  it('meets Rule-9 <= 10x CPU budgets via measureBudget without relative ratio assertions', async () => {
    const spec = ringSpecFromName('great-bench', presets.great).spec;
    const lastTile = spec.circumferenceM / TILE_BASE_M - 1;
    const flowWater: Water = {
      waterAt: () => ({
        kind: 'river',
        surfaceM: 8.5,
        depthM: 2.0,
        flowS: 2.5 / BOTTLE_DRIFT_FACTOR,
        flowU: -0.4 / BOTTLE_DRIFT_FACTOR,
      }),
    };

    const stepBottle = makeBottle('b:bench', { ts0: lastTile, s: 40, u: 0, h: 8.5 });
    setForceAdvectTsFallback(false);
    const mStepWasm = await measureBudget(
      () => {
        stepBottle.pos.ts0 = lastTile;
        stepBottle.pos.s = 40;
        stepBottle.pos.u = 0;
        stepBottle.pos.h = 8.5;
        stepBottle.traveledM = 0;
        stepBottle.lastSimS = 0;
        stepBottle.state = 'drifting';
        stepRiverBottle(stepBottle, spec, flowWater, BOTTLE_CATCHUP_MAX_S);
      },
      { rounds: 6, warmups: 2, pauseMs: 10 },
    );
    setForceAdvectTsFallback(true);
    const mStepTs = await measureBudget(
      () => {
        stepBottle.pos.ts0 = lastTile;
        stepBottle.pos.s = 40;
        stepBottle.pos.u = 0;
        stepBottle.pos.h = 8.5;
        stepBottle.traveledM = 0;
        stepBottle.lastSimS = 0;
        stepBottle.state = 'drifting';
        stepRiverBottle(stepBottle, spec, flowWater, BOTTLE_CATCHUP_MAX_S);
      },
      { rounds: 6, warmups: 2, pauseMs: 10 },
    );

    const batch = Array.from({ length: ADVECT_WASM_MAX_BATCH }, (_, i) =>
      makeBottle(`batch:${i}`, { ts0: lastTile, s: 58 + (i % 5), u: (i % 100) - 50, h: 8.5 }),
    );
    setForceAdvectTsFallback(false);
    const mBatchWasm = await measureBudget(
      () => {
        advectUniformBatch(batch, 32, spec, 1.5, 3.2, 0.7, 8.5);
      },
      { rounds: 6, warmups: 2, pauseMs: 10 },
    );
    setForceAdvectTsFallback(true);
    const mBatchTs = await measureBudget(
      () => {
        advectUniformBatch(batch, 32, spec, 1.5, 3.2, 0.7, 8.5);
      },
      { rounds: 6, warmups: 2, pauseMs: 10 },
    );
    setForceAdvectTsFallback(false);

    // Real budgets: catch-up 1800 substeps < 2 ms, 512x32 uniform batch < 1.5 ms; Rule-9 10x CI headroom.
    expect(mStepWasm.normalisedMs).toBeLessThan(20);
    expect(mBatchWasm.normalisedMs).toBeLessThan(15);

    const stepSpeedup = mStepTs.normalisedMs / Math.max(mStepWasm.normalisedMs, 1e-6);
    const batchSpeedup = mBatchTs.normalisedMs / Math.max(mBatchWasm.normalisedMs, 1e-6);
    console.info(
      `[sim-artifacts-wasm] catchup1800: WASM=${mStepWasm.normalisedMs.toFixed(3)} ms vs TS=${mStepTs.normalisedMs.toFixed(3)} ms (${stepSpeedup.toFixed(2)}x); batch512x32: WASM=${mBatchWasm.normalisedMs.toFixed(3)} ms vs TS=${mBatchTs.normalisedMs.toFixed(3)} ms (${batchSpeedup.toFixed(2)}x, runner=${mBatchWasm.runnerFactor.toFixed(2)})`,
    );
  });
});
