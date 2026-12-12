// Deterministic 48 kHz PCM loudness, dynamic-range ceiling, and click-continuity audit across
// all default-on procedural synthesis voices (`#5273`, `Refs #5231`).
import { describe, expect, it } from 'vitest';
import { emptyAmbienceParams } from './ambience/params.ts';
import { AmbienceVoice } from './ambience/voice.ts';
import { DEFAULT_CRAFT_VOLUME } from './craft/player.ts';
import { emptyCraftAudioParams } from './craft/types.ts';
import { CraftAudioVoice } from './craft/voice.ts';
import { DEFAULT_FAUNA_VOLUME } from './fauna/player.ts';
import { emptyFaunaAudioParams } from './fauna/types.ts';
import { FaunaVoice } from './fauna/voice.ts';
import { DEFAULT_FOOTSTEP_VOLUME } from './footsteps/start.ts';
import { emptyFootstepParams } from './footsteps/types.ts';
import { FootstepVoice } from './footsteps/voice.ts';
import { emptySoundscapeParams } from './soundscape/params.ts';
import { SoundscapeVoice } from './soundscape/voice.ts';
import { emptyStingParams } from './stings/types.ts';
import { renderStingToBuffers } from './stings/voice.ts';
import { DEFAULT_WEATHER_VOLUME } from './weather/start.ts';
import { emptyWeatherParams } from './weather/types.ts';
import { WeatherVoice } from './weather/voice.ts';

const SR = 48_000;
const BLOCK = 128;

interface PcmStats {
  readonly rms: number;
  readonly rmsDbfs: number;
  readonly peak: number;
  readonly peakDbfs: number;
  readonly maxDelta: number;
  readonly nonFinite: number;
}

function toDbfs(v: number): number {
  return v > 1e-9 ? 20 * Math.log10(v) : Number.NEGATIVE_INFINITY;
}

function measureVoice(
  gain: number,
  blocks: number,
  renderBlock: (l: Float32Array, r: Float32Array, blockIdx: number) => void,
): PcmStats {
  const outL = new Float32Array(BLOCK);
  const outR = new Float32Array(BLOCK);
  let sumSq = 0;
  let count = 0;
  let peak = 0;
  let maxDelta = 0;
  let prevL = 0;
  let prevR = 0;
  let nonFinite = 0;

  for (let b = 0; b < blocks; b++) {
    outL.fill(0);
    outR.fill(0);
    renderBlock(outL, outR, b);
    for (let i = 0; i < BLOCK; i++) {
      const l = (outL[i] ?? 0) * gain;
      const r = (outR[i] ?? 0) * gain;
      if (!Number.isFinite(l) || !Number.isFinite(r)) {
        nonFinite++;
        continue;
      }
      sumSq += l * l + r * r;
      count += 2;
      const al = Math.abs(l);
      const ar = Math.abs(r);
      if (al > peak) peak = al;
      if (ar > peak) peak = ar;
      if (b > 0 || i > 0) {
        const dl = Math.abs(l - prevL);
        const dr = Math.abs(r - prevR);
        if (dl > maxDelta) maxDelta = dl;
        if (dr > maxDelta) maxDelta = dr;
      }
      prevL = l;
      prevR = r;
    }
  }

  const rms = count > 0 ? Math.sqrt(sumSq / count) : 0;
  return {
    rms,
    rmsDbfs: toDbfs(rms),
    peak,
    peakDbfs: toDbfs(peak),
    maxDelta,
    nonFinite,
  };
}

