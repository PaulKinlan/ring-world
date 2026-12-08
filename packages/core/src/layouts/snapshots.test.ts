import { describe, expect, it } from 'vitest';
import {
  emptyInputState,
  INPUT_BUTTONS,
  INPUT_OFFSETS,
  INPUT_SNAPSHOT_BYTES,
  readInput,
  writeInput,
} from './input-snapshot.ts';
import { beginWrite, endWrite, readConsistent, sequence, snapshotViews } from './seqlock.ts';
import {
  emptyViewState,
  readView,
  VIEW_OFFSETS,
  VIEW_SNAPSHOT_BYTES,
  writeView,
} from './view-snapshot.ts';

describe('input snapshot', () => {
  it('round-trips through a SharedArrayBuffer', () => {
    const v = snapshotViews(new SharedArrayBuffer(INPUT_SNAPSHOT_BYTES));
    const s = {
      buttons: INPUT_BUTTONS.run | INPUT_BUTTONS.survey,
      timeMs: 1234.5,
      moveX: -1,
      moveY: 0.5,
      lookAccumX: 1e9 + 0.25,
      lookAccumY: -42,
      wheelAccum: 3,
      jumpPresses: 5,
      flyTogglePresses: 2,
      surveyPresses: 11,
    };
    writeInput(v, s);
    const out = emptyInputState();
    expect(readInput(v, out)).toBe(true);
    expect(out).toEqual(s);
    expect(sequence(v) % 2).toBe(0);
  });

  it('works on a plain ArrayBuffer for the copy fallback', () => {
    const v = snapshotViews(new ArrayBuffer(INPUT_SNAPSHOT_BYTES));
    writeInput(v, { ...emptyInputState(), wheelAccum: 7 });
    const out = emptyInputState();
    expect(readInput(v, out)).toBe(true);
    expect(out.wheelAccum).toBe(7);
  });

  it('wraps discrete press counters as uint32 values', () => {
    const v = snapshotViews(new SharedArrayBuffer(INPUT_SNAPSHOT_BYTES));
    const s = {
      ...emptyInputState(),
      jumpPresses: 0xffff_ffff,
      flyTogglePresses: 0x1_0000_0000,
      surveyPresses: 0x1_0000_0003,
    };
    writeInput(v, s);
    const out = emptyInputState();
    expect(readInput(v, out)).toBe(true);
    expect(out.jumpPresses).toBe(0xffff_ffff);
    expect(out.flyTogglePresses).toBe(0);
    expect(out.surveyPresses).toBe(3);
    // Unsigned delta across uint32 wraparound stays exact.
    expect((0 - out.jumpPresses) >>> 0).toBe(1);
  });

  it('input fields do not overlap, are aligned, and fit the 64-byte buffer', () => {
    const entries = [
      { key: 'seq', offset: INPUT_OFFSETS.seq, size: 4 },
      { key: 'buttons', offset: INPUT_OFFSETS.buttons, size: 4 },
      { key: 'timeMs', offset: INPUT_OFFSETS.timeMs, size: 8 },
      { key: 'moveX', offset: INPUT_OFFSETS.moveX, size: 4 },
      { key: 'moveY', offset: INPUT_OFFSETS.moveY, size: 4 },
      { key: 'lookAccumX', offset: INPUT_OFFSETS.lookAccumX, size: 8 },
      { key: 'lookAccumY', offset: INPUT_OFFSETS.lookAccumY, size: 8 },
      { key: 'wheelAccum', offset: INPUT_OFFSETS.wheelAccum, size: 8 },
      { key: 'jumpPresses', offset: INPUT_OFFSETS.jumpPresses, size: 4 },
      { key: 'flyTogglePresses', offset: INPUT_OFFSETS.flyTogglePresses, size: 4 },
      { key: 'surveyPresses', offset: INPUT_OFFSETS.surveyPresses, size: 4 },
    ] as const;
    expect(entries.length).toBe(Object.keys(INPUT_OFFSETS).length);
    const sorted = [...entries].sort((a, b) => a.offset - b.offset);
    let prevEnd = 0;
    let prevKey = '';
    for (const cur of sorted) {
      expect(cur.offset % cur.size, `${cur.key} alignment`).toBe(0);
      expect(cur.offset + cur.size, `${cur.key} fits buffer`).toBeLessThanOrEqual(
        INPUT_SNAPSHOT_BYTES,
      );
      if (prevKey) {
        expect(cur.offset, `${cur.key} does not overlap ${prevKey}`).toBeGreaterThanOrEqual(
          prevEnd,
        );
      }
      prevEnd = cur.offset + cur.size;
      prevKey = cur.key;
    }
  });
});

