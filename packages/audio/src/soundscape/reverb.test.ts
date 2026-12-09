import { afterEach, describe, expect, it } from 'vitest';
import { flushDenormal, TptSvf } from './dsp.ts';
import { CAVE_REVERB_MAX_BYTES, CAVE_REVERB_MAX_DELAY_S, CaveReverb } from './reverb.ts';
import { isCaveReverbWasmActive, setCaveReverbWasmDisabledForTest } from './wasm/index.ts';

const RATE = 48_000;

function rms(buf: Float32Array, start = 0, end = buf.length): number {
  let sum = 0;
  const count = Math.max(1, end - start);
  for (let i = start; i < end; i++) {
    const v = buf[i] ?? 0;
    sum += v * v;
  }
  return Math.sqrt(sum / count);
}

describe('CaveReverb', () => {
  afterEach(() => {
    setCaveReverbWasmDisabledForTest(false);
  });

  it('pre-allocates delay lines within budget (< 64 KB) and caps maximum delay <= 80 ms', () => {
    for (const rate of [44_100, 48_000, 96_000, 192_000]) {
      const rev = new CaveReverb(rate);
      expect(rev.memoryBytes).toBeLessThan(CAVE_REVERB_MAX_BYTES);
      for (const d of rev.delaySamples) {
        expect(d / rev.sampleRate).toBeLessThanOrEqual(CAVE_REVERB_MAX_DELAY_S + 1e-6);
      }
    }
    const fallback = new CaveReverb(Number.NaN);
    expect(fallback.sampleRate).toBe(48_000);
    expect(fallback.memoryBytes).toBeLessThan(CAVE_REVERB_MAX_BYTES);
  });

  it('decays finite impulse responses stably and lengthens RT60 monotonically with caveDepth', () => {
    const tails: number[] = [];
    for (const caveDepth of [0, 0.5, 1]) {
      const rev = new CaveReverb(RATE);
      const total = RATE * 2;
      const left = new Float32Array(total);
      const right = new Float32Array(total);
      left[0] = 0.8;
      right[0] = 0.8;

      rev.processBlock(left, right, total, 1, caveDepth, false);

      let peak = 0;
      for (let i = 0; i < total; i++) {
        const lv = left[i] ?? 0;
        const rv = right[i] ?? 0;
        expect(Number.isFinite(lv) && Number.isFinite(rv)).toBe(true);
        peak = Math.max(peak, Math.abs(lv), Math.abs(rv));
      }
      expect(peak).toBeLessThanOrEqual(1);

      const early = rms(left, Math.floor(RATE * 0.05), Math.floor(RATE * 0.2));
      const late = rms(left, Math.floor(RATE * 0.8), Math.floor(RATE * 1.4));
      expect(early).toBeGreaterThan(late);
      expect(late).toBeGreaterThan(0);
      tails.push(late);
    }

    expect(tails[1]).toBeGreaterThan(tails[0] ?? 0);
    expect(tails[2]).toBeGreaterThan(tails[1] ?? 0);
  });

  it('flushes subnormal tail samples cleanly to exact 0 and collapses identical stereo when mono', () => {
    const rev = new CaveReverb(RATE);
    const impulseL = new Float32Array(256);
    const impulseR = new Float32Array(256);
    impulseL[0] = 1e-18;
    impulseR[0] = -1e-18;
    rev.processBlock(impulseL, impulseR, 256, 1, 0, false);

    // Silence after tiny subnormal excitation settles cleanly to exact 0 without sticky denormals.
    const silentL = new Float32Array(RATE);
    const silentR = new Float32Array(RATE);
    rev.processBlock(silentL, silentR, RATE, 1, 0, false);
    expect(silentL[silentL.length - 1]).toBe(0);
    expect(silentR[silentR.length - 1]).toBe(0);

    const monoRev = new CaveReverb(RATE);
    const left = new Float32Array(4096);
    const right = new Float32Array(4096);
    left[0] = 0.9;
    right[0] = 0.2;
    monoRev.processBlock(left, right, 4096, 1, 0.8, true);
    for (let i = 0; i < 4096; i++) {
      expect(left[i]).toBe(right[i]);
    }
    expect(rms(left, 100)).toBeGreaterThan(0.003);
  });

  it('handles low/edge sample rates without hanging or allocating empty delay lines and guards TptSvf against NaN (#940)', () => {
    for (const rate of [1, 10, 375, 400, 8_000]) {
      const rev = new CaveReverb(rate);
      expect(rev.memoryBytes).toBeGreaterThan(0);
      expect(rev.memoryBytes).toBeLessThan(CAVE_REVERB_MAX_BYTES);
      for (const d of rev.delaySamples) {
        expect(d).toBeGreaterThanOrEqual(1);
      }
      const l = new Float32Array([0.5, 0, 0, 0]);
      const r = new Float32Array([-0.5, 0, 0, 0]);
      rev.processBlock(l, r, 4, 0.8, 0.5, false);
      for (let i = 0; i < 4; i++) {
        expect(Number.isFinite(l[i])).toBe(true);
        expect(Number.isFinite(r[i])).toBe(true);
      }
    }

    const svf = new TptSvf();
    svf.set(Number.NaN, Number.NaN, 10);
    expect(Number.isFinite(svf.a1)).toBe(true);
    expect(Number.isFinite(svf.a2)).toBe(true);
    expect(Number.isFinite(svf.a3)).toBe(true);
    expect(Number.isFinite(svf.stepBand(Number.NaN))).toBe(true);
    expect(Number.isFinite(svf.stepLow(Number.POSITIVE_INFINITY))).toBe(true);
    expect(Number.isFinite(svf.stepBand(0.25))).toBe(true);
  });

  it('tracks isActive cleanly across wet->dry tail drain and differentiates canyon slapback from deep cave (#1131, #1132)', () => {
    const rev = new CaveReverb(RATE);
    expect(rev.isActive).toBe(false);

    const impL = new Float32Array(RATE);
    const impR = new Float32Array(RATE);
    impL[0] = 0.9;
    impR[0] = 0.9;
    rev.processBlock(impL, impR, RATE, 0.8, 0.7, false, 0);
    expect(rev.isActive).toBe(true);

    // Draining at wet = 0 smoothly fades wet gain to 0 and clears stale delay pool cleanly.
    const drainL = new Float32Array(RATE);
    const drainR = new Float32Array(RATE);
    rev.processBlock(drainL, drainR, RATE, 0, 0.7, false, 0);
    expect(rev.isActive).toBe(false);

    // Canyon slapback has a noticeably shorter late tail than deep cave reverb.
    const deepRev = new CaveReverb(RATE);
    const slapRev = new CaveReverb(RATE);
    const deepL = new Float32Array(RATE);
    const deepR = new Float32Array(RATE);
    const slapL = new Float32Array(RATE);
    const slapR = new Float32Array(RATE);
    deepL[0] = 0.85;
    deepR[0] = 0.85;
    slapL[0] = 0.85;
    slapR[0] = 0.85;
    deepRev.processBlock(deepL, deepR, RATE, 0.7, 0.8, false, 0);
    slapRev.processBlock(slapL, slapR, RATE, 0.7, 0.8, false, 1);

    const lateStart = Math.floor(RATE * 0.45);
    const lateEnd = Math.floor(RATE * 0.9);
    expect(rms(slapL, lateStart, lateEnd)).toBeLessThan(rms(deepL, lateStart, lateEnd) * 0.5);
  });

  it("produces a longer, brighter metallic tail for Builders' Halls while remaining unconditionally stable and mono-safe (#1555)", () => {
    const total = RATE * 3;
    const caveRev = new CaveReverb(RATE);
    const hallRev = new CaveReverb(RATE);
    const caveL = new Float32Array(total);
    const caveR = new Float32Array(total);
    const hallL = new Float32Array(total);
    const hallR = new Float32Array(total);
    caveL[0] = 0.85;
    caveR[0] = 0.85;
    hallL[0] = 0.85;
    hallR[0] = 0.85;

    caveRev.processBlock(caveL, caveR, total, 0.85, 0.8, false, 0, 0);
    hallRev.processBlock(hallL, hallR, total, 0.85, 0.8, false, 0, 1);

    let peak = 0;
    for (let i = 0; i < total; i++) {
      const lv = hallL[i] ?? 0;
      const rv = hallR[i] ?? 0;
      expect(Number.isFinite(lv) && Number.isFinite(rv)).toBe(true);
      peak = Math.max(peak, Math.abs(lv), Math.abs(rv));
    }
    expect(peak).toBeLessThanOrEqual(1);

    // Late tail (1.5..2.8 s) is longer in a Builders' Hall than in a damp stone cave, while still decaying.
    const earlyHall = rms(hallL, Math.floor(RATE * 0.1), Math.floor(RATE * 0.4));
    const lateStart = Math.floor(RATE * 1.5);
    const lateEnd = Math.floor(RATE * 2.8);
    const lateHall = rms(hallL, lateStart, lateEnd);
    const lateCave = rms(caveL, lateStart, lateEnd);
    expect(earlyHall).toBeGreaterThan(lateHall);
    expect(lateHall).toBeGreaterThan(lateCave * 1.4);

    // High-frequency brightness ratio (normalized first-difference energy) is brighter in metallic halls.
    const hfRatio = (buf: Float32Array, a: number, b: number) => {
      let diffSq = 0;
      let sigSq = 0;
      for (let i = a + 1; i < b; i++) {
        const cur = buf[i] ?? 0;
        const prev = buf[i - 1] ?? 0;
        const d = cur - prev;
        diffSq += d * d;
        sigSq += cur * cur;
      }
      return sigSq > 0 ? Math.sqrt(diffSq / sigSq) : 0;
    };
    const midA = Math.floor(RATE * 0.25);
    const midB = Math.floor(RATE * 1.0);
    expect(hfRatio(hallL, midA, midB)).toBeGreaterThan(hfRatio(caveL, midA, midB) * 1.2);

    // Mono collapse stays bit-identical L/R even with metallic shimmer active.
    const monoRev = new CaveReverb(RATE);
    const mL = new Float32Array(4096);
    const mR = new Float32Array(4096);
    mL[0] = 0.9;
    mR[0] = 0.2;
    monoRev.processBlock(mL, mR, 4096, 0.85, 0.8, true, 0, 1);
    for (let i = 0; i < 4096; i++) {
      expect(mL[i]).toBe(mR[i]);
    }
  });

  it('produces matching outputs in pure-TS fallback mode when WASM is disabled', () => {
    expect(isCaveReverbWasmActive()).toBe(true);
    const revW = new CaveReverb(RATE);
    setCaveReverbWasmDisabledForTest(true);
    expect(isCaveReverbWasmActive()).toBe(false);
    const revT = new CaveReverb(RATE);

    const wl = new Float32Array(128);
    const wr = new Float32Array(128);
    const tl = new Float32Array(128);
    const tr = new Float32Array(128);
    wl[0] = 0.75;
    wr[0] = -0.5;
    tl[0] = 0.75;
    tr[0] = -0.5;

    for (let b = 0; b < 32; b++) {
      revW.processBlock(wl, wr, 128, 0.8, 0.65, false, 0.1, 0.5);
      revT.processBlock(tl, tr, 128, 0.8, 0.65, false, 0.1, 0.5);
      for (let i = 0; i < 128; i++) {
        expect(Math.abs((wl[i] ?? 0) - (tl[i] ?? 0))).toBeLessThanOrEqual(1e-6);
        expect(Math.abs((wr[i] ?? 0) - (tr[i] ?? 0))).toBeLessThanOrEqual(1e-6);
      }
      wl.fill(0);
      wr.fill(0);
      tl.fill(0);
      tr.fill(0);
    }
  });

  it('rejects ±Infinity in flushDenormal and guards nullish left buffer in processBlock', () => {
    expect(flushDenormal(Number.POSITIVE_INFINITY)).toBe(0);
    expect(flushDenormal(Number.NEGATIVE_INFINITY)).toBe(0);
    expect(flushDenormal(Number.NaN)).toBe(0);
    expect(flushDenormal(1e-25)).toBe(0);
    expect(flushDenormal(0.25)).toBe(0.25);

    const rev = new CaveReverb(RATE);
    expect(() =>
      rev.processBlock(null as unknown as Float32Array, null, 128, 0.8, 0.5, false),
    ).not.toThrow();
  });
});