describe('audio mix & dynamic-range audit (#5273, Refs #5231)', () => {
  it('keeps calmed standalone default master volumes balanced with #5231 ambient beds', () => {
    expect(DEFAULT_WEATHER_VOLUME).toBeGreaterThan(0);
    expect(DEFAULT_WEATHER_VOLUME).toBeLessThanOrEqual(0.28);
    expect(DEFAULT_FAUNA_VOLUME).toBeGreaterThan(0);
    expect(DEFAULT_FAUNA_VOLUME).toBeLessThanOrEqual(0.28);
    expect(DEFAULT_CRAFT_VOLUME).toBeGreaterThan(0);
    expect(DEFAULT_CRAFT_VOLUME).toBeLessThanOrEqual(0.32);
    expect(DEFAULT_FOOTSTEP_VOLUME).toBeGreaterThan(0);
    expect(DEFAULT_FOOTSTEP_VOLUME).toBeLessThanOrEqual(0.32);
  });

  it('keeps weather rain, thunder, fauna, craft, and footsteps finite, click-free, and well under -18 dBFS peak at default gains', () => {
    const ambience = new AmbienceVoice(SR, 12345);
    const ambParams = { ...emptyAmbienceParams(), airDensity: 1, waterProximity: 0.5 };
    const ambStats = measureVoice(0.16, 400, (l, r) =>
      ambience.render(l, r, BLOCK, 20, 12, ambParams),
    );
    expect(ambStats.nonFinite).toBe(0);
    expect(ambStats.peakDbfs).toBeLessThan(-30);

    const soundscape = new SoundscapeVoice(SR, 12345);
    const ssParams = { ...emptySoundscapeParams(), airDensity: 1, windGain: 0.8, waterGain: 0.6 };
    const ssStats = measureVoice(0.18, 400, (l, r) =>
      soundscape.render(l, r, BLOCK, 20, 12, ssParams),
    );
    expect(ssStats.nonFinite).toBe(0);
    expect(ssStats.peakDbfs).toBeLessThan(-30);

    const weather = new WeatherVoice(SR, 12345);
    const wParams = {
      ...emptyWeatherParams(),
      rainIntensity: 1,
      rainGain: 1,
      thunderGain: 1,
      airDensity: 1,
    };
    weather.scheduleStrike(120, 0.2, 0.95);
    const wStats = measureVoice(DEFAULT_WEATHER_VOLUME, 900, (l, r) =>
      weather.render(l, r, BLOCK, wParams),
    );
    expect(wStats.nonFinite).toBe(0);
    expect(wStats.rmsDbfs).toBeGreaterThan(-52);
    expect(wStats.rmsDbfs).toBeLessThan(-35);
    expect(wStats.peakDbfs).toBeLessThan(-20);
    expect(wStats.maxDelta).toBeLessThan(0.06);

    const fParams = {
      ...emptyFaunaAudioParams(),
      ecologyHealth: 0.9,
      birdScore: 0.9,
      insectScore: 0.8,
      gliderCount: 4,
      grazerCount: 6,
      daylight: 0.85,
      airDensity: 1,
      faunaGain: 1,
    };
    const fauna = new FaunaVoice(SR, 12345, fParams);
    const fStats = measureVoice(DEFAULT_FAUNA_VOLUME, 500, (l, r, b) => {
      if (b === 10) fauna.triggerCall('bird', 0.2, 0.9);
      if (b === 140) fauna.triggerCall('glider', -0.3, 0.9);
      if (b === 280) fauna.triggerCall('herd', 0.1, 0.9);
      fauna.render(l, r, BLOCK, fParams);
    });
    expect(fStats.nonFinite).toBe(0);
    expect(fStats.rmsDbfs).toBeGreaterThan(-50);
    expect(fStats.rmsDbfs).toBeLessThan(-34);
    expect(fStats.peakDbfs).toBeLessThan(-20);
    expect(fStats.maxDelta).toBeLessThan(0.05);

    const craft = new CraftAudioVoice(SR);
    const cStats = measureVoice(DEFAULT_CRAFT_VOLUME, 400, (l, r, b) => {
      const p =
        b < 20
          ? { ...emptyCraftAudioParams(), tier: 'none' as const, mounted: false }
          : {
              ...emptyCraftAudioParams(),
              tier: 'ship' as const,
              mounted: true,
              speedMps: 500,
              airDensity: 1,
              gain: 1,
              boostActive: true,
            };
      craft.render(l, r, BLOCK, p);
    });
    expect(cStats.nonFinite).toBe(0);
    expect(cStats.rmsDbfs).toBeGreaterThan(-42);
    expect(cStats.rmsDbfs).toBeLessThan(-28);
    expect(cStats.peakDbfs).toBeLessThan(-19);
    expect(cStats.maxDelta).toBeLessThan(0.05);

    const steps = new FootstepVoice(SR, 12345);
    const fsParams = { ...emptyFootstepParams(), airDensity: 1, gain: 1 };
    const fsStats = measureVoice(DEFAULT_FOOTSTEP_VOLUME, 450, (l, r, b) => {
      if (b === 10 || b === 180) steps.trigger('rock', 'step', 0.85, 0);
      if (b === 320) steps.trigger('rock', 'land', 1, 0);
      steps.render(l, r, BLOCK, fsParams);
    });
    expect(fsStats.nonFinite).toBe(0);
    expect(fsStats.peakDbfs).toBeLessThan(-20);
    expect(fsStats.maxDelta).toBeLessThan(0.05);
  });

  it('keeps calmed sting UI clicks and discovery fanfares crisp without startling spikes', () => {
    for (const [kind, uiGain, musicGain, maxPeakDb] of [
      ['ui-click', 0.3, 0.28, -20],
      ['waypoint-lock', 0.3, 0.28, -19],
      ['discovery', 0.3, 0.28, -18],
    ] as const) {
      const buf = renderStingToBuffers(kind, SR, {
        ...emptyStingParams(),
        uiGain,
        musicGain,
      });
      let peak = 0;
      let maxDelta = 0;
      let prev = 0;
      for (let i = 0; i < buf.left.length; i++) {
        const s = buf.left[i] ?? 0;
        expect(Number.isFinite(s)).toBe(true);
        const a = Math.abs(s);
        if (a > peak) peak = a;
        if (i > 0) {
          const d = Math.abs(s - prev);
          if (d > maxDelta) maxDelta = d;
        }
        prev = s;
      }
      expect(peak).toBeGreaterThan(0.005);
      expect(toDbfs(peak)).toBeLessThan(maxPeakDb);
      expect(maxDelta).toBeLessThan(0.04);
    }
  });
});