describe('view snapshot', () => {
  it('round-trips float64 positions exactly', () => {
    const v = snapshotViews(new SharedArrayBuffer(VIEW_SNAPSHOT_BYTES));
    const s = {
      ...emptyViewState(),
      tick: 99,
      timeS: 86400.125,
      ts0: 15_020_000_000,
      s: 63.999999,
      u: -812_345.5,
      h: 1.8,
      prevTs0: 15_019_999_999,
      prevS: 0.000001,
      lookConsumedX: 1e9 + 0.5,
      yaw: 0.5,
      pitch: -0.25,
      fovRad: Math.fround(1.2),
      mode: 1,
      tickTimeMs: 5000.5,
    };
    writeView(v, s);
    const out = emptyViewState();
    expect(readView(v, out)).toBe(true);
    expect(out).toEqual(s);
  });

  it('fields do not overlap and fit the buffer', () => {
    const offsets = Object.values(VIEW_OFFSETS).sort((a, b) => a - b);
    for (let i = 1; i < offsets.length; i++)
      expect(offsets[i]).toBeGreaterThan(offsets[i - 1] as number);
    expect((offsets.at(-1) as number) + 8).toBeLessThanOrEqual(VIEW_SNAPSHOT_BYTES);
    for (const k of ['timeS', 'ts0', 's', 'u', 'h', 'tickTimeMs'] as const)
      expect(VIEW_OFFSETS[k] % 8).toBe(0);
  });
});

