import {
  emptyViewState,
  snapshotViews,
  TILE_BASE_M,
  VIEW_SNAPSHOT_BYTES,
  writeView,
} from '@arcward/core';
import { describe, expect, it } from 'vitest';
import {
  emptyMotion,
  FIXED_STRENGTH,
  readMotion,
  SIM_TICK_S,
  SPEED_FULL_MPS,
  speedFrom,
  TELEPORT_M,
  windCutoffHz,
  windGain,
  windStrength,
} from './wind-params.ts';

describe('speedFrom', () => {
  it('is distance over one tick', () => {
    expect(speedFrom(0, 0.1, 0, 0)).toBeCloseTo(0.1 / SIM_TICK_S, 9);
    expect(speedFrom(0, 0.3, 0.4, 0)).toBeCloseTo(0.5 / SIM_TICK_S, 9);
  });

  it('counts a tile crossing as the short step it is', () => {
    // From s = 63.9 in tile 10 to s = 0.1 in tile 11: 0.2 m.
    expect(speedFrom(1, 0.1 - 63.9, 0, 0)).toBeCloseTo(0.2 / SIM_TICK_S, 6);
    expect(TILE_BASE_M).toBe(64);
  });

  it('treats a teleport or a seam wrap as standing still', () => {
    expect(speedFrom(0, TELEPORT_M + 1, 0, 0)).toBe(0);
    expect(speedFrom(-1_000_000, 0, 0, 0)).toBe(0);
    expect(speedFrom(Number.NaN, 0, 0, 0)).toBe(0);
  });
});

describe('windStrength', () => {
  it('has a breeze at rest on the ground', () => {
    const s = windStrength(0, 0);
    expect(s).toBeGreaterThan(0);
    expect(s).toBeLessThan(FIXED_STRENGTH);
  });

  it('rises with height and with speed, and stays in [0, 1]', () => {
    expect(windStrength(1000, 0)).toBeGreaterThan(windStrength(0, 0));
    expect(windStrength(0, 20)).toBeGreaterThan(windStrength(0, 5));
    expect(windStrength(1e9, 1e9)).toBe(1);
    expect(windStrength(-1e9, 0)).toBeGreaterThanOrEqual(0);
    expect(windStrength(0, SPEED_FULL_MPS)).toBeCloseTo(0.65, 9);
  });

  it('makes louder, brighter sound when stronger', () => {
    expect(windGain(1)).toBeGreaterThan(windGain(0.2));
    expect(windCutoffHz(1)).toBeGreaterThan(windCutoffHz(0.2));
    expect(windGain(2)).toBe(windGain(1));
    expect(windStrength(Number.NaN, 0)).toBe(windStrength(0, 0));
    expect(windStrength(Number.POSITIVE_INFINITY, 0)).toBe(windStrength(0, 0));
    expect(windStrength(0, Number.POSITIVE_INFINITY)).toBe(windStrength(0, 0));
    expect(windGain(Number.POSITIVE_INFINITY)).toBe(windGain(0));
    expect(windCutoffHz(Number.POSITIVE_INFINITY)).toBe(windCutoffHz(0));
  });
});

describe('readMotion', () => {
  it('reads height and speed written by core writeView', () => {
    const views = snapshotViews(new ArrayBuffer(VIEW_SNAPSHOT_BYTES));
    const state = emptyViewState();
    Object.assign(state, { tick: 7, ts0: 5, s: 10.25, h: 300, prevTs0: 5, prevS: 10, prevH: 300 });
    writeView(views, state);
    const m = emptyMotion();
    expect(readMotion(views, m)).toBe(true);
    expect(m.heightM).toBe(300);
    expect(m.speedMps).toBeCloseTo(0.25 / SIM_TICK_S, 9);
    expect(m.seq).toBeGreaterThan(0);
  });

  it('gives up, keeping the last values, while a write is in progress', () => {
    const views = snapshotViews(new ArrayBuffer(VIEW_SNAPSHOT_BYTES));
    Atomics.store(views.i32, 0, 1); // odd: writer busy
    const m = emptyMotion();
    m.heightM = 42;
    expect(readMotion(views, m)).toBe(false);
    expect(m.heightM).toBe(42);
  });

  it('sanitizes non-finite snapshot height and retains wrapped negative int32 sequences (#930)', () => {
    const views = snapshotViews(new ArrayBuffer(VIEW_SNAPSHOT_BYTES));
    const state = emptyViewState();
    Object.assign(state, { h: Number.NaN, prevH: 0, s: 1, prevS: 0 });
    writeView(views, state);
    Atomics.store(views.i32, 0, -2); // wrapped even sequence (< 0)
    const m = emptyMotion();
    expect(readMotion(views, m)).toBe(true);
    expect(m.seq).toBe(-2);
    expect(Number.isFinite(m.heightM)).toBe(true);
    expect(m.heightM).toBe(0);
  });

  it('guards nullish views/out and non-finite or non-positive maxTries', () => {
    const views = snapshotViews(new ArrayBuffer(VIEW_SNAPSHOT_BYTES));
    const m = emptyMotion();
    expect(readMotion(null as unknown as typeof views, m)).toBe(false);
    expect(readMotion(views, null as unknown as typeof m)).toBe(false);
    expect(readMotion(views, m, 0)).toBe(false);
    expect(readMotion(views, m, Number.NaN)).toBe(false);
    // Truncated views fail closed without throwing RangeError.
    expect(readMotion({ i32: new Int32Array(0), f64: new Float64Array(0) }, m)).toBe(false);
    expect(readMotion({ i32: new Int32Array(1), f64: new Float64Array(2) }, m)).toBe(false);
    // Huge maxTries is safely capped when writer stays busy.
    Atomics.store(views.i32, 0, 1);
    expect(readMotion(views, m, 1e9)).toBe(false);
  });
});
