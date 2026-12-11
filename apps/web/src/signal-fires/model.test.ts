// Node tests for the signal fires page model (`web-signal-fires`, #4926, design 52).
import type { RingPos } from '@arcward/core';
import { FIRE_BURN_S } from '@arcward/sim';
import { describe, expect, it } from 'vitest';
import {
  type FireStorage,
  fireReasonText,
  formatDistance,
  formatTimeLeft,
  SignalFiresModel,
  storageKeyFor,
} from './model.ts';

const RING = { circumferenceM: 64 * 100_000, widthM: 200_000 };
const KEY = 'fixture:web-fires';
const T0 = 1_797_000_000;
const at = (sM: number, u = 0): RingPos => ({ ts0: Math.floor(sM / 64), s: sM % 64, u, h: 12 });

function memoryStorage(): FireStorage & { readonly map: Map<string, string> } {
  const map = new Map<string, string>();
  return {
    map,
    getItem: (k) => map.get(k) ?? null,
    setItem: (k, v) => void map.set(k, v),
    removeItem: (k) => void map.delete(k),
  };
}

describe('lighting a fire', () => {
  it('is refused with a reason a player can act on at the limit', () => {
    const model = new SignalFiresModel(KEY, RING, memoryStorage());
    expect(model.light(at(100), T0).ok).toBe(true);
    expect(model.light(at(1_000), T0 + 1).ok).toBe(true);
    expect(model.light(at(2_000), T0 + 2).ok).toBe(true);
    const fourth = model.light(at(3_000), T0 + 3);
    expect(fourth.ok).toBe(false);
    expect(fourth.reason).toBe('limit');
    expect(fireReasonText(fourth.reason)).toBe(
      'You already have three fires burning. Wait for one to burn out before lighting another.',
    );
    expect(fireReasonText('too-close')).toContain('50 m');
  });

  it('every reason has words', () => {
    for (const r of [
      'invalid-pos',
      'invalid-time',
      'invalid-author',
      'out-of-bounds',
      'limit',
      'too-close',
      'ring-full',
      'unknown-fire',
      'burnt-out',
      undefined,
    ] as const) {
      expect(fireReasonText(r).length).toBeGreaterThan(10);
    }
  });
});

describe('saving', () => {
  it('fires survive a reload', () => {
    const storage = memoryStorage();
    const first = new SignalFiresModel(KEY, RING, storage);
    first.light(at(100), T0);
    first.light(at(5_000), T0 + 60);
    first.feed(first.rows(at(100), T0 + 120)[0]?.id ?? '', T0 + 120);

    const reloaded = new SignalFiresModel(KEY, RING, storage);
    reloaded.load(T0 + 600);
    expect(reloaded.rows(at(100), T0 + 600)).toEqual(first.rows(at(100), T0 + 600));
    expect(reloaded.rows(at(100), T0 + 600)).toHaveLength(2);
    // The limit still counts the saved fires.
    reloaded.light(at(9_000), T0 + 700);
    expect(reloaded.light(at(12_000), T0 + 800).reason).toBe('limit');
  });

  it('keeps fires of different rings apart and ignores a damaged save', () => {
    const storage = memoryStorage();
    new SignalFiresModel(KEY, RING, storage).light(at(100), T0);
    const other = new SignalFiresModel('fixture:other', RING, storage);
    other.load(T0);
    expect(other.rows(at(0), T0)).toEqual([]);

    storage.setItem(storageKeyFor(KEY), '{not json');
    const damaged = new SignalFiresModel(KEY, RING, storage);
    expect(() => damaged.load(T0)).not.toThrow();
    expect(damaged.rows(at(0), T0)).toEqual([]);
  });

  it('works with no storage at all', () => {
    const model = new SignalFiresModel(KEY, RING, null);
    model.load(T0);
    expect(model.light(at(100), T0).ok).toBe(true);
  });
});

describe('the list and the feed prompt', () => {
  it('lists fires alight with time left and distance, nearest first', () => {
    const model = new SignalFiresModel(KEY, RING, null);
    model.light(at(4_000), T0);
    model.light(at(100), T0 + 3600);
    const rows = model.rows(at(103), T0 + 7200);
    expect(rows.map((r) => Math.round(r.distanceM))).toEqual([3, 3_897]);
    expect(rows[0]?.timeLeftS).toBe(FIRE_BURN_S - 3600);
    expect(rows[0]?.canFeed).toBe(true);
    expect(rows[1]?.canFeed).toBe(false);
    expect(model.rows(at(103), T0 + FIRE_BURN_S + 3600 + 1)).toEqual([]);
  });

  it('feeds the fire you are standing at', () => {
    const model = new SignalFiresModel(KEY, RING, null);
    model.light(at(100), T0);
    expect(model.fireInReach(at(500), T0 + 10)).toBeNull();
    const here = model.fireInReach(at(102), T0 + 10);
    expect(here).not.toBeNull();
    const fed = model.feed(here?.id ?? '', T0 + 10);
    expect(fed.ok).toBe(true);
    expect(model.rows(at(102), T0 + 10)[0]?.timeLeftS).toBeGreaterThan(FIRE_BURN_S);
  });
});

describe('what the renderer is given', () => {
  it('near fires (at most four, within reach) and far fires, with embers at the end', () => {
    const model = new SignalFiresModel(KEY, RING, null);
    model.light(at(100), T0, 'a');
    model.light(at(400), T0, 'b');
    model.light(at(700), T0, 'c');
    model.light(at(1_000), T0, 'd');
    model.light(at(1_250), T0, 'e');
    model.light(at(900_000), T0, 'f');
    const { near, far } = model.renderLists(at(90), T0 + 60);
    expect(near).toHaveLength(4);
    expect(far).toHaveLength(2);
    expect(near[0]?.strength).toBe(1);
    const dying = model.renderLists(at(90), T0 + FIRE_BURN_S - 60);
    expect(dying.near[0]?.strength).toBeLessThan(0.5);
    expect(dying.near[0]?.strength).toBeGreaterThan(0);
  });
});

describe('words', () => {
  it('formats time left and distance for people', () => {
    expect(formatTimeLeft(11 * 3600 + 20 * 60 + 5)).toBe('11 h 20 min left');
    expect(formatTimeLeft(59 * 60)).toBe('59 min left');
    expect(formatTimeLeft(20)).toBe('under a minute left');
    expect(formatDistance(3.2)).toBe('here');
    expect(formatDistance(840)).toBe('840 m');
    expect(formatDistance(2_440)).toBe('2.4 km');
    expect(formatDistance(1_250_000)).toBe('1,250 km');
  });
});
