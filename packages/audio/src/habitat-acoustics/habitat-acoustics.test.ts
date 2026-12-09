// Deterministic unit, O'Neill vs Ringworld acoustic response, biome micro-ambience,
// storm-ducking, vacuum silence, AudioWorklet lifecycle, and Rule-9 CPU budget tests
// for `packages/audio/src/habitat-acoustics/`.
import { obs } from '@arcward/obs';
import { measureBudget } from '@arcward/perfkit';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  HABITAT_ACOUSTICS_PROCESSOR_NAME,
  HabitatAcousticsEngine,
  habitatProfileFromRing,
  startHabitatAcoustics,
} from './public.ts';

function rms(buf: Float32Array): number {
  let s = 0;
  for (let i = 0; i < buf.length; i++) {
    const v = buf[i] ?? 0;
    s += v * v;
  }
  return Math.sqrt(s / Math.max(1, buf.length));
}

describe('habitat-acoustics — O’Neill cylinder vs Open Ringworld Schroeder/FDN acoustics', () => {
  it('derives positive RT60 & early reflections for ends="caps" and exact zero for open rings & vacuum', () => {
    const openRing = habitatProfileFromRing({
      seed: 42n,
      ends: 'rim',
      radiusM: 1_000_000,
      atmosphere: { density: 1 },
    });
    expect(openRing.isEnclosedCylinder).toBe(false);
    expect(openRing.rt60S).toBe(0);
    expect(openRing.earlyReflectionGain).toBe(0);

    const islandThree = habitatProfileFromRing({
      seed: 42n,
      ends: 'caps',
      bands: 6,
      radiusM: 3_259,
      atmosphere: { density: 1 },
    });
    expect(islandThree.isEnclosedCylinder).toBe(true);
    expect(islandThree.rt60S).toBeGreaterThan(1.4);
    expect(islandThree.earlyReflectionGain).toBeGreaterThan(0.2);

    const vacuumCaps = habitatProfileFromRing({
      seed: 42n,
      ends: 'caps',
      radiusM: 3_259,
      atmosphere: { density: 0 },
    });
    expect(vacuumCaps.rt60S).toBe(0);
    expect(vacuumCaps.earlyReflectionGain).toBe(0);
  });

  it('produces reverberant decay tail on enclosed O’Neill cylinder and exact zero tail on open Ringworld & vacuum', () => {
    const inL = new Float32Array(128);
    const inR = new Float32Array(128);
    const outL = new Float32Array(128);
    const outR = new Float32Array(128);

    // 1. Enclosed O'Neill cylinder (`ends === 'caps'`): feeding a single impulse produces measurable tail energy.
    const cyl = new HabitatAcousticsEngine({
      sampleRate: 48_000,
      ring: { seed: 77n, ends: 'caps', bands: 6, radiusM: 3_259, atmosphere: { density: 1 } },
    });
    inL[0] = 1.0;
    inR[0] = 1.0;
    let cylTailEnergy = 0;
    for (let b = 0; b < 40; b++) {
      if (b === 1) {
        inL[0] = 0;
        inR[0] = 0;
      }
      cyl.processCylinderTail(inL, inR, outL, outR);
      if (b >= 6) cylTailEnergy += rms(outL) + rms(outR);
      for (let i = 0; i < 128; i++) {
        expect(Number.isFinite(outL[i])).toBe(true);
        expect(Number.isFinite(outR[i])).toBe(true);
      }
    }
    expect(cylTailEnergy).toBeGreaterThan(0.05);

    // 2. Open Ringworld (`ends === 'rim'`): exact zero tail.
    const open = new HabitatAcousticsEngine({
      sampleRate: 48_000,
      ring: { seed: 77n, ends: 'rim', radiusM: 1_000_000, atmosphere: { density: 1 } },
    });
    inL[0] = 1.0;
    inR[0] = 1.0;
    let openTailEnergy = 0;
    for (let b = 0; b < 20; b++) {
      if (b === 1) {
        inL[0] = 0;
        inR[0] = 0;
      }
      open.processCylinderTail(inL, inR, outL, outR);
      openTailEnergy += rms(outL) + rms(outR);
    }
    expect(openTailEnergy).toBe(0);

    // 3. Vacuum cylinder (`airDensity = 0`): exact zero tail.
    cyl.setParams({ airDensity: 0 });
    inL[0] = 1.0;
    inR[0] = 1.0;
    cyl.processCylinderTail(inL, inR, outL, outR);
    expect(rms(outL)).toBe(0);
    expect(rms(outR)).toBe(0);
  });
});

