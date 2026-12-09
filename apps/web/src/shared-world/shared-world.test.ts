import { type RingPos, type RingSpec, TILE_BASE_M } from '@arcward/core';
import { RingCairnLog, RingEchoStoneLog, RingMarkingLog } from '@arcward/sim';
import { describe, expect, it, vi } from 'vitest';
import type { App, AppRingUpdate } from '../app.ts';
import { attachSharedWorldSync, SHARED_WORLD_SYNC_EVENT } from './boot.ts';
import { createSharedWorldSyncClient, type SharedWorldRejectedOp } from './client.ts';
import { createSharedWorldStoreBridge } from './store-bridge.ts';
import {
  isSharedWorldPathname,
  neighborRegionCoords,
  regionCoordForPos,
  SHARED_WORLD_REGION_EDGE_M,
  type SharedWorldOpRecord,
  type SharedWorldOpSubmission,
  type SharedWorldSyncStatus,
} from './types.ts';

const SMALL_CIRC_M = 262_144; // exact CIRC_QUANTUM_M = 128 * 2048 m
const VALID_PHRASE = {
  direction: 'spinward' as const,
  subject: 'overlook' as const,
  distance: '200m' as const,
  glyph: 'arch' as const,
};

function makePos(sM: number, uM = 0, hM = 100): RingPos {
  const ts0 = Math.floor(sM / TILE_BASE_M);
  return { ts0, s: sM - ts0 * TILE_BASE_M, u: uM, h: hM };
}

function makeFakeSpec(name: string, circumferenceM = SMALL_CIRC_M): RingSpec {
  return {
    name,
    ringClass: 'small',
    radiusM: circumferenceM / (2 * Math.PI),
    widthM: 320_000,
    circumferenceM,
    gravityG: 1,
    oceanFraction: 0.35,
    starClass: 'yellow',
    atmosphereDensity: 1,
    seed: 123456n,
  } as unknown as RingSpec;
}

describe('shared-world Level-5 (2,048 m) region geometry & pathname isolation', () => {
  it('wraps region coordinates cleanly across s = 0 / C and extreme ts0', () => {
    expect(regionCoordForPos(makePos(0, 0), SMALL_CIRC_M)).toEqual({ rs: 0, ru: 0 });
    expect(regionCoordForPos(makePos(2047.9, -0.5), SMALL_CIRC_M)).toEqual({ rs: 0, ru: -1 });
    expect(regionCoordForPos(makePos(2048, 2048), SMALL_CIRC_M)).toEqual({ rs: 1, ru: 1 });
    // Negative wrap across seam lands in last region (127).
    expect(regionCoordForPos(makePos(-10, 0), SMALL_CIRC_M)).toEqual({ rs: 127, ru: 0 });

    // Extreme ts0 (1e307) must not overflow ts0 * TILE_BASE_M to Infinity/NaN.
    const extreme = regionCoordForPos({ ts0: 1e307, s: 100, u: 500, h: 10 }, SMALL_CIRC_M);
    expect(Number.isSafeInteger(extreme.rs)).toBe(true);
    expect(extreme.rs).toBeGreaterThanOrEqual(0);
    expect(extreme.rs).toBeLessThan(128);
    expect(extreme.ru).toBe(0);

    // Standing within 256 m of the s = 0 / C corner pulls all 4 corner regions across the wrap seam.
    const corners = neighborRegionCoords(makePos(50, 50), SMALL_CIRC_M, 256);
    expect(corners).toEqual([
      { rs: 0, ru: 0 },
      { rs: 0, ru: -1 },
      { rs: 127, ru: 0 },
      { rs: 127, ru: -1 },
    ]);
  });

  it('distinguishes /w/ shared worlds from /r/ untouched links', () => {
    expect(isSharedWorldPathname('/w/amber-hollow')).toBe(true);
    expect(isSharedWorldPathname('/w/amber-hollow/tavu-mirel')).toBe(true);
    expect(isSharedWorldPathname('/r/amber-hollow')).toBe(false);
    expect(isSharedWorldPathname('/')).toBe(false);
    expect(isSharedWorldPathname(null)).toBe(false);
  });
});

