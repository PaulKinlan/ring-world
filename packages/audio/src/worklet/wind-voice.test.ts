import { describe, expect, it } from 'vitest';
import { WindVoice } from './wind-voice.ts';

const RATE = 48000;
const BLOCK = 128;

/** Renders `seconds` at a strength, then measures the last second: level and brightness. */
function measure(strength: number, seconds = 3) {
  const v = new WindVoice(RATE, strength);
  const l = new Float32Array(BLOCK);
  const r = new Float32Array(BLOCK);
  const blocks = Math.round((seconds * RATE) / BLOCK);
  const tail = Math.round(RATE / BLOCK);
  let sum = 0;
  let n = 0;
  let crossings = 0;
  let prev = 0;
  let peak = 0;
  let lr = 0;
  for (let b = 0; b < blocks; b++) {
    v.render(l, r, BLOCK, strength);
    if (b < blocks - tail) continue;
    for (let i = 0; i < BLOCK; i++) {
      const x = l[i] as number;
      sum += x * x;
      lr += x * (r[i] as number);
      if (x >= 0 !== prev >= 0) crossings++;
      prev = x;
      peak = Math.max(peak, Math.abs(x));
      n++;
    }
  }
  return { rms: Math.sqrt(sum / n), crossingsPerS: crossings, peak, corr: lr / sum };
}

describe('WindVoice', () => {
  it('makes sound that is finite and never clips', () => {
    for (const s of [0, 0.35, 1]) {
      const m = measure(s);
      expect(m.rms).toBeGreaterThan(0);
      expect(Number.isFinite(m.rms)).toBe(true);
      expect(m.peak).toBeLessThan(1);
    }
  });

  it('is louder and brighter in strong wind', () => {
    const calm = measure(0.1);
    const gale = measure(1);
    expect(gale.rms).toBeGreaterThan(calm.rms * 3);
    expect(gale.crossingsPerS).toBeGreaterThan(calm.crossingsPerS * 1.5);
  });

  it('has left and right channels that differ (stereo width)', () => {
    expect(Math.abs(measure(0.5).corr)).toBeLessThan(0.2);
  });

  it('moves toward a new strength smoothly, not at once', () => {
    const v = new WindVoice(RATE, 0);
    const l = new Float32Array(BLOCK);
    v.render(l, null, BLOCK, 1);
    expect(v.strength).toBeGreaterThan(0);
    expect(v.strength).toBeLessThan(0.05);
    for (let i = 0; i < Math.round((2 * RATE) / BLOCK); i++) v.render(l, null, BLOCK, 1);
    expect(v.strength).toBeGreaterThan(0.95);
  });

  it('is deterministic for a seed', () => {
    const a = new WindVoice(RATE, 0.5, 1234);
    const b = new WindVoice(RATE, 0.5, 1234);
    const la = new Float32Array(BLOCK);
    const lb = new Float32Array(BLOCK);
    a.render(la, null, BLOCK, 0.5);
    b.render(lb, null, BLOCK, 0.5);
    expect(Array.from(la)).toEqual(Array.from(lb));
  });

  it('guards non-finite sampleRate, initialStrength, and target without poisoning SVF state (#616)', () => {
    const v = new WindVoice(Number.NaN, Number.NaN);
    expect(v.sampleRate).toBe(48_000);
    expect(v.strength).toBe(0);
    const l = new Float32Array(BLOCK);
    const r = new Float32Array(BLOCK);
    v.render(l, r, BLOCK, Number.NaN);
    v.render(l, r, BLOCK, Number.POSITIVE_INFINITY);
    v.render(l, r, BLOCK, -5);
    v.render(l, r, BLOCK, 0.6);
    expect(Number.isFinite(v.strength)).toBe(true);
    for (let i = 0; i < BLOCK; i++) {
      expect(Number.isFinite(l[i])).toBe(true);
      expect(Number.isFinite(r[i])).toBe(true);
    }
  });

  it('guards non-finite, non-positive, and oversized frame counts in render (#820)', () => {
    const v = new WindVoice(RATE, 0.5);
    const l = new Float32Array(16);
    const r = new Float32Array(8);
    for (const badN of [0, -10, Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
      v.render(l, r, badN, 0.5);
      expect(v.frames).toBe(0);
    }
    v.render(l, r, 128, 0.5);
    expect(v.frames).toBe(8);
    for (let i = 0; i < 8; i++) {
      expect(Number.isFinite(l[i])).toBe(true);
      expect(Number.isFinite(r[i])).toBe(true);
    }
    expect(l[8]).toBe(0);
  });

  it('guards nullish left buffer and non-finite gust arguments', () => {
    const v = new WindVoice(RATE, 0.5);
    expect(() => v.render(null as unknown as Float32Array, null, BLOCK, 0.5)).not.toThrow();
    expect(v.frames).toBe(0);
    expect(Number.isFinite(v.gust(Number.NaN, Number.NaN))).toBe(true);
    expect(Number.isFinite(v.gust(Number.POSITIVE_INFINITY, 10))).toBe(true);
  });
});
