import { describe, expect, it } from 'vitest';
import { describeOutboxEntry } from './author.ts';
import { createTraceClient, TRACE_OUTBOX_KEY, TRACE_OUTBOX_MAX } from './client.ts';
import { createFakeCollector, memoryStorage } from './fixtures/fake-collector.ts';
import { buildTraceDraft, type TraceDraft } from './model.ts';

const C = 2048 * 500;
const RING = 'ring-v1:00000000000000aa:test';
const OTHER_RING = 'ring-v1:00000000000000bb:test';
const at = (s: number, u = 0) => ({ ts0: 0, s, u, h: 0 });

function setup() {
  let t = 1_000_000;
  const now = () => t;
  const collector = createFakeCollector(C, now);
  for (const [id, s] of [
    ['a1', 100],
    ['a2', 400],
    ['a3', 700],
  ] as const) {
    collector.addCairn(RING, { entityId: id, author: 'alice', pos: at(s), cairnKind: 'trail' });
  }
  const draft = (ids: string[] = ['a1', 'a2']): TraceDraft => {
    const r = buildTraceDraft({
      ringKey: RING,
      ringName: 'amber-reach',
      circumferenceM: C,
      cairns: ids.map((id, i) => ({
        id,
        kind: 'trail' as const,
        pos: at(100 + i * 300),
        author: 'local',
      })),
      isMine: (a) => a === 'local',
      markerIds: ids,
      objective: { kind: 'overlook', pos: at(1_000) },
    });
    if (!r.ok) throw new Error(`bad draft ${r.issues.join()}`);
    return r.draft;
  };
  return { collector, now, draft, advance: (ms: number) => (t += ms) };
}

describe('trace client publish and outbox', () => {
  it('keeps an interrupted publish pending, retries with the same traceId, then saves', async () => {
    const { collector, now, draft } = setup();
    const alice = collector.profile('alice');
    const storage = memoryStorage();
    const client = createTraceClient({
      ringKey: RING,
      sharedMode: true,
      fetchFn: alice.fetch,
      storage,
      now,
    });
    alice.dropNextResponse = true;
    const first = await client.publish(draft(), 'trace_retry01');
    expect(first).toEqual({ state: 'pending', code: 'offline' });
    expect(client.outbox()).toMatchObject([{ traceId: 'trace_retry01', state: 'pending' }]);
    expect(client.cachedTraces()).toEqual([]);

    // The tab reloads: a fresh client on the same storage finds the pending entry.
    const reloaded = createTraceClient({
      ringKey: RING,
      sharedMode: true,
      fetchFn: alice.fetch,
      storage,
      now,
    });
    expect(await reloaded.retryPending()).toBe(1);
    expect(reloaded.outbox()).toMatchObject([{ traceId: 'trace_retry01', state: 'saved' }]);
    expect(collector.traceCount()).toBe(1);
  });

  it('keeps an offline publish pending and never shows it as shared', async () => {
    const { collector, now, draft } = setup();
    const alice = collector.profile('alice');
    alice.offline = true;
    const client = createTraceClient({
      ringKey: RING,
      sharedMode: true,
      fetchFn: alice.fetch,
      now,
    });
    expect((await client.publish(draft())).state).toBe('pending');
    expect(client.cachedTraces()).toEqual([]);
    const pending = client.outbox()[0];
    if (pending) expect(describeOutboxEntry(pending)).toMatch(/^Not shared yet/);
    alice.offline = false;
    expect(await client.retryPending()).toBe(1);
    const saved = client.outbox()[0];
    expect(saved?.state).toBe('saved');
    if (saved) expect(describeOutboxEntry(saved)).toBe('Shared. Others can find it for 30 days.');
  });

  it('marks a 4xx as failed, stops retrying it, and never lists it as shared', async () => {
    const { collector, now, draft } = setup();
    const mallory = collector.profile('mallory');
    const client = createTraceClient({
      ringKey: RING,
      sharedMode: true,
      fetchFn: mallory.fetch,
      now,
    });
    const r = await client.publish(draft());
    expect(r).toEqual({ state: 'failed', code: 'not_author' });
    const before = mallory.requests;
    expect(await client.retryPending()).toBe(0);
    expect(mallory.requests).toBe(before);
    const entry = client.outbox()[0];
    expect(entry?.state).toBe('failed');
    if (entry) expect(describeOutboxEntry(entry)).toMatch(/^Not shared\. Only cairns you placed/);
    await client.listRegion({ rs: 0, ru: 0 });
    expect(client.cachedTraces()).toEqual([]);
    expect(collector.traceCount()).toBe(0);
  });

  it('treats 429 and 5xx as retryable', async () => {
    const { now, draft } = setup();
    let status = 429;
    const fetchFn = (async () =>
      new Response(JSON.stringify({ ok: false, code: status === 429 ? 'rate_limited' : 'oops' }), {
        status,
      })) as typeof fetch;
    const client = createTraceClient({ ringKey: RING, sharedMode: true, fetchFn, now });
    expect(await client.publish(draft())).toEqual({ state: 'pending', code: 'rate_limited' });
    status = 503;
    await client.retryPending();
    expect(client.outbox()[0]).toMatchObject({ state: 'pending', attempts: 2 });
  });

  it('bounds the outbox at 4, evicting settled entries before pending ones', async () => {
    const { collector, now, draft } = setup();
    const alice = collector.profile('alice');
    alice.offline = true;
    const storage = memoryStorage();
    const client = createTraceClient({
      ringKey: RING,
      sharedMode: true,
      fetchFn: alice.fetch,
      storage,
      now,
    });
    for (let i = 0; i < TRACE_OUTBOX_MAX; i++) await client.publish(draft(), `trace_pend_${i}`);
    expect(await client.publish(draft(), 'trace_pend_x')).toEqual({
      state: 'failed',
      code: 'outbox_full',
    });
    expect(client.outbox()).toHaveLength(TRACE_OUTBOX_MAX);
    const stored = JSON.parse(storage.getItem(TRACE_OUTBOX_KEY) ?? '[]') as unknown[];
    expect(stored).toHaveLength(TRACE_OUTBOX_MAX);
    alice.offline = false;
    await client.retryPending();
    expect((await client.publish(draft(['a2', 'a3']), 'trace_after')).state).toBe('saved');
    expect(client.outbox()).toHaveLength(TRACE_OUTBOX_MAX);
    expect(client.outbox().at(-1)?.traceId).toBe('trace_after');
  });

  it('refuses invalid drafts without queueing them', async () => {
    const { collector, now, draft } = setup();
    const client = createTraceClient({
      ringKey: RING,
      sharedMode: true,
      fetchFn: collector.profile('alice').fetch,
      now,
    });
    const bad = { ...draft(), markers: draft().markers.slice(0, 1) };
    expect(await client.publish(bad)).toEqual({ state: 'failed', code: 'invalid_input' });
    expect(await client.publish(draft(), 'bad id')).toEqual({
      state: 'failed',
      code: 'invalid_input',
    });
    expect(client.outbox()).toEqual([]);
  });
});

