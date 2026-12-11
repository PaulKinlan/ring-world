// Deterministic TDD unit, DSP invariant, spectral patina, CPU budget, and player lifecycle tests
// for Procedural Resonance Echo-Stones (`docs/tasks/audio-echo-stones.md`, Refs #193).
import { measureBudget } from '@arcward/perfkit';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  createEchoStonePlayer,
  ECHO_AUDIBLE_RANGE_M,
  ECHO_CADENCES,
  ECHO_DUCK_ATTACK_S,
  ECHO_DUCK_GAIN,
  ECHO_DUCK_RELEASE_S,
  ECHO_PATINA_AGED_HZ,
  ECHO_PATINA_BRIGHT_HZ,
  ECHO_PLAYBACK_DURATION_S,
  ECHO_PROXIMITY_HUM_RANGE_M,
  ECHO_STONES_FLAG,
  ECHO_STOP_FADE_S,
  ECHO_STRIKE_MAX_VOICES,
  ECHO_TIMBRES,
  type EchoCadence,
  type EchoStonePlaybackParams,
  EchoStoneVoice,
  type EchoTimbre,
  echoDistanceAttenuation,
  emptyEchoStoneParams,
  emptyEchoStoneRenderFrame,
  isEchoCadence,
  isEchoTimbre,
  normalizeEchoStrikeVelocity,
  patinaCutoffHz,
  resolveEchoCadenceId,
  resolveEchoTimbreId,
  sanitizeEchoStoneParams,
  sanitizeEchoStrikeHz,
} from '../index.ts';

const SR = 48_000;
const BLOCK = 128;
const DENORMAL_FLOOR = 1e-20;

function renderBlocks(
  voice: EchoStoneVoice,
  params: Readonly<Partial<EchoStonePlaybackParams>>,
  blocks: number,
): { left: Float32Array; right: Float32Array; lastFrame: ReturnType<EchoStoneVoice['render']> } {
  const left = new Float32Array(blocks * BLOCK);
  const right = new Float32Array(blocks * BLOCK);
  const blockL = new Float32Array(BLOCK);
  const blockR = new Float32Array(BLOCK);
  const frame = emptyEchoStoneRenderFrame();
  for (let b = 0; b < blocks; b++) {
    voice.render(blockL, blockR, BLOCK, params, frame);
    left.set(blockL, b * BLOCK);
    right.set(blockR, b * BLOCK);
  }
  return { left, right, lastFrame: frame };
}

/** High-frequency spectral ratio via 2nd-order difference energy (emphasizes > 1.8 kHz brilliance). */
function highFreqRatio(samples: Float32Array): number {
  let total = 0;
  let hf = 0;
  for (let i = 2; i < samples.length; i++) {
    const x0 = samples[i] ?? 0;
    const x1 = samples[i - 1] ?? 0;
    const x2 = samples[i - 2] ?? 0;
    total += x0 * x0;
    const d2 = x0 - 2 * x1 + x2;
    hf += d2 * d2;
  }
  return total > 1e-12 ? hf / total : 0;
}

describe('audio/echo-stones — catalog, validators, patina cutoff, and distance attenuation (#193)', () => {
  it('exposes the closed catalog constants and prototype-safe validators', () => {
    expect(ECHO_STONES_FLAG).toBe('echo-stones');
    expect(ECHO_TIMBRES).toEqual(['crystal', 'brass', 'basalt', 'reed']);
    expect(ECHO_CADENCES).toEqual([
      'beacon',
      'welcome',
      'warning',
      'wonder',
      'farewell',
      'mystery',
    ]);
    expect(ECHO_AUDIBLE_RANGE_M).toBe(64);
    expect(ECHO_PROXIMITY_HUM_RANGE_M).toBe(48);
    expect(ECHO_PLAYBACK_DURATION_S).toBe(3.8);
    expect(ECHO_DUCK_GAIN).toBe(0.42);
    expect(ECHO_DUCK_ATTACK_S).toBe(0.25);
    expect(ECHO_DUCK_RELEASE_S).toBe(0.6);

    for (const timbre of ECHO_TIMBRES) {
      expect(isEchoTimbre(timbre)).toBe(true);
      expect(resolveEchoTimbreId(timbre)).toBeGreaterThanOrEqual(0);
    }
    for (const cadence of ECHO_CADENCES) {
      expect(isEchoCadence(cadence)).toBe(true);
      expect(resolveEchoCadenceId(cadence)).toBeGreaterThanOrEqual(0);
    }

    // Prototype-pollution & arbitrary string safety.
    for (const bad of ['__proto__', 'constructor', 'toString', 'valueOf', '', 'flute', null, 42]) {
      expect(isEchoTimbre(bad)).toBe(false);
      expect(isEchoCadence(bad)).toBe(false);
      expect(resolveEchoTimbreId(bad)).toBe(0);
      expect(resolveEchoCadenceId(bad)).toBe(0);
    }
  });

  it('darkens patina cutoff smoothly from 6000 Hz to 1800 Hz and attenuates distance cleanly to 0', () => {
    expect(patinaCutoffHz(0)).toBeCloseTo(ECHO_PATINA_BRIGHT_HZ, 4);
    expect(patinaCutoffHz(1)).toBeCloseTo(ECHO_PATINA_AGED_HZ, 4);
    expect(patinaCutoffHz(0.5)).toBeLessThan(patinaCutoffHz(0));
    expect(patinaCutoffHz(0.5)).toBeGreaterThan(patinaCutoffHz(1));
    expect(patinaCutoffHz(Number.NaN)).toBeCloseTo(ECHO_PATINA_BRIGHT_HZ, 4);
    expect(patinaCutoffHz(-5)).toBeCloseTo(ECHO_PATINA_BRIGHT_HZ, 4);
    expect(patinaCutoffHz(5)).toBeCloseTo(ECHO_PATINA_AGED_HZ, 4);

    expect(echoDistanceAttenuation(0, ECHO_AUDIBLE_RANGE_M)).toBe(1);
    expect(echoDistanceAttenuation(16, ECHO_AUDIBLE_RANGE_M)).toBeGreaterThan(
      echoDistanceAttenuation(40, ECHO_AUDIBLE_RANGE_M),
    );
    expect(echoDistanceAttenuation(ECHO_AUDIBLE_RANGE_M, ECHO_AUDIBLE_RANGE_M)).toBe(0);
    expect(echoDistanceAttenuation(ECHO_AUDIBLE_RANGE_M + 10, ECHO_AUDIBLE_RANGE_M)).toBe(0);
    expect(echoDistanceAttenuation(Number.NaN, ECHO_AUDIBLE_RANGE_M)).toBe(0);
    expect(echoDistanceAttenuation(Number.POSITIVE_INFINITY, ECHO_AUDIBLE_RANGE_M)).toBe(0);
  });

  it('sanitizes non-finite playback parameters into safe bounded defaults', () => {
    const out = sanitizeEchoStoneParams(
      {
        active: true,
        timbre: 'constructor' as EchoTimbre,
        cadence: '__proto__' as EchoCadence,
        seed: Number.NaN,
        patina: Number.POSITIVE_INFINITY,
        distanceM: Number.NaN,
        pan: -99,
        airDensity: Number.NEGATIVE_INFINITY,
        mono: true,
        gain: 10,
      },
      emptyEchoStoneParams(),
    );
    expect(out.active).toBe(true);
    expect(out.timbre).toBe('crystal');
    expect(out.cadence).toBe('beacon');
    expect(out.seed).toBeGreaterThanOrEqual(1);
    expect(out.patina).toBe(0);
    expect(out.distanceM).toBe(ECHO_AUDIBLE_RANGE_M);
    expect(out.pan).toBe(-1);
    expect(out.airDensity).toBe(1);
    expect(out.mono).toBe(true);
    expect(out.gain).toBe(1);
  });
});

