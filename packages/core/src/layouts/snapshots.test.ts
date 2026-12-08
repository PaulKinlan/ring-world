import { describe, expect, it } from 'vitest';
import {
  emptyInputState,
  INPUT_BUTTONS,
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
