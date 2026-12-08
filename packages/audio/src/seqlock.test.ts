// Seqlock wraparound and multi-threaded ARM64 torn-read stress tests for `readMotion` and
// `writeAmbienceParams`/`readAmbienceParams` (#616).
import { Worker } from 'node:worker_threads';
import { SEQ_INDEX, VIEW_OFFSETS, VIEW_SNAPSHOT_BYTES } from '@arcward/core';
import { describe, expect, it } from 'vitest';
import { emptyAmbienceParams } from './ambience/params.ts';
import {
  AMBIENCE_SNAPSHOT_BYTES,
  ambienceViews,
  readAmbienceParams,
  writeAmbienceParams,
} from './ambience/shared.ts';
import { emptyMotion, readMotion } from './wind-params.ts';

describe('audio seqlock wraparound & ARM64 torn-read safety (#616)', () => {
  it('handles signed int32 sequence wraparound and never lands on committed seq === 0', () => {
    for (const buf of [
      new SharedArrayBuffer(AMBIENCE_SNAPSHOT_BYTES),
      new ArrayBuffer(AMBIENCE_SNAPSHOT_BYTES),
    ]) {
      const views = ambienceViews(buf);
      const p = emptyAmbienceParams();
      const out = emptyAmbienceParams();

      // Cross 0x7ffffffe -> 0x7fffffff -> -0x80000000
      views.i32[SEQ_INDEX] = 0x7ffffffe;
      p.shelter = 0.75;
      p.waterProximity = 0.5;
      writeAmbienceParams(views, p);
      expect(views.i32[SEQ_INDEX]).toBe(-0x80000000);
      expect(readAmbienceParams(views, out)).toBe(true);
      expect(out.shelter).toBeCloseTo(0.75, 5);
      expect(out.waterProximity).toBeCloseTo(0.5, 5);

      // Cross -2 -> -1 -> 0 -> bumped to 2 so committed state is never mistaken for virgin seq=0.
      views.i32[SEQ_INDEX] = -2;
      p.shelter = 0.25;
      p.submerged = 0.9;
      writeAmbienceParams(views, p);
      expect(views.i32[SEQ_INDEX]).toBe(2);
      expect(readAmbienceParams(views, out)).toBe(true);
      expect(out.shelter).toBeCloseTo(0.25, 5);
      expect(out.submerged).toBeCloseTo(0.9, 5);
    }
  });

  it('observes zero torn reads in readAmbienceParams under concurrent SharedArrayBuffer writes', async () => {
    const sab = new SharedArrayBuffer(AMBIENCE_SNAPSHOT_BYTES);
    const stopSab = new SharedArrayBuffer(4);
    const stopFlag = new Int32Array(stopSab);
    const views = ambienceViews(sab);

    // Writer publishes correlated tuples where shelter === waterProximity === waterFlow === submerged
    // and airDensity === 4 * shelter (exact binary fractions 0/16 .. 16/16 so float32 is exact).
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
        const prevOdd = Atomics.add(i32, 0, 1);
        if (prevOdd === -1) Atomics.add(i32, 0, 2);
        k++;
      }
    `;

    const worker = new Worker(workerSrc, { eval: true, workerData: { sab, stopSab } });
    try {
      const out = emptyAmbienceParams();
      let reads = 0;
      let torn = 0;
      const deadline = performance.now() + 250;
      while (performance.now() < deadline || reads < 5_000) {
        if (readAmbienceParams(views, out)) {
          reads++;
          const v = out.shelter;
          if (
            out.waterProximity !== v ||
            out.waterFlow !== v ||
            out.submerged !== v ||
            out.airDensity !== v * 4 ||
            out.waterPan !== v * 2 - 1
          ) {
            torn++;
          }
        }
        if (performance.now() > deadline + 5_000) break;
      }
      expect(reads).toBeGreaterThan(1_000);
      expect(torn).toBe(0);
    } finally {
      Atomics.store(stopFlag, 0, 1);
      await worker.terminate();
    }
  });

  it('observes zero torn reads in readMotion under concurrent SharedArrayBuffer writes', async () => {
    const sab = new SharedArrayBuffer(VIEW_SNAPSHOT_BYTES);
    const stopSab = new SharedArrayBuffer(4);
    const stopFlag = new Int32Array(stopSab);
    const views = { i32: new Int32Array(sab), f64: new Float64Array(sab) };

    // Writer always writes identical (h = prevH = step, s = step, prevS = step) so speedMps === 0
    // on every consistent read; any torn read mixing old s with new prevS yields speedMps > 0.
    const workerSrc = `
      const { workerData } = require('node:worker_threads');
      const i32 = new Int32Array(workerData.sab);
      const f64 = new Float64Array(workerData.sab);
      const stop = new Int32Array(workerData.stopSab);
      const O = workerData.offsets;
      let k = 1;
      while (Atomics.load(stop, 0) === 0) {
        const val = (k & 255) * 2;
        Atomics.add(i32, 0, 1);
        f64[O.ts0 / 8] = 0;
        f64[O.s / 8] = val;
        f64[O.u / 8] = 0;
        f64[O.h / 8] = val;
        f64[O.prevTs0 / 8] = 0;
        f64[O.prevS / 8] = val;
        f64[O.prevU / 8] = 0;
        f64[O.prevH / 8] = val;
        Atomics.add(i32, 0, 1);
        k++;
      }
    `;

    const worker = new Worker(workerSrc, {
      eval: true,
      workerData: { sab, stopSab, offsets: VIEW_OFFSETS },
    });
    try {
      const out = emptyMotion();
      let reads = 0;
      let torn = 0;
      const deadline = performance.now() + 250;
      while (performance.now() < deadline || reads < 5_000) {
        if (readMotion(views, out) && out.seq > 0) {
          reads++;
          if (out.speedMps !== 0) torn++;
        }
        if (performance.now() > deadline + 5_000) break;
      }
      expect(reads).toBeGreaterThan(1_000);
      expect(torn).toBe(0);
    } finally {
      Atomics.store(stopFlag, 0, 1);
      await worker.terminate();
    }
  });
});
