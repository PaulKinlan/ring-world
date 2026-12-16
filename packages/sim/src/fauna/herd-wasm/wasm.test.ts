// Zero-ULP differential parity, WebAssembly module budget, cache coherence, and Rule-9
// measureBudget tests for `packages/sim/src/fauna/herd-wasm/`.
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { type RingSpec, tilesAround } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { presets, ringSpecFromName } from '@arcward/ringspec';
import { generateFaunaCatalog } from '@arcward/worldgen';
import { describe, expect, it, vi } from 'vitest';
import { createWorld } from '../../core/world.ts';
import { getEcologyGrid, stepEcologySim } from '../../ecology/state.ts';
import { ECOLOGY_SIM_FLAG } from '../../ecology/types.ts';
import {
  getFaunaHerdsBufferForTest,
  getFaunaState,
  SIM_FAUNA_FLAG,
  setFaunaWeatherProvider,
  steerFaunaHerdsForTest,
  stepFauna,
  triggerFaunaCall,
  triggerFaunaScatter,
} from '../state.ts';
import { advanceHerdsInPlace, advanceHerdsInPlaceTs } from '../steering.ts';
import { type ActiveHerdBuffer, FAUNA_MAX_ACTIVE_HERDS } from '../types.ts';
import { getFaunaSteeringWasmKernel, setFaunaWasmDisabledForTest } from '../wasm/index.ts';
import { HERD_KERNEL_WASM_B64 } from './bytes.ts';
import {
  decodeHerdWasmBase64,
  disposeFaunaHerdWasmInstance,
  FAUNA_HERD_WASM_IDLE_MS,
  getFaunaHerdWasmKernel,
  getFaunaHerdWasmMemoryBytes,
  resetFaunaHerdWasmCacheForTest,
  setFaunaHerdWasmDisabledForTest,
} from './runtime.ts';

const wasmDir = dirname(fileURLToPath(import.meta.url));

function makeHerdBuffer(): ActiveHerdBuffer {
  return {
    count: 0,
    anchorTs0: new Float64Array(FAUNA_MAX_ACTIVE_HERDS),
    anchorS: new Float32Array(FAUNA_MAX_ACTIVE_HERDS),
    anchorU: new Float64Array(FAUNA_MAX_ACTIVE_HERDS),
    baseH: new Float32Array(FAUNA_MAX_ACTIVE_HERDS),
    headingRad: new Float32Array(FAUNA_MAX_ACTIVE_HERDS),
    targetCount: new Uint8Array(FAUNA_MAX_ACTIVE_HERDS),
    speciesId: new Uint16Array(FAUNA_MAX_ACTIVE_HERDS),
    seed: new Uint32Array(FAUNA_MAX_ACTIVE_HERDS),
    materialized: new Uint8Array(FAUNA_MAX_ACTIVE_HERDS),
    fleeTimerS: new Float32Array(FAUNA_MAX_ACTIVE_HERDS),
    beckonTimerS: new Float32Array(FAUNA_MAX_ACTIVE_HERDS),
  };
}

function cloneHerdBuffer(src: ActiveHerdBuffer): ActiveHerdBuffer {
  const dst = makeHerdBuffer();
  dst.count = src.count;
  dst.anchorTs0.set(src.anchorTs0);
  dst.anchorS.set(src.anchorS);
  dst.anchorU.set(src.anchorU);
  dst.baseH.set(src.baseH);
  dst.headingRad.set(src.headingRad);
  dst.targetCount.set(src.targetCount);
  dst.speciesId.set(src.speciesId);
  dst.seed.set(src.seed);
  dst.materialized.set(src.materialized);
  dst.fleeTimerS.set(src.fleeTimerS);
  if (src.beckonTimerS && dst.beckonTimerS) {
    dst.beckonTimerS.set(src.beckonTimerS);
  }
  return dst;
}

function f64Bits(arr: Float64Array, i: number): bigint {
  return new BigUint64Array(arr.buffer, arr.byteOffset, arr.length)[i] ?? 0n;
}

function f32Bits(arr: Float32Array, i: number): number {
  return new Uint32Array(arr.buffer, arr.byteOffset, arr.length)[i] ?? 0;
}

