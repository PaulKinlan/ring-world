// Deterministic TDD unit, DSP invariant, vacuum silence, mono collapse, perfkit budget, and
// lazy controller lifecycle tests for procedural craft audio (`Refs #1099, Refs #331`).
import type { CraftTelemetry } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  CRAFT_AUDIO_FLAG,
  CRAFT_PEAK_CEILING,
  type CraftAudioParams,
  CraftAudioVoice,
  computeCraftSlipstreamFactor,
  craftAudioParamsFromTelemetry,
  createCraftAudioController,
  emptyCraftAudioFrame,
  emptyCraftAudioParams,
  sanitizeCraftAudioParams,
} from '../index.ts';
import { isCraftAudioActive, mergeCraftAudioParams } from './types.ts';

const SR = 48_000;
const BLOCK = 128;
const DENORMAL_FLOOR = 1e-20;

function renderBlocks(
  voice: CraftAudioVoice,
  params: Readonly<Partial<CraftAudioParams>>,
  blocks: number,
): {
  left: Float32Array;
  right: Float32Array;
  lastFrame: ReturnType<CraftAudioVoice['render']>;
} {
  const left = new Float32Array(blocks * BLOCK);
  const right = new Float32Array(blocks * BLOCK);
  const blockL = new Float32Array(BLOCK);
  const blockR = new Float32Array(BLOCK);
  const frame = emptyCraftAudioFrame();
  for (let b = 0; b < blocks; b++) {
    voice.render(blockL, blockR, BLOCK, params, frame);
    left.set(blockL, b * BLOCK);
    right.set(blockR, b * BLOCK);
  }
  return { left, right, lastFrame: frame };
}

function rms(buf: Float32Array): number {
  let sum = 0;
  for (let i = 0; i < buf.length; i++) {
    const x = buf[i] ?? 0;
    sum += x * x;
  }
  return Math.sqrt(sum / Math.max(1, buf.length));
}

describe('audio/craft — params, CraftTelemetry adapter, and vacuum slipstream (#1099)', () => {
  it('sanitizes adversarial non-finite inputs and invalid tiers into safe bounded defaults', () => {
    expect(CRAFT_AUDIO_FLAG).toBe('craft');

    const out = sanitizeCraftAudioParams(
      {
        tier: '__proto__' as CraftAudioParams['tier'],
        mounted: true,
        speedMps: Number.NaN,
        altAglM: Number.NEGATIVE_INFINITY,
        energy: 99,
        boostActive: true,
        overWater: true,
        airDensity: Number.POSITIVE_INFINITY,
        rollRad: -10,
        mono: true,
        gain: Number.NaN,
      },
      emptyCraftAudioParams(),
    );

    expect(out.tier).toBe('none');
    expect(out.mounted).toBe(false);
    expect(out.speedMps).toBe(0);
    expect(out.altAglM).toBe(0);
    expect(out.energy).toBe(1);
    expect(out.airDensity).toBe(1);
    expect(out.rollRad).toBe(-0.5);
    expect(out.mono).toBe(true);
    expect(out.gain).toBe(0);
  });

  it('maps CraftTelemetry cleanly and returns exact 0 aerodynamic slipstream in vacuum', () => {
    const telemetry: CraftTelemetry = {
      tier: 'ship',
      mounted: true,
      speedMps: 650,
      velS: 650,
      velU: 0,
      velH: 0,
      altAglM: 4200,
      energy: 0.72,
      boostActive: true,
      overWater: false,
      grounded: false,
      airDensity: 0.45,
      effectiveG: 0.85,
      rollRad: 0.14,
      reducedMotion: false,
    };
    const p = craftAudioParamsFromTelemetry(telemetry, emptyCraftAudioParams(), {
      mono: false,
      gain: 0.9,
    });
    expect(p.tier).toBe('ship');
    expect(p.mounted).toBe(true);
    expect(p.speedMps).toBe(650);
    expect(p.airDensity).toBeCloseTo(0.45, 5);
    expect(p.boostActive).toBe(true);
    expect(p.gain).toBeCloseTo(0.9, 5);

    // Vacuum (`airDensity <= 0`) and non-finite air density MUST yield exact 0 slipstream.
    expect(computeCraftSlipstreamFactor(900, 0, 'ship')).toBe(0);
    expect(computeCraftSlipstreamFactor(85, 0, 'flycycle')).toBe(0);
    expect(computeCraftSlipstreamFactor(900, -1, 'ship')).toBe(0);
    expect(computeCraftSlipstreamFactor(900, Number.NaN, 'ship')).toBe(0);
    expect(computeCraftSlipstreamFactor(2, 1, 'flycycle')).toBe(0);
    expect(computeCraftSlipstreamFactor(900, 1, 'none')).toBe(0);

    // Dense atmosphere scales monotonically with speed and density.
    const slow = computeCraftSlipstreamFactor(20, 1, 'flycycle');
    const fast = computeCraftSlipstreamFactor(80, 1, 'flycycle');
    const thin = computeCraftSlipstreamFactor(80, 0.2, 'flycycle');
    expect(slow).toBeGreaterThan(0);
    expect(fast).toBeGreaterThan(slow);
    expect(fast).toBeGreaterThan(thin);
    expect(thin).toBeGreaterThan(0);
  });
});

