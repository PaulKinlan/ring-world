// Two-profile simulation (#5986): profile A publishes a trace against an in-memory collector
// that follows the HTTP contract, then A is gone. A fresh profile B with empty storage
// discovers, inspects, follows and completes the trace without A being connected.
import { ringKey, ringSpecFromName } from '@arcward/ringspec';
import { describe, expect, it } from 'vitest';
import { attachSharedTraces } from './boot.ts';
import { createTraceClient } from './client.ts';
import { pickTraceCue } from './cue.ts';
import { createFakeCollector, memoryStorage } from './fixtures/fake-collector.ts';
import {
  activeFollow,
  advanceFollow,
  discoverTrace,
  followEntry,
  followTrace,
  inspectTrace,
  loadFollowBook,
  reconcileFollow,
  saveFollowBook,
} from './follow.ts';
import { buildTraceDraft } from './model.ts';

const C = 2048 * 500;
const RING = 'ring-v1:00000000000000aa:test';
const at = (s: number, u = 0) => ({ ts0: 0, s, u, h: 0 });

describe('two-profile offline trace', () => {
  it('B discovers, follows and completes A trace while A is offline', async () => {
    let t = 50_000_000;
    const now = () => t;
    const collector = createFakeCollector(C, now);
    const spots = [
      ['windbreak', at(300, 40)],
      ['ridge', at(900, 120)],
      ['repair-site', at(1_500, 80)],
    ] as const;
    for (const [id, pos] of spots) {
      collector.addCairn(RING, { entityId: id, author: 'explorer-a', pos, cairnKind: 'trail' });
    }

    // Profile A: own storage and session; publishes, then closes the browser.
    const aStorage = memoryStorage();
    const aNet = collector.profile('explorer-a');
    const a = createTraceClient({
      ringKey: RING,
      sharedMode: true,
      fetchFn: aNet.fetch,
      storage: aStorage,
      now,
    });
    const draft = buildTraceDraft({
      ringKey: RING,
      ringName: 'amber-reach',
      circumferenceM: C,
      cairns: spots.map(([id, pos]) => ({ id, kind: 'trail' as const, pos, author: 'local' })),
      isMine: (author) => author === 'local',
      markerIds: spots.map(([id]) => id),
      objective: { kind: 'overlook', pos: at(1_900, 200) },
    });
    if (!draft.ok) throw new Error('draft rejected');
    const published = await a.publish(draft.draft, 'trace_two_profile');
    expect(published.state).toBe('saved');
    a.dispose();
    aNet.offline = true;
    t += 3 * 3_600_000;

    // Profile B: empty storage, different session, A unreachable.
    const bStorage = memoryStorage();
    const bNet = collector.profile('explorer-b');
    const b = createTraceClient({
      ringKey: RING,
      sharedMode: true,
      fetchFn: bNet.fetch,
      storage: bStorage,
      now,
    });
    const snap = await b.listRegion({ rs: 0, ru: 0 });
    expect(snap?.traces).toHaveLength(1);
    let book = loadFollowBook(bStorage, RING);
    const traces = b.cachedTraces();
    const cue = pickTraceCue(traces, book, at(310, 50), C, now());
    expect(cue?.text).toBe('Someone left a trace here · left 3 h ago');
    const trace = cue?.trace;
    if (!trace) throw new Error('no cue');
    expect(trace.mine).toBe(false);
    book = discoverTrace(book, trace, now());
    book = inspectTrace(book, trace, now());
    book = followTrace(book, trace, now());
    saveFollowBook(bStorage, book);

    const walk = [at(305, 45), at(905, 118), at(1_495, 82), at(1_890, 195)];
    const events: (string | null)[] = [];
    for (const pos of walk) {
      t += 60_000;
      const r = advanceFollow(book, trace, pos, C, now());
      book = r.book;
      events.push(r.event);
    }
    expect(events).toEqual(['marker', 'marker', 'objective', 'complete']);
    expect(followEntry(book, trace.traceId)?.phase).toBe('complete');
    const fresh = await b.listRegion({ rs: 0, ru: 0 });
    if (fresh) book = reconcileFollow(book, fresh, now()).book;
    expect(followEntry(book, trace.traceId)?.phase).toBe('complete');
    expect(aNet.requests).toBe(1);
  });

  it('a removal while B is offline ends B guidance cleanly on reconnect', async () => {
    let t = 1_000_000;
    const now = () => t;
    const collector = createFakeCollector(C, now);
    collector.addCairn(RING, { entityId: 'x1', author: 'a', pos: at(100), cairnKind: 'trail' });
    collector.addCairn(RING, { entityId: 'x2', author: 'a', pos: at(500), cairnKind: 'trail' });
    const a = createTraceClient({
      ringKey: RING,
      sharedMode: true,
      fetchFn: collector.profile('a').fetch,
      now,
    });
    const draft = buildTraceDraft({
      ringKey: RING,
      ringName: 'amber-reach',
      circumferenceM: C,
      cairns: [
        { id: 'x1', kind: 'trail', pos: at(100), author: 'local' },
        { id: 'x2', kind: 'trail', pos: at(500), author: 'local' },
      ],
      isMine: () => true,
      markerIds: ['x1', 'x2'],
      objective: { kind: 'repair', pos: at(800) },
    });
    if (!draft.ok) throw new Error('draft rejected');
    await a.publish(draft.draft, 'trace_removed1');
    const bNet = collector.profile('b');
    const b = createTraceClient({ ringKey: RING, sharedMode: true, fetchFn: bNet.fetch, now });
    await b.listRegion({ rs: 0, ru: 0 });
    const trace = b.cachedTraces()[0];
    if (!trace) throw new Error('missing');
    let book = followTrace(loadFollowBook(null, RING), trace, now());
    book = advanceFollow(book, trace, at(100), C, now()).book;
    bNet.offline = true;
    await a.remove('trace_removed1');
    expect(await b.listRegion({ rs: 0, ru: 0 })).toBeNull();
    expect(activeFollow(book)?.phase).toBe('following');
    bNet.offline = false;
    t += 1_000;
    const snap = await b.listRegion({ rs: 0, ru: 0 });
    if (!snap) throw new Error('no snapshot');
    const r = reconcileFollow(book, snap, now());
    expect(r.event).toBe('ended');
    expect(activeFollow(r.book)).toBeUndefined();
    expect(b.cachedTraces()).toEqual([]);
  });
});

