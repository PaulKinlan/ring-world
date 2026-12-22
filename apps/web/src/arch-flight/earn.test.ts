import { type AtlasEntry, type AtlasSnapshot, fromAbsS, type RingKey } from '@arcward/core';
import { ringKey, ringSpecFromName } from '@arcward/ringspec';
import { featuresNear } from '@arcward/worldgen';
import { describe, expect, it } from 'vitest';
import type { App } from '../app.ts';
import { sharedMainRingContext } from '../shared-ring-context.ts';
import { bearingWords, nextLandmark, POINT_OUT_M, watchLandmarks } from './earn.ts';

const { spec } = ringSpecFromName('amber-hollow');
const C = spec.circumferenceM;
const KEY = ringKey(spec);
const OTHER = 'another-ring' as RingKey;

const entry = (id: number, how: AtlasEntry['how'] = 'arrived'): AtlasEntry => ({
  ref: { i: 0, j: 0, id },
  kind: 'peak',
  nameSeed: 100 + id,
  pos: fromAbsS(0, C, 0, 0),
  atMs: 1,
  how,
});
const atlas = (key: RingKey, entries: AtlasEntry[]): AtlasSnapshot => ({
  ringKey: key,
  entries,
  waypoints: [],
  sectorsVisited: 0,
});

function setup(saved: AtlasSnapshot[] | Error) {
  let send: (m: { snapshot: AtlasSnapshot }) => void = () => undefined;
  const app = {
    sim: {
      on: (_: string, fn: typeof send) => {
        send = fn;
        return () => undefined;
      },
    },
  } as unknown as App;
  const found: number[] = [];
  let disposed = 0;
  const log = watchLandmarks(
    app,
    (e) => found.push(e.ref.id),
    () => ({
      rings: async () => {
        if (saved instanceof Error) throw saved;
        return saved.map((s) => ({ ringKey: s.ringKey, entries: s.entries.length, savedAtMs: 0 }));
      },
      load: async (k) =>
        saved instanceof Error ? null : (saved.find((s) => s.ringKey === k) ?? null),
      dispose: () => disposed++,
    }),
  );
  return {
    log,
    found,
    disposed: () => disposed,
    send: (s: AtlasSnapshot) => send({ snapshot: s }),
  };
}
const settled = (log: { ready: boolean }) => expect.poll(() => log.ready).toBe(true);

describe('earning the arch flight', () => {
  it('counts places stood at on every ring, not places only surveyed', async () => {
    const t = setup([atlas(KEY, [entry(1), entry(2, 'surveyed')]), atlas(OTHER, [entry(1)])]);
    await settled(t.log);
    expect(t.log.reached).toBe(2);
    expect(t.disposed()).toBe(1);
    expect(t.log.has(spec, { id: 1, nameSeed: 101 })).toBe(true);
    expect(t.log.has(spec, { id: 2, nameSeed: 102 })).toBe(false);
  });

  it('tells each new landmark once, and never those from an earlier visit', async () => {
    const t = setup([atlas(KEY, [entry(1)])]);
    t.send(atlas(KEY, [entry(1)]));
    await settled(t.log);
    expect(t.found).toEqual([]);
    t.send(atlas(KEY, [entry(1), entry(2)]));
    t.send(atlas(KEY, [entry(1), entry(2), entry(3, 'surveyed')]));
    t.send(atlas(KEY, [entry(1), entry(2), entry(3)]));
    expect(t.found).toEqual([2, 3]);
    expect(t.log.reached).toBe(3);
  });

  it('works in a browser that keeps nothing', async () => {
    const t = setup(new Error('no storage'));
    await settled(t.log);
    t.send(atlas(KEY, [entry(5)]));
    expect(t.found).toEqual([5]);
  });

  it('points out the nearest landmark that is dry, not here and not reached yet', () => {
    const ctx = sharedMainRingContext(spec);
    const none = { has: () => false };
    const eye = Array.from({ length: 40 }, (_, i) => fromAbsS((i / 40) * C, C, 0, 0)).find(
      (p) => featuresNear(ctx, p, 900).filter((f) => f.pos.h > 1).length > 5,
    );
    if (!eye) throw new Error('no land with landmarks');
    const near = featuresNear(ctx, eye, POINT_OUT_M);
    const first = nextLandmark(spec, near, eye, none);
    if (!first) throw new Error('no landmark near the test place');
    const f = near.find((x) => x.pos === first.pos);
    expect(first.distanceM).toBeGreaterThan(f?.sizeM ?? Number.POSITIVE_INFINITY);
    expect(first.pos.h).toBeGreaterThan(0);
    const second = nextLandmark(spec, near, eye, { has: (_, x) => x.nameSeed === f?.nameSeed });
    expect(second?.distanceM ?? Number.POSITIVE_INFINITY).toBeGreaterThanOrEqual(first.distanceM);
    expect(second?.pos).not.toEqual(first.pos);
  });

  it('says which way to turn', () => {
    const eye = fromAbsS(1000, C, 0, 0);
    const spinward = fromAbsS(1100, C, 0, 0);
    expect(bearingWords(spec, eye, 0, spinward)).toBe('ahead');
    expect(bearingWords(spec, eye, Math.PI, spinward)).toBe('behind you');
    expect(bearingWords(spec, eye, Math.PI / 2, spinward)).toBe('to your left');
    expect(bearingWords(spec, eye, 0, fromAbsS(1000, C, 100, 0))).toBe('to your right');
  });
});