describe('audio/echo-stones — EchoStoneVoice DSP invariants (#193)', () => {
  it('renders finite bounded [-1, 1] deterministic output across all 4 timbres x 6 cadences', () => {
    const signatures = new Set<string>();
    const params: EchoStonePlaybackParams = {
      active: false,
      timbre: 'crystal',
      cadence: 'beacon',
      seed: 1337,
      patina: 0.2,
      distanceM: 4,
      pan: 0.15,
      airDensity: 1,
      mono: false,
      gain: 1,
    };

    for (const timbre of ECHO_TIMBRES) {
      for (const cadence of ECHO_CADENCES) {
        const a = new EchoStoneVoice(SR);
        const b = new EchoStoneVoice(SR);
        a.trigger(timbre, cadence, 1337, 0.2);
        b.trigger(timbre, cadence, 1337, 0.2);

        const outA = renderBlocks(a, { ...params, timbre, cadence }, 120);
        const outB = renderBlocks(b, { ...params, timbre, cadence }, 120);

        let peak = 0;
        let energy = 0;
        let nonFinite = 0;
        let outOfRange = 0;
        let denormals = 0;
        let mismatches = 0;
        for (let i = 0; i < outA.left.length; i++) {
          const lv = outA.left[i] ?? 0;
          const rv = outA.right[i] ?? 0;
          if (!Number.isFinite(lv) || !Number.isFinite(rv)) nonFinite++;
          if (Math.abs(lv) > 1 || Math.abs(rv) > 1) outOfRange++;
          if (
            (lv !== 0 && Math.abs(lv) < DENORMAL_FLOOR) ||
            (rv !== 0 && Math.abs(rv) < DENORMAL_FLOOR)
          ) {
            denormals++;
          }
          if (lv !== outB.left[i] || rv !== outB.right[i]) mismatches++;
          peak = Math.max(peak, Math.abs(lv), Math.abs(rv));
          energy += lv * lv + rv * rv;
        }
        expect(nonFinite).toBe(0);
        expect(outOfRange).toBe(0);
        expect(denormals).toBe(0);
        expect(mismatches).toBe(0);
        expect(peak).toBeGreaterThan(0.02);
        expect(peak).toBeLessThanOrEqual(1);
        signatures.add(`${Math.round(energy * 1000)}:${Math.round(peak * 10000)}`);
      }
    }
    expect(signatures.size).toBeGreaterThanOrEqual(12);
  });

  it('produces zero NaN/Infinity/denormals under adversarial non-finite inputs and sample rates', () => {
    const voice = new EchoStoneVoice(Number.NaN);
    expect(voice.sampleRate).toBe(48_000);
    voice.trigger(
      '__proto__' as EchoTimbre,
      'toString' as EchoCadence,
      Number.POSITIVE_INFINITY,
      Number.NaN,
    );

    const left = new Float32Array(BLOCK);
    const right = new Float32Array(BLOCK);
    const frame = emptyEchoStoneRenderFrame();
    for (let i = 0; i < 12; i++) {
      voice.render(
        left,
        right,
        BLOCK,
        {
          active: true,
          timbre: 'constructor' as EchoTimbre,
          cadence: 'valueOf' as EchoCadence,
          seed: Number.NaN,
          patina: Number.NEGATIVE_INFINITY,
          distanceM: i % 2 === 0 ? Number.NaN : 2,
          pan: Number.POSITIVE_INFINITY,
          airDensity: i % 3 === 0 ? Number.NaN : 1,
          mono: false,
          gain: Number.POSITIVE_INFINITY,
        },
        frame,
      );
      for (let s = 0; s < BLOCK; s++) {
        const l = left[s] ?? 0;
        const r = right[s] ?? 0;
        expect(Number.isFinite(l) && Number.isFinite(r)).toBe(true);
        expect(Math.abs(l)).toBeLessThanOrEqual(1);
        expect(Math.abs(r)).toBeLessThanOrEqual(1);
        if (l !== 0) expect(Math.abs(l)).toBeGreaterThanOrEqual(DENORMAL_FLOOR);
        if (r !== 0) expect(Math.abs(r)).toBeGreaterThanOrEqual(DENORMAL_FLOOR);
      }
      expect(Number.isFinite(frame.duckGain)).toBe(true);
      expect(Number.isFinite(frame.humLevel)).toBe(true);
      expect(Number.isFinite(frame.activeProgress)).toBe(true);
    }
  });

  it('generates <= -30 dBFS proximity hum over 0..48 m and exact 0 on vacuum or beyond audible range', () => {
    const maxHumLinear = 10 ** (-30 / 20); // 0.0316227766...

    // Close proximity hum (not triggered): audible but strictly <= -30 dBFS.
    const humVoice = new EchoStoneVoice(SR);
    const near = renderBlocks(
      humVoice,
      {
        active: true,
        timbre: 'crystal',
        cadence: 'beacon',
        seed: 7,
        patina: 0,
        distanceM: 0,
        pan: 0,
        airDensity: 1,
        mono: false,
        gain: 1,
      },
      200,
    );
    let nearPeak = 0;
    for (let i = 0; i < near.left.length; i++) {
      nearPeak = Math.max(nearPeak, Math.abs(near.left[i] ?? 0), Math.abs(near.right[i] ?? 0));
    }
    expect(nearPeak).toBeGreaterThan(0.002);
    expect(nearPeak).toBeLessThanOrEqual(maxHumLinear);
    expect(near.lastFrame.humLevel).toBeGreaterThan(0);
    expect(near.lastFrame.humLevel).toBeLessThanOrEqual(maxHumLinear);
    expect(near.lastFrame.duckGain).toBe(1);

    // Mid-distance hum is quieter than 0 m; at >= 48 m hum is exact 0.
    const midVoice = new EchoStoneVoice(SR);
    const mid = renderBlocks(
      midVoice,
      { active: true, distanceM: 24, airDensity: 1, gain: 1 },
      200,
    );
    let midPeak = 0;
    for (let i = 0; i < mid.left.length; i++) {
      midPeak = Math.max(midPeak, Math.abs(mid.left[i] ?? 0));
    }
    expect(midPeak).toBeGreaterThan(0);
    expect(midPeak).toBeLessThan(nearPeak);

    const farHumVoice = new EchoStoneVoice(SR);
    const farHum = renderBlocks(
      farHumVoice,
      { active: true, distanceM: ECHO_PROXIMITY_HUM_RANGE_M, airDensity: 1, gain: 1 },
      20,
    );
    for (let i = 0; i < farHum.left.length; i++) {
      expect(Object.is(farHum.left[i], 0)).toBe(true);
      expect(Object.is(farHum.right[i], 0)).toBe(true);
    }

    // Exact 0 amplitude on vacuum ring (airDensity = 0) even when triggered at distance 0.
    const vacVoice = new EchoStoneVoice(SR);
    vacVoice.trigger('brass', 'welcome', 99, 0.1);
    const vac = renderBlocks(vacVoice, { active: true, distanceM: 0, airDensity: 0, gain: 1 }, 40);
    for (let i = 0; i < vac.left.length; i++) {
      expect(Object.is(vac.left[i], 0)).toBe(true);
      expect(Object.is(vac.right[i], 0)).toBe(true);
    }
    expect(vac.lastFrame.duckGain).toBe(1);

    // Exact 0 amplitude beyond ECHO_AUDIBLE_RANGE_M (64 m) even when triggered.
    const outVoice = new EchoStoneVoice(SR);
    outVoice.trigger('reed', 'wonder', 55, 0.1);
    const out = renderBlocks(
      outVoice,
      { active: true, distanceM: ECHO_AUDIBLE_RANGE_M, airDensity: 1, gain: 1 },
      40,
    );
    for (let i = 0; i < out.left.length; i++) {
      expect(Object.is(out.left[i], 0)).toBe(true);
      expect(Object.is(out.right[i], 0)).toBe(true);
    }
    expect(out.lastFrame.duckGain).toBe(1);
  });

  it('fades out click-free over 60 ms on stop() and returns to exact silence', () => {
    const voice = new EchoStoneVoice(SR);
    voice.trigger('crystal', 'beacon', 42, 0.1);
    const params: Partial<EchoStonePlaybackParams> = {
      active: false,
      distanceM: 2,
      pan: 0,
      airDensity: 1,
      mono: false,
      gain: 1,
    };

    // Play 0.4 s into the first note so amplitude is strong.
    const before = renderBlocks(voice, params, 150);
    const prevSample = before.left[before.left.length - 1] ?? 0;
    expect(voice.isPlaying).toBe(true);

    voice.stop();
    // 60 ms = 2880 samples = 22.5 blocks; render 30 blocks to include post-fade silence.
    const fadeBlocks = Math.ceil((ECHO_STOP_FADE_S * SR) / BLOCK) + 8;
    const after = renderBlocks(voice, params, fadeBlocks);

    // No discontinuous click right at stop boundary.
    const boundaryStep = Math.abs((after.left[0] ?? 0) - prevSample);
    expect(boundaryStep).toBeLessThan(0.15);

    // Tail after 60 ms fade must be exact 0 and idle.
    expect(voice.isPlaying).toBe(false);
    const tailStart = Math.ceil(ECHO_STOP_FADE_S * SR) + BLOCK;
    for (let i = tailStart; i < after.left.length; i++) {
      expect(Object.is(after.left[i], 0)).toBe(true);
      expect(Object.is(after.right[i], 0)).toBe(true);
    }

    // Calling stop() again is idempotent.
    voice.stop();
    expect(voice.isPlaying).toBe(false);
  });

  it('pans constant-power stereo cleanly and collapses bit-identically in mono mode', () => {
    const base: Partial<EchoStonePlaybackParams> = {
      active: false,
      distanceM: 3,
      airDensity: 1,
      gain: 1,
    };

    const vRight = new EchoStoneVoice(SR);
    vRight.trigger('brass', 'welcome', 77, 0.1);
    const rightOut = renderBlocks(vRight, { ...base, pan: 1, mono: false }, 80);
    let engL = 0;
    let engR = 0;
    for (let i = 0; i < rightOut.left.length; i++) {
      engL += (rightOut.left[i] ?? 0) ** 2;
      engR += (rightOut.right[i] ?? 0) ** 2;
    }
    expect(engR).toBeGreaterThan(0.1);
    expect(engL).toBe(0);
    expect(rightOut.lastFrame.direction).toBe('right');

    const vLeft = new EchoStoneVoice(SR);
    vLeft.trigger('brass', 'welcome', 77, 0.1);
    const leftOut = renderBlocks(vLeft, { ...base, pan: -1, mono: false }, 80);
    let engLL = 0;
    let engLR = 0;
    for (let i = 0; i < leftOut.left.length; i++) {
      engLL += (leftOut.left[i] ?? 0) ** 2;
      engLR += (leftOut.right[i] ?? 0) ** 2;
    }
    expect(engLL).toBeGreaterThan(0.1);
    expect(engLR).toBe(0);
    expect(leftOut.lastFrame.direction).toBe('left');

    // Mono collapse: bit-identical L === R while keeping directional caption metadata.
    const vMono = new EchoStoneVoice(SR);
    vMono.trigger('brass', 'welcome', 77, 0.1);
    const monoOut = renderBlocks(vMono, { ...base, pan: 1, mono: true }, 80);
    for (let i = 0; i < monoOut.left.length; i++) {
      expect(monoOut.left[i]).toBe(monoOut.right[i]);
    }
    expect(monoOut.lastFrame.direction).toBe('right');
  });

  it('ramps duckGain smoothly 1.0 -> 0.42 during playback and releases smoothly back to 1.0', () => {
    const voice = new EchoStoneVoice(SR);
    const params: Partial<EchoStonePlaybackParams> = {
      active: true,
      distanceM: 5,
      pan: 0,
      airDensity: 1,
      mono: false,
      gain: 1,
    };

    const idle = renderBlocks(voice, params, 10);
    expect(idle.lastFrame.duckGain).toBe(1);

    voice.trigger('reed', 'mystery', 123, 0.25);

    // Halfway through attack (~0.125 s = 47 blocks): smoothly between 1.0 and 0.42.
    const midAttack = renderBlocks(voice, params, 47);
    expect(midAttack.lastFrame.duckGain).toBeLessThan(0.95);
    expect(midAttack.lastFrame.duckGain).toBeGreaterThan(ECHO_DUCK_GAIN + 0.05);

    // Past 0.25 s attack (~0.35 s more): settled at ECHO_DUCK_GAIN (0.42).
    const held = renderBlocks(voice, params, 130);
    expect(held.lastFrame.duckGain).toBeCloseTo(ECHO_DUCK_GAIN, 4);
    expect(held.lastFrame.activeProgress).toBeGreaterThan(0.05);
    expect(held.lastFrame.activeProgress).toBeLessThan(0.95);

    // Finish full 3.8 s cadence (~3.5 s remaining = ~1320 blocks).
    const ended = renderBlocks(voice, params, 1320);
    expect(voice.isPlaying).toBe(false);
    expect(ended.lastFrame.activeProgress).toBe(0);

    // Release over ECHO_DUCK_RELEASE_S (0.60 s = 225 blocks): smoothly returns to 1.0.
    const released = renderBlocks(voice, params, 240);
    expect(released.lastFrame.duckGain).toBeCloseTo(1, 4);

    // Walking past ECHO_AUDIBLE_RANGE_M mid-playback also releases duckGain back to 1.0.
    voice.trigger('crystal', 'wonder', 456, 0.1);
    const ducked = renderBlocks(voice, params, 120);
    expect(ducked.lastFrame.duckGain).toBeCloseTo(ECHO_DUCK_GAIN, 4);
    const walkedAway = renderBlocks(voice, { ...params, distanceM: ECHO_AUDIBLE_RANGE_M + 5 }, 240);
    expect(walkedAway.lastFrame.duckGain).toBeCloseTo(1, 4);
  });

  it('darkens high-frequency spectral content monotonically as patina increases 0 -> 1 across all timbres', () => {
    const params: Partial<EchoStonePlaybackParams> = {
      active: false,
      distanceM: 2,
      pan: 0,
      airDensity: 1,
      mono: true,
      gain: 1,
    };

    for (const timbre of ECHO_TIMBRES) {
      const fresh = new EchoStoneVoice(SR);
      fresh.trigger(timbre, 'beacon', 5150, 0);
      const freshOut = renderBlocks(fresh, params, 300);

      const mid = new EchoStoneVoice(SR);
      mid.trigger(timbre, 'beacon', 5150, 0.5);
      const midOut = renderBlocks(mid, params, 300);

      const aged = new EchoStoneVoice(SR);
      aged.trigger(timbre, 'beacon', 5150, 1);
      const agedOut = renderBlocks(aged, params, 300);

      const hfFresh = highFreqRatio(freshOut.left);
      const hfMid = highFreqRatio(midOut.left);
      const hfAged = highFreqRatio(agedOut.left);

      expect(hfFresh).toBeGreaterThan(hfMid);
      expect(hfMid).toBeGreaterThan(hfAged);
    }
  });

  it('logs 100-block (128 frames @ 48 kHz) render telemetry cleanly with measureBudget', async () => {
    const voice = new EchoStoneVoice(SR);
    const left = new Float32Array(BLOCK);
    const right = new Float32Array(BLOCK);
    const frame = emptyEchoStoneRenderFrame();
    const params: EchoStonePlaybackParams = {
      active: true,
      timbre: 'crystal',
      cadence: 'wonder',
      seed: 42_424,
      patina: 0.35,
      distanceM: 6,
      pan: 0.3,
      airDensity: 1,
      mono: false,
      gain: 1,
    };

    const N = 200;
    const m = await measureBudget(
      () => {
        voice.trigger('crystal', 'wonder', 42_424, 0.35);
        for (let i = 0; i < N; i++) {
          voice.render(left, right, BLOCK, params, frame);
        }
      },
      { rounds: 5, warmups: 1, pauseMs: 25 },
    );
    const rawUs = (m.ms / N) * 1000;
    const normMs = m.normalisedMs / N;
    console.info(
      `[audio-echo-stones] EchoStoneVoice block(128): raw=${rawUs.toFixed(2)} us, norm=${(normMs * 1000).toFixed(2)} us (runner ${m.runnerFactor.toFixed(2)}x, budget 100 us)`,
    );
    // Real budget: < 0.10 ms per 128-frame block; test guard at 10x = 1.0 ms (AGENTS.md rule 9).
    expect(normMs).toBeLessThan(1.0);
    expect(voice.frames).toBeGreaterThanOrEqual(N * BLOCK);
  });
});