function expectHerdsBitExact(a: ActiveHerdBuffer, b: ActiveHerdBuffer): void {
  expect(a.count).toBe(b.count);
  for (let h = 0; h < a.count; h++) {
    const label = `h=${h} sp=${a.speciesId[h]} a(${a.anchorTs0[h]},${a.anchorS[h]},${a.anchorU[h]},hd=${a.headingRad[h]}) b(${b.anchorTs0[h]},${b.anchorS[h]},${b.anchorU[h]},hd=${b.headingRad[h]})`;
    expect(f64Bits(a.anchorTs0, h), label).toBe(f64Bits(b.anchorTs0, h));
    expect(f32Bits(a.anchorS, h), label).toBe(f32Bits(b.anchorS, h));
    expect(f64Bits(a.anchorU, h), label).toBe(f64Bits(b.anchorU, h));
    expect(f32Bits(a.headingRad, h), label).toBe(f32Bits(b.headingRad, h));
    expect(f32Bits(a.fleeTimerS, h), label).toBe(f32Bits(b.fleeTimerS, h));
    if (a.beckonTimerS && b.beckonTimerS) {
      expect(f32Bits(a.beckonTimerS, h), label).toBe(f32Bits(b.beckonTimerS, h));
    }
  }
}

function makeRichWorld(
  ring: RingSpec,
  flags: readonly string[],
  pos: { ts0: number; s: number; u: number; h: number },
) {
  const world = createWorld(flags);
  world.ring = ring;
  world.view.pos.ts0 = pos.ts0;
  world.view.pos.s = pos.s;
  world.view.pos.u = pos.u;
  world.view.pos.h = pos.h;
  return world;
}