describe('habitat-acoustics — biome micro-ambience, determinism, safety & Rule-9 CPU budget', () => {
  it('is bit-for-bit deterministic for identical ring seeds and distinguishes forest, twilight chorus, >600m whistle, and coast', () => {
    const ring = { seed: 1337n, ends: 'caps' as const, radiusM: 3_259, atmosphere: { density: 1 } };
    const a = new HabitatAcousticsEngine({ sampleRate: 48_000, ring });
    const b = new HabitatAcousticsEngine({ sampleRate: 48_000, ring });

    const aL = new Float32Array(128);
    const aR = new Float32Array(128);
    const bL = new Float32Array(128);
    const bR = new Float32Array(128);

    // Render 200 blocks (~0.53 s) to capture both canopy rustle and initial birdsong chirps.
    let sawChirp = false;
    for (let blk = 0; blk < 200; blk++) {
      a.processBlock(aL, aR);
      b.processBlock(bL, bR);
      if (a.activeChirps > 0) sawChirp = true;
      for (let i = 0; i < 128; i++) {
        expect(aL[i]).toBe(bL[i]);
        expect(aR[i]).toBe(bR[i]);
        expect(Number.isFinite(aL[i])).toBe(true);
      }
    }
    expect(sawChirp).toBe(true);

    // Twilight dusk chorus (daylight = 0.22) in meadow produces steady acoustic energy vs silent arid noon.
    const dusk = new HabitatAcousticsEngine({
      sampleRate: 48_000,
      ring: { seed: 99n, ends: 'rim', atmosphere: { density: 1 } },
      initialParams: { biome: 'meadow', forestCanopy: 0, meadowOpenness: 0, daylight: 0.22 },
    });
    const noon = new HabitatAcousticsEngine({
      sampleRate: 48_000,
      ring: { seed: 99n, ends: 'rim', atmosphere: { density: 1 } },
      initialParams: { biome: 'meadow', forestCanopy: 0, meadowOpenness: 0, daylight: 0.95 },
    });
    let duskEnergy = 0;
    let noonEnergy = 0;
    for (let blk = 0; blk < 40; blk++) {
      dusk.processBlock(aL, aR);
      noon.processBlock(bL, bR);
      duskEnergy += rms(aL);
      noonEnergy += rms(bL);
    }
    expect(duskEnergy).toBeGreaterThan(0.05);
    expect(noonEnergy).toBeLessThan(1e-5);

    // High-altitude thin wind whistle: silent below 600 m AGL, active at 1,800 m AGL.
    const lowAlt = new HabitatAcousticsEngine({
      sampleRate: 48_000,
      ring: { seed: 55n, ends: 'rim', atmosphere: { density: 1 } },
      initialParams: {
        biome: 'alpine',
        forestCanopy: 0,
        meadowOpenness: 0,
        daylight: 0.9,
        aglM: 300,
      },
    });
    const highAlt = new HabitatAcousticsEngine({
      sampleRate: 48_000,
      ring: { seed: 55n, ends: 'rim', atmosphere: { density: 1 } },
      initialParams: {
        biome: 'alpine',
        forestCanopy: 0,
        meadowOpenness: 0,
        daylight: 0.9,
        aglM: 1_800,
      },
    });
    let lowE = 0;
    let highE = 0;
    for (let blk = 0; blk < 40; blk++) {
      lowAlt.processBlock(aL, aR);
      highAlt.processBlock(bL, bR);
      lowE += rms(aL);
      highE += rms(bL);
    }
    expect(lowE).toBeLessThan(1e-5);
    expect(highE).toBeGreaterThan(0.05);

    // Shoreline coast proximity produces audible surf/pebble energy.
    const coast = new HabitatAcousticsEngine({
      sampleRate: 48_000,
      ring: { seed: 11n, ends: 'rim', atmosphere: { density: 1 } },
      initialParams: {
        biome: 'coast',
        forestCanopy: 0,
        meadowOpenness: 0,
        coastProximity: 1.0,
        daylight: 0.9,
      },
    });
    let coastE = 0;
    for (let blk = 0; blk < 40; blk++) {
      coast.processBlock(aL, aR);
      coastE += rms(aL);
    }
    expect(coastE).toBeGreaterThan(0.05);
  });

  it('ducks cleanly under storms, silences in vacuum, honors mono & reducedMotion, and stays soft-limited', () => {
    const engine = new HabitatAcousticsEngine({
      sampleRate: 48_000,
      ring: { seed: 888n, ends: 'caps', radiusM: 3_259, atmosphere: { density: 1 } },
      initialParams: { biome: 'forest', forestCanopy: 1.0, daylight: 0.25, gain: 0.8 },
    });
    const L = new Float32Array(128);
    const R = new Float32Array(128);

    let calmRms = 0;
    for (let b = 0; b < 30; b++) {
      engine.processBlock(L, R);
      calmRms += rms(L);
    }

    // Storm ducks delicate forest/chorus ambience sharply.
    engine.setParams({ stormIntensity: 1.0 });
    for (let b = 0; b < 45; b++) engine.processBlock(L, R);
    let stormRms = 0;
    for (let b = 0; b < 30; b++) {
      engine.processBlock(L, R);
      stormRms += rms(L);
    }
    expect(stormRms).toBeLessThan(calmRms * 0.35);

    // Mono fold-down makes L === R bit-exact and reducedMotion stays finite.
    engine.setParams({ stormIntensity: 0, mono: true, reducedMotion: true });
    engine.processBlock(L, R);
    for (let i = 0; i < 128; i++) {
      expect(L[i]).toBe(R[i]);
      expect(Math.abs(L[i] ?? 0)).toBeLessThanOrEqual(0.9);
    }

    // Vacuum (`airDensity = 0`) fades to complete silence.
    engine.setParams({ airDensity: 0, mono: false });
    for (let b = 0; b < 140; b++) engine.processBlock(L, R);
    expect(rms(L)).toBeLessThan(1e-4);
    expect(rms(R)).toBeLessThan(1e-4);
  });

  it('meets Rule-9 CPU budget (< 0.35 ms real / 3.5 ms 10x CI guard) with enclosed cylinder FDN + all biome layers active', async () => {
    const engine = new HabitatAcousticsEngine({
      sampleRate: 48_000,
      ring: { seed: 2026n, ends: 'caps', bands: 6, radiusM: 3_259, atmosphere: { density: 1 } },
      initialParams: {
        biome: 'forest',
        forestCanopy: 0.9,
        meadowOpenness: 0.6,
        coastProximity: 0.7,
        aglM: 1_200,
        daylight: 0.38,
      },
    });
    const L = new Float32Array(128);
    const R = new Float32Array(128);
    const BLOCKS_PER_ROUND = 64;

    // Real budget: < 0.35 ms per 128-frame quantum; 10x CI guard = 3.5 ms.
    const measured = await measureBudget(
      () => {
        for (let b = 0; b < BLOCKS_PER_ROUND; b++) {
          engine.processBlock(L, R);
        }
      },
      { rounds: 5, warmups: 1, pauseMs: 10 },
    );
    const perBlockNormMs = measured.normalisedMs / BLOCKS_PER_ROUND;
    const perBlockRawMs = measured.ms / BLOCKS_PER_ROUND;

    console.log(
      `[audio habitat-acoustics] 128-frame enclosed+biome block raw=${perBlockRawMs.toFixed(4)} ms normalised=${perBlockNormMs.toFixed(4)} ms factor=${measured.runnerFactor.toFixed(2)} (budget=0.35 ms)`,
    );
    expect(perBlockNormMs).toBeLessThan(3.5);
  });
});