describe('trace client snapshots and moderation', () => {
  it('replaces cached copies with each snapshot, so removals while offline purge on reconnect', async () => {
    const { collector, now, draft } = setup();
    const alice = createTraceClient({
      ringKey: RING,
      sharedMode: true,
      fetchFn: collector.profile('alice').fetch,
      now,
    });
    await alice.publish(draft(), 'trace_purge01');
    await alice.publish(draft(['a2', 'a3']), 'trace_purge02');
    const bobNet = collector.profile('bob');
    const bob = createTraceClient({ ringKey: RING, sharedMode: true, fetchFn: bobNet.fetch, now });
    await bob.listRegion({ rs: 0, ru: 0 });
    expect(
      bob
        .cachedTraces()
        .map((t) => t.traceId)
        .sort(),
    ).toEqual(['trace_purge01', 'trace_purge02']);
    expect(bob.cachedTraces().every((t) => !t.mine)).toBe(true);

    bobNet.offline = true;
    expect((await alice.remove('trace_purge01')).ok).toBe(true);
    collector.hideTrace('trace_purge02');
    expect(await bob.listRegion({ rs: 0, ru: 0 })).toBeNull();
    expect(bob.cachedTraces()).toHaveLength(2);

    bobNet.offline = false;
    const snap = await bob.listRegion({ rs: 0, ru: 0 });
    expect(snap?.traces).toEqual([]);
    expect(bob.cachedTraces()).toEqual([]);
  });

  it('drops markers hidden by moderation and counts them as missing after reconnect', async () => {
    const { collector, now, draft } = setup();
    const alice = createTraceClient({
      ringKey: RING,
      sharedMode: true,
      fetchFn: collector.profile('alice').fetch,
      now,
    });
    await alice.publish(draft(['a1', 'a2', 'a3']), 'trace_missing');
    collector.removeCairn(RING, 'a2');
    const bob = createTraceClient({
      ringKey: RING,
      sharedMode: true,
      fetchFn: collector.profile('bob').fetch,
      now,
    });
    await bob.listRegion({ rs: 0, ru: 0 });
    const t = bob.cachedTraces()[0];
    expect(t?.markers.map((m) => m.entityId)).toEqual(['a1', 'a3']);
    expect(t?.missingMarkers).toBe(1);
  });

  it('hides reported traces for the reporter at once and after reload', async () => {
    const { collector, now, draft } = setup();
    const alice = createTraceClient({
      ringKey: RING,
      sharedMode: true,
      fetchFn: collector.profile('alice').fetch,
      now,
    });
    await alice.publish(draft(), 'trace_report1');
    const storage = memoryStorage();
    const bobNet = collector.profile('bob');
    const bob = createTraceClient({
      ringKey: RING,
      sharedMode: true,
      fetchFn: bobNet.fetch,
      storage,
      now,
    });
    await bob.listRegion({ rs: 0, ru: 0 });
    expect((await bob.report('trace_report1', 'spam')).ok).toBe(true);
    expect(bob.cachedTraces()).toEqual([]);
    const again = createTraceClient({
      ringKey: RING,
      sharedMode: true,
      fetchFn: bobNet.fetch,
      storage,
      now,
    });
    await again.listRegion({ rs: 0, ru: 0 });
    expect(again.cachedTraces()).toEqual([]);
    expect(await again.report('trace_report1', 'nonsense' as 'spam')).toEqual({
      ok: false,
      code: 'invalid_input',
    });
  });

  it('lets only the author remove a trace', async () => {
    const { collector, now, draft } = setup();
    const alice = createTraceClient({
      ringKey: RING,
      sharedMode: true,
      fetchFn: collector.profile('alice').fetch,
      now,
    });
    await alice.publish(draft(), 'trace_remove1');
    const bob = createTraceClient({
      ringKey: RING,
      sharedMode: true,
      fetchFn: collector.profile('bob').fetch,
      now,
    });
    expect(await bob.remove('trace_remove1')).toEqual({ ok: false, code: 'not_author' });
    expect(collector.traceCount()).toBe(1);
  });
});