describe('boot isolation', () => {
  const app = {
    spec: { circumferenceM: C } as never,
    address: { ring: 'amber-reach', overrides: {}, flags: [] },
    readLiveView: () => ({ tick: 0, pos: at(0), look: [0, 0] as const }),
  };

  it('stays inert on private /r/ worlds: no requests, no storage, no DOM', async () => {
    let calls = 0;
    const storage = memoryStorage();
    const ctrl = attachSharedTraces(app, {
      pathname: '/r/amber-reach',
      doc: null,
      win: null,
      storage,
      fetchFn: (async () => {
        calls++;
        return new Response('{}');
      }) as typeof fetch,
    });
    expect(ctrl.active).toBe(false);
    await ctrl.poll();
    ctrl.tick();
    ctrl.stop();
    expect(calls).toBe(0);
    expect(storage.size()).toBe(0);
  });

  it('on /w/ polls the standing region and records a nearby trace as discovered', async () => {
    const { spec } = ringSpecFromName('amber-reach');
    const key = ringKey(spec);
    const circ = spec.circumferenceM;
    let t = 5_000_000;
    const now = () => t;
    const collector = createFakeCollector(circ, now);
    collector.addCairn(key, { entityId: 'w1', author: 'a', pos: at(50), cairnKind: 'trail' });
    collector.addCairn(key, { entityId: 'w2', author: 'a', pos: at(300), cairnKind: 'trail' });
    const a = createTraceClient({
      ringKey: key,
      sharedMode: true,
      fetchFn: collector.profile('a').fetch,
      now,
    });
    const draft = buildTraceDraft({
      ringKey: key,
      ringName: 'amber-reach',
      circumferenceM: circ,
      cairns: [
        { id: 'w1', kind: 'trail', pos: at(50), author: 'local' },
        { id: 'w2', kind: 'trail', pos: at(300), author: 'local' },
      ],
      isMine: () => true,
      markerIds: ['w1', 'w2'],
      objective: { kind: 'water', pos: at(600) },
    });
    if (!draft.ok) throw new Error('draft rejected');
    expect((await a.publish(draft.draft, 'trace_boot_w01')).state).toBe('saved');
    t += 60_000;

    const bNet = collector.profile('b');
    const storage = memoryStorage();
    const ctrl = attachSharedTraces(
      { ...app, spec, readLiveView: () => ({ tick: 0, pos: at(70), look: [0, 0] as const }) },
      { pathname: '/w/amber-reach', doc: null, win: null, storage, fetchFn: bNet.fetch, now },
    );
    try {
      expect(ctrl.active).toBe(true);
      await ctrl.poll();
      ctrl.tick();
      expect(bNet.requests).toBeGreaterThanOrEqual(1);
      expect(bNet.requests).toBeLessThanOrEqual(4);
      expect(followEntry(ctrl.book() ?? loadFollowBook(null, key), 'trace_boot_w01')?.phase).toBe(
        'discovered',
      );
      expect(loadFollowBook(storage, key).entries).toHaveLength(1);
    } finally {
      ctrl.stop();
    }
    expect(ctrl.client()).toBeNull();
  });
});
