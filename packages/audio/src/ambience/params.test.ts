import { describe, expect, it } from 'vitest';
import {
  airDensityScale,
  computeAmbienceTargets,
  DEFAULT_AMBIENCE_PARAMS,
  emptyAmbienceParams,
  emptyAmbienceTargets,
  ringSeedToAudioSeed,
  sanitizeAmbienceParams,
} from './params.ts';
import {
  AMBIENCE_SNAPSHOT_BYTES,
  ambienceViews,
  createAmbienceBuffer,
  readAmbienceParams,
  readAmbienceSeq,
  writeAmbienceParams,
} from './shared.ts';

describe('ambience params', () => {
  it('sanitizes out-of-range, NaN, and Infinity values safely', () => {
    const out = emptyAmbienceParams();
    sanitizeAmbienceParams(
      {
        shelter: 5,
        waterProximity: Number.NaN,
        waterFlow: -3,
        waterPan: Number.POSITIVE_INFINITY,
        airDensity: 99,
        airThicknessM: Number.NEGATIVE_INFINITY,
        submerged: 0.5,
        windGain: 10,
        waterGain: -1,
        mono: true,
      },
      out,
    );
    expect(out.shelter).toBe(1);
    expect(out.waterProximity).toBe(DEFAULT_AMBIENCE_PARAMS.waterProximity);
    expect(out.waterFlow).toBe(0);
    expect(out.waterPan).toBe(DEFAULT_AMBIENCE_PARAMS.waterPan);
    expect(out.airDensity).toBe(4);
    expect(out.airThicknessM).toBe(DEFAULT_AMBIENCE_PARAMS.airThicknessM);
    expect(out.submerged).toBe(0.5);
    expect(out.windGain).toBe(2);
    expect(out.waterGain).toBe(0);
    expect(out.mono).toBe(true);
  });

  it('fades airDensityScale smoothly with height and reaches exact 0 in vacuum or above air lid', () => {
    expect(airDensityScale(0, 100, 30_000)).toBe(0);
    expect(airDensityScale(-1, 100, 30_000)).toBe(0);
    expect(airDensityScale(1, 100, 0)).toBe(0);
    expect(airDensityScale(1, 30_000, 30_000)).toBe(0);
    expect(airDensityScale(1, 45_000, 30_000)).toBe(0);

    const sea = airDensityScale(1, 0, 30_000);
    const mid = airDensityScale(1, 8_000, 30_000);
    const high = airDensityScale(1, 22_000, 30_000);
    const thin = airDensityScale(0.25, 0, 30_000);
    expect(sea).toBe(1);
    expect(mid).toBeLessThan(sea);
    expect(high).toBeLessThan(mid);
    expect(high).toBeGreaterThan(0);
    expect(thin).toBeCloseTo(0.5, 6);
  });

  it('reduces wind gain and cutoff under shelter and lowers master cutoff when submerged', () => {
    const open = emptyAmbienceTargets();
    const sheltered = emptyAmbienceTargets();
    const underwater = emptyAmbienceTargets();
    const p = emptyAmbienceParams();

    computeAmbienceTargets(300, 15, p, open);
    p.shelter = 1;
    computeAmbienceTargets(300, 15, p, sheltered);
    p.shelter = 0;
    p.submerged = 1;
    computeAmbienceTargets(300, 15, p, underwater);

    expect(sheltered.windBodyGain).toBeLessThan(open.windBodyGain * 0.25);
    expect(sheltered.windBodyCutoffHz).toBeLessThan(open.windBodyCutoffHz * 0.4);
    expect(sheltered.windWhistleGain).toBeLessThan(open.windWhistleGain * 0.1);
    expect(underwater.masterCutoffHz).toBeCloseTo(280, 1);
    expect(open.masterCutoffHz).toBeCloseTo(12_000, 1);
  });

  it('uses constant-power stereo panning for water and collapses evenly in mono', () => {
    const p = emptyAmbienceParams();
    p.waterProximity = 0.8;
    p.waterFlow = 0.5;
    const left = emptyAmbienceTargets();
    const center = emptyAmbienceTargets();
    const right = emptyAmbienceTargets();
    const mono = emptyAmbienceTargets();

    p.waterPan = -1;
    computeAmbienceTargets(0, 0, p, left);
    p.waterPan = 0;
    computeAmbienceTargets(0, 0, p, center);
    p.waterPan = 1;
    computeAmbienceTargets(0, 0, p, right);
    p.mono = true;
    computeAmbienceTargets(0, 0, p, mono);

    const pwr = (t: typeof left) => t.waterGainL * t.waterGainL + t.waterGainR * t.waterGainR;
    expect(left.waterGainL).toBeGreaterThan(0.05);
    expect(left.waterGainR).toBeCloseTo(0, 6);
    expect(right.waterGainR).toBeGreaterThan(0.05);
    expect(right.waterGainL).toBeCloseTo(0, 6);
    expect(pwr(left)).toBeCloseTo(pwr(center), 6);
    expect(pwr(right)).toBeCloseTo(pwr(center), 6);
    expect(mono.waterGainL).toBeCloseTo(mono.waterGainR, 6);
    expect(pwr(mono)).toBeCloseTo(pwr(center), 6);
  });

  it('silences water and wind in vacuum when above surface, and retains deterministic non-zero seeds', () => {
    const p = emptyAmbienceParams();
    p.airDensity = 0;
    p.waterProximity = 1;
    const t = emptyAmbienceTargets();
    computeAmbienceTargets(10, 20, p, t);
    expect(t.windBodyGain).toBe(0);
    expect(t.windWhistleGain).toBe(0);
    expect(t.waterGainL).toBe(0);
    expect(t.waterGainR).toBe(0);

    expect(ringSeedToAudioSeed(0n)).not.toBe(0);
    expect(ringSeedToAudioSeed(0x4152435741524401n)).toBe(ringSeedToAudioSeed(0x4152435741524401n));
    expect(ringSeedToAudioSeed(0x4152435741524401n)).not.toBe(
      ringSeedToAudioSeed(0x4152435741524402n),
    );
  });

  it('keeps the flight whistle broad and below the piercing range', () => {
    const t = emptyAmbienceTargets();
    computeAmbienceTargets(0, 100, emptyAmbienceParams(), t, 1);
    expect(t.windWhistleGain).toBeGreaterThan(0);
    expect(t.windWhistleGain).toBeLessThan(0.07);
    expect(t.windWhistleQ).toBeLessThanOrEqual(1.2);
    expect(t.windWhistleCutoffHz).toBeLessThan(1800);
  });

  it('preserves thin-air altitude attenuation when windStrengthOverride is active', () => {
    const p = emptyAmbienceParams();
    const low = emptyAmbienceTargets();
    const high = emptyAmbienceTargets();
    const top = emptyAmbienceTargets();
    computeAmbienceTargets(0, 0, p, low, 1);
    computeAmbienceTargets(15_000, 0, p, high, 1);
    computeAmbienceTargets(30_000, 0, p, top, 1);
    expect(high.windBodyGain).toBeCloseTo(low.windBodyGain * airDensityScale(1, 15_000, 30_000), 6);
    expect(top.windBodyGain).toBe(0);
    expect(top.windWhistleGain).toBe(0);
  });

  it('round-trips AmbienceParams through the lock-free seqlock buffer and skips uncommitted/odd state', () => {
    const { buffer, views } = createAmbienceBuffer();
    expect(buffer.byteLength).toBe(AMBIENCE_SNAPSHOT_BYTES);
    const dst = emptyAmbienceParams();
    expect(readAmbienceParams(views, dst)).toBe(false);

    const src = emptyAmbienceParams();
    src.shelter = 0.65;
    src.waterProximity = 0.9;
    src.waterFlow = 0.35;
    src.waterPan = -0.5;
    src.airDensity = 0.75;
    src.airThicknessM = 25_000;
    src.submerged = 0.25;
    src.windGain = 0.8;
    src.waterGain = 1.25;
    src.mono = true;

    writeAmbienceParams(views, src);
    expect(readAmbienceParams(views, dst)).toBe(true);
    expect(dst.shelter).toBeCloseTo(0.65, 5);
    expect(dst.waterProximity).toBeCloseTo(0.9, 5);
    expect(dst.waterFlow).toBeCloseTo(0.35, 5);
    expect(dst.waterPan).toBeCloseTo(-0.5, 5);
    expect(dst.airDensity).toBeCloseTo(0.75, 5);
    expect(dst.airThicknessM).toBeCloseTo(25_000, 3);
    expect(dst.submerged).toBeCloseTo(0.25, 5);
    expect(dst.windGain).toBeCloseTo(0.8, 5);
    expect(dst.waterGain).toBeCloseTo(1.25, 5);
    expect(dst.mono).toBe(true);

    // Odd sequence number represents an in-flight writer: reader returns false without mutating dst.
    const raw = ambienceViews(new ArrayBuffer(AMBIENCE_SNAPSHOT_BYTES));
    expect(readAmbienceSeq(raw)).toBe(0);
    raw.i32[0] = 3;
    expect(readAmbienceSeq(raw)).toBe(3);
    expect(readAmbienceParams(raw, dst, 4)).toBe(false);
    expect(dst.shelter).toBeCloseTo(0.65, 5);

    const sabViews = ambienceViews(new SharedArrayBuffer(AMBIENCE_SNAPSHOT_BYTES));
    expect(readAmbienceSeq(sabViews)).toBe(0);
    writeAmbienceParams(sabViews, src);
    expect(readAmbienceSeq(sabViews)).toBe(2);
  });

  it('guards nullish input, patch, and params in sanitizeAmbienceParams, mergeAmbienceParams, and computeAmbienceTargets', () => {
    const out = emptyAmbienceParams();
    out.shelter = 0.8;
    sanitizeAmbienceParams(null as unknown as Partial<typeof out>, out);
    expect(out.shelter).toBe(DEFAULT_AMBIENCE_PARAMS.shelter);

    const targets = emptyAmbienceTargets();
    expect(() =>
      computeAmbienceTargets(100, 10, null as unknown as typeof out, targets),
    ).not.toThrow();
    expect(Number.isFinite(targets.windBodyGain)).toBe(true);
    expect(targets.windBodyGain).toBeGreaterThan(0);

    expect(() => ambienceViews(null as unknown as ArrayBuffer)).toThrow(RangeError);
    const { views } = createAmbienceBuffer();
    expect(readAmbienceParams(views, out, 0)).toBe(false);
    expect(readAmbienceParams(views, out, Number.NaN)).toBe(false);
    expect(readAmbienceParams(null as unknown as typeof views, out)).toBe(false);
    expect(readAmbienceSeq(null as unknown as typeof views)).toBe(0);
    expect(() => writeAmbienceParams(null as unknown as typeof views, out)).not.toThrow();
    // Truncated views never throw RangeError, and huge maxTries is safely capped.
    const shortViews = { i32: new Int32Array(0), f32: new Float32Array(0) };
    expect(readAmbienceSeq(shortViews)).toBe(0);
    expect(() => writeAmbienceParams(shortViews, out)).not.toThrow();
    expect(readAmbienceParams(shortViews, out)).toBe(false);
    views.i32[0] = 1;
    expect(readAmbienceParams(views, out, 1e9)).toBe(false);

    // Non-finite +Infinity speedMps must not spike whistle drive/Q; hard waterPan=±1 zeroes opposite ear cleanly.
    const infTargets = emptyAmbienceTargets();
    const zeroSpeedTargets = emptyAmbienceTargets();
    const hardRight = { ...DEFAULT_AMBIENCE_PARAMS, waterProximity: 1, waterPan: 1 };
    computeAmbienceTargets(10, Number.POSITIVE_INFINITY, hardRight, infTargets);
    computeAmbienceTargets(10, 0, hardRight, zeroSpeedTargets);
    expect(infTargets.windWhistleGain).toBe(zeroSpeedTargets.windWhistleGain);
    expect(infTargets.windWhistleQ).toBe(zeroSpeedTargets.windWhistleQ);
    expect(infTargets.waterGainL).toBe(0);
    expect(infTargets.waterGainR).toBeGreaterThan(0);
  });
});