describe('audio/craft — CraftAudioVoice DSP synthesis, vacuum attenuation & guards (#1099)', () => {
  it('outputs exact 0.0 when inactive (tier none, unmounted, or gain 0) and activates suit only on boost', () => {
    const idleVoice = new CraftAudioVoice(SR);
    const idle = renderBlocks(idleVoice, { tier: 'none', mounted: false, gain: 1 }, 16);
    for (let i = 0; i < idle.left.length; i++) {
      expect(Object.is(idle.left[i], 0)).toBe(true);
      expect(Object.is(idle.right[i], 0)).toBe(true);
    }
    expect(idle.lastFrame.outputLevel).toBe(0);

    const mutedVoice = new CraftAudioVoice(SR);
    const muted = renderBlocks(
      mutedVoice,
      { tier: 'flycycle', mounted: true, speedMps: 50, airDensity: 1, boostActive: true, gain: 0 },
      16,
    );
    for (let i = 0; i < muted.left.length; i++) {
      expect(Object.is(muted.left[i], 0)).toBe(true);
      expect(Object.is(muted.right[i], 0)).toBe(true);
    }

    // Suit tier is silent when walking normally, active only during suit jet boost.
    const suitVoice = new CraftAudioVoice(SR);
    const walk = renderBlocks(
      suitVoice,
      { tier: 'suit', mounted: false, speedMps: 6, airDensity: 1, boostActive: false, gain: 1 },
      16,
    );
    expect(rms(walk.left)).toBe(0);

    const dash = renderBlocks(
      suitVoice,
      { tier: 'suit', mounted: false, speedMps: 20, airDensity: 1, boostActive: true, gain: 1 },
      60,
    );
    expect(rms(dash.left)).toBeGreaterThan(0.02);
    expect(dash.lastFrame.boostLevel).toBeGreaterThan(0.2);
  });

  it('produces distinct Flycycle twin-turbine vs Personal Ship resonant drive and boost chord swells', () => {
    const flyBase = renderBlocks(
      new CraftAudioVoice(SR),
      {
        tier: 'flycycle',
        mounted: true,
        speedMps: 35,
        altAglM: 1.8,
        airDensity: 1,
        boostActive: false,
        energy: 0.9,
        gain: 1,
      },
      120,
    );
    const flyBoost = renderBlocks(
      new CraftAudioVoice(SR),
      {
        tier: 'flycycle',
        mounted: true,
        speedMps: 85,
        altAglM: 1.8,
        airDensity: 1,
        boostActive: true,
        energy: 0.9,
        gain: 1,
      },
      120,
    );
    const shipCruise = renderBlocks(
      new CraftAudioVoice(SR),
      {
        tier: 'ship',
        mounted: true,
        speedMps: 250,
        altAglM: 800,
        airDensity: 1,
        boostActive: false,
        energy: 0.9,
        gain: 1,
      },
      120,
    );
    const shipBoost = renderBlocks(
      new CraftAudioVoice(SR),
      {
        tier: 'ship',
        mounted: true,
        speedMps: 900,
        altAglM: 5000,
        airDensity: 0.8,
        boostActive: true,
        energy: 0.9,
        gain: 1,
      },
      120,
    );

    expect(rms(flyBase.left)).toBeGreaterThan(0.02);
    expect(rms(flyBoost.left)).toBeGreaterThan(rms(flyBase.left));
    expect(flyBoost.lastFrame.boostLevel).toBeGreaterThan(0.5);
    expect(flyBase.lastFrame.boostLevel).toBe(0);

    expect(rms(shipCruise.left)).toBeGreaterThan(0.02);
    expect(rms(shipBoost.left)).toBeGreaterThan(rms(shipCruise.left));
    expect(shipBoost.lastFrame.boostLevel).toBeGreaterThan(0.5);

    // Distinct waveform signatures between Flycycle and Personal Ship.
    let diffEnergy = 0;
    for (let i = 0; i < flyBase.left.length; i++) {
      const d = (flyBase.left[i] ?? 0) - (shipCruise.left[i] ?? 0);
      diffEnergy += d * d;
    }
    expect(diffEnergy).toBeGreaterThan(1);
  });

  it('drops aerodynamic slipstream to exact 0 in vacuum while preserving muffled mechanical drive', () => {
    const airVoice = new CraftAudioVoice(SR);
    const inAir = renderBlocks(
      airVoice,
      {
        tier: 'ship',
        mounted: true,
        speedMps: 750,
        altAglM: 1200,
        airDensity: 1,
        boostActive: false,
        gain: 1,
      },
      120,
    );
    expect(inAir.lastFrame.slipstreamLevel).toBeGreaterThan(0.02);
    expect(inAir.lastFrame.engineLevel).toBeGreaterThan(0.01);

    const vacVoice = new CraftAudioVoice(SR);
    const inVac = renderBlocks(
      vacVoice,
      {
        tier: 'ship',
        mounted: true,
        speedMps: 750,
        altAglM: 35_000,
        airDensity: 0,
        boostActive: false,
        gain: 1,
      },
      120,
    );
    // Exact 0 aerodynamic slipstream in vacuum, while hull-conducted drive hum persists quietly.
    expect(inVac.lastFrame.slipstreamLevel).toBe(0);
    expect(inVac.lastFrame.engineLevel).toBeGreaterThan(0.005);
    expect(rms(inVac.left)).toBeLessThan(rms(inAir.left));
  });

  it('supports bit-identical mono collapse, zero-alloc frame reuse, deterministic output, and non-finite/Nyquist/denormal guards', () => {
    const params: Partial<CraftAudioParams> = {
      tier: 'flycycle',
      mounted: true,
      speedMps: 60,
      altAglM: 1.5,
      airDensity: 1,
      boostActive: true,
      overWater: true,
      rollRad: 0.2,
      mono: true,
      gain: 1,
    };
    const a = new CraftAudioVoice(SR);
    const b = new CraftAudioVoice(SR);
    const outA = renderBlocks(a, params, 60);
    const outB = renderBlocks(b, params, 60);

    let mismatches = 0;
    let nonMono = 0;
    let denormals = 0;
    let outOfBounds = 0;
    for (let i = 0; i < outA.left.length; i++) {
      const lv = outA.left[i] ?? 0;
      const rv = outA.right[i] ?? 0;
      if (lv !== outB.left[i] || rv !== outB.right[i]) mismatches++;
      if (lv !== rv) nonMono++;
      if (Math.abs(lv) > CRAFT_PEAK_CEILING + 1e-5) outOfBounds++;
      if (lv !== 0 && Math.abs(lv) < DENORMAL_FLOOR) denormals++;
    }
    expect(mismatches).toBe(0);
    expect(nonMono).toBe(0);
    expect(outOfBounds).toBe(0);
    expect(denormals).toBe(0);

    // Adversarial non-finite inputs, extreme low/high sample rates, right === null, and frame reuse.
    for (const sr of [Number.NaN, 8_000, 96_000]) {
      const v = new CraftAudioVoice(sr);
      const l = new Float32Array(BLOCK);
      const f1 = v.render(l, null, BLOCK, {
        tier: 'ship',
        mounted: true,
        speedMps: Number.POSITIVE_INFINITY,
        altAglM: Number.NaN,
        energy: Number.NEGATIVE_INFINITY,
        boostActive: true,
        airDensity: Number.NaN,
        rollRad: Number.POSITIVE_INFINITY,
        gain: Number.POSITIVE_INFINITY,
      });
      const f2 = v.render(l, null, BLOCK, {
        tier: 'flycycle',
        mounted: true,
        speedMps: 85,
        airDensity: 1,
        boostActive: true,
        gain: 1,
      });
      expect(f1).toBe(f2);
      for (let i = 0; i < BLOCK; i++) {
        const s = l[i] ?? 0;
        expect(Number.isFinite(s) && Math.abs(s) <= 1).toBe(true);
      }
      v.render(l, null, 0, { tier: 'flycycle', mounted: true });
      v.render(l, null, Number.NaN, { tier: 'flycycle', mounted: true });
    }
  });

  it('meets < 0.10 ms (100 us) per 128-frame block budget via @arcward/perfkit measureBudget', async () => {
    const voice = new CraftAudioVoice(SR);
    const left = new Float32Array(BLOCK);
    const right = new Float32Array(BLOCK);
    const frame = emptyCraftAudioFrame();
    const params: CraftAudioParams = {
      tier: 'flycycle',
      mounted: true,
      speedMps: 72,
      altAglM: 1.4,
      energy: 0.65,
      boostActive: true,
      overWater: true,
      airDensity: 1,
      rollRad: 0.16,
      mono: false,
      gain: 1,
    };

    // Measure 100 blocks per round -> divide by 100 for per-block normalised ms.
    const m = await measureBudget(
      () => {
        for (let i = 0; i < 100; i++) {
          voice.render(left, right, BLOCK, params, frame);
        }
      },
      { rounds: 5, warmups: 1, pauseMs: 5 },
    );
    const perBlockNormalisedMs = m.normalisedMs / 100;
    console.info(
      `[audio/craft] CraftAudioVoice block(128) normalised=${(perBlockNormalisedMs * 1000).toFixed(2)} us (factor=${m.runnerFactor.toFixed(2)}x, budget 100 us)`,
    );
    // Real budget: < 0.10 ms (100 us) per 128-frame block; 10x CI guard per AGENTS.md Rule 9.
    expect(perBlockNormalisedMs).toBeLessThan(1.0);
  });
});