describe('audio/echo-stones — createEchoStonePlayer lazy lifecycle & ducking (#193)', () => {
  let restoreWorklet: (() => void) | null = null;
  afterEach(() => {
    restoreWorklet?.();
    restoreWorklet = null;
  });

  it('stays strictly lazy when idle and starts Web Audio only after play/preview user gesture', async () => {
    const createContext = vi.fn(() => null);
    let now = 0;
    const player = createEchoStonePlayer(undefined, {
      createContext,
      nowMs: () => now,
    });

    // Zero AudioContext allocation while idle or updating spatial before gesture.
    await player.ready;
    expect(createContext).not.toHaveBeenCalled();
    expect(player.isPlaying).toBe(false);
    expect(player.getDuckGain()).toBe(1);

    const fIdle = player.updateSpatial({ active: true, distanceM: 12, pan: -0.5, airDensity: 1 });
    expect(createContext).not.toHaveBeenCalled();
    expect(fIdle.direction).toBe('left');
    expect(fIdle.humLevel).toBeGreaterThan(0);
    expect(fIdle.duckGain).toBe(1);

    // Triggering play() invokes lazy context creation and advances synchronized ducking.
    player.play({
      timbre: 'crystal',
      cadence: 'beacon',
      seed: 42,
      patina: 0.2,
      distanceM: 5,
      pan: 0.6,
      airDensity: 1,
      gain: 1,
    });
    expect(createContext).toHaveBeenCalledTimes(1);
    expect(player.isPlaying).toBe(true);

    now += 300;
    expect(player.getDuckGain()).toBeCloseTo(ECHO_DUCK_GAIN, 4);
    expect(player.getFrame().direction).toBe('right');

    // Stop releases duckGain back to 1.0 over ECHO_DUCK_RELEASE_S.
    player.stop();
    expect(player.isPlaying).toBe(false);
    now += 700;
    expect(player.getDuckGain()).toBeCloseTo(1, 4);

    // Preview centers spatial params (distance 0, pan 0, airDensity 1).
    player.preview('reed', 'welcome', 7, 0.4);
    expect(player.isPlaying).toBe(true);
    expect(player.getFrame().direction).toBe('center');

    // Natural completion after ECHO_PLAYBACK_DURATION_S (3.8 s).
    now += 4_000;
    expect(player.isPlaying).toBe(false);

    // Idempotent dispose.
    player.dispose();
    player.dispose();
    expect(player.disposed).toBe(true);
    expect(player.getDuckGain()).toBe(1);
  });

  it('wires AudioWorkletNode lazily, isolates connect/port errors, and tears down cleanly without closing caller ctx', async () => {
    const created: {
      options: AudioWorkletNodeOptions | undefined;
      port: {
        onmessage: ((ev: MessageEvent) => void) | null;
        postMessage: ReturnType<typeof vi.fn>;
        close: ReturnType<typeof vi.fn>;
      };
      onprocessorerror: ((ev: Event) => void) | null;
      connect: ReturnType<typeof vi.fn>;
      disconnect: ReturnType<typeof vi.fn>;
    }[] = [];
    const original = globalThis.AudioWorkletNode;
    class FakeWorkletNode {
      readonly options: AudioWorkletNodeOptions | undefined;
      readonly port = {
        onmessage: null as ((ev: MessageEvent) => void) | null,
        postMessage: vi.fn(),
        close: vi.fn(),
      };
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
    const close = vi.fn(() => Promise.resolve());
    const resume = vi.fn(() => Promise.resolve());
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

    const player = createEchoStonePlayer(ctx, { volume: 0.75 });
    // Still lazy: nothing created before user gesture.
    expect(addModule).not.toHaveBeenCalled();
    expect(ctx.createGain).not.toHaveBeenCalled();

    player.play('basalt', 'farewell', 99, 0.5);
    await player.ready;

    expect(resume).toHaveBeenCalledTimes(1);
    expect(addModule).toHaveBeenCalledTimes(1);
    expect(created).toHaveLength(1);
    const node = created[0];
    expect(node?.connect).toHaveBeenCalledWith(output);
    expect(node?.options?.processorOptions).toMatchObject({
      initialTrigger: {
        timbre: 'basalt',
        cadence: 'farewell',
        seed: 99,
        patina: 0.5,
      },
    });

    // Subsequent play after worklet mount dispatches via port.postMessage.
    player.play('crystal', 'beacon', 7, 0.1);
    expect(node?.port.postMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'trigger',
        timbre: 'crystal',
        cadence: 'beacon',
        seed: 7,
        patina: 0.1,
      }),
    );

    player.setVolume(0.5);
    expect(output.gain.setTargetAtTime).toHaveBeenCalledWith(0.5, 0, 0.05);

    player.dispose();
    player.dispose();
    expect(node?.disconnect).toHaveBeenCalledTimes(1);
    expect(node?.port.close).toHaveBeenCalledTimes(1);
    expect(output.disconnect).toHaveBeenCalledTimes(1);
    // Caller-owned AudioContext must NEVER be closed by player.dispose().
    expect(close).not.toHaveBeenCalled();
  });

  it('closes lazily self-created AudioContext on dispose() and falls back to AudioBufferSourceNode if worklet is disabled', () => {
    const close = vi.fn(() => Promise.resolve());
    const startedSources: {
      start: ReturnType<typeof vi.fn>;
      stop: ReturnType<typeof vi.fn>;
      disconnect: ReturnType<typeof vi.fn>;
    }[] = [];
    const output = {
      gain: { value: 1, setTargetAtTime: vi.fn() },
      connect: vi.fn(),
      disconnect: vi.fn(),
    };
    const ctx = {
      state: 'running',
      sampleRate: 48_000,
      currentTime: 0,
      destination: {},
      createGain: vi.fn(() => output),
      createBuffer: vi.fn((channels: number, length: number) => {
        const chs = Array.from({ length: channels }, () => new Float32Array(length));
        return {
          getChannelData: (c: number) => chs[c] ?? new Float32Array(length),
        };
      }),
      createBufferSource: vi.fn(() => {
        const s = {
          buffer: null as unknown,
          onended: null as (() => void) | null,
          connect: vi.fn(),
          disconnect: vi.fn(),
          start: vi.fn(),
          stop: vi.fn(),
        };
        startedSources.push(s);
        return s;
      }),
      close,
    } as unknown as BaseAudioContext;

    const player = createEchoStonePlayer(undefined, {
      createContext: () => ctx,
      disableWorklet: true,
    });
    player.preview('crystal', 'wonder', 17, 0.15);
    expect(startedSources).toHaveLength(1);
    expect(startedSources[0]?.start).toHaveBeenCalledTimes(1);

    player.dispose();
    expect(startedSources[0]?.stop).toHaveBeenCalledTimes(1);
    expect(close).toHaveBeenCalledTimes(1);
    player.dispose();
    expect(close).toHaveBeenCalledTimes(1);
  });

  it('supports right === null rendering, low/high sample rates, zero-allocation frame reuse, and worklet error teardown', async () => {
    // Low (8 kHz) and high (96 kHz) sample rates + null right channel + internal frame reuse.
    for (const sr of [8_000, 96_000]) {
      const v = new EchoStoneVoice(sr);
      v.trigger('crystal', 'wonder', 314, 0.3);
      const left = new Float32Array(BLOCK);
      const f1 = v.render(left, null, BLOCK, { distanceM: 3, airDensity: 1, gain: 1 });
      const f2 = v.render(left, null, BLOCK, { distanceM: 3, airDensity: 1, gain: 1 });
      expect(f1).toBe(f2);
      for (let i = 0; i < BLOCK; i++) {
        const s = left[i] ?? 0;
        expect(Number.isFinite(s) && Math.abs(s) <= 1).toBe(true);
      }
      // Guard non-positive / non-finite n cleanly.
      v.render(left, null, 0, { distanceM: 3 });
      v.render(left, null, -10, { distanceM: 3 });
      v.render(left, null, Number.NaN, { distanceM: 3 });
    }

    // Worklet connect() throw tears down processor with `{ type: 'stop' }` (zero worklet leak).
    const created: {
      port: { postMessage: ReturnType<typeof vi.fn>; close: ReturnType<typeof vi.fn> };
      disconnect: ReturnType<typeof vi.fn>;
    }[] = [];
    const original = globalThis.AudioWorkletNode;
    class ThrowingConnectNode {
      readonly port = { onmessage: null, postMessage: vi.fn(), close: vi.fn() };
      onprocessorerror = null;
      connect = vi.fn(() => {
        throw new Error('connect failed');
      });
      disconnect = vi.fn();
      constructor() {
        created.push(this);
      }
    }
    (globalThis as unknown as { AudioWorkletNode: unknown }).AudioWorkletNode = ThrowingConnectNode;
    restoreWorklet = () => {
      (globalThis as unknown as { AudioWorkletNode: unknown }).AudioWorkletNode = original;
    };

    const output = {
      gain: { value: 1, setTargetAtTime: vi.fn() },
      connect: vi.fn(),
      disconnect: vi.fn(),
    };
    const ctx = {
      state: 'running',
      sampleRate: 48_000,
      currentTime: 0,
      destination: {},
      createGain: vi.fn(() => output),
      audioWorklet: { addModule: vi.fn(() => Promise.resolve()) },
    } as unknown as BaseAudioContext;

    const player = createEchoStonePlayer(ctx);
    player.play('brass', 'beacon', 7, 0.2);
    await player.ready;
    expect(created).toHaveLength(1);
    expect(created[0]?.port.postMessage).toHaveBeenCalledWith({ type: 'stop' });
    expect(created[0]?.disconnect).toHaveBeenCalledTimes(1);
    expect(output.disconnect).toHaveBeenCalledTimes(1);
    player.dispose();
  });

  it('downmixes hard-right pan on right === null, resets SVFs in vacuum, hardens setVolume, and cleans up throwing fallback src.start() (#1689)', () => {
    const calcRms = (buf: Float32Array) => {
      let s = 0;
      for (let i = 0; i < buf.length; i++) s += (buf[i] ?? 0) ** 2;
      return Math.sqrt(s / Math.max(1, buf.length));
    };

    // 1. Hard-right stone (pan = +1) rendered into a mono output (right === null) stays audible.
    const v = new EchoStoneVoice(SR);
    v.trigger('crystal', 'wonder', 99, 0.1);
    const monoOut = new Float32Array(BLOCK * 20);
    const chunk = new Float32Array(BLOCK);
    for (let b = 0; b < 20; b++) {
      v.render(chunk, null, BLOCK, { distanceM: 2, pan: 1, airDensity: 1, gain: 1, mono: false });
      monoOut.set(chunk, b * BLOCK);
    }
    expect(calcRms(monoOut)).toBeGreaterThan(0.02);

    // 2. Entering vacuum silences output and resets SVFs cleanly before returning to air.
    v.render(chunk, null, BLOCK, { distanceM: 2, pan: 0, airDensity: 0, gain: 1 });
    expect(calcRms(chunk)).toBe(0);
    v.render(chunk, null, BLOCK, { distanceM: 2, pan: 0, airDensity: 1, gain: 1 });
    for (let i = 0; i < BLOCK; i++) {
      expect(Number.isFinite(chunk[i])).toBe(true);
    }

    // 3. Fallback src.start() throw disconnects source cleanly; setVolume guards NaN currentTime and falls back to gain.value.
    const gainParam = {
      value: 0.85,
      setTargetAtTime: vi.fn((_v: number, t: number) => {
        if (t === 0) throw new Error('immutable AudioParam');
      }),
    };
    const outGain = {
      gain: gainParam,
      connect: vi.fn(),
      disconnect: vi.fn(),
    };
    const fallbackSrc = {
      buffer: null as unknown,
      onended: null as (() => void) | null,
      connect: vi.fn(),
      disconnect: vi.fn(),
      start: vi.fn(() => {
        throw new Error('start failed');
      }),
      stop: vi.fn(),
    };
    const ctx = {
      state: 'running',
      sampleRate: SR,
      currentTime: Number.NaN,
      destination: {},
      createGain: vi.fn(() => outGain),
      createBuffer: vi.fn((ch: number, len: number) => {
        const bufs = Array.from({ length: ch }, () => new Float32Array(len));
        return { getChannelData: (i: number) => bufs[i] as Float32Array };
      }),
      createBufferSource: vi.fn(() => fallbackSrc),
    } as unknown as BaseAudioContext;

    const p = createEchoStonePlayer(ctx, { disableWorklet: true });
    p.preview('brass', 'beacon', 7, 0.2);
    // Throwing start() must immediately clean up and disconnect the source.
    expect(fallbackSrc.disconnect).toHaveBeenCalledTimes(1);

    // Non-finite currentTime clamps to 0 and falls back to gain.value when setTargetAtTime throws.
    p.setVolume(0.4);
    expect(gainParam.setTargetAtTime).toHaveBeenCalledWith(0.4, 0, 0.05);
    expect(gainParam.value).toBe(0.4);

    p.dispose();
  });

  it('prevents pre-boot fadeStop/params replay race, isolates throwing createContext/nowMs, and guards nullish inputs (#2103)', async () => {
    // 1. Pre-boot play(A) -> updateSpatial(old) -> stop() -> play(B) -> updateSpatial(new) must NOT replay stale fadeStop or old params.
    let resolveAddModule!: () => void;
    const posted: unknown[] = [];
    let capturedOpts: Record<string, unknown> | undefined;
    const original = globalThis.AudioWorkletNode;
    class RecordingWorkletNode {
      readonly port = {
        onmessage: null,
        postMessage: vi.fn((m: unknown) => posted.push(m)),
        close: vi.fn(),
      };
      onprocessorerror = null;
      connect = vi.fn();
      disconnect = vi.fn();
      constructor(
        _ctx: unknown,
        _name: string,
        opts?: { processorOptions?: Record<string, unknown> },
      ) {
        capturedOpts = opts?.processorOptions;
      }
    }
    (globalThis as unknown as { AudioWorkletNode: unknown }).AudioWorkletNode =
      RecordingWorkletNode;
    restoreWorklet = () => {
      (globalThis as unknown as { AudioWorkletNode: unknown }).AudioWorkletNode = original;
    };

    const output = {
      gain: { value: 1, setTargetAtTime: vi.fn() },
      connect: vi.fn(),
      disconnect: vi.fn(),
    };
    const ctx = {
      state: 'suspended',
      sampleRate: SR,
      currentTime: 0,
      destination: {},
      resume: vi.fn(() => undefined as unknown as Promise<void>),
      close: vi.fn(() => undefined as unknown as Promise<void>),
      createGain: vi.fn(() => output),
      audioWorklet: {
        addModule: vi.fn(
          () =>
            new Promise<void>((r) => {
              resolveAddModule = r;
            }),
        ),
      },
    } as unknown as BaseAudioContext;

    const p = createEchoStonePlayer(ctx);
    p.play('crystal', 'beacon', 11, 0.1);
    p.updateSpatial({ distanceM: 40, pan: -0.8 });
    p.stop();
    p.play('basalt', 'wonder', 22, 0.7);
    p.updateSpatial({ distanceM: 5, pan: 0.6 });

    resolveAddModule();
    await p.ready;
    expect((capturedOpts?.initialTrigger as { timbre?: string } | undefined)?.timbre).toBe(
      'basalt',
    );
    expect((capturedOpts?.initialParams as { distanceM?: number } | undefined)?.distanceM).toBe(5);
    expect(posted).toEqual([]);
    p.dispose();

    // 2. Throwing createContext / nowMs and nullish inputs never throw.
    const bad = createEchoStonePlayer(null, {
      createContext: () => {
        throw new Error('blocked');
      },
      nowMs: () => {
        throw new Error('clock boom');
      },
    });
    expect(() => bad.play('crystal', 'beacon', 3, 0)).not.toThrow();
    expect(() => bad.updateSpatial(null as unknown as Record<string, never>)).not.toThrow();
    expect(bad.getFrame().duckGain).toBeGreaterThanOrEqual(0.42);
    bad.dispose();

    const voice = new EchoStoneVoice(SR);
    expect(() =>
      voice.render(
        null as unknown as Float32Array,
        null,
        BLOCK,
        null as unknown as Record<string, never>,
      ),
    ).not.toThrow();
  });

  it('guards nullish opts, negative currentTime with cancelAndHoldAtTime, mid-boot closed context, and throwing obs', async () => {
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

    try {
      const cancelAndHoldAtTime = vi.fn();
      const setTargetAtTime = vi.fn();
      const ctx = {
        state: 'running',
        sampleRate: SR,
        currentTime: -2,
        destination: {},
        createGain: () => ({
          gain: { value: 0.85, cancelAndHoldAtTime, setTargetAtTime },
          connect: vi.fn(),
          disconnect: vi.fn(),
        }),
        audioWorklet: { addModule: vi.fn(async () => {}) },
      } as unknown as BaseAudioContext;

      vi.spyOn(obs, 'event').mockImplementation(() => {
        throw new Error('obs event down');
      });
      vi.spyOn(obs, 'error').mockImplementation(() => {
        throw new Error('obs error down');
      });

      const player = createEchoStonePlayer(ctx, null);
      player.play('crystal', 'beacon', 9, 0.2);
      await player.ready;
      expect(nodesCreated).toBe(1);

      player.setVolume(0.6);
      expect(cancelAndHoldAtTime).toHaveBeenCalledWith(0);
      expect(setTargetAtTime).toHaveBeenCalledWith(0.6, 0, 0.05);
      expect(() => player.dispose()).not.toThrow();

      // Mid-boot closed context tears down cleanly without constructing AudioWorkletNode.
      let resolveAdd!: () => void;
      const disconnectOut = vi.fn();
      const closingCtx = {
        state: 'running',
        sampleRate: SR,
        currentTime: 0,
        destination: {},
        createGain: () => ({
          gain: { value: 0.85, setTargetAtTime: vi.fn() },
          connect: vi.fn(),
          disconnect: disconnectOut,
        }),
        audioWorklet: {
          addModule: () =>
            new Promise<void>((r) => {
              resolveAdd = r;
            }),
        },
      } as unknown as { state: string } & BaseAudioContext;

      const closingPlayer = createEchoStonePlayer(closingCtx, null);
      closingPlayer.play('basalt', 'wonder', 5, 0.1);
      closingCtx.state = 'closed';
      resolveAdd();
      await closingPlayer.ready;
      expect(nodesCreated).toBe(1);
      expect(disconnectOut).toHaveBeenCalledTimes(1);
      closingPlayer.dispose();
    } finally {
      vi.restoreAllMocks();
    }
  });
});