describe('trace isolation', () => {
  it('never fetches on private /r/ worlds', async () => {
    const { draft } = setup();
    let calls = 0;
    const fetchFn = (async () => {
      calls++;
      return new Response('{}');
    }) as typeof fetch;
    const client = createTraceClient({ ringKey: RING, sharedMode: false, fetchFn });
    expect(client.active).toBe(false);
    expect(await client.listRegion({ rs: 0, ru: 0 })).toBeNull();
    expect(await client.publish(draft())).toEqual({ state: 'failed', code: 'not_shared' });
    expect(await client.retryPending()).toBe(0);
    expect((await client.remove('trace_abcdefgh')).ok).toBe(false);
    expect(calls).toBe(0);
  });

  it('keeps rings apart: other ring snapshots, drafts and outbox entries do not leak', async () => {
    const { collector, now, draft } = setup();
    const aliceNet = collector.profile('alice');
    const storage = memoryStorage();
    const ringA = createTraceClient({
      ringKey: RING,
      sharedMode: true,
      fetchFn: aliceNet.fetch,
      storage,
      now,
    });
    aliceNet.offline = true;
    await ringA.publish(draft(), 'trace_ringA01');
    const ringB = createTraceClient({
      ringKey: OTHER_RING,
      sharedMode: true,
      fetchFn: aliceNet.fetch,
      storage,
      now,
    });
    expect(ringB.outbox()).toEqual([]);
    expect(await ringB.publish(draft())).toEqual({ state: 'failed', code: 'wrong_ring' });
    aliceNet.offline = false;
    const before = aliceNet.requests;
    expect(await ringB.retryPending()).toBe(0);
    expect(aliceNet.requests).toBe(before);

    // A server that answers with another ring's snapshot is ignored.
    const lying = (async () =>
      new Response(
        JSON.stringify({ ringKey: RING, rs: 0, ru: 0, asOf: 1, traces: [] }),
      )) as typeof fetch;
    const strict = createTraceClient({
      ringKey: OTHER_RING,
      sharedMode: true,
      fetchFn: lying,
      now,
    });
    expect(await strict.listRegion({ rs: 0, ru: 0 })).toBeNull();
  });
});
