// Differential parity, zero-import WebAssembly budget, workerd TS fallback, and Rule-9
// measureBudget tests for `packages/render/src/craft/wasm/` (zero raw `performance.now()`).
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { CraftTelemetry, CraftTier, Quality } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { RENDER_WASM_TIER1B_IDLE_MS } from '../wasm-idle.ts';
import {
  CRAFT_UNIFORM_FLOATS,
  type CraftVisualState,
  computeCraftVisualUniformsInto,
  computeCraftVisualUniformsIntoTs,
  createCraftVisualState,
  MAX_TRAIL_INSTANCES,
  TRAIL_INSTANCE_FLOATS,
} from './particles.ts';
import { CRAFT_PARTICLES_KERNEL_WASM_B64 } from './wasm/bytes.ts';
import {
  decodeCraftWasmBase64,
  disposeCraftParticlesWasmInstance,
  getCraftParticlesWasmKernel,
  hasCraftParticlesWasmInstanceForTests,
  resetCraftParticlesWasmForTests,
  setCraftParticlesWasmFallbackForTesting,
} from './wasm.ts';

const craftDir = dirname(fileURLToPath(import.meta.url));

function mkTelemetry(overrides: Partial<CraftTelemetry> = {}): CraftTelemetry {
  return {
    tier: 'none',
    mounted: false,
    speedMps: 0,
    velS: 0,
    velU: 0,
    velH: 0,
    altAglM: 0,
    energy: 1,
    boostActive: false,
    overWater: false,
    grounded: true,
    airDensity: 1,
    effectiveG: 1,
    rollRad: 0,
    reducedMotion: false,
    ...overrides,
  };
}

function assertStatesClose(a: CraftVisualState, b: CraftVisualState, tol: number): void {
  expect(a.tier).toBe(b.tier);
  expect(a.tierId).toBe(b.tierId);
  expect(a.initialized).toBe(b.initialized);
  expect(a.reducedMotion).toBe(b.reducedMotion);
  expect(Math.abs(a.mountedBlend - b.mountedBlend)).toBeLessThanOrEqual(tol);
  expect(Math.abs(a.boostRamp - b.boostRamp)).toBeLessThanOrEqual(tol);
  expect(Math.abs(a.rollRad - b.rollRad)).toBeLessThanOrEqual(tol);
  expect(Math.abs(a.speedMps - b.speedMps)).toBeLessThanOrEqual(tol);
  expect(Math.abs(a.airDensity - b.airDensity)).toBeLessThanOrEqual(tol);
  expect(Math.abs(a.altAglM - b.altAglM)).toBeLessThanOrEqual(tol);
  expect(Math.abs(a.overWaterBlend - b.overWaterBlend)).toBeLessThanOrEqual(tol);
  expect(Math.abs(a.energy - b.energy)).toBeLessThanOrEqual(tol);
  expect(Math.abs(a.phaseS - b.phaseS)).toBeLessThanOrEqual(tol);
  expect(Math.abs(a.machGlow - b.machGlow)).toBeLessThanOrEqual(tol);
  expect(Math.abs(a.skimIntensity - b.skimIntensity)).toBeLessThanOrEqual(tol);
  expect(Math.abs(a.groundWashIntensity - b.groundWashIntensity)).toBeLessThanOrEqual(tol);
  expect(Math.abs(a.slipstreamIntensity - b.slipstreamIntensity)).toBeLessThanOrEqual(tol);
  expect(Math.abs(a.orbitalWakeIntensity - b.orbitalWakeIntensity)).toBeLessThanOrEqual(tol);
}