describe('habitat-acoustics — AudioDirector-compatible worklet host lifecycle', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('routes into caller destination, hot-swaps ring profile, reports stats, and stops without closing ctx', async () => {
    const posted: unknown[] = [];
    const connect = vi.fn();
    const disconnect = vi.fn();
    class FakeAudioWorkletNode {
      readonly name: string;
      readonly port = {
        onmessage: null as ((ev: MessageEvent) => void) | null,
        postMessage: vi.fn((msg: unknown) => {
          posted.push(msg);
          const m = msg as { type?: string; id?: number };
          if (m?.type === 'stats' && this.port.onmessage) {
            this.port.onmessage({
              data: {
                type: 'stats',
                id: m.id,
                blocks: 12,
                isEnclosedCylinder: true,
                rt60S: 2.4,
                activeChirps: 1,
                peakAbs: 0.18,
              },
            } as MessageEvent);
          }
        }),
      };
      connect = connect;
      disconnect = disconnect;
      constructor(_ctx: BaseAudioContext, name: string) {
        this.name = name;
      }
    }
    vi.stubGlobal('AudioWorkletNode', FakeAudioWorkletNode);

    const eventSpy = vi.spyOn(obs, 'event');
    const customDest = {} as AudioNode;
    const ctx = {
      destination: {} as AudioDestinationNode,
      audioWorklet: { addModule: vi.fn(() => Promise.resolve()) },
    } as unknown as BaseAudioContext;

    const handle = startHabitatAcoustics(ctx, customDest, {
      ring: { seed: 7n, ends: 'rim', atmosphere: { density: 1 } },
    });
    await handle.ready;

    expect(connect).toHaveBeenCalledWith(customDest);
    expect(eventSpy).toHaveBeenCalledWith(
      'audio.habitat.init',
      expect.objectContaining({ enclosed: false }),
    );
    expect(HABITAT_ACOUSTICS_PROCESSOR_NAME).toBe('arcward-habitat-acoustics');

    const nextProfile = handle.setRing({
      seed: 9n,
      ends: 'caps',
      bands: 6,
      radiusM: 3_259,
      atmosphere: { density: 1 },
    });
    expect(nextProfile.isEnclosedCylinder).toBe(true);
    handle.setParams({ biome: 'coast', coastProximity: 0.9 });

    const st = await handle.stats();
    expect(st.blocks).toBe(12);
    expect(st.isEnclosedCylinder).toBe(true);

    handle.stop();
    expect(disconnect).toHaveBeenCalledOnce();
    expect(posted.some((m) => (m as { type?: string }).type === 'stop')).toBe(true);
  });

  it('allocates zero arrays/typed-arrays inside processBlock across all biomes and in mono AudioWorklet steady state (#2555)', async () => {
    const engine = new HabitatAcousticsEngine({
      sampleRate: 48_000,
      ring: { seed: 7n, ends: 'caps', bands: 6, radiusM: 3_259, atmosphere: { density: 1 } },
    });
    const outL = new Float32Array(128);
    const outR = new Float32Array(128);
    const biomes = ['forest', 'meadow', 'wetland', 'coast', 'alpine', 'tundra', 'arid'] as const;

    // Static BIOME_WEIGHTS table returns cached tuple identity for all biomes.
    const OrigArray = globalThis.Array;
    let arrayCtorCalls = 0;
    const CountingArray = new Proxy(OrigArray, {
      construct(target, args, newTarget) {
        arrayCtorCalls++;
        return Reflect.construct(target, args, newTarget);
      },
      apply(target, thisArg, args) {
        arrayCtorCalls++;
        return Reflect.apply(target, thisArg, args);
      },
    });
    for (const biome of biomes) {
      engine.setParams({ biome, daylight: 0.35, forestCanopy: 0.8, meadowOpenness: 0.6 });
      vi.stubGlobal('Array', CountingArray);
      try {
        engine.processBlock(outL, outR, 128);
      } finally {
        vi.unstubAllGlobals();
      }
    }
    expect(arrayCtorCalls).toBe(0);

    // Worklet process(): mono 128-frame and steady-state >128-frame buffers perform zero Float32Array allocs.
    type WorkletProcCtor = new () => {
      process(inputs: Float32Array[][], outputs: Float32Array[][]): boolean;
    };
    const captured: WorkletProcCtor[] = [];
    vi.stubGlobal(
      'AudioWorkletProcessor',
      class {
        readonly port = { onmessage: null, postMessage() {} };
      },
    );
    vi.stubGlobal('sampleRate', 48_000);
    vi.stubGlobal('registerProcessor', (_name: string, ctor: WorkletProcCtor) => {
      captured.push(ctor);
    });
    try {
      await import('./worklet.ts');
      const Ctor = captured[0];
      expect(Ctor).toBeDefined();
      if (!Ctor) return;
      const proc = new Ctor();
      const mono128 = new Float32Array(128);
      const mono256 = new Float32Array(256);

      const OrigF32 = globalThis.Float32Array;
      let f32Allocs = 0;
      const SpyF32 = new Proxy(OrigF32, {
        construct(target, args, newTarget) {
          f32Allocs++;
          return Reflect.construct(target, args, newTarget);
        },
      });

      // Standard 128-frame mono quantum uses preallocated #monoScratch (0 allocs).
      vi.stubGlobal('Float32Array', SpyF32);
      proc.process([], [[mono128]]);
      expect(f32Allocs).toBe(0);

      // Oversized 256-frame mono quantum resizes #monoScratch once, then allocates 0 thereafter.
      proc.process([], [[mono256]]);
      const afterFirst256 = f32Allocs;
      expect(afterFirst256).toBe(1);
      proc.process([], [[mono256]]);
      proc.process([], [[mono256]]);
      expect(f32Allocs).toBe(afterFirst256);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