describe('SharedWorldSyncClient polling, retry queue, hideAgents & /r/ silence', () => {
  it('makes ZERO fetch calls on untouched /r/ worlds unless explicitly opted in', async () => {
    const fetchMock = vi.fn<typeof fetch>();
    const client = createSharedWorldSyncClient({
      origin: 'https://arcward.app',
      ringKey: 'amber-hollow',
      circumferenceM: SMALL_CIRC_M,
      sharedMode: false,
      fetchFn: fetchMock,
      doc: null,
      win: null,
      nav: { onLine: true },
    });

    expect(client.isNetworkEnabled()).toBe(false);
    expect(
      client.enqueueOp({
        rs: 0,
        ru: 0,
        kind: 'cairn',
        action: 'remove',
        entityId: 'c1',
        clientOpId: 'op-1',
        authorId: 'guest:tavu',
        authorKind: 'human',
        simTimeS: 5,
        payload: {},
      }),
    ).toBe(false);

    const pull = await client.pullRegion(0, 0);
    const sync = await client.syncNow();
    expect(pull).toEqual({ applied: 0, nextSeq: 0 });
    expect(sync).toEqual({ sent: 0, applied: 0 });
    expect(fetchMock).not.toHaveBeenCalled();
    client.stop();
  });

  it('drains paginated GET /_/w/ region cursors and honors hideAgents toggle with cursor reset', async () => {
    const requestedUrls: string[] = [];
    const fetchMock: typeof fetch = async (input) => {
      const url = String(input);
      requestedUrls.push(url);
      const u = new URL(url);
      const since = Number(u.searchParams.get('since') ?? '0');
      const hideAgents = u.searchParams.get('hideAgents') === '1';

      if (hideAgents) {
        return new Response(
          JSON.stringify({
            ringKey: 'amber-hollow',
            region: { rs: 2, ru: -1, edgeM: SHARED_WORLD_REGION_EDGE_M },
            since,
            nextSeq: 2,
            hasMore: false,
            ops:
              since < 1
                ? [
                    {
                      seq: 1,
                      ringKey: 'amber-hollow',
                      rs: 2,
                      ru: -1,
                      kind: 'cairn',
                      action: 'place',
                      entityId: 'c-human',
                      clientOpId: 'op-h1',
                      authorId: 'guest:tavu',
                      authorKind: 'human',
                      simTimeS: 10,
                      createdAt: 1000,
                      payload: {
                        cairnKind: 'trail',
                        pos: makePos(4100, -100),
                        phrase: VALID_PHRASE,
                      },
                    },
                  ]
                : [],
          }),
          { status: 200 },
        );
      }

      // Page 1 (since=0 -> seq 1, hasMore=true), Page 2 (since=1 -> seq 2 agent op, hasMore=false)
      if (since === 0) {
        return new Response(
          JSON.stringify({
            ringKey: 'amber-hollow',
            region: { rs: 2, ru: -1, edgeM: SHARED_WORLD_REGION_EDGE_M },
            since: 0,
            nextSeq: 1,
            hasMore: true,
            ops: [
              {
                seq: 1,
                ringKey: 'amber-hollow',
                rs: 2,
                ru: -1,
                kind: 'cairn',
                action: 'place',
                entityId: 'c-human',
                clientOpId: 'op-h1',
                authorId: 'guest:tavu',
                authorKind: 'human',
                simTimeS: 10,
                createdAt: 1000,
                payload: {
                  cairnKind: 'trail',
                  pos: makePos(4100, -100),
                  phrase: VALID_PHRASE,
                },
              },
            ],
          }),
          { status: 200 },
        );
      }

      return new Response(
        JSON.stringify({
          ringKey: 'amber-hollow',
          region: { rs: 2, ru: -1, edgeM: SHARED_WORLD_REGION_EDGE_M },
          since: 1,
          nextSeq: 2,
          hasMore: false,
          ops: [
            {
              seq: 2,
              ringKey: 'amber-hollow',
              rs: 2,
              ru: -1,
              kind: 'echo-stone',
              action: 'place',
              entityId: 'es-agent',
              clientOpId: 'op-a1',
              authorId: 'agent:mcp:scout-1',
              authorKind: 'agent',
              simTimeS: 20,
              createdAt: 2000,
              payload: {
                pos: makePos(4110, -100),
                timbre: 'crystal',
                cadence: 'welcome',
                phrase: VALID_PHRASE,
              },
            },
          ],
        }),
        { status: 200 },
      );
    };

    const client = createSharedWorldSyncClient({
      origin: 'https://arcward.app',
      ringKey: 'amber-hollow',
      circumferenceM: SMALL_CIRC_M,
      sharedMode: true,
      hideAgents: true,
      pageLimit: 1,
      fetchFn: fetchMock,
      doc: null,
      win: null,
      nav: { onLine: true },
    });

    const received: SharedWorldOpRecord[] = [];
    client.onRemoteOp((op) => received.push(op));

    // With hideAgents=true, only seq 1 arrives.
    const first = await client.pullRegion(2, -1);
    expect(first).toEqual({ applied: 1, nextSeq: 2 });
    expect(requestedUrls[0]).toContain('hideAgents=1');
    expect(received.map((o) => o.entityId)).toEqual(['c-human']);

    // Turning hideAgents off resets cursor to 0, pulls pages 1 & 2, skips duplicate seq 1, applies seq 2!
    client.setHideAgents(false);
    const second = await client.pullRegion(2, -1);
    expect(second).toEqual({ applied: 1, nextSeq: 2 });
    expect(received.map((o) => o.entityId)).toEqual(['c-human', 'es-agent']);
    client.stop();
  });

  it('retries transient 503/429 with backoff, deduplicates clientOpId, and drops permanent 403 rejections', async () => {
    let clock = 10_000;
    let attempts = 0;
    const rejected: SharedWorldRejectedOp[] = [];
    const fetchMock: typeof fetch = async (_url, init) => {
      const body = JSON.parse(String(init?.body ?? '{}')) as SharedWorldOpSubmission;
      if (body.clientOpId === 'op-forbidden') {
        return new Response(JSON.stringify({ error: 'cannot remove another author entity' }), {
          status: 403,
        });
      }
      attempts++;
      if (attempts === 1) {
        return new Response(JSON.stringify({ error: 'rate limited' }), { status: 429 });
      }
      return new Response(JSON.stringify({ ok: true, duplicate: false }), { status: 201 });
    };

    const client = createSharedWorldSyncClient({
      origin: 'https://arcward.app',
      ringKey: 'amber-hollow',
      circumferenceM: SMALL_CIRC_M,
      sharedMode: true,
      baseBackoffMs: 1000,
      fetchFn: fetchMock,
      now: () => clock,
      doc: null,
      win: null,
      nav: { onLine: true },
      onOpRejected: (info) => rejected.push(info),
    });

    const retryOp: SharedWorldOpSubmission = {
      rs: 0,
      ru: 0,
      kind: 'cairn',
      action: 'recharge',
      entityId: 'c1',
      clientOpId: 'op-retry-1',
      authorId: 'guest:tavu',
      authorKind: 'human',
      simTimeS: 10,
      payload: {},
    };
    const forbiddenOp: SharedWorldOpSubmission = {
      ...retryOp,
      action: 'remove',
      clientOpId: 'op-forbidden',
    };

    expect(client.enqueueOp(retryOp)).toBe(true);
    // Duplicate clientOpId is ignored.
    expect(client.enqueueOp(retryOp)).toBe(false);
    expect(client.enqueueOp(forbiddenOp)).toBe(true);

    // 1st flush: retryOp gets 429 (kept with 1000ms backoff), forbiddenOp gets 403 (dropped permanently).
    const f1 = await client.flushQueue();
    expect(f1).toEqual({ sent: 0, failed: 2, remaining: 1 });
    expect(rejected).toHaveLength(1);
    expect(rejected[0]?.status).toBe(403);

    // Immediate flush before backoff elapses sends nothing.
    const f2 = await client.flushQueue();
    expect(f2).toEqual({ sent: 0, failed: 0, remaining: 1 });

    // Advance past backoff -> succeeds cleanly!
    clock += 1000;
    const f3 = await client.flushQueue();
    expect(f3).toEqual({ sent: 1, failed: 0, remaining: 0 });
    expect(client.status().pendingCount).toBe(0);
    client.stop();
  });
});