describe('seqlock', () => {
  it('a reader never accepts a read while a write is in progress', () => {
    const v = snapshotViews(new SharedArrayBuffer(16));
    beginWrite(v); // writer stalls mid-write
    let reads = 0;
    expect(readConsistent(v, () => reads++, 4)).toBe(false);
    expect(reads).toBe(0);
    endWrite(v);
    expect(readConsistent(v, () => reads++)).toBe(true);
    expect(reads).toBe(1);
  });

  it('a reader retries when a write lands during its read (torn read)', () => {
    const v = snapshotViews(new SharedArrayBuffer(16));
    let attempt = 0;
    const ok = readConsistent(v, () => {
      attempt++;
      if (attempt === 1) {
        beginWrite(v);
        endWrite(v);
      }
    });
    expect(ok).toBe(true);
    expect(attempt).toBe(2);
  });

  it('stays consistent across signed int32 sequence wraparound on both shared and plain buffers', () => {
    for (const buf of [new SharedArrayBuffer(16), new ArrayBuffer(16)]) {
      const v = snapshotViews(buf);
      Atomics.store(v.i32, 0, 0x7fff_fffe);
      beginWrite(v);
      expect(sequence(v) & 1).toBe(1);
      v.u32[1] = 42;
      endWrite(v);
      expect(sequence(v)).toBe(-0x8000_0000);
      expect(sequence(v) & 1).toBe(0);
      let seen = 0;
      expect(
        readConsistent(v, () => {
          seen = v.u32[1] ?? 0;
        }),
      ).toBe(true);
      expect(seen).toBe(42);
      expect(sequence(v)).toBe(-0x8000_0000);
    }
  });

  it('never observes a torn ViewSnapshot under a concurrent worker writer (issue #555)', async () => {
    interface NodeWorkerLike {
      once(event: 'message', listener: () => void): void;
      once(event: 'error', listener: (err: unknown) => void): void;
      terminate(): Promise<number>;
    }
    type NodeWorkerCtor = new (
      source: string,
      options: { eval: true; workerData: unknown },
    ) => NodeWorkerLike;
    const workerThreadsSpecifier = 'node:worker_threads';
    const { Worker } = (await import(/* @vite-ignore */ workerThreadsSpecifier)) as {
      Worker: NodeWorkerCtor;
    };

    const sab = new SharedArrayBuffer(VIEW_SNAPSHOT_BYTES);
    const views = snapshotViews(sab);
    const writerSrc = `
      const { parentPort, workerData } = require('node:worker_threads');
      const { sab, offsets, durationMs } = workerData;
      const i32 = new Int32Array(sab);
      const u32 = new Uint32Array(sab);
      const f32 = new Float32Array(sab);
      const f64 = new Float64Array(sab);
      const f64Offsets = [
        offsets.timeS, offsets.ts0, offsets.s, offsets.u, offsets.h,
        offsets.prevTs0, offsets.prevS, offsets.prevU, offsets.prevH,
        offsets.lookConsumedX, offsets.lookConsumedY, offsets.tickTimeMs,
      ];
      parentPort.postMessage('ready');
      const end = performance.now() + durationMs;
      let k = 1;
      while (performance.now() < end) {
        Atomics.add(i32, 0, 1);
        const tag = Math.imul(k, 2654435761) >>> 0;
        u32[offsets.tick / 4] = tag;
        for (let i = 0; i < f64Offsets.length; i++) {
          f64[f64Offsets[i] / 8] = tag + i * 0.125;
        }
        f32[offsets.yaw / 4] = (k & 0xff) * 0.01;
        f32[offsets.pitch / 4] = -(k & 0xff) * 0.01;
        f32[offsets.fovRad / 4] = 1.2;
        u32[offsets.mode / 4] = tag & 1;
        Atomics.add(i32, 0, 1);
        k++;
      }
      parentPort.postMessage({ writes: k - 1 });
    `;

    const worker = new Worker(writerSrc, {
      eval: true,
      workerData: { sab, offsets: VIEW_OFFSETS, durationMs: 5_000 },
    });

    try {
      await new Promise<void>((resolve, reject) => {
        worker.once('message', () => resolve());
        worker.once('error', reject);
      });

      const out = emptyViewState();
      let good = 0;
      let torn = 0;
      let distinct = 0;
      let lastTag = -1;
      const t0 = performance.now();
      while ((distinct < 200 || performance.now() - t0 < 250) && performance.now() - t0 < 2500) {
        if (!readView(views, out)) continue;
        if (out.tick === 0 && out.timeS === 0) continue;
        const tag = out.tick;
        const ok =
          out.timeS === tag + 0 * 0.125 &&
          out.ts0 === tag + 1 * 0.125 &&
          out.s === tag + 2 * 0.125 &&
          out.u === tag + 3 * 0.125 &&
          out.h === tag + 4 * 0.125 &&
          out.prevTs0 === tag + 5 * 0.125 &&
          out.prevS === tag + 6 * 0.125 &&
          out.prevU === tag + 7 * 0.125 &&
          out.prevH === tag + 8 * 0.125 &&
          out.lookConsumedX === tag + 9 * 0.125 &&
          out.lookConsumedY === tag + 10 * 0.125 &&
          out.tickTimeMs === tag + 11 * 0.125 &&
          out.mode === (tag & 1);
        if (ok) good++;
        else torn++;
        if (tag !== lastTag) {
          distinct++;
          lastTag = tag;
        }
      }
      expect(torn).toBe(0);
      expect(good).toBeGreaterThan(100);
      expect(distinct).toBeGreaterThan(10);
    } finally {
      await worker.terminate();
    }
  });
});

describe('look and tick constants', () => {
  it('keeps the tick length and the tick rate in step', async () => {
    const m = await import('./view-snapshot.ts');
    expect(m.SIM_TICK_MS * m.SIM_TICK_HZ).toBeCloseTo(1000, 9);
  });

  it('stops pitch short of straight up, so the view basis never degenerates', async () => {
    const m = await import('./view-snapshot.ts');
    expect(m.LOOK_PITCH_LIMIT_RAD).toBeLessThan(Math.PI / 2);
    expect(m.LOOK_PITCH_LIMIT_RAD).toBeGreaterThan(1.5);
    // One pixel is a small, exactly shared step: a full turn is about 2,513 pixels.
    expect(Math.round((2 * Math.PI) / m.LOOK_RAD_PER_PX)).toBe(2513);
  });
});
