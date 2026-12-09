import { Worker } from 'node:worker_threads';
import { SEQ_INDEX } from '@arcward/core';
import { describe, expect, it } from 'vitest';
import {
  computeHighAltitudeFactor,
  computeRimWallPan,
  computeRimWallProximity,
  computeSoundscapeTargets,
  DEFAULT_SOUNDSCAPE_PARAMS,
  emptySoundscapeParams,
  emptySoundscapeTargets,
  mergeSoundscapeParams,
  sanitizeSoundscapeParams,
} from './params.ts';
import {
  createSoundscapeBuffer,
  readSoundscapeParams,
  SOUNDSCAPE_SNAPSHOT_BYTES,
  soundscapeViews,
  writeSoundscapeParams,
} from './shared.ts';

describe('soundscape params and shared seqlock', () => {
  it('sanitizes non-finite values and clamps all fields to safe ranges', () => {
    const out = emptySoundscapeParams();
    sanitizeSoundscapeParams(
      {
        rimProximity: Number.NaN,
        rimPan: -4,
        highAltitude: Number.POSITIVE_INFINITY,
        enclosure: 1.5,
        caveDepth: -0.25,
        dripActivity: Number.NEGATIVE_INFINITY,
        daylight: 99,
        rimGain: 5,
        caveGain: -1,
        airDensity: Number.NaN,
        mono: true,
      },
      out,
    );

    expect(out.rimProximity).toBe(DEFAULT_SOUNDSCAPE_PARAMS.rimProximity);
    expect(out.rimPan).toBe(-1);
    expect(out.highAltitude).toBe(DEFAULT_SOUNDSCAPE_PARAMS.highAltitude);
    expect(out.enclosure).toBe(1);
    expect(out.caveDepth).toBe(0);
    expect(out.dripActivity).toBe(DEFAULT_SOUNDSCAPE_PARAMS.dripActivity);
    expect(out.daylight).toBe(1);
    expect(out.rimGain).toBe(2);
    expect(out.caveGain).toBe(0);
    expect(out.airDensity).toBe(DEFAULT_SOUNDSCAPE_PARAMS.airDensity);
    expect(out.mono).toBe(true);

    mergeSoundscapeParams(out, { daylight: 0.25, rimProximity: 0.7 });
    expect(out.daylight).toBe(0.25);
    expect(out.rimProximity).toBe(0.7);
    expect(out.enclosure).toBe(1);
  });

  it('maps rim-wall proximity and listener-frame stereo pan cleanly', () => {
    const widthM = 40_000; // halfWidth = 20_000 m, default zone = 5_000 m
    expect(computeRimWallProximity(0, widthM)).toBe(0);
    expect(computeRimWallProximity(10_000, widthM)).toBe(0);
    const midEdge = computeRimWallProximity(17_500, widthM);
    const atWall = computeRimWallProximity(20_000, widthM);
    const beyondWall = computeRimWallProximity(-22_000, widthM);
    expect(midEdge).toBeGreaterThan(0);
    expect(midEdge).toBeLessThan(1);
    expect(atWall).toBe(1);
    expect(beyondWall).toBe(1);
    expect(computeRimWallProximity(Number.NaN, widthM)).toBe(0);
    expect(computeRimWallProximity(19_000, 0)).toBe(0);

    // Camera basis: yaw 0 = +s -> right = +u; yaw pi = -s -> right = -u; yaw pi/2 = +u -> center.
    expect(computeRimWallPan(19_000, 0)).toBeCloseTo(1, 6);
    expect(computeRimWallPan(-19_000, 0)).toBeCloseTo(-1, 6);
    expect(computeRimWallPan(19_000, Math.PI)).toBeCloseTo(-1, 6);
    expect(computeRimWallPan(19_000, Math.PI / 2)).toBeCloseTo(0, 6);
    expect(computeRimWallPan(0, 0)).toBe(0);
    expect(computeRimWallPan(19_000, Number.NaN)).toBe(0);
  });

  it('tapers upper-slab highAltitude to exact 0 at/above airThicknessM and in vacuum', () => {
    const thick = 30_000;
    expect(computeHighAltitudeFactor(0, thick, 1)).toBe(0);
    expect(computeHighAltitudeFactor(0.65 * thick, thick, 1)).toBeGreaterThan(0.5);
    expect(computeHighAltitudeFactor(thick, thick, 1)).toBe(0);
    expect(computeHighAltitudeFactor(thick * 1.5, thick, 1)).toBe(0);
    expect(computeHighAltitudeFactor(0.65 * thick, thick, 0)).toBe(0);
    expect(computeHighAltitudeFactor(0.65 * thick, 0, 1)).toBe(0);

    const tVacuum = emptySoundscapeTargets();
    computeSoundscapeTargets(
      0.65 * thick,
      20,
      { ...emptySoundscapeParams(), airDensity: 0, rimProximity: 1, highAltitude: 1, enclosure: 1 },
      tVacuum,
    );
    expect(tVacuum.airEnvelope).toBe(0);
    expect(tVacuum.rimShearGain).toBe(0);
    expect(tVacuum.highAltitudeGain).toBe(0);
    expect(tVacuum.caveWetGain).toBe(0);

    const tLid = emptySoundscapeTargets();
    computeSoundscapeTargets(
      thick,
      20,
      {
        ...emptySoundscapeParams(),
        airDensity: 1,
        airThicknessM: thick,
        rimProximity: 1,
        highAltitude: 1,
        enclosure: 1,
      },
      tLid,
    );
    expect(tLid.airEnvelope).toBe(0);
    expect(tLid.rimShearGain).toBe(0);
    expect(tLid.highAltitudeGain).toBe(0);
  });

  it('reduces daylight warmth on shadow-edge 1 -> 0 transitions without adding energy', () => {
    const tDay = emptySoundscapeTargets();
    const tNight = emptySoundscapeTargets();
    const base = { ...emptySoundscapeParams(), highAltitude: 0.7 };
    computeSoundscapeTargets(500, 15, { ...base, daylight: 1 }, tDay);
    computeSoundscapeTargets(500, 15, { ...base, daylight: 0 }, tNight);

    expect(tNight.daylightGain).toBeLessThan(tDay.daylightGain);
    expect(tNight.daylightGain).toBeGreaterThanOrEqual(0.5);
    expect(tNight.daylightCutoffHz).toBeLessThan(tDay.daylightCutoffHz);
    expect(tNight.ambience.windBodyGain).toBeLessThanOrEqual(tDay.ambience.windBodyGain);
  });

  it('commits and reads SoundscapeParams across signed int32 seqlock wraparound without torn reads', () => {
    expect(SOUNDSCAPE_SNAPSHOT_BYTES).toBeGreaterThanOrEqual(96);
    expect(SOUNDSCAPE_SNAPSHOT_BYTES % 64).toBe(0);

    for (const buf of [
      new SharedArrayBuffer(SOUNDSCAPE_SNAPSHOT_BYTES),
      new ArrayBuffer(SOUNDSCAPE_SNAPSHOT_BYTES),
    ]) {
      const views = soundscapeViews(buf);
      const p = emptySoundscapeParams();
      const out = emptySoundscapeParams();
      expect(readSoundscapeParams(views, out)).toBe(false);

      views.i32[SEQ_INDEX] = 0x7ffffffe;
      p.waterFlow = 0.25;
      p.rimProximity = 0.75;
      p.rimPan = -0.5;
      p.enclosure = 0.625;
      p.caveDepth = 0.5;
      p.dripActivity = 0.875;
      p.daylight = 0.125;
      p.rimGain = 1.5;
      p.caveGain = 1.25;
      p.mono = true;
      writeSoundscapeParams(views, p);
      expect(views.i32[SEQ_INDEX]).toBe(-0x80000000);
      expect(readSoundscapeParams(views, out)).toBe(true);
      expect(out).toEqual(p);

      views.i32[SEQ_INDEX] = -2;
      p.rimProximity = 0.25;
      p.mono = false;
      writeSoundscapeParams(views, p);
      expect(views.i32[SEQ_INDEX]).toBe(2);
      expect(readSoundscapeParams(views, out)).toBe(true);
      expect(out.rimProximity).toBe(0.25);
      expect(out.mono).toBe(false);

      // Odd sequence simulates active writer -> torn read must fail cleanly without mutating `out`.
      views.i32[SEQ_INDEX] = 3;
      const before = out.rimProximity;
      expect(readSoundscapeParams(views, out, 4)).toBe(false);
      expect(out.rimProximity).toBe(before);
    }

    const created = createSoundscapeBuffer();
    expect(created.views.buffer.byteLength).toBe(SOUNDSCAPE_SNAPSHOT_BYTES);
  });

  it('observes zero torn reads in readSoundscapeParams under concurrent SharedArrayBuffer writes', async () => {
    const sab = new SharedArrayBuffer(SOUNDSCAPE_SNAPSHOT_BYTES);
    const stopSab = new SharedArrayBuffer(4);
    const stopFlag = new Int32Array(stopSab);
    const views = soundscapeViews(sab);

    const workerSrc = `
      const { workerData } = require('node:worker_threads');
      const i32 = new Int32Array(workerData.sab);
      const f32 = new Float32Array(workerData.sab);
      const stop = new Int32Array(workerData.stopSab);
      const FLOAT_BASE = 2;
      let k = 0;
      while (Atomics.load(stop, 0) === 0) {
        const v = (k & 15) / 16;
        Atomics.add(i32, 0, 1);
        f32[FLOAT_BASE + 0] = v;
        f32[FLOAT_BASE + 1] = v;
        f32[FLOAT_BASE + 2] = v;
        f32[FLOAT_BASE + 3] = v * 2 - 1;
        f32[FLOAT_BASE + 4] = v * 4;
        f32[FLOAT_BASE + 5] = 30000;
        f32[FLOAT_BASE + 6] = v;
        f32[FLOAT_BASE + 7] = 1;
        f32[FLOAT_BASE + 8] = 1;
        f32[FLOAT_BASE + 9] = (k & 1);
        f32[FLOAT_BASE + 10] = v;
        f32[FLOAT_BASE + 11] = v * 2 - 1;
        f32[FLOAT_BASE + 12] = v;
        f32[FLOAT_BASE + 13] = v;
        f32[FLOAT_BASE + 14] = v;
        f32[FLOAT_BASE + 15] = v;
        f32[FLOAT_BASE + 16] = 1 - v;
        f32[FLOAT_BASE + 17] = 1 + v;
        f32[FLOAT_BASE + 18] = 2 - v;
        const prevOdd = Atomics.add(i32, 0, 1);
        if (prevOdd === -1) Atomics.add(i32, 0, 2);
        k++;
      }
    `;

    const worker = new Worker(workerSrc, {
      eval: true,
      workerData: { sab, stopSab },
    });
    const out = emptySoundscapeParams();
    let reads = 0;
    let torn = 0;
    try {
      await new Promise<void>((resolve, reject) => {
        worker.once('online', () => resolve());
        worker.once('error', reject);
      });
      const deadline = performance.now() + 200;
      const hardDeadline = deadline + 5_000;
      // Wait for at least 1,000 consistent reads (up to hardDeadline) so slow CI worker startup never flakes.
      while ((performance.now() < deadline || reads < 1_000) && performance.now() < hardDeadline) {
        if (readSoundscapeParams(views, out)) {
          reads++;
          const v = out.rimProximity;
          if (
            out.shelter !== v ||
            out.enclosure !== v ||
            out.caveDepth !== v ||
            out.dripActivity !== v ||
            out.daylight !== 1 - v ||
            out.rimGain !== 1 + v ||
            out.caveGain !== 2 - v
          ) {
            torn++;
          }
        }
      }
      expect(reads).toBeGreaterThan(200);
      expect(torn).toBe(0);
    } finally {
      Atomics.store(stopFlag, 0, 1);
      await worker.terminate();
    }
  });
});