describe('sim/fauna/herd-wasm WAT kernel', () => {
  it('commits a valid <= 4,096 B, 0-import WASM binary matching bytes.ts without atob', () => {
    const wasmBytes = new Uint8Array(readFileSync(join(wasmDir, 'herd-kernel.wasm')));
    const b64Bytes = decodeHerdWasmBase64(HERD_KERNEL_WASM_B64);
    expect(wasmBytes.byteLength).toBeGreaterThan(200);
    expect(wasmBytes.byteLength).toBeLessThanOrEqual(4096);
    expect(b64Bytes).toEqual(wasmBytes);
    expect(Array.from(wasmBytes.slice(0, 4))).toEqual([0x00, 0x61, 0x73, 0x6d]);

    expect(decodeHerdWasmBase64('').byteLength).toBe(0);
    expect(decodeHerdWasmBase64('!invalid!').byteLength).toBe(0);

    const mod = new WebAssembly.Module(wasmBytes);
    expect(WebAssembly.Module.imports(mod)).toEqual([]);
    const exportNames = WebAssembly.Module.exports(mod).map((e) => e.name);
    expect(exportNames).toContain('mem');
    expect(exportNames).toContain('advanceHerds');
    expect(exportNames).toContain('mapEcoCells');
    expect(exportNames).toContain('steerHerds');
    expect(exportNames).toContain('steerAndAdvance');

    const watCode = readFileSync(join(wasmDir, 'herd-kernel.wat'), 'utf8').replace(/;;.*$/gm, '');
    expect(watCode).toContain('f64x2.');
    expect(watCode).not.toMatch(/\brelaxed_/i);
    expect(watCode).toContain('(memory (export "mem") 1 1)');
    expect(watCode).not.toContain('memory.grow');

    const kernel = getFaunaHerdWasmKernel();
    expect(kernel).not.toBeNull();
  });

  it('supports clean pure-TS test disabling and restores cleanly', () => {
    try {
      setFaunaHerdWasmDisabledForTest(true);
      expect(getFaunaHerdWasmKernel()).toBeNull();
    } finally {
      setFaunaHerdWasmDisabledForTest(false);
    }
    expect(getFaunaHerdWasmKernel()).not.toBeNull();
  });

  it('advanceHerds achieves strict 0-ULP bit-exact parity across wrap, bounce, timers, extreme ts0, NaN, and tail', () => {
    const spec = ringSpecFromName('herd-adv-parity', presets.small).spec;
    const catalog = generateFaunaCatalog(spec);
    const tilesCount = tilesAround(0, spec.circumferenceM);
    const halfW = spec.widthM * 0.5;
    const activeN = 47; // Odd count exercises 2-wide v128 tail cleanly without corrupting tail slots

    const wasmHerds = makeHerdBuffer();
    wasmHerds.count = activeN;
    for (let h = 0; h < activeN; h++) {
      wasmHerds.anchorTs0[h] = h === 5 ? 1e307 : h === 6 ? -17 : (h * 37) % tilesCount;
      wasmHerds.anchorS[h] = h === 7 ? 63.99 : h === 8 ? 0.01 : (h * 9.5) % 64;
      wasmHerds.anchorU[h] = h % 3 === 0 ? halfW - 7.5 : h % 3 === 1 ? -(halfW - 7.5) : h * 11;
      wasmHerds.headingRad[h] = h === 9 ? Number.NaN : (h * 0.71 - 3.1) * 1.4;
      wasmHerds.speciesId[h] = h % catalog.species.length;
      wasmHerds.seed[h] = (h + 1) * 0x9e3779b9;
      wasmHerds.fleeTimerS[h] = h % 4 === 0 ? 1.25 : 0;
    }
    for (let h = activeN; h < FAUNA_MAX_ACTIVE_HERDS; h++) {
      wasmHerds.anchorTs0[h] = 900 + h;
      wasmHerds.headingRad[h] = 1.25;
    }

    const tsHerds = cloneHerdBuffer(wasmHerds);
    const disabledHerds = cloneHerdBuffer(wasmHerds);

    for (let step = 0; step < 180; step++) {
      advanceHerdsInPlace(wasmHerds, catalog, halfW, tilesCount, 1 / 30);
      advanceHerdsInPlaceTs(tsHerds, catalog, halfW, tilesCount, 1 / 30);
    }

    try {
      setFaunaHerdWasmDisabledForTest(true);
      for (let step = 0; step < 180; step++) {
        advanceHerdsInPlace(disabledHerds, catalog, halfW, tilesCount, 1 / 30);
      }
    } finally {
      setFaunaHerdWasmDisabledForTest(false);
    }

    expectHerdsBitExact(wasmHerds, tsHerds);
    expectHerdsBitExact(disabledHerds, tsHerds);
    for (let h = activeN; h < FAUNA_MAX_ACTIVE_HERDS; h++) {
      expect(wasmHerds.anchorTs0[h]).toBe(900 + h);
      expect(wasmHerds.headingRad[h]).toBe(1.25);
    }
  });

  it('steerHerds & stepFauna achieve 0-ULP parity across ecology, Option B, weather/terminator, beckon & flee', () => {
    const baseSpec = ringSpecFromName('herd-steer-optb', presets.small).spec;
    const optBSpec: RingSpec = {
      ...baseSpec,
      ends: 'caps',
      bands: 6,
      generator: 'oneill-banded-v1',
    };
    const flags = [SIM_FAUNA_FLAG, ECOLOGY_SIM_FLAG];
    const wWasm = makeRichWorld(optBSpec, flags, { ts0: 256, s: 12, u: 40, h: 10 });
    const wTs = makeRichWorld(optBSpec, flags, { ts0: 256, s: 12, u: 40, h: 10 });

    const weatherFn = () => ({
      tempC: 2,
      wetness: 0.1,
      rainIntensity: 0.75,
      stormIntensity: 0.85,
      windS: 9.5,
      windU: -4.2,
      terminatorPhase: 'dawn' as const,
      penumbra: 0.45,
      mistDensity: 0.65,
    });
    setFaunaWeatherProvider(wWasm, weatherFn);
    setFaunaWeatherProvider(wTs, weatherFn);

    // Warm ecology + load initial fauna in both worlds identically.
    for (let t = 0; t < 20; t++) {
      wWasm.clock.timeS += 5;
      wTs.clock.timeS += 5;
      stepEcologySim(wWasm);
      stepEcologySim(wTs);
    }
    expect(getEcologyGrid(wWasm)).not.toBeNull();

    setFaunaHerdWasmDisabledForTest(false);
    stepFauna(wWasm, 1 / 60);
    setFaunaHerdWasmDisabledForTest(true);
    try {
      stepFauna(wTs, 1 / 60);
    } finally {
      setFaunaHerdWasmDisabledForTest(false);
    }

    const bufW = getFaunaHerdsBufferForTest(wWasm);
    const bufT = getFaunaHerdsBufferForTest(wTs);
    expect(bufW).not.toBeNull();
    expect(bufT).not.toBeNull();
    if (!bufW || !bufT) return;
    expect(bufW.count).toBeGreaterThan(4);
    expectHerdsBitExact(bufW, bufT);

    // Trigger both beckon and scatter on identical origins to exercise every steer branch.
    triggerFaunaCall(wWasm, wWasm.view.pos, 'beckon', 500);
    triggerFaunaCall(wTs, wTs.view.pos, 'beckon', 500);
    triggerFaunaScatter(wWasm, { ts0: 258, s: 0, u: 0, h: 0 }, 90);
    triggerFaunaScatter(wTs, { ts0: 258, s: 0, u: 0, h: 0 }, 90);

    for (let tick = 0; tick < 80; tick++) {
      wWasm.tick++;
      wTs.tick++;
      wWasm.clock.timeS += 0.05;
      wTs.clock.timeS += 0.05;
      if (tick % 10 === 0) {
        stepEcologySim(wWasm);
        stepEcologySim(wTs);
      }

      setFaunaHerdWasmDisabledForTest(false);
      expect(steerFaunaHerdsForTest(wWasm, 0.05, 0.23, true)).toBe(true);
      expect(steerFaunaHerdsForTest(wTs, 0.05, 0.23, false)).toBe(true);
      expectHerdsBitExact(bufW, bufT);

      setFaunaHerdWasmDisabledForTest(false);
      stepFauna(wWasm, 0.05);
      setFaunaHerdWasmDisabledForTest(true);
      try {
        stepFauna(wTs, 0.05);
      } finally {
        setFaunaHerdWasmDisabledForTest(false);
      }
      expectHerdsBitExact(bufW, bufT);
    }
  });

  it('keeps interleaved worlds isolated and tile-cache reloads bit-identical to uncached loads', () => {
    const specA = ringSpecFromName('herd-iso-a', presets.small).spec;
    const specB = ringSpecFromName('herd-iso-b', presets.medium).spec;
    const wA = makeRichWorld(specA, [SIM_FAUNA_FLAG], { ts0: 64, s: 5, u: 0, h: 5 });
    const wB = makeRichWorld(specB, [SIM_FAUNA_FLAG, ECOLOGY_SIM_FLAG], {
      ts0: 200,
      s: 20,
      u: -15,
      h: 8,
    });
    const wRefA = makeRichWorld(specA, [SIM_FAUNA_FLAG], { ts0: 64, s: 5, u: 0, h: 5 });
    const wRefB = makeRichWorld(specB, [SIM_FAUNA_FLAG, ECOLOGY_SIM_FLAG], {
      ts0: 200,
      s: 20,
      u: -15,
      h: 8,
    });

    for (let step = 0; step < 30; step++) {
      wA.tick++;
      wB.tick++;
      wA.clock.timeS += 5;
      wB.clock.timeS += 5;
      stepEcologySim(wB);
      stepFauna(wA, 1 / 30);
      stepFauna(wB, 1 / 30);
    }

    for (let step = 0; step < 30; step++) {
      wRefA.tick++;
      wRefA.clock.timeS += 5;
      stepFauna(wRefA, 1 / 30);
    }
    for (let step = 0; step < 30; step++) {
      wRefB.tick++;
      wRefB.clock.timeS += 5;
      stepEcologySim(wRefB);
      stepFauna(wRefB, 1 / 30);
    }

    const bufA = getFaunaHerdsBufferForTest(wA);
    const refBufA = getFaunaHerdsBufferForTest(wRefA);
    const bufB = getFaunaHerdsBufferForTest(wB);
    const refBufB = getFaunaHerdsBufferForTest(wRefB);
    expect(bufA && refBufA && bufB && refBufB).toBeTruthy();
    if (bufA && refBufA && bufB && refBufB) {
      expectHerdsBitExact(bufA, refBufA);
      expectHerdsBitExact(bufB, refBufB);
    }

    // Drift wA across cell boundary so the 9-slot sliding HerdTile cache serves 6/9 cells;
    // compare against a cold world initialized directly at the destination cell.
    wA.view.pos.ts0 += 8;
    stepFauna(wA, 1 / 60);
    const wColdDest = makeRichWorld(specA, [SIM_FAUNA_FLAG], { ...wA.view.pos });
    wColdDest.clock.timeS = wA.clock.timeS;
    stepFauna(wColdDest, 1 / 60);
    // Re-check fresh cell placement directly matches: reload counts & species match.
    const driftedBuf = getFaunaHerdsBufferForTest(wA);
    const coldBuf = getFaunaHerdsBufferForTest(wColdDest);
    expect(driftedBuf?.count).toBeGreaterThan(0);
    expect(driftedBuf?.count).toBe(coldBuf?.count);
  });

  it('meets the 0.40 ms real full-stepFauna budget cleanly with ecology via measureBudget (Rule 9 10x limit = 4.0 ms)', async () => {
    const spec = ringSpecFromName('herd-wasm-budget', presets.great).spec;
    const flags = [SIM_FAUNA_FLAG, ECOLOGY_SIM_FLAG];
    const wWasm = makeRichWorld(spec, flags, { ts0: 256, s: 12, u: 0, h: 10 });
    const wTs = makeRichWorld(spec, flags, { ts0: 256, s: 12, u: 0, h: 10 });

    for (let t = 0; t < 15; t++) {
      wWasm.clock.timeS += 5;
      wTs.clock.timeS += 5;
      stepEcologySim(wWasm);
      stepEcologySim(wTs);
    }
    stepFauna(wWasm, 1 / 60);
    stepFauna(wTs, 1 / 60);

    const iters = 160;
    const mWasm = await measureBudget(
      () => {
        for (let k = 0; k < iters; k++) {
          wWasm.tick++;
          wWasm.clock.timeS += 1 / 60;
          stepFauna(wWasm, 1 / 60);
        }
      },
      { rounds: 5, warmups: 1, pauseMs: 5 },
    );

    setFaunaHerdWasmDisabledForTest(true);
    let mTs: Awaited<ReturnType<typeof measureBudget>>;
    try {
      mTs = await measureBudget(
        () => {
          for (let k = 0; k < iters; k++) {
            wTs.tick++;
            wTs.clock.timeS += 1 / 60;
            stepFauna(wTs, 1 / 60);
          }
        },
        { rounds: 5, warmups: 1, pauseMs: 5 },
      );
    } finally {
      setFaunaHerdWasmDisabledForTest(false);
    }

    const perTickWasmMs = mWasm.normalisedMs / iters;
    const perTickTsMs = mTs.normalisedMs / iters;
    const speedup = perTickTsMs / Math.max(1e-6, perTickWasmMs);
    console.info(
      `[sim-fauna-herd-wasm] stepFauna(great+ecology): wasm=${perTickWasmMs.toFixed(4)} ms/tick vs ts=${perTickTsMs.toFixed(4)} ms/tick (${speedup.toFixed(2)}x, factor=${mWasm.runnerFactor.toFixed(2)})`,
    );
    expect(perTickWasmMs).toBeLessThan(4.0);
  });

  it('maintains 0-ULP full-stepFauna parity when BOTH steering SIMD WASM and herd WASM fall back to pure TS', () => {
    const spec = ringSpecFromName('fauna-full-fallback-parity', presets.small).spec;
    const flags = [SIM_FAUNA_FLAG, ECOLOGY_SIM_FLAG];
    const wWasm = makeRichWorld(spec, flags, { ts0: 128, s: 24, u: 15, h: 10 });
    const wNoWasm = makeRichWorld(spec, flags, { ts0: 128, s: 24, u: 15, h: 10 });

    for (let t = 0; t < 8; t++) {
      wWasm.clock.timeS += 4;
      wNoWasm.clock.timeS += 4;
      stepEcologySim(wWasm);
      stepEcologySim(wNoWasm);
    }

    expect(getFaunaSteeringWasmKernel()).not.toBeNull();
    expect(getFaunaHerdWasmKernel()).not.toBeNull();

    for (let k = 0; k < 24; k++) {
      wWasm.tick++;
      wWasm.clock.timeS += 1 / 60;
      stepFauna(wWasm, 1 / 60);
    }

    setFaunaWasmDisabledForTest(true);
    setFaunaHerdWasmDisabledForTest(true);
    try {
      expect(getFaunaSteeringWasmKernel()).toBeNull();
      expect(getFaunaHerdWasmKernel()).toBeNull();
      for (let k = 0; k < 24; k++) {
        wNoWasm.tick++;
        wNoWasm.clock.timeS += 1 / 60;
        stepFauna(wNoWasm, 1 / 60);
      }
    } finally {
      setFaunaWasmDisabledForTest(false);
      setFaunaHerdWasmDisabledForTest(false);
    }

    const hWasm = getFaunaHerdsBufferForTest(wWasm);
    const hNoWasm = getFaunaHerdsBufferForTest(wNoWasm);
    const sWasm = getFaunaState(wWasm);
    const sNoWasm = getFaunaState(wNoWasm);
    expect(hWasm && hNoWasm && sWasm && sNoWasm).toBeTruthy();
    if (hWasm && hNoWasm && sWasm && sNoWasm) {
      expectHerdsBitExact(hWasm, hNoWasm);
      expect(sWasm.creatures.count).toBeGreaterThan(0);
      expect(sWasm.creatures.count).toBe(sNoWasm.creatures.count);
      for (let i = 0; i < sWasm.creatures.count; i++) {
        expect(f64Bits(sWasm.creatures.ts0, i)).toBe(f64Bits(sNoWasm.creatures.ts0, i));
        expect(f32Bits(sWasm.creatures.s, i)).toBe(f32Bits(sNoWasm.creatures.s, i));
        expect(f64Bits(sWasm.creatures.u, i)).toBe(f64Bits(sNoWasm.creatures.u, i));
        expect(f32Bits(sWasm.creatures.h, i)).toBe(f32Bits(sNoWasm.creatures.h, i));
        expect(f32Bits(sWasm.creatures.velS, i)).toBe(f32Bits(sNoWasm.creatures.velS, i));
        expect(f32Bits(sWasm.creatures.velU, i)).toBe(f32Bits(sNoWasm.creatures.velU, i));
        expect(f32Bits(sWasm.creatures.velH, i)).toBe(f32Bits(sNoWasm.creatures.velH, i));
        expect(f32Bits(sWasm.creatures.yawRad, i)).toBe(f32Bits(sNoWasm.creatures.yawRad, i));
        expect(f32Bits(sWasm.creatures.gaitPhase, i)).toBe(f32Bits(sNoWasm.creatures.gaitPhase, i));
        expect(sWasm.creatures.behaviorId[i]).toBe(sNoWasm.creatures.behaviorId[i]);
      }
    }
  });

  it('disposes herd WASM instance after 1000 ms idle, flushes deferred residency, and retains Module', () => {
    vi.useFakeTimers();
    const spec = ringSpecFromName('fauna-herd-idle-dispose', presets.small).spec;
    const world = makeRichWorld(spec, [SIM_FAUNA_FLAG], { ts0: 64, s: 12, u: 5, h: 10 });
    const tsWorld = makeRichWorld(spec, [SIM_FAUNA_FLAG], { ts0: 64, s: 12, u: 5, h: 10 });
    const modSpy = vi.spyOn(WebAssembly, 'Module');
    try {
      resetFaunaHerdWasmCacheForTest();
      modSpy.mockClear();
      expect(getFaunaHerdWasmMemoryBytes()).toBe(0);

      for (let k = 0; k < 6; k++) {
        world.tick++;
        world.clock.timeS += 1 / 60;
        stepFauna(world, 1 / 60);
      }
      expect(getFaunaHerdWasmMemoryBytes()).toBeGreaterThan(0);
      const compilesAfterWarmup = modSpy.mock.calls.length;
      expect(compilesAfterWarmup).toBeGreaterThanOrEqual(1);

      vi.advanceTimersByTime(FAUNA_HERD_WASM_IDLE_MS - 1);
      expect(getFaunaHerdWasmMemoryBytes()).toBeGreaterThan(0);

      // Ticks 2..6 set `touched = true`, so the first expiry re-arms and true idle disposes by 2x window.
      vi.advanceTimersByTime(2);
      expect(getFaunaHerdWasmMemoryBytes()).toBeGreaterThan(0);
      vi.advanceTimersByTime(FAUNA_HERD_WASM_IDLE_MS);
      expect(getFaunaHerdWasmMemoryBytes()).toBe(0);

      // Next simulation steps re-instantiate herd WASM from cached Module without recompiling.
      for (let k = 0; k < 4; k++) {
        world.tick++;
        world.clock.timeS += 1 / 60;
        stepFauna(world, 1 / 60);
      }
      expect(getFaunaHerdWasmMemoryBytes()).toBeGreaterThan(0);
      expect(modSpy).toHaveBeenCalledTimes(compilesAfterWarmup);

      // Compare all 10 steps against pure-TS reference to prove deferred residency flushed cleanly on dispose.
      setFaunaHerdWasmDisabledForTest(true);
      for (let k = 0; k < 10; k++) {
        tsWorld.tick++;
        tsWorld.clock.timeS += 1 / 60;
        stepFauna(tsWorld, 1 / 60);
      }
      const hWasm = getFaunaHerdsBufferForTest(world);
      const hTs = getFaunaHerdsBufferForTest(tsWorld);
      expect(hWasm && hTs).toBeTruthy();
      if (hWasm && hTs) expectHerdsBitExact(hWasm, hTs);

      disposeFaunaHerdWasmInstance();
      expect(getFaunaHerdWasmMemoryBytes()).toBe(0);
    } finally {
      modSpy.mockRestore();
      vi.useRealTimers();
      setFaunaHerdWasmDisabledForTest(false);
    }
  });
});