describe('createSharedWorldStoreBridge & attachSharedWorldSync integration', () => {
  it('bridges cairns, echo-stones, and markings bidirectionally with real sim op-logs and stores', async () => {
    const posted: SharedWorldOpSubmission[] = [];
    const cairnPos = makePos(4200, 120, 80);
    const remoteOps: SharedWorldOpRecord[] = [
      {
        seq: 10,
        ringKey: 'amber-hollow',
        rs: 2,
        ru: 0,
        kind: 'cairn',
        action: 'place',
        entityId: 'remote-cairn',
        clientOpId: 'rem-c1',
        authorId: 'guest:mirel',
        authorKind: 'human',
        simTimeS: 30,
        createdAt: 1000,
        payload: { cairnKind: 'beacon', pos: cairnPos, phrase: VALID_PHRASE },
      },
      {
        seq: 11,
        ringKey: 'amber-hollow',
        rs: 2,
        ru: 0,
        kind: 'echo-stone',
        action: 'place',
        entityId: 'remote-echo',
        clientOpId: 'rem-e1',
        authorId: 'agent:mcp:scout-2',
        authorKind: 'agent',
        simTimeS: 35,
        createdAt: 1100,
        payload: { pos: cairnPos, timbre: 'brass', cadence: 'wonder', phrase: VALID_PHRASE },
      },
      {
        seq: 12,
        ringKey: 'amber-hollow',
        rs: 2,
        ru: 0,
        kind: 'marking',
        action: 'stamp',
        entityId: 'remote-mark',
        clientOpId: 'rem-m1',
        authorId: 'guest:mirel',
        authorKind: 'human',
        simTimeS: 40,
        createdAt: 1200,
        payload: {
          pos: cairnPos,
          normal: [0, 1, 0],
          tangent: [1, 0, 0],
          radiusM: 0.6,
          stampId: 'glyph-star',
          pigment: 'ochre',
          sheltered: false,
        },
      },
      // Invalid remote phrase must be ignored cleanly without crashing.
      {
        seq: 13,
        ringKey: 'amber-hollow',
        rs: 2,
        ru: 0,
        kind: 'cairn',
        action: 'place',
        entityId: 'bad-cairn',
        clientOpId: 'rem-bad',
        authorId: 'guest:bad',
        authorKind: 'human',
        simTimeS: 41,
        createdAt: 1300,
        payload: {
          cairnKind: 'trail',
          pos: cairnPos,
          phrase: { direction: 'free-text', subject: 'overlook', distance: 'near', glyph: 'arch' },
        },
      },
    ];

    const fetchMock: typeof fetch = async (input, init) => {
      if (init?.method === 'POST') {
        posted.push(JSON.parse(String(init.body)) as SharedWorldOpSubmission);
        return new Response(JSON.stringify({ ok: true, duplicate: false }), { status: 201 });
      }
      const u = new URL(String(input));
      const since = Number(u.searchParams.get('since') ?? '0');
      return new Response(
        JSON.stringify({
          ringKey: 'amber-hollow',
          region: { rs: 2, ru: 0, edgeM: SHARED_WORLD_REGION_EDGE_M },
          since,
          nextSeq: 13,
          hasMore: false,
          ops: since === 0 ? remoteOps : [],
        }),
        { status: 200 },
      );
    };

    const cairnLog = new RingCairnLog('amber-hollow');
    const echoLog = new RingEchoStoneLog('amber-hollow');
    const markingLog = new RingMarkingLog('amber-hollow');
    const cairnSave = vi.fn();
    const echoSave = vi.fn();
    const markingSave = vi.fn();

    const client = createSharedWorldSyncClient({
      origin: 'https://arcward.app',
      ringKey: 'amber-hollow',
      circumferenceM: SMALL_CIRC_M,
      sharedMode: true,
      fetchFn: fetchMock,
      doc: null,
      win: null,
      nav: { onLine: true },
    });

    const appliedIds: string[] = [];
    const bridge = createSharedWorldStoreBridge(client, {
      circumferenceM: () => SMALL_CIRC_M,
      authorId: 'guest:local-1',
      cairns: { log: cairnLog, store: { save: cairnSave } },
      echoStones: { log: echoLog, store: { save: echoSave } },
      markings: { log: markingLog, store: { save: markingSave } },
      onApplied: (op) => appliedIds.push(op.entityId),
    });

    // Pull remote ops into all 3 local sim logs + stores.
    await client.pullRegion(2, 0);
    expect(cairnLog.get('remote-cairn')?.kind).toBe('beacon');
    expect(cairnLog.get('bad-cairn')).toBeNull();
    expect(echoLog.get('remote-echo')?.timbre).toBe('brass');
    expect(markingLog.get('remote-mark')?.stampId).toBe('glyph-star');
    expect(cairnSave).toHaveBeenCalledTimes(1);
    expect(echoSave).toHaveBeenCalledTimes(1);
    expect(markingSave).toHaveBeenCalledTimes(1);
    expect(appliedIds).toEqual(['remote-cairn', 'remote-echo', 'remote-mark']);

    // Outgoing local ops encode exact Level-5 (rs, ru) and flush to POST /_/w/:ringKey/ops.
    const localCairn = cairnLog.applyPlace(
      cairnPos,
      'trail',
      VALID_PHRASE,
      50,
      SMALL_CIRC_M,
      'guest:local-1',
      'local-c1',
      undefined,
      false,
    );
    expect(bridge.pushCairnOp(localCairn.op)).toBe(true);
    const flushed = await client.flushQueue();
    expect(flushed).toEqual({ sent: 1, failed: 0, remaining: 0 });
    expect(posted).toHaveLength(1);
    expect(posted[0]?.rs).toBe(2);
    expect(posted[0]?.ru).toBe(0);
    expect(posted[0]?.entityId).toBe('local-c1');

    bridge.stop();
    client.stop();
  });

  it('wires attachSharedWorldSync to app.readLiveView / app.onRingChange and stays silent on /r/', () => {
    let livePos: RingPos = makePos(4100, -20);
    const ringListeners: Array<(next: AppRingUpdate) => void> = [];
    const unsubRing = vi.fn();
    const dispatched: SharedWorldSyncStatus[] = [];
    const fetchMock = vi.fn<typeof fetch>();

    const fakeApp: Pick<App, 'spec' | 'readLiveView' | 'readCurrentView' | 'onRingChange'> = {
      spec: makeFakeSpec('amber-hollow'),
      readLiveView: () => ({ tick: 1, pos: livePos, look: [0, 0] }),
      readCurrentView: () => null,
      onRingChange(cb) {
        ringListeners.push(cb);
        return unsubRing;
      },
    };

    const controller = attachSharedWorldSync(fakeApp, {
      pathname: '/r/amber-hollow',
      origin: 'https://arcward.app',
      fetchFn: fetchMock,
      doc: null,
      win: null,
      nav: { onLine: true },
      eventDoc: {
        dispatchEvent(ev: Event) {
          if (ev.type === SHARED_WORLD_SYNC_EVENT) {
            dispatched.push((ev as CustomEvent<SharedWorldSyncStatus>).detail);
          }
          return true;
        },
      },
    });

    expect(controller.status().sharedMode).toBe(false);
    expect(controller.status().active).toBe(false);
    expect(controller.status().region).toEqual({ rs: 2, ru: -1 });
    expect(fetchMock).not.toHaveBeenCalled();

    livePos = makePos(6200, 2100);
    expect(controller.refreshPosition()).toEqual({ rs: 3, ru: 1 });
    expect(controller.status().region).toEqual({ rs: 3, ru: 1 });

    expect(ringListeners).toHaveLength(1);
    for (const cb of ringListeners) {
      cb({
        spec: makeFakeSpec('bishop-vista'),
        spawn: makePos(100, 100),
      } as unknown as AppRingUpdate);
    }
    expect(controller.status().ringKey).not.toBe('');
    expect(controller.status().region).toEqual({ rs: 0, ru: 0 });
    expect(dispatched.length).toBeGreaterThan(0);

    controller.stop();
    controller.stop(); // idempotent
    expect(unsubRing).toHaveBeenCalledTimes(1);
  });

  it('samples readPos on syncNow(), pauses offline, and flushes immediately when online returns', async () => {
    let clock = 1_000;
    let online = false;
    let pos = makePos(2100, 100);
    const urls: string[] = [];
    const winListeners = new Map<string, () => void>();
    const fetchMock: typeof fetch = async (input, init) => {
      urls.push(`${init?.method ?? 'GET'} ${String(input)}`);
      if (init?.method === 'POST') {
        return new Response(JSON.stringify({ ok: true, duplicate: false }), { status: 201 });
      }
      return new Response(
        JSON.stringify({
          ringKey: 'amber-hollow',
          region: { rs: 1, ru: 0, edgeM: SHARED_WORLD_REGION_EDGE_M },
          since: 0,
          nextSeq: 0,
          hasMore: false,
          ops: [],
        }),
        { status: 200 },
      );
    };

    const client = createSharedWorldSyncClient({
      origin: 'https://arcward.app',
      ringKey: 'amber-hollow',
      circumferenceM: SMALL_CIRC_M,
      sharedMode: true,
      fetchFn: fetchMock,
      now: () => clock,
      readPos: () => pos,
      doc: null,
      win: {
        addEventListener(type: string, cb: EventListenerOrEventListenerObject) {
          if (typeof cb === 'function') winListeners.set(type, () => cb(new Event(type)));
        },
        removeEventListener(type: string) {
          winListeners.delete(type);
        },
      },
      nav: {
        get onLine() {
          return online;
        },
      },
    });

    client.start();
    expect(
      client.enqueueOp({
        rs: 1,
        ru: 0,
        kind: 'cairn',
        action: 'recharge',
        entityId: 'c-offline',
        clientOpId: 'op-offline-1',
        authorId: 'guest:tavu',
        authorKind: 'human',
        simTimeS: 12,
        payload: {},
      }),
    ).toBe(true);

    // Offline syncNow updates position locally but performs zero network calls.
    expect(await client.syncNow()).toEqual({ sent: 0, applied: 0 });
    expect(client.status().region).toEqual({ rs: 1, ru: 0 });
    expect(urls).toHaveLength(0);

    // Move to region (3, 0), come online, and verify sync pulls the updated region & flushes queue.
    pos = makePos(6500, 100);
    online = true;
    clock += 500;
    const synced = await client.syncNow();
    expect(synced).toEqual({ sent: 1, applied: 0 });
    expect(urls.some((u) => u.startsWith('POST https://arcward.app/_/w/amber-hollow/ops'))).toBe(
      true,
    );
    expect(urls.some((u) => u.includes('/region/3/0?since=0'))).toBe(true);

    client.stop();
    expect(winListeners.size).toBe(0);
  });

  it('handles bidirectional remove/recharge/erase ops and deduplicates self-echoes', async () => {
    const pos = makePos(4200, 120, 80);
    const cairnLog = new RingCairnLog('amber-hollow');
    const echoLog = new RingEchoStoneLog('amber-hollow');
    const markingLog = new RingMarkingLog('amber-hollow');
    const posted: SharedWorldOpSubmission[] = [];

    const fetchMock: typeof fetch = async (input, init) => {
      if (init?.method === 'POST') {
        posted.push(JSON.parse(String(init.body)) as SharedWorldOpSubmission);
        return new Response(JSON.stringify({ ok: true, duplicate: false }), { status: 201 });
      }
      const u = new URL(String(input));
      const since = Number(u.searchParams.get('since') ?? '0');
      const ops: SharedWorldOpRecord[] =
        since === 0
          ? [
              // Echo back the local echo-stone op we just posted (must be skipped via clientOpId!).
              ...(posted[0]
                ? [
                    {
                      seq: 1,
                      ringKey: 'amber-hollow',
                      ...posted[0],
                      createdAt: 1000,
                    },
                  ]
                : []),
              // Remote remove of the echo-stone + remote erase of the marking + remote recharge & remove of cairn.
              {
                seq: 2,
                ringKey: 'amber-hollow',
                rs: 2,
                ru: 0,
                kind: 'echo-stone',
                action: 'remove',
                entityId: 'local-es1',
                clientOpId: 'rem-es-del',
                authorId: 'guest:local-1',
                authorKind: 'human',
                simTimeS: 60,
                createdAt: 1001,
                payload: {},
              },
              {
                seq: 3,
                ringKey: 'amber-hollow',
                rs: 2,
                ru: 0,
                kind: 'marking',
                action: 'erase',
                entityId: 'local-m1',
                clientOpId: 'rem-m-del',
                authorId: 'guest:local-1',
                authorKind: 'human',
                simTimeS: 61,
                createdAt: 1002,
                payload: {},
              },
              {
                seq: 4,
                ringKey: 'amber-hollow',
                rs: 2,
                ru: 0,
                kind: 'cairn',
                action: 'recharge',
                entityId: 'local-c2',
                clientOpId: 'rem-c-rech',
                authorId: 'guest:mirel',
                authorKind: 'human',
                simTimeS: 62,
                createdAt: 1003,
                payload: {},
              },
              {
                seq: 5,
                ringKey: 'amber-hollow',
                rs: 2,
                ru: 0,
                kind: 'cairn',
                action: 'remove',
                entityId: 'local-c2',
                clientOpId: 'rem-c-del',
                authorId: 'guest:local-1',
                authorKind: 'human',
                simTimeS: 63,
                createdAt: 1004,
                payload: {},
              },
            ]
          : [];
      return new Response(
        JSON.stringify({
          ringKey: 'amber-hollow',
          region: { rs: 2, ru: 0, edgeM: SHARED_WORLD_REGION_EDGE_M },
          since,
          nextSeq: 5,
          hasMore: false,
          ops,
        }),
        { status: 200 },
      );
    };

    const client = createSharedWorldSyncClient({
      origin: 'https://arcward.app',
      ringKey: 'amber-hollow',
      circumferenceM: SMALL_CIRC_M,
      sharedMode: true,
      fetchFn: fetchMock,
      doc: null,
      win: null,
      nav: { onLine: true },
    });

    const appliedActions: string[] = [];
    const bridge = createSharedWorldStoreBridge(client, {
      circumferenceM: () => SMALL_CIRC_M,
      authorId: 'guest:local-1',
      cairns: { log: cairnLog },
      echoStones: { log: echoLog },
      markings: { log: markingLog },
      onApplied: (op) => appliedActions.push(`${op.kind}:${op.action}:${op.entityId}`),
    });

    cairnLog.applyPlace(
      pos,
      'trail',
      VALID_PHRASE,
      10,
      SMALL_CIRC_M,
      'guest:local-1',
      'local-c2',
      undefined,
      false,
    );
    const es = echoLog.applyPlace(
      pos,
      'crystal',
      'welcome',
      VALID_PHRASE,
      11,
      SMALL_CIRC_M,
      'guest:local-1',
      'local-es1',
      undefined,
      false,
    );
    const mk = markingLog.applyStamp(
      pos,
      [0, 1, 0],
      [1, 0, 0],
      0.5,
      'glyph-star',
      'ochre',
      false,
      12,
      SMALL_CIRC_M,
      'guest:local-1',
      'local-m1',
    );

    expect(bridge.pushEchoStoneOp(es.op)).toBe(true);
    expect(bridge.pushMarkingOp(mk.op)).toBe(true);
    expect((await client.flushQueue()).sent).toBe(2);

    const pulled = await client.pullRegion(2, 0);
    // seq 1 self-echo skipped; seqs 2..5 applied cleanly.
    expect(pulled).toEqual({ applied: 4, nextSeq: 5 });
    expect(appliedActions).toEqual([
      'echo-stone:remove:local-es1',
      'marking:erase:local-m1',
      'cairn:recharge:local-c2',
      'cairn:remove:local-c2',
    ]);
    expect(echoLog.get('local-es1')).toBeNull();
    expect(markingLog.get('local-m1')).toBeUndefined();
    expect(cairnLog.get('local-c2')).toBeNull();

    bridge.stop();
    client.stop();
  });
});