describe('audio/craft — createCraftAudioController lazy user-gesture & teardown lifecycle (#1099)', () => {
  let restoreWorklet: (() => void) | null = null;
  afterEach(() => {
    restoreWorklet?.();
    restoreWorklet = null;
    vi.restoreAllMocks();
  });

  it('allocates zero Web Audio nodes when idle or before user gesture, and starts cleanly after unlock()', async () => {
    const created: {
      options: AudioWorkletNodeOptions | undefined;
      port: { postMessage: ReturnType<typeof vi.fn>; close: ReturnType<typeof vi.fn> };
      onprocessorerror: ((ev: Event) => void) | null;
      connect: ReturnType<typeof vi.fn>;
      disconnect: ReturnType<typeof vi.fn>;
    }[] = [];
    const original = globalThis.AudioWorkletNode;
    class FakeWorkletNode {
      readonly options: AudioWorkletNodeOptions | undefined;
      readonly port = { onmessage: null, postMessage: vi.fn(), close: vi.fn() };
      onprocessorerror: ((ev: Event) => void) | null = null;
      connect = vi.fn();
      disconnect = vi.fn();
      constructor(_ctx: unknown, _name: string, options?: AudioWorkletNodeOptions) {
        this.options = options;
        created.push(this);
      }
    }
    (globalThis as unknown as { AudioWorkletNode: unknown }).AudioWorkletNode = FakeWorkletNode;
    restoreWorklet = () => {
      (globalThis as unknown as { AudioWorkletNode: unknown }).AudioWorkletNode = original;
    };

    const output = {
      gain: { value: 1, setTargetAtTime: vi.fn() },
      connect: vi.fn(),
      disconnect: vi.fn(),
    };
    const addModule = vi.fn(() => Promise.resolve());
    const resume = vi.fn(() => Promise.resolve());
    const close = vi.fn(() => Promise.resolve());
    const ctx = {
      state: 'suspended',
      sampleRate: 48_000,
      currentTime: 0,
      destination: {},
      createGain: vi.fn(() => output),
      audioWorklet: { addModule },
      resume,
      close,
    } as unknown as BaseAudioContext;

    const createContext = vi.fn(() => ctx);
    const ctrl = createCraftAudioController(undefined, { createContext, volume: 0.7 });

    // Before unlock (no user gesture): zero AudioContext or worklet creation.
    ctrl.update({ tier: 'flycycle', mounted: true, speedMps: 40, airDensity: 1, gain: 1 });
    expect(createContext).not.toHaveBeenCalled();
    expect(addModule).not.toHaveBeenCalled();

    // User gesture unlocks lazy AudioContext and mounts worklet for active craft.
    ctrl.unlock();
    await ctrl.ready;
    expect(createContext).toHaveBeenCalledTimes(1);
    expect(resume).toHaveBeenCalledTimes(1);
    expect(addModule).toHaveBeenCalledTimes(1);
    expect(created).toHaveLength(1);
    expect(created[0]?.connect).toHaveBeenCalledWith(output);

    // Identical update sends zero redundant postMessage traffic.
    const callsBefore = created[0]?.port.postMessage.mock.calls.length ?? 0;
    ctrl.update({ tier: 'flycycle', mounted: true, speedMps: 40, airDensity: 1, gain: 1 });
    expect(created[0]?.port.postMessage).toHaveBeenCalledTimes(callsBefore);

    // Changed update streams params.
    ctrl.update({ speedMps: 75, boostActive: true });
    expect(created[0]?.port.postMessage).toHaveBeenCalledTimes(callsBefore + 1);

    // Volume trim and idempotent dispose (closes lazily self-created AudioContext once).
    ctrl.setVolume(0.4);
    expect(output.gain.setTargetAtTime).toHaveBeenCalledWith(0.4, 0, 0.05);

    ctrl.dispose();
    ctrl.dispose();
    expect(ctrl.disposed).toBe(true);
    expect(created[0]?.port.postMessage).toHaveBeenCalledWith({ type: 'stop' });
    expect(created[0]?.disconnect).toHaveBeenCalledTimes(1);
    expect(output.disconnect).toHaveBeenCalledTimes(1);
    expect(close).toHaveBeenCalledTimes(1);
  });

  it('isolates connect() throws with stop teardown and never closes a caller-owned AudioContext', async () => {
    const created: {
      port: { postMessage: ReturnType<typeof vi.fn>; close: ReturnType<typeof vi.fn> };
      disconnect: ReturnType<typeof vi.fn>;
    }[] = [];
    const original = globalThis.AudioWorkletNode;
    class FailingConnectNode {
      readonly port = { onmessage: null, postMessage: vi.fn(), close: vi.fn() };
      onprocessorerror = null;
      connect = vi.fn(() => {
        throw new Error('connect boom');
      });
      disconnect = vi.fn();
      constructor() {
        created.push(this);
      }
    }
    (globalThis as unknown as { AudioWorkletNode: unknown }).AudioWorkletNode = FailingConnectNode;
    restoreWorklet = () => {
      (globalThis as unknown as { AudioWorkletNode: unknown }).AudioWorkletNode = original;
    };

    const output = {
      gain: { value: 1, setTargetAtTime: vi.fn() },
      connect: vi.fn(),
      disconnect: vi.fn(),
    };
    const close = vi.fn(() => Promise.resolve());
    const ctx = {
      state: 'running',
      sampleRate: 48_000,
      currentTime: 0,
      destination: {},
      createGain: vi.fn(() => output),
      audioWorklet: { addModule: vi.fn(() => Promise.resolve()) },
      close,
    } as unknown as BaseAudioContext;

    const ctrl = createCraftAudioController(ctx);
    // Caller-owned ctx already `'running'`: stays idle while tier === 'none'.
    ctrl.update({ tier: 'none', mounted: false });
    expect(ctx.createGain).not.toHaveBeenCalled();

    // Mounting active tier attaches worklet; connect throw tears down cleanly with `{ type: 'stop' }`.
    ctrl.update({ tier: 'ship', mounted: true, speedMps: 200, airDensity: 1 });
    await ctrl.ready;
    expect(created).toHaveLength(1);
    expect(created[0]?.port.postMessage).toHaveBeenCalledWith({ type: 'stop' });
    expect(created[0]?.disconnect).toHaveBeenCalledTimes(1);
    expect(output.disconnect).toHaveBeenCalledTimes(1);

    ctrl.dispose();
    expect(close).not.toHaveBeenCalled();
  });

  it('resets smoothedSpeed & filters across idle silence and centers banking on right === null mono outputs (#1672)', () => {
    const voice = new CraftAudioVoice(48_000);
    const L = new Float32Array(256);
    const R = new Float32Array(256);

    // Fly at high speed with slipstream, then dismount until idle exact-silence resets state.
    const highSpeed = {
      tier: 'ship' as const,
      mounted: true,
      speedMps: 400,
      airDensity: 1,
      gain: 1,
    };
    for (let i = 0; i < 40; i++) voice.render(L, R, 256, highSpeed);

    const idle = { tier: 'none' as const, mounted: false, speedMps: 0, airDensity: 1, gain: 1 };
    for (let i = 0; i < 160; i++) voice.render(L, R, 256, idle);

    // Remount at standstill (speedMps = 0): slipstream must remain exact 0 (stale 400 m/s cleared).
    const standstill = {
      tier: 'ship' as const,
      mounted: true,
      speedMps: 0,
      airDensity: 1,
      gain: 1,
    };
    const remountFrame = voice.render(L, R, 256, standstill);
    expect(remountFrame.slipstreamLevel).toBe(0);

    // Mono output (`right === null`) must ignore bank roll attenuation (identical to `rollRad = 0`).
    const vCenter = new CraftAudioVoice(48_000);
    const vBanked = new CraftAudioVoice(48_000);
    const monoA = new Float32Array(256);
    const monoB = new Float32Array(256);
    vCenter.render(monoA, null, 256, {
      tier: 'flycycle',
      mounted: true,
      speedMps: 60,
      airDensity: 1,
      rollRad: 0,
      mono: false,
      gain: 1,
    });
    vBanked.render(monoB, null, 256, {
      tier: 'flycycle',
      mounted: true,
      speedMps: 60,
      airDensity: 1,
      rollRad: 0.4,
      mono: false,
      gain: 1,
    });
    for (let i = 0; i < 256; i++) {
      expect(monoB[i]).toBe(monoA[i]);
    }
  });

  it('attempts createContext at most once when null, fences stale addModule, and sanitizes setVolume currentTime (#1672)', async () => {
    const nullFactory = vi.fn(() => null);
    const noCtxCtrl = createCraftAudioController(undefined, { createContext: nullFactory });
    noCtxCtrl.unlock();
    noCtxCtrl.update({ tier: 'flycycle', mounted: true, speedMps: 50, airDensity: 1 });
    noCtxCtrl.update({ tier: 'flycycle', mounted: true, speedMps: 60, airDensity: 1 });
    expect(nullFactory).toHaveBeenCalledTimes(1);
    noCtxCtrl.dispose();

    const resolvers: Array<() => void> = [];
    const gainParam = {
      value: 0.75,
      setTargetAtTime: vi.fn((_v: number, t: number) => {
        if (!Number.isFinite(t)) throw new RangeError('non-finite startTime');
        throw new Error('immutable');
      }),
    };
    const fakeCtx = {
      state: 'running',
      sampleRate: 48_000,
      currentTime: Number.NaN,
      destination: {},
      audioWorklet: {
        addModule: vi.fn(
          () =>
            new Promise<void>((resolve) => {
              resolvers.push(resolve);
            }),
        ),
      },
      createGain: () => ({ gain: gainParam, connect: vi.fn(), disconnect: vi.fn() }),
    } as unknown as AudioContext;

    const original = globalThis.AudioWorkletNode;
    const awnSpy = vi.fn();
    (globalThis as unknown as { AudioWorkletNode: unknown }).AudioWorkletNode = awnSpy;
    restoreWorklet = () => {
      (globalThis as unknown as { AudioWorkletNode: unknown }).AudioWorkletNode = original;
    };

    const ctrl = createCraftAudioController(fakeCtx);
    ctrl.unlock();
    ctrl.update({ tier: 'ship', mounted: true, speedMps: 120, airDensity: 1 });
    ctrl.setVolume(0.35);
    expect(gainParam.setTargetAtTime).toHaveBeenCalledWith(0.35, 0, 0.05);
    expect(gainParam.value).toBe(0.35);

    ctrl.dispose();
    for (const r of resolvers) r();
    await ctrl.ready;
    expect(awnSpy).not.toHaveBeenCalled();
  });

  it('drops superseded pre-boot params after initialParams, isolates throwing context/gain seams, and guards unknown tier & nullish inputs (#2079)', async () => {
    // Unknown tier in computeCraftSlipstreamFactor returns exact 0 (never falls through to suit).
    expect(computeCraftSlipstreamFactor(50, 1, 'bogus' as unknown as 'suit')).toBe(0);
    expect(isCraftAudioActive(null as unknown as CraftAudioParams)).toBe(false);
    expect(
      sanitizeCraftAudioParams(null as unknown as CraftAudioParams, emptyCraftAudioParams()).tier,
    ).toBe('none');
    expect(
      mergeCraftAudioParams(emptyCraftAudioParams(), null as unknown as CraftAudioParams).tier,
    ).toBe('none');
    expect(
      craftAudioParamsFromTelemetry(null as unknown as CraftTelemetry, emptyCraftAudioParams())
        .tier,
    ).toBe('none');

    // Voice guards nullish left buffer and nullish params without throwing.
    const voice = new CraftAudioVoice(48_000);
    expect(() =>
      voice.render(null as unknown as Float32Array, null, 128, null as unknown as CraftAudioParams),
    ).not.toThrow();

    // Throwing createContext factory does not crash unlock()/update().
    const throwingCtrl = createCraftAudioController(undefined, {
      createContext: () => {
        throw new Error('blocked');
      },
    });
    expect(() => throwingCtrl.unlock()).not.toThrow();
    expect(() => throwingCtrl.update(null as unknown as Partial<CraftAudioParams>)).not.toThrow();
    expect(() => throwingCtrl.updateTelemetry(null as unknown as CraftTelemetry)).not.toThrow();
    throwingCtrl.dispose();

    // Pre-boot updates while addModule is pending must not replay stale params over initialParams.
    let resolveAddModule!: () => void;
    const posted: unknown[] = [];
    let capturedInitial: CraftAudioParams | undefined;
    const original = globalThis.AudioWorkletNode;
    (globalThis as unknown as { AudioWorkletNode: unknown }).AudioWorkletNode = class FakeNode {
      port = {
        postMessage: (m: unknown) => posted.push(m),
        onmessage: null,
        close: vi.fn(),
      };
      onprocessorerror: (() => void) | null = null;
      connect = vi.fn();
      disconnect = vi.fn();
      constructor(
        _ctx: unknown,
        _name: string,
        opts: { processorOptions: { initialParams: CraftAudioParams } },
      ) {
        capturedInitial = opts.processorOptions.initialParams;
      }
    };
    restoreWorklet = () => {
      (globalThis as unknown as { AudioWorkletNode: unknown }).AudioWorkletNode = original;
    };

    let failGainSet = false;
    let gainVal = 0.5;
    const readonlyGain = {
      setTargetAtTime: () => {
        throw new Error('unsupported');
      },
      get value() {
        return gainVal;
      },
      set value(v: number) {
        if (failGainSet) throw new Error('readonly');
        gainVal = v;
      },
    };
    const ctx = {
      state: 'suspended',
      sampleRate: 48_000,
      currentTime: 0,
      destination: {},
      resume: () => undefined,
      close: () => undefined,
      createGain: () => ({ gain: readonlyGain, connect: vi.fn(), disconnect: vi.fn() }),
      audioWorklet: {
        addModule: () =>
          new Promise<void>((resolve) => {
            resolveAddModule = resolve;
          }),
      },
    } as unknown as BaseAudioContext;

    const ctrl = createCraftAudioController(undefined, { createContext: () => ctx });
    ctrl.unlock();
    ctrl.update({ tier: 'flycycle', mounted: true, speedMps: 40, airDensity: 1 });
    ctrl.update({ tier: 'ship', mounted: true, speedMps: 300, boostActive: true, airDensity: 1 });
    failGainSet = true;
    expect(() => ctrl.setVolume(0.4)).not.toThrow();

    resolveAddModule();
    await ctrl.ready;
    expect(capturedInitial?.tier).toBe('ship');
    expect(capturedInitial?.boostActive).toBe(true);
    expect(posted).toEqual([]);
    expect(() => ctrl.dispose()).not.toThrow();
  });

  it('guards nullish opts, non-function createContext, negative currentTime with cancelAndHoldAtTime, closed mid-boot context, and throwing obs', async () => {
    const { obs } = await import('@arcward/obs');
    const original = globalThis.AudioWorkletNode;
    let nodesCreated = 0;
    class FakeNode {
      port = { onmessage: null, postMessage: vi.fn(), close: vi.fn() };
      onprocessorerror = null;
      connect = vi.fn();
      disconnect = vi.fn();
      constructor() {
        nodesCreated++;
      }
    }
    (globalThis as unknown as { AudioWorkletNode: unknown }).AudioWorkletNode = FakeNode;
    restoreWorklet = () => {
      (globalThis as unknown as { AudioWorkletNode: unknown }).AudioWorkletNode = original;
    };

    const cancelAndHoldAtTime = vi.fn();
    const setTargetAtTime = vi.fn();
    const ctx = {
      state: 'running',
      sampleRate: 48_000,
      currentTime: -3,
      destination: {},
      createGain: () => ({
        gain: { value: 0.75, cancelAndHoldAtTime, setTargetAtTime },
        connect: vi.fn(),
        disconnect: vi.fn(),
      }),
      audioWorklet: { addModule: vi.fn().mockResolvedValue(undefined) },
    } as unknown as BaseAudioContext;

    vi.spyOn(obs, 'event').mockImplementation(() => {
      throw new Error('obs event down');
    });
    vi.spyOn(obs, 'error').mockImplementation(() => {
      throw new Error('obs error down');
    });

    // Nullish opts and non-function createContext must never throw.
    const badFactoryCtrl = createCraftAudioController(undefined, {
      createContext: 123 as never,
    });
    expect(() => badFactoryCtrl.unlock()).not.toThrow();
    badFactoryCtrl.dispose();

    const ctrl = createCraftAudioController(ctx, null as never);
    ctrl.update({ tier: 'flycycle', mounted: true, speedMps: 50, airDensity: 1 });
    await ctrl.ready;
    expect(nodesCreated).toBe(1);

    ctrl.setVolume(0.5);
    expect(cancelAndHoldAtTime).toHaveBeenCalledWith(0);
    expect(setTargetAtTime).toHaveBeenCalledWith(0.5, 0, 0.05);

    expect(() => ctrl.dispose()).not.toThrow();

    // Context closing while addModule is pending tears down cleanly without constructing AudioWorkletNode.
    let resolveAdd!: () => void;
    const disconnectOut = vi.fn();
    const closingCtx = {
      state: 'running',
      sampleRate: 48_000,
      currentTime: 0,
      destination: {},
      createGain: () => ({
        gain: { value: 0.75, setTargetAtTime: vi.fn() },
        connect: vi.fn(),
        disconnect: disconnectOut,
      }),
      audioWorklet: {
        addModule: () =>
          new Promise<void>((res) => {
            resolveAdd = res;
          }),
      },
    } as unknown as { state: string } & BaseAudioContext;

    const midCloseCtrl = createCraftAudioController(closingCtx);
    midCloseCtrl.update({ tier: 'ship', mounted: true, speedMps: 200, airDensity: 1 });
    closingCtx.state = 'closed';
    resolveAdd();
    await midCloseCtrl.ready;
    expect(nodesCreated).toBe(1);
    expect(disconnectOut).toHaveBeenCalledTimes(1);
    midCloseCtrl.dispose();
  });

  it('never closes a lazily borrowed AudioContext when ownsContext is false (#6669)', () => {
    const close = vi.fn(async () => {});
    const resume = vi.fn(async () => {});
    const sharedCtx = {
      state: 'suspended',
      sampleRate: 48_000,
      currentTime: 0,
      destination: {},
      resume,
      close,
    } as unknown as AudioContext;
    const ctrl = createCraftAudioController(null, {
      createContext: () => sharedCtx,
      ownsContext: false,
    });
    ctrl.unlock();
    expect(resume).toHaveBeenCalledTimes(1);
    ctrl.dispose();
    expect(close).not.toHaveBeenCalled();
  });
});