describe('audio/echo-stones — polyphonic strike() & release() (#5057)', () => {
  let restoreWorklet: (() => void) | null = null;

  afterEach(() => {
    restoreWorklet?.();
    restoreWorklet = null;
  });

  function estimateZeroCrossingHz(samples: Float32Array, startOffset: number, len: number): number {
    let crossings = 0;
    let prev = samples[startOffset] ?? 0;
    const end = Math.min(samples.length, startOffset + len);
    for (let i = startOffset + 1; i < end; i++) {
      const cur = samples[i] ?? 0;
      if ((prev <= 0 && cur > 0) || (prev >= 0 && cur < 0)) {
        crossings++;
      }
      prev = cur;
    }
    const seconds = (end - startOffset) / SR;
    return crossings / (2 * seconds);
  }

  it('synthesizes polyphonic struck notes across all timbres with patina, velocity, mono, vacuum & voice-stealing bounds', async () => {
    expect(normalizeEchoStrikeVelocity(undefined)).toBe(0.8);
    expect(normalizeEchoStrikeVelocity(0.5)).toBe(0.5);
    expect(normalizeEchoStrikeVelocity(1)).toBe(1);
    expect(normalizeEchoStrikeVelocity(90)).toBeCloseTo(90 / 127, 6);
    expect(normalizeEchoStrikeVelocity(-3)).toBe(0);
    expect(sanitizeEchoStrikeHz(Number.NaN)).toBe(0);
    expect(sanitizeEchoStrikeHz(440)).toBe(440);

    // 1. Pitched single strikes sound at target pitch and darken with patina.
    for (const timbre of ECHO_TIMBRES) {
      const bright = new EchoStoneVoice(SR);
      const aged = new EchoStoneVoice(SR);
      const id1 = bright.strike(timbre, 330, 0.9, 0, 11);
      const id2 = aged.strike(timbre, 330, 0.9, 1, 11);
      expect(id1).toBeGreaterThan(0);
      expect(id2).toBeGreaterThan(0);
      const outBright = renderBlocks(bright, { pan: 0, airDensity: 1, gain: 1 }, 60);
      const outAged = renderBlocks(aged, { pan: 0, airDensity: 1, gain: 1 }, 60);
      expect(highFreqRatio(outAged.left)).toBeLessThan(highFreqRatio(outBright.left));
      for (let i = 0; i < outBright.left.length; i++) {
        const s = outBright.left[i] ?? 0;
        expect(Number.isFinite(s) && Math.abs(s) <= 0.85).toBe(true);
      }
    }

    // Check fundamental pitch tracking via zero crossings after bright attack settles.
    const pitchVoice = new EchoStoneVoice(SR);
    pitchVoice.strike('crystal', 440, 1, 0.9, 7);
    const pitchBuf = renderBlocks(pitchVoice, { pan: 0, airDensity: 1, gain: 1 }, 120);
    const estHz = estimateZeroCrossingHz(pitchBuf.left, 4800, 9600);
    expect(estHz).toBeGreaterThan(390);
    expect(estHz).toBeLessThan(490);

    // 2. Polyphonic chord + release damps cleanly to idle and honors mono / vacuum.
    const poly = new EchoStoneVoice(SR);
    const n1 = poly.strike('brass', 261.63, 0.4, 0.2, 1);
    const n2 = poly.strike('brass', 329.63, 0.9, 0.2, 2);
    const n3 = poly.strike('brass', 392.0, 0.9, 0.2, 3);
    expect(poly.activeStrikeCount).toBe(3);

    const monoBlock = renderBlocks(poly, { pan: 0.9, airDensity: 1, mono: true, gain: 1 }, 16);
    for (let i = 0; i < monoBlock.left.length; i++) {
      expect(monoBlock.left[i]).toBe(monoBlock.right[i]);
    }

    expect(poly.releaseStrike(n1)).toBe(true);
    expect(poly.releaseStrike(n1)).toBe(false);
    expect(poly.releaseStrike(n2)).toBe(true);
    expect(poly.releaseStrike(n3)).toBe(true);
    renderBlocks(poly, { pan: 0, airDensity: 1, gain: 1 }, 100);
    expect(poly.activeStrikeCount).toBe(0);

    // Vacuum zeroes output cleanly even with active strike.
    poly.strike('reed', 440, 1, 0, 5);
    const vac = renderBlocks(poly, { pan: 0, airDensity: 0, gain: 1 }, 10);
    for (let i = 0; i < vac.left.length; i++) {
      expect(vac.left[i]).toBe(0);
      expect(vac.right[i]).toBe(0);
    }

    // 3. Voice stealing caps strictly at ECHO_STRIKE_MAX_VOICES (16).
    const full = new EchoStoneVoice(SR);
    for (let k = 0; k < ECHO_STRIKE_MAX_VOICES + 6; k++) {
      full.strike('crystal', 220 + k * 25, 0.85, 0.1, k + 1);
    }
    expect(full.activeStrikeCount).toBe(ECHO_STRIKE_MAX_VOICES);

    // 4. Simultaneous cadence + 4-note chord meets Rule-9 128-frame audio block budget (< 1000 us / 2666 us real).
    full.reset();
    full.trigger('crystal', 'wonder', 42, 0.1);
    full.strike('crystal', 261.63, 0.85, 0.1, 1);
    full.strike('crystal', 329.63, 0.85, 0.1, 2);
    full.strike('crystal', 392.0, 0.85, 0.1, 3);
    full.strike('crystal', 523.25, 0.85, 0.1, 4);
    const bL = new Float32Array(BLOCK);
    const bR = new Float32Array(BLOCK);
    const m = await measureBudget(
      () => {
        full.render(bL, bR, BLOCK, { active: true, distanceM: 4, pan: 0, airDensity: 1, gain: 1 });
      },
      { rounds: 8, warmups: 2, pauseMs: 2 },
    );
    expect(m.normalisedMs).toBeLessThan(1.5);
  });

  it('prewarms AudioWorklet, sends strikes synchronously when warm, queues pre-boot strikes, and supports fallback release', async () => {
    const posted: unknown[] = [];
    let capturedOpts: Record<string, unknown> | undefined;
    const original = globalThis.AudioWorkletNode;
    class RecordingWorkletNode {
      readonly port = {
        onmessage: null,
        postMessage: vi.fn((m: unknown) => posted.push(m)),
        close: vi.fn(),
      };
      onprocessorerror = null;
      connect = vi.fn();
      disconnect = vi.fn();
      constructor(
        _ctx: unknown,
        _name: string,
        opts?: { processorOptions?: Record<string, unknown> },
      ) {
        capturedOpts = opts?.processorOptions;
      }
    }
    (globalThis as unknown as { AudioWorkletNode: unknown }).AudioWorkletNode =
      RecordingWorkletNode;
    restoreWorklet = () => {
      (globalThis as unknown as { AudioWorkletNode: unknown }).AudioWorkletNode = original;
    };

    const output = {
      gain: { value: 1, setTargetAtTime: vi.fn() },
      connect: vi.fn(),
      disconnect: vi.fn(),
    };
    const ctx = {
      state: 'running',
      sampleRate: SR,
      currentTime: 0,
      baseLatency: 0.004,
      outputLatency: 0.006,
      destination: {},
      createGain: vi.fn(() => output),
      audioWorklet: { addModule: vi.fn(() => Promise.resolve()) },
    } as unknown as BaseAudioContext;

    // 1. Pre-warmed player sends strike & release synchronously over port with zero addModule delay.
    const warm = createEchoStonePlayer(ctx);
    await warm.warmup();
    expect(warm.getOutputLatencyMs()).toBeCloseTo((0.004 + 0.006 + 128 / SR) * 1000, 3);
    const h1 = warm.strike({ timbre: 'brass', hz: 440, velocity: 0.75 });
    expect(h1.active).toBe(true);
    expect(warm.activeStrikeCount).toBe(1);
    expect(posted.some((m) => (m as { type?: string }).type === 'strike')).toBe(true);
    h1.release();
    h1.release();
    expect(h1.active).toBe(false);
    expect(warm.activeStrikeCount).toBe(0);
    expect(posted.some((m) => (m as { type?: string; noteId?: number }).noteId === h1.id)).toBe(
      true,
    );
    warm.dispose();

    // 2. Cold-start strikes queue into processorOptions.initialStrikes cleanly.
    const cold = createEchoStonePlayer(ctx);
    const c1 = cold.strike({ timbre: 'crystal', hz: 330, velocity: 90 });
    await cold.ready;
    expect(
      (
        capturedOpts?.initialStrikes as Array<{ noteId: number; hz: number; velocity: number }>
      )?.[0],
    ).toMatchObject({ noteId: c1.id, hz: 330, velocity: 90 / 127 });
    cold.dispose();

    // 3. Fallback buffer polyphony cleans up on individual release().
    const fbSources: Array<{
      stop: ReturnType<typeof vi.fn>;
      disconnect: ReturnType<typeof vi.fn>;
    }> = [];
    const fbCtx = {
      state: 'running',
      sampleRate: SR,
      currentTime: 0,
      destination: {},
      createGain: () => output,
      createBuffer: (ch: number, len: number) => {
        const bufs = Array.from({ length: ch }, () => new Float32Array(len));
        return { getChannelData: (i: number) => bufs[i] as Float32Array };
      },
      createBufferSource: () => {
        const src = {
          buffer: null as unknown,
          onended: null,
          connect: vi.fn(),
          disconnect: vi.fn(),
          start: vi.fn(),
          stop: vi.fn(),
        };
        fbSources.push(src);
        return src;
      },
    } as unknown as BaseAudioContext;
    const fb = createEchoStonePlayer(fbCtx, { disableWorklet: true });
    const f1 = fb.strike({ timbre: 'reed', hz: 261.63, velocity: 0.8 });
    const f2 = fb.strike({ timbre: 'reed', hz: 329.63, velocity: 0.8 });
    expect(fbSources).toHaveLength(2);
    expect(fb.activeStrikeCount).toBe(2);
    f1.release();
    expect(fbSources[0]?.stop).toHaveBeenCalledTimes(1);
    expect(fbSources[1]?.stop).toHaveBeenCalledTimes(0);
    expect(fb.activeStrikeCount).toBe(1);
    f2.release();
    expect(fbSources[1]?.stop).toHaveBeenCalledTimes(1);
    fb.dispose();
  });
});