describe('render/craft WASM particles kernel (#1792)', () => {
  afterEach(() => {
    setCraftParticlesWasmFallbackForTesting(false);
  });

  it('keeps compiled .wasm <= 4,096 B, zero-import, synchronous, and matching bytes.ts', () => {
    const bytes = decodeCraftWasmBase64(CRAFT_PARTICLES_KERNEL_WASM_B64);
    expect(bytes.byteLength).toBeGreaterThan(0);
    expect(bytes.byteLength).toBeLessThanOrEqual(4096);
    expect(WebAssembly.validate(bytes)).toBe(true);

    const committed = new Uint8Array(readFileSync(join(craftDir, 'wasm', 'particles-kernel.wasm')));
    expect(Buffer.compare(committed, bytes)).toBe(0);

    const mod = new WebAssembly.Module(bytes);
    expect(WebAssembly.Module.imports(mod)).toHaveLength(0);
    const exportNames = WebAssembly.Module.exports(mod).map((e) => e.name);
    expect(exportNames).toContain('memory');
    expect(exportNames).toContain('stepCraftParticles');

    const kernel = getCraftParticlesWasmKernel();
    expect(kernel).not.toBeNull();
    expect(kernel?.wasmByteLength).toBe(bytes.byteLength);
  });

  it('matches pure-TypeScript parity <= 1e-5 across all craft tiers, trajectories, and edge guards', () => {
    const scenarios: Array<{
      name: string;
      quality: Quality;
      aspect: number;
      dtS: number;
      steps: number;
      build: (step: number) => CraftTelemetry;
    }> = [
      {
        name: 'flycycle-overwater-boost',
        quality: 'high',
        aspect: 16 / 9,
        dtS: 1 / 60,
        steps: 90,
        build: (s) => ({
          ...mkTelemetry(),
          tier: 'flycycle',
          mounted: true,
          speedMps: 20 + s * 1.1,
          altAglM: 1.2 + (s % 15) * 0.2,
          overWater: s >= 15,
          boostActive: s >= 20 && s < 70,
          rollRad: Math.sin(s * 0.15) * 0.45,
        }),
      },
      {
        name: 'flycycle-reduced-motion-land',
        quality: 'low',
        aspect: 4 / 3,
        dtS: 1 / 30,
        steps: 45,
        build: (_s) => ({
          ...mkTelemetry(),
          tier: 'flycycle',
          mounted: true,
          speedMps: 45,
          altAglM: 2.0,
          overWater: false,
          boostActive: true,
          rollRad: 0.9,
          reducedMotion: true,
        }),
      },
      {
        name: 'ship-atmos-to-vacuum-orbital',
        quality: 'high',
        aspect: 21 / 9,
        dtS: 1 / 60,
        steps: 120,
        build: (s) => ({
          ...mkTelemetry(),
          tier: 'ship',
          mounted: true,
          speedMps: 150 + s * 8,
          altAglM: s < 50 ? 12 : 8_000 + (s - 50) * 450,
          airDensity: s < 60 ? 1 - s / 80 : 0,
          boostActive: s % 50 < 35,
          overWater: s < 25,
          rollRad: -0.22,
          energy: Math.max(0.05, 1 - s * 0.005),
        }),
      },
      {
        name: 'suit-boost-and-fade-and-tier-switch',
        quality: 'high',
        aspect: 16 / 9,
        dtS: 1 / 60,
        steps: 100,
        build: (s) => {
          let tier: CraftTier = 'suit';
          if (s >= 40 && s < 70) tier = 'flycycle';
          else if (s >= 70) tier = 'none';
          return {
            ...mkTelemetry(),
            tier,
            mounted: tier !== 'suit' && tier !== 'none',
            speedMps: tier === 'none' ? 5 : 40,
            altAglM: 2.5,
            boostActive: s < 30,
            airDensity: 0.9,
          };
        },
      },
      {
        name: 'non-finite-guards',
        quality: 'low',
        aspect: Number.NaN,
        dtS: Number.POSITIVE_INFINITY,
        steps: 5,
        build: () =>
          mkTelemetry({
            tier: 'ship',
            mounted: true,
            speedMps: Number.NaN,
            airDensity: Number.POSITIVE_INFINITY,
            altAglM: Number.NEGATIVE_INFINITY,
            energy: Number.NaN,
            rollRad: Number.NaN,
            boostActive: true,
          }),
      },
    ];

    for (const sc of scenarios) {
      const stWasm = createCraftVisualState();
      const stTs = createCraftVisualState();
      const uWasm = new Float32Array(CRAFT_UNIFORM_FLOATS);
      const uTs = new Float32Array(CRAFT_UNIFORM_FLOATS);
      const iWasm = new Float32Array(MAX_TRAIL_INSTANCES * TRAIL_INSTANCE_FLOATS);
      const iTs = new Float32Array(MAX_TRAIL_INSTANCES * TRAIL_INSTANCE_FLOATS);
      const rWasm = { shouldDraw: false, trailCount: 0, frameVertCount: 0 };
      const rTs = { shouldDraw: false, trailCount: 0, frameVertCount: 0 };

      for (let s = 0; s < sc.steps; s++) {
        const tel = sc.build(s);
        computeCraftVisualUniformsInto(
          stWasm,
          tel,
          sc.dtS,
          sc.aspect,
          sc.quality,
          uWasm,
          iWasm,
          rWasm,
        );
        computeCraftVisualUniformsIntoTs(stTs, tel, sc.dtS, sc.aspect, sc.quality, uTs, iTs, rTs);

        assertStatesClose(stWasm, stTs, 1e-5);
        expect(rWasm.shouldDraw).toBe(rTs.shouldDraw);
        expect(rWasm.frameVertCount).toBe(rTs.frameVertCount);
        expect(rWasm.trailCount).toBe(rTs.trailCount);

        if (rWasm.shouldDraw) {
          for (let k = 0; k < CRAFT_UNIFORM_FLOATS; k++) {
            const d = Math.abs((uWasm[k] as number) - (uTs[k] as number));
            expect(d, `${sc.name} step=${s} uniform[${k}]`).toBeLessThanOrEqual(1e-5);
          }
          const lim = rWasm.trailCount * TRAIL_INSTANCE_FLOATS;
          for (let k = 0; k < lim; k++) {
            const d = Math.abs((iWasm[k] as number) - (iTs[k] as number));
            expect(d, `${sc.name} step=${s} inst[${k}]`).toBeLessThanOrEqual(1e-5);
          }
        }
      }
    }
  });

  it('falls back cleanly to TS when synchronous WebAssembly compilation is disabled', () => {
    setCraftParticlesWasmFallbackForTesting(true);
    expect(getCraftParticlesWasmKernel()).toBeNull();

    const st = createCraftVisualState();
    const u = new Float32Array(CRAFT_UNIFORM_FLOATS);
    const i = new Float32Array(MAX_TRAIL_INSTANCES * TRAIL_INSTANCE_FLOATS);
    const res = computeCraftVisualUniformsInto(
      st,
      mkTelemetry({ tier: 'ship', mounted: true, speedMps: 600, altAglM: 12, boostActive: true }),
      1 / 60,
      16 / 9,
      'high',
      u,
      i,
    );
    expect(res.shouldDraw).toBe(true);
    expect(res.frameVertCount).toBe(24);
    expect(res.trailCount).toBeGreaterThan(0);
  });

  it('bounds linear memory statically at 1 page and rejects growth (#5830)', () => {
    const mod = new WebAssembly.Module(decodeCraftWasmBase64(CRAFT_PARTICLES_KERNEL_WASM_B64));
    const inst = new WebAssembly.Instance(mod);
    const mem = inst.exports.memory as WebAssembly.Memory;
    expect(mem.buffer.byteLength).toBe(65_536);
    expect(() => mem.grow(1)).toThrow(RangeError);
  });

  it('executes hero-tier ship simulation cleanly within budget', async () => {
    const st = createCraftVisualState();
    const tel = mkTelemetry({
      tier: 'ship',
      mounted: true,
      speedMps: 640,
      altAglM: 18,
      airDensity: 0.85,
      boostActive: true,
      overWater: true,
      rollRad: 0.14,
    });
    const u = new Float32Array(CRAFT_UNIFORM_FLOATS);
    const i = new Float32Array(MAX_TRAIL_INSTANCES * TRAIL_INSTANCE_FLOATS);
    const res = { shouldDraw: false, trailCount: 0, frameVertCount: 0 };

    const m = await measureBudget(
      () => {
        for (let k = 0; k < 200; k++) {
          computeCraftVisualUniformsInto(st, tel, 1 / 60, 16 / 9, 'high', u, i, res);
        }
      },
      { warmups: 2, rounds: 6 },
    );
    const perFrameMs = m.normalisedMs / 200;
    console.info(
      `[craft-particles-wasm #1792] per-frame=${(perFrameMs * 1000).toFixed(2)} us normalised (factor=${m.runnerFactor.toFixed(2)}, real budget=50 us)`,
    );
    // Real budget: 0.05 ms/frame; CI allows 10x headroom = 0.5 ms/frame (Rule 9).
    expect(perFrameMs).toBeLessThan(0.5);
  });

  it('uses fixed-width SIMD only (0 relaxed) and disposes 64 KiB memory on idle without recompiling', () => {
    const watSrc = readFileSync(join(craftDir, 'wasm', 'particles-kernel.wat'), 'utf8');
    const simdOps = watSrc.match(/\b(?:v128|f64x2|f32x4|i64x2|i32x4)\.[a-z0-9_]+/g) ?? [];
    expect(simdOps.length).toBeGreaterThan(0);
    expect(watSrc).not.toMatch(/relaxed_|laneselect/);

    vi.useFakeTimers();
    try {
      resetCraftParticlesWasmForTests();
      const st = createCraftVisualState();
      const tel = mkTelemetry({ tier: 'ship', mounted: true, speedMps: 500, boostActive: true });
      const u = new Float32Array(CRAFT_UNIFORM_FLOATS);
      const inst = new Float32Array(MAX_TRAIL_INSTANCES * TRAIL_INSTANCE_FLOATS);

      computeCraftVisualUniformsInto(st, tel, 1 / 60, 16 / 9, 'high', u, inst);
      expect(hasCraftParticlesWasmInstanceForTests()).toBe(true);
      expect(vi.getTimerCount()).toBe(1);

      const modSpy = vi.spyOn(WebAssembly, 'Module');
      const instSpy = vi.spyOn(WebAssembly, 'Instance');

      vi.advanceTimersByTime(RENDER_WASM_TIER1B_IDLE_MS - 50);
      expect(hasCraftParticlesWasmInstanceForTests()).toBe(true);
      computeCraftVisualUniformsInto(st, tel, 1 / 60, 16 / 9, 'high', u, inst);
      vi.advanceTimersByTime(RENDER_WASM_TIER1B_IDLE_MS - 50);
      expect(hasCraftParticlesWasmInstanceForTests()).toBe(true);

      vi.advanceTimersByTime(60);
      expect(hasCraftParticlesWasmInstanceForTests()).toBe(false);
      expect(vi.getTimerCount()).toBe(0);

      computeCraftVisualUniformsInto(st, tel, 1 / 60, 16 / 9, 'high', u, inst);
      expect(hasCraftParticlesWasmInstanceForTests()).toBe(true);
      expect(modSpy).not.toHaveBeenCalled();
      expect(instSpy).toHaveBeenCalledTimes(1);

      disposeCraftParticlesWasmInstance();
      expect(hasCraftParticlesWasmInstanceForTests()).toBe(false);
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.restoreAllMocks();
      vi.useRealTimers();
    }
  });
});
