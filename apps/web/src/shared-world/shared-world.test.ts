import { type RingPos, type RingSpec, TILE_BASE_M } from '@arcward/core';
import { ringKey } from '@arcward/ringspec';
import { RingCairnLog, RingEchoStoneLog, RingMarkingLog } from '@arcward/sim';
import { listWorldGenerators } from '@arcward/worldgen';
import { describe, expect, it, vi } from 'vitest';
import type { App, AppRingUpdate } from '../app.ts';
import {
  attachSharedWorldSync,
  SHARED_WORLD_OP_APPLIED_EVENT,
  SHARED_WORLD_SYNC_EVENT,
} from './boot.ts';
import { createSharedWorldSyncClient, type SharedWorldRejectedOp } from './client.ts';
import {
  applyRemoteOpToCairnLog,
  applyRemoteOpToMarkingLog,
  createSharedWorldStoreBridge,
  type SharedWorldOptimisticRollback,
} from './store-bridge.ts';
import {
  classifySharedWorldStrip,
  isSharedWorldPathname,
  neighborRegionCoords,
  normalizeSharedWorldGenerator,
  regionCoordForPos,
  resolveSharedWorldOptionBPairCount,
  SHARED_WORLD_MAX_REGION_COORD,
  SHARED_WORLD_REGION_EDGE_M,
  type SharedWorldOpRecord,
  type SharedWorldOpSubmission,
  type SharedWorldRegionHandoffEvent,
  type SharedWorldSyncStatus,
  wrapSharedWorldAbsS,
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

  it('triggers eager multi-region handoff pulls, prunes distant cursors, and handles in-flight resyncs across s = 0 / C', async () => {
    const pulledRegions: string[] = [];
    const handoffs: SharedWorldRegionHandoffEvent[] = [];
    const gateHold: { release: (() => void) | null } = { release: null };
    let firstPullGate: Promise<void> | null = new Promise<void>((resolve) => {
      gateHold.release = resolve;
    });

    const fetchMock: typeof fetch = async (input) => {
      const u = new URL(String(input));
      const m = u.pathname.match(/\/region\/(-?\d+)\/(-?\d+)$/);
      const rs = Number(m?.[1] ?? 0);
      const ru = Number(m?.[2] ?? 0);
      pulledRegions.push(`${rs}:${ru}`);
      if (firstPullGate && rs === 0 && ru === 0) {
        const gate = firstPullGate;
        firstPullGate = null;
        await gate;
      }
      return new Response(
        JSON.stringify({
          ringKey: 'amber-hollow',
          region: { rs, ru, edgeM: SHARED_WORLD_REGION_EDGE_M },
          since: 0,
          nextSeq: 1,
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
      maxTrackedCursors: 4,
      pollIntervalMs: 60_000,
      fetchFn: fetchMock,
      doc: null,
      win: null,
      nav: { onLine: true },
      onRegionHandoff: (ev) => handoffs.push(ev),
    });

    // Initial position in region (0, 0) center — no handoff yet.
    client.setPosition(makePos(1000, 1000));
    expect(handoffs).toHaveLength(0);

    // Start client -> kicks off initial pull for (0, 0), paused at gate.
    client.start();
    // While initial pull is in-flight, step near the s = 0 / C wrap border (rs=0 + neighbor rs=127)!
    client.setPosition(makePos(50, 1000));
    expect(handoffs).toHaveLength(1);
    expect(handoffs[0]?.enteredRegions).toEqual([{ rs: 127, ru: 0 }]);

    // Release gate -> in-flight syncNow drains pending handoff resync and pulls (127:0) automatically!
    gateHold.release?.();
    await vi.waitFor(() => expect(pulledRegions).toContain('127:0'), {
      interval: 1,
      timeout: 5_000,
    });
    expect(client.telemetry().handoffCount).toBe(1);

    // Traverse 6 distinct regions -> trackedCursors stays strictly bounded <= maxTrackedCursors (4).
    for (let idx = 1; idx <= 6; idx++) {
      client.setPosition(makePos(idx * 2048 + 1000, 1000));
      await client.syncNow();
    }
    expect(client.telemetry().trackedCursors).toBeLessThanOrEqual(4);
    expect(client.status().activeRegions).toEqual([{ rs: 6, ru: 0 }]);

    client.stop();
  });

  it('keeps a cairn acknowledged by a held 201 when the only queue slot is in flight', async () => {
    const log = new RingCairnLog('amber-hollow');
    const acked: string[] = [];
    const post: { release?: () => void } = {};
    const response = new Promise<Response>((resolve) => {
      post.release = () => resolve(new Response('{}', { status: 201 }));
    });
    const client = createSharedWorldSyncClient({
      origin: 'https://arcward.app',
      ringKey: 'amber-hollow',
      circumferenceM: SMALL_CIRC_M,
      sharedMode: true,
      maxPendingOps: 1,
      useWorker: false,
      fetchFn: () => response,
      now: () => 10_000,
      doc: null,
      win: null,
      nav: { onLine: true },
      onOpAck: ({ op }) => acked.push(op.entityId),
    });
    const bridge = createSharedWorldStoreBridge(client, {
      circumferenceM: () => SMALL_CIRC_M,
      authorId: 'guest:local',
      cairns: { log },
    });
    const place = (id: string) =>
      log.applyPlace(
        makePos(4200, 100),
        'trail',
        VALID_PHRASE,
        1,
        SMALL_CIRC_M,
        'guest:local',
        id,
        undefined,
        false,
      ).op;
    try {
      const first = place('first');
      expect(bridge.pushCairnOp(first)).toBe(true);
      const flushing = client.flushQueue();
      expect(bridge.pushCairnOp(first)).toBe(false);
      const queued = bridge.pushCairnOp(place('second'));
      expect(post.release).toBeDefined();
      post.release?.();
      expect(await flushing).toEqual({ sent: 1, failed: 0, remaining: 0 });
      expect(log.get('first')).not.toBeNull();
      expect(acked).toEqual(['first']);
      expect(queued).toBe(false);
      expect(log.get('second')).toBeNull();
      expect(client.telemetry()).toMatchObject({ sentCount: 1, evictedCount: 1 });
      expect(bridge.rollbackCount()).toBe(1);
      expect(bridge.pendingOptimisticCount()).toBe(0);
    } finally {
      bridge.stop();
      client.stop();
    }
  });

  it('honors Retry-After, records retry/exhausted/evicted telemetry, and rolls back rejected optimistic store ops', async () => {
    let clock = 50_000;
    let retryHits = 0;
    const rejected: SharedWorldRejectedOp[] = [];
    const rollbacks: SharedWorldOptimisticRollback[] = [];

    const fetchMock: typeof fetch = async (_input, init) => {
      const body = JSON.parse(String(init?.body ?? '{}')) as SharedWorldOpSubmission;
      if (body.entityId === 'cairn-403') {
        return new Response(JSON.stringify({ error: 'forbidden' }), { status: 403 });
      }
      if (body.entityId === 'echo-exhaust') {
        retryHits += 1;
        return new Response(JSON.stringify({ error: 'busy' }), {
          status: 429,
          headers: { 'Retry-After': '3' },
        });
      }
      if (body.entityId === 'mark-ok') {
        return new Response(JSON.stringify({ ok: true, duplicate: false }), { status: 201 });
      }
      return new Response(JSON.stringify({ error: 'retry' }), { status: 503 });
    };

    const cairnLog = new RingCairnLog('amber-hollow');
    const echoLog = new RingEchoStoneLog('amber-hollow');
    const markingLog = new RingMarkingLog('amber-hollow');
    const cairnSave = vi.fn();
    const echoSave = vi.fn();

    const client = createSharedWorldSyncClient({
      origin: 'https://arcward.app',
      ringKey: 'amber-hollow',
      circumferenceM: SMALL_CIRC_M,
      sharedMode: true,
      maxPendingOps: 3,
      maxAttempts: 2,
      baseBackoffMs: 500,
      fetchFn: fetchMock,
      now: () => clock,
      doc: null,
      win: null,
      nav: { onLine: true },
      onOpRejected: (info) => rejected.push(info),
    });

    const bridge = createSharedWorldStoreBridge(client, {
      circumferenceM: () => SMALL_CIRC_M,
      authorId: 'guest:local-1',
      cairns: { log: cairnLog, store: { save: cairnSave } },
      echoStones: { log: echoLog, store: { save: echoSave } },
      markings: { log: markingLog },
      onRollback: (info) => rollbacks.push(info),
    });

    const pos = makePos(4200, 100);
    const cEvict = cairnLog.applyPlace(
      pos,
      'trail',
      VALID_PHRASE,
      10,
      SMALL_CIRC_M,
      'guest:local-1',
      'cairn-evict',
      undefined,
      false,
    );
    const cForbidden = cairnLog.applyPlace(
      pos,
      'trail',
      VALID_PHRASE,
      11,
      SMALL_CIRC_M,
      'guest:local-1',
      'cairn-403',
      undefined,
      false,
    );
    const eExhaust = echoLog.applyPlace(
      pos,
      'crystal',
      'welcome',
      VALID_PHRASE,
      12,
      SMALL_CIRC_M,
      'guest:local-1',
      'echo-exhaust',
      undefined,
      false,
    );
    const mOk = markingLog.applyStamp(
      pos,
      [0, 1, 0],
      [1, 0, 0],
      0.5,
      'glyph-star',
      'ochre',
      false,
      13,
      SMALL_CIRC_M,
      'guest:local-1',
      'mark-ok',
    );

    // Enqueue 4 ops into maxPendingOps=3 -> cairn-evict is evicted & immediately rolled back!
    expect(bridge.pushCairnOp(cEvict.op)).toBe(true);
    expect(bridge.pushCairnOp(cForbidden.op)).toBe(true);
    expect(bridge.pushEchoStoneOp(eExhaust.op)).toBe(true);
    expect(bridge.pushMarkingOp(mOk.op)).toBe(true);

    expect(cairnLog.get('cairn-evict')).toBeNull();
    expect(client.telemetry().evictedCount).toBe(1);
    expect(rollbacks[0]?.kind).toBe('evicted');
    expect(rollbacks[0]?.rolledBack).toBe(true);

    // Flush 1: cairn-403 permanently rejected -> rolled back; echo-exhaust gets 429 Retry-After: 3s; mark-ok acked!
    const f1 = await client.flushQueue();
    expect(f1).toEqual({ sent: 1, failed: 2, remaining: 1 });
    expect(cairnLog.get('cairn-403')).toBeNull();
    expect(markingLog.get('mark-ok')?.stampId).toBe('glyph-star');
    expect(client.telemetry().retryCount).toBe(1);
    expect(client.telemetry().lastRetryDelayMs).toBe(3_000);
    expect(bridge.pendingOptimisticCount()).toBe(1);

    // After 1s (< Retry-After 3s), echo-exhaust is NOT retried yet.
    clock += 1_000;
    expect((await client.flushQueue()).failed).toBe(0);
    expect(retryHits).toBe(1);

    // After 3s total, 2nd attempt hits maxAttempts=2 -> exhausted & rolled back cleanly!
    clock += 2_000;
    const f2 = await client.flushQueue();
    expect(f2).toEqual({ sent: 0, failed: 1, remaining: 0 });
    expect(retryHits).toBe(2);
    expect(echoLog.get('echo-exhaust')).toBeNull();
    expect(echoSave).toHaveBeenCalledTimes(1);
    expect(client.telemetry().exhaustedCount).toBe(1);
    expect(client.telemetry().rejectedCount).toBe(3);
    expect(client.telemetry().sentCount).toBe(1);
    expect(bridge.rollbackCount()).toBe(3);
    expect(bridge.pendingOptimisticCount()).toBe(0);
    expect(rejected.map((r) => r.kind)).toEqual(['evicted', 'permanent', 'exhausted']);

    bridge.stop();
    client.stop();
  });

  it('keeps >256 still-pending optimistic placements tracked up to maxPendingOps so late rejections and evictions still roll back (#5352)', async () => {
    const pos = makePos(4200, 100);
    const cairnLog = new RingCairnLog('amber-hollow');
    const cairnSave = vi.fn();
    const rollbacks: SharedWorldOptimisticRollback[] = [];

    const fetchMock: typeof fetch = async (_input, init) => {
      const body = JSON.parse(String(init?.body ?? '{}')) as SharedWorldOpSubmission;
      if (body.entityId === 'cairn-1') {
        return new Response(JSON.stringify({ error: 'invalid placement' }), { status: 400 });
      }
      return new Response(JSON.stringify({ ok: true, duplicate: false }), { status: 201 });
    };

    const client = createSharedWorldSyncClient({
      origin: 'https://arcward.app',
      ringKey: 'amber-hollow',
      circumferenceM: SMALL_CIRC_M,
      sharedMode: true,
      maxPendingOps: 300,
      useWorker: false,
      fetchFn: fetchMock,
      now: () => 60_000,
      doc: null,
      win: null,
      nav: { onLine: true },
    });

    const bridge = createSharedWorldStoreBridge(client, {
      circumferenceM: () => SMALL_CIRC_M,
      authorId: 'guest:local-1',
      cairns: { log: cairnLog, store: { save: cairnSave } },
      onRollback: (info) => rollbacks.push(info),
    });

    const place = (id: string, simTimeS: number) =>
      cairnLog.applyPlace(
        pos,
        'trail',
        VALID_PHRASE,
        simTimeS,
        SMALL_CIRC_M,
        'guest:local-1',
        id,
        undefined,
        false,
      ).op;

    try {
      expect(client.maxPendingOps()).toBe(300);

      for (let i = 0; i < 300; i++) {
        expect(bridge.pushCairnOp(place(`cairn-${i}`, 10 + i))).toBe(true);
      }
      expect(bridge.pendingOptimisticCount()).toBe(300);
      expect(cairnLog.get('cairn-0')).not.toBeNull();
      expect(cairnLog.get('cairn-1')).not.toBeNull();

      // 301st placement overflows maxPendingOps=300 and must still roll back cairn-0.
      expect(bridge.pushCairnOp(place('cairn-300', 310))).toBe(true);
      expect(cairnLog.get('cairn-0')).toBeNull();
      expect(bridge.rollbackCount()).toBe(1);
      expect(bridge.pendingOptimisticCount()).toBe(300);
      expect(rollbacks[0]).toMatchObject({
        kind: 'evicted',
        rolledBack: true,
        op: { entityId: 'cairn-0' },
      });

      // Flushing now rejects cairn-1 (earliest remaining op) with HTTP 400 and acks the rest.
      const flushed = await client.flushQueue();
      expect(flushed).toEqual({ sent: 299, failed: 1, remaining: 0 });
      expect(cairnLog.get('cairn-1')).toBeNull();
      expect(cairnLog.get('cairn-2')).not.toBeNull();
      expect(cairnLog.get('cairn-300')).not.toBeNull();
      expect(bridge.rollbackCount()).toBe(2);
      expect(bridge.pendingOptimisticCount()).toBe(0);
      expect(cairnSave).toHaveBeenCalledTimes(2);
      expect(rollbacks[1]).toMatchObject({
        kind: 'permanent',
        status: 400,
        rolledBack: true,
        op: { entityId: 'cairn-1' },
      });
    } finally {
      bridge.stop();
      client.stop();
    }

    // Verify the upper clamp ceiling (1024) never untracks pending ops either.
    const maxLog = new RingCairnLog('amber-hollow');
    const maxClient = createSharedWorldSyncClient({
      origin: 'https://arcward.app',
      ringKey: 'amber-hollow',
      circumferenceM: SMALL_CIRC_M,
      sharedMode: true,
      maxPendingOps: 2048, // clamps to 1024
      useWorker: false,
      fetchFn: fetchMock,
      now: () => 60_000,
      doc: null,
      win: null,
      nav: { onLine: true },
    });
    const maxBridge = createSharedWorldStoreBridge(maxClient, {
      circumferenceM: () => SMALL_CIRC_M,
      authorId: 'guest:local-1',
      cairns: { log: maxLog },
    });
    try {
      expect(maxClient.maxPendingOps()).toBe(1024);
      for (let i = 0; i < 1024; i++) {
        const op = maxLog.applyPlace(
          pos,
          'trail',
          VALID_PHRASE,
          10 + i,
          SMALL_CIRC_M,
          'guest:local-1',
          `max-${i}`,
          undefined,
          false,
        ).op;
        expect(maxBridge.pushCairnOp(op)).toBe(true);
      }
      expect(maxBridge.pendingOptimisticCount()).toBe(1024);

      const overflowOp = maxLog.applyPlace(
        pos,
        'trail',
        VALID_PHRASE,
        2000,
        SMALL_CIRC_M,
        'guest:local-1',
        'max-1024',
        undefined,
        false,
      ).op;
      expect(maxBridge.pushCairnOp(overflowOp)).toBe(true);
      expect(maxLog.get('max-0')).toBeNull();
      expect(maxLog.get('max-1024')).not.toBeNull();
      expect(maxBridge.rollbackCount()).toBe(1);
      expect(maxBridge.pendingOptimisticCount()).toBe(1024);
    } finally {
      maxBridge.stop();
      maxClient.stop();
    }
  });

  it('normalizes >= 24 built-in generators, O’Neill Option B 3L+3W strips (even 6, odd 3, defaulted oneill-banded-v1), and propagates habitat across ring changes', () => {
    const generators = listWorldGenerators();
    expect(generators.length).toBeGreaterThanOrEqual(24);
    for (const gen of generators) {
      expect(normalizeSharedWorldGenerator(gen.id)).toBe(gen.id);
    }
    expect(normalizeSharedWorldGenerator('  Future-Biome-V9  ')).toBe('future-biome-v9');
    expect(normalizeSharedWorldGenerator(undefined)).toBe('ring-v1');

    // Option B pair counts: even 6, odd 3, defaulted oneill-banded-v1 -> 3 pairs (3L+3W); Option A / open ring -> 0.
    expect(resolveSharedWorldOptionBPairCount({ ends: 'caps', bands: 6 })).toBe(3);
    expect(resolveSharedWorldOptionBPairCount({ ends: 'caps', bands: 3 })).toBe(3);
    expect(
      resolveSharedWorldOptionBPairCount({ ends: 'caps', generator: 'oneill-banded-v1' }),
    ).toBe(3);
    expect(
      resolveSharedWorldOptionBPairCount({
        ends: 'caps',
        bands: 1,
        generator: 'oneill-banded-v1',
      }),
    ).toBe(0);
    expect(resolveSharedWorldOptionBPairCount({ ends: 'rim', generator: 'oneill-banded-v1' })).toBe(
      0,
    );

    // Strip classification across wrap-safe multi-tile coordinates (20,480 m O'Neill cylinder -> 3,413.3 m per strip).
    const oneillSpec = {
      ends: 'caps' as const,
      generator: 'oneill-banded-v1',
      circumferenceM: 20_480,
    };
    expect(classifySharedWorldStrip(makePos(1_000, 0), oneillSpec)).toEqual({
      surface: 'land-strip',
      onWindow: false,
      stripIndex: 1,
      pairCount: 3,
    });
    expect(classifySharedWorldStrip(makePos(4_500, 0), oneillSpec)).toEqual({
      surface: 'window-strip',
      onWindow: true,
      stripIndex: 1,
      pairCount: 3,
    });
    // Multi-tile wrap: 10 full wraps + 4,500 m lands on the same Window Strip 1/3.
    const hugeTs0 = Math.floor((10 * 20_480 + 4_500) / TILE_BASE_M);
    const hugeRem = 10 * 20_480 + 4_500 - hugeTs0 * TILE_BASE_M;
    expect(classifySharedWorldStrip({ ts0: hugeTs0, s: hugeRem, u: 0, h: 5 }, oneillSpec)).toEqual({
      surface: 'window-strip',
      onWindow: true,
      stripIndex: 1,
      pairCount: 3,
    });
    expect(
      classifySharedWorldStrip(makePos(4_500, 0), {
        ends: 'caps',
        bands: 1,
        circumferenceM: 20_480,
      }).surface,
    ).toBe('option-a-cylinder');
    expect(
      classifySharedWorldStrip(makePos(4_500, 0), {
        ends: 'rim',
        generator: 'sea-stacks-v1',
        circumferenceM: SMALL_CIRC_M,
      }).surface,
    ).toBe('open-ring');

    // attachSharedWorldSync propagates habitat metadata on boot & onRingChange, and emits zero events after stop().
    const ringChangeCbs: ((next: AppRingUpdate) => void)[] = [];
    const dispatched: SharedWorldSyncStatus[] = [];
    const fakeEventDoc = {
      dispatchEvent(ev: Event) {
        dispatched.push((ev as CustomEvent<SharedWorldSyncStatus>).detail);
        return true;
      },
    };
    const app = {
      spec: {
        ...makeFakeSpec('island-three', 20_480),
        ends: 'caps' as const,
        bands: 3,
        generator: 'oneill-banded-v1',
      },
      readLiveView: () => ({ tick: 1, pos: makePos(4_500, 0), look: [0, 0] as const }),
      readCurrentView: () => null,
      onRingChange: (cb: (next: AppRingUpdate) => void) => {
        ringChangeCbs.push(cb);
        return () => {
          const idx = ringChangeCbs.indexOf(cb);
          if (idx >= 0) ringChangeCbs.splice(idx, 1);
        };
      },
    } as unknown as Pick<App, 'spec' | 'readLiveView' | 'readCurrentView' | 'onRingChange'>;

    const ctrl = attachSharedWorldSync(app, {
      pathname: '/r/island-three',
      eventDoc: fakeEventDoc,
      doc: null,
      win: null,
      nav: { onLine: true },
    });
    expect(ctrl.habitat()).toEqual({
      generator: 'oneill-banded-v1',
      ends: 'caps',
      optionBPairCount: 3,
    });
    expect(ctrl.status().stripSurface).toBe('window-strip');
    expect(ctrl.status().generator).toBe('oneill-banded-v1');
    expect(ctrl.status().optionBPairCount).toBe(3);

    for (const cb of [...ringChangeCbs]) {
      cb({
        spec: {
          ...makeFakeSpec('basalt-steppe', SMALL_CIRC_M),
          ends: 'rim',
          generator: 'obsidian-steppes-v1',
        },
        spawn: makePos(1_000, 0),
      } as unknown as AppRingUpdate);
    }
    expect(ctrl.habitat()).toEqual({
      generator: 'obsidian-steppes-v1',
      ends: 'rim',
      optionBPairCount: 0,
    });
    expect(ctrl.status().stripSurface).toBe('open-ring');

    const countBeforeStop = dispatched.length;
    ctrl.stop();
    expect(ringChangeCbs).toHaveLength(0);
    expect(dispatched.length).toBe(countBeforeStop);
  });

  it('backs off region pulls with Retry-After, deduplicates passive lifecycle events via WeakSet, and resets cleanly on online/setRing/stop', async () => {
    let clock = 10_000;
    let pullCalls = 0;
    let failMode: '429' | 'ok' = '429';
    const docListeners = new Map<string, Map<EventListenerOrEventListenerObject, unknown>>();
    const winListeners = new Map<string, Map<EventListenerOrEventListenerObject, unknown>>();

    const makeTarget = (store: Map<string, Map<EventListenerOrEventListenerObject, unknown>>) => ({
      addEventListener(type: string, fn: EventListenerOrEventListenerObject, opts?: unknown) {
        let bucket = store.get(type);
        if (!bucket) {
          bucket = new Map();
          store.set(type, bucket);
        }
        bucket.set(fn, opts);
      },
      removeEventListener(type: string, fn: EventListenerOrEventListenerObject) {
        store.get(type)?.delete(fn);
      },
    });

    const docStub = {
      visibilityState: 'visible' as DocumentVisibilityState,
      ...makeTarget(docListeners),
    };
    const winStub = makeTarget(winListeners);

    const fetchMock: typeof fetch = async (input) => {
      pullCalls += 1;
      const u = new URL(String(input));
      if (failMode === '429') {
        return new Response(JSON.stringify({ error: 'slow down' }), {
          status: 429,
          headers: { 'Retry-After': '4' },
        });
      }
      const m = u.pathname.match(/\/region\/(-?\d+)\/(-?\d+)$/);
      return new Response(
        JSON.stringify({
          ringKey: 'amber-hollow',
          region: {
            rs: Number(m?.[1] ?? 0),
            ru: Number(m?.[2] ?? 0),
            edgeM: SHARED_WORLD_REGION_EDGE_M,
          },
          since: 0,
          nextSeq: 1,
          hasMore: false,
          ops: [],
        }),
        { status: 200 },
      );
    };

    const handoffs: SharedWorldRegionHandoffEvent[] = [];
    const client = createSharedWorldSyncClient({
      origin: 'https://arcward.app',
      ringKey: 'amber-hollow',
      circumferenceM: SMALL_CIRC_M,
      generator: 'mangrove-deltas-v1',
      ends: 'rim',
      sharedMode: true,
      baseBackoffMs: 500,
      pollIntervalMs: 60_000,
      fetchFn: fetchMock,
      now: () => clock,
      doc: docStub,
      win: winStub,
      nav: { onLine: true },
      onRegionHandoff: (ev) => handoffs.push(ev),
    });

    client.setPosition(makePos(1_000, 1_000));
    client.start();
    await vi.waitFor(() => expect(pullCalls).toBe(1), { interval: 1, timeout: 5_000 });
    expect(client.telemetry().pullRetryCount).toBe(1);
    expect(client.telemetry().lastPullBackoffMs).toBe(4_000);
    expect(client.telemetry().nextPullAllowedMs).toBe(14_000);

    // Passive listener registration verified on both doc and win.
    for (const opts of docListeners.get('visibilitychange')?.values() ?? []) {
      expect(opts).toEqual({ passive: true });
    }
    for (const opts of winListeners.get('online')?.values() ?? []) {
      expect(opts).toEqual({ passive: true });
    }

    // Region handoff during active pull backoff emits handoff metadata cleanly WITHOUT hammering fetch.
    clock += 1_000; // 11_000 < 14_000
    client.setPosition(makePos(3_000, 1_000));
    await Promise.resolve();
    await new Promise<void>((r) => queueMicrotask(r));
    expect(handoffs).toHaveLength(1);
    expect(handoffs[0]?.generator).toBe('mangrove-deltas-v1');
    expect(handoffs[0]?.stripSurface).toBe('open-ring');
    expect(pullCalls).toBe(1);

    // Online event resets pull backoff immediately, and duplicate dispatch of the same Event object is WeakSet-deduplicated.
    failMode = 'ok';
    const onlineEv = new Event('online');
    const onlineFns = [...(winListeners.get('online')?.keys() ?? [])];
    expect(onlineFns).toHaveLength(1);
    const fn = onlineFns[0] as (ev: Event) => void;
    fn(onlineEv);
    fn(onlineEv); // duplicate same Event instance -> ignored!
    await vi.waitFor(() => expect(pullCalls).toBe(2), { interval: 1, timeout: 5_000 });
    expect(client.telemetry().lastPullBackoffMs).toBe(0);
    expect(client.telemetry().nextPullAllowedMs).toBe(0);

    // Ring change clears pull backoff cleanly too.
    failMode = '429';
    await client.pullRegion(1, 0);
    expect(client.telemetry().lastPullBackoffMs).toBe(4_000);
    client.setRing('next-world', 20_480, true, {
      generator: 'oneill-banded-v1',
      ends: 'caps',
    });
    expect(client.telemetry().lastPullBackoffMs).toBe(0);
    expect(client.telemetry().nextPullAllowedMs).toBe(0);
    expect(client.habitat().optionBPairCount).toBe(3);

    // Clean stop() detaches every listener with zero leaks.
    client.stop();
    expect(docListeners.get('visibilitychange')?.size ?? 0).toBe(0);
    expect(winListeners.get('online')?.size ?? 0).toBe(0);
    expect(winListeners.get('offline')?.size ?? 0).toBe(0);
  });

  it('hardens Option B NaN bands, region bounds, mid-flight flushQueue eviction races, Object.hasOwn remote ops, and store-bridge pos/vec3/radius bounds', async () => {
    // 1. Non-finite bands on oneill-banded-v1 default cleanly to 3 pairs (3L+3W), preserving explicit bands: 1 Option A
    expect(
      resolveSharedWorldOptionBPairCount({
        ends: 'caps',
        bands: Number.NaN,
        generator: ' ONEILL-BANDED-V1 ',
      }),
    ).toBe(3);
    expect(
      resolveSharedWorldOptionBPairCount({
        ends: 'caps',
        bands: 1,
        generator: 'oneill-banded-v1',
      }),
    ).toBe(0);

    // 2. Out-of-bounds region coordinates rejected before network send/pull + Object.hasOwn remote op check
    const resolvers: Array<() => void> = [];
    const fetchWaiters: Array<() => void> = [];
    const waitForPost = (): Promise<void> =>
      resolvers.length > 0
        ? Promise.resolve()
        : new Promise<void>((resolve) => {
            fetchWaiters.push(resolve);
          });

    let getCalls = 0;
    const fetchFn = ((_input: RequestInfo | URL, init?: RequestInit) => {
      if (init?.method === 'GET') {
        getCalls += 1;
        const inheritedOp = Object.create({
          seq: 1,
          ringKey: 'amber-hollow',
          rs: 0,
          ru: 0,
          kind: 'cairn',
          action: 'place',
          entityId: 'proto-c1',
          clientOpId: 'proto-op-1',
          authorId: 'guest:a',
          authorKind: 'human',
          simTimeS: 1,
          createdAt: 1000,
          payload: {},
        });
        return Promise.resolve(
          new Response(JSON.stringify({ nextSeq: 1, hasMore: false, ops: [inheritedOp] }), {
            status: 200,
          }),
        );
      }
      return new Promise<Response>((resolve) => {
        resolvers.push(() =>
          resolve(new Response(JSON.stringify({ ok: true, duplicate: false }), { status: 201 })),
        );
        fetchWaiters.shift()?.();
      });
    }) as unknown as typeof fetch;

    const acked: string[] = [];
    const client = createSharedWorldSyncClient({
      origin: 'https://arcward.app',
      ringKey: 'amber-hollow',
      circumferenceM: SMALL_CIRC_M,
      sharedMode: true,
      maxPendingOps: 2,
      fetchFn,
      now: () => 10_000,
      doc: null,
      win: null,
      nav: { onLine: true },
      onOpAck: (a) => acked.push(a.op.clientOpId),
    });

    // Reject out-of-bounds rs/ru on enqueueOp & pullRegion without touching fetch
    expect(
      client.enqueueOp({
        rs: SHARED_WORLD_MAX_REGION_COORD + 1,
        ru: 0,
        kind: 'cairn',
        action: 'place',
        entityId: 'oob-1',
        clientOpId: 'op-oob',
        authorId: 'guest:a',
        authorKind: 'human',
        simTimeS: 1,
        payload: {},
      }),
    ).toBe(false);
    expect(await client.pullRegion(SHARED_WORLD_MAX_REGION_COORD + 1, 0)).toEqual({
      applied: 0,
      nextSeq: 0,
    });
    expect(getCalls).toBe(0);

    // Overflow must evict the oldest waiting op, not the one already being posted.
    const mkOp = (id: string): SharedWorldOpSubmission => ({
      rs: 0,
      ru: 0,
      kind: 'cairn',
      action: 'place',
      entityId: id,
      clientOpId: id,
      authorId: 'guest:a',
      authorKind: 'human',
      simTimeS: 1,
      payload: {},
    });
    expect(client.enqueueOp(mkOp('op-1'))).toBe(true);
    expect(client.enqueueOp(mkOp('op-2'))).toBe(true);
    const flushPromise = client.flushQueue();
    await waitForPost();
    expect(client.enqueueOp(mkOp('op-3'))).toBe(true);
    expect(client.status().pendingCount).toBe(2);
    resolvers.shift()?.();
    await waitForPost();
    resolvers.shift()?.();
    await flushPromise;
    expect(acked).toEqual(['op-1', 'op-3']);
    expect(client.status().pendingCount).toBe(0);

    // 3. store-bridge rejects int32-overflow pos, zero-length normal/tangent, and out-of-range marking radiusM
    const cairnLog = new RingCairnLog('amber-hollow');
    expect(
      applyRemoteOpToCairnLog(
        {
          seq: 1,
          ringKey: 'amber-hollow',
          rs: 0,
          ru: 0,
          kind: 'cairn',
          action: 'place',
          entityId: 'c-oob',
          clientOpId: 'op-c-oob',
          authorId: 'guest:a',
          authorKind: 'human',
          simTimeS: 1,
          createdAt: 1000,
          payload: {
            cairnKind: 'trail',
            pos: { ts0: 0x80000000, s: 10, u: 10, h: 5 },
            phrase: VALID_PHRASE,
          },
        },
        cairnLog,
        SMALL_CIRC_M,
      ),
    ).toBe(false);

    const markLog = new RingMarkingLog('amber-hollow');
    expect(
      applyRemoteOpToMarkingLog(
        {
          seq: 2,
          ringKey: 'amber-hollow',
          rs: 0,
          ru: 0,
          kind: 'marking',
          action: 'stamp',
          entityId: 'm-zero-vec',
          clientOpId: 'op-m-zero',
          authorId: 'guest:a',
          authorKind: 'human',
          simTimeS: 1,
          createdAt: 1000,
          payload: {
            pos: makePos(100),
            normal: [0, 0, 0],
            tangent: [1, 0, 0],
            radiusM: 0.6,
            stampId: 'handprint',
            pigment: 'ochre',
            sheltered: false,
          },
        },
        markLog,
        SMALL_CIRC_M,
      ),
    ).toBe(false);

    expect(
      applyRemoteOpToMarkingLog(
        {
          seq: 3,
          ringKey: 'amber-hollow',
          rs: 0,
          ru: 0,
          kind: 'marking',
          action: 'stamp',
          entityId: 'm-big-radius',
          clientOpId: 'op-m-big',
          authorId: 'guest:a',
          authorKind: 'human',
          simTimeS: 1,
          createdAt: 1000,
          payload: {
            pos: makePos(100),
            normal: [0, 0, 1],
            tangent: [1, 0, 0],
            radiusM: 5.0,
            stampId: 'handprint',
            pigment: 'ochre',
            sheltered: false,
          },
        },
        markLog,
        SMALL_CIRC_M,
      ),
    ).toBe(false);

    client.stop();

    // 4. Overflow-safe wrapSharedWorldAbsS at extreme ts0/s, non-http origin rejection, missing res.headers on 429,
    //    and prototype-inherited payload / sparse vec3 rejection in store-bridge.
    const wrappedExtreme = wrapSharedWorldAbsS({ ts0: 1e305, s: 1e308, u: 0, h: 0 }, SMALL_CIRC_M);
    expect(Number.isFinite(wrappedExtreme)).toBe(true);
    expect(wrappedExtreme).toBeGreaterThanOrEqual(0);
    expect(wrappedExtreme).toBeLessThan(SMALL_CIRC_M);
    expect(Object.is(wrapSharedWorldAbsS({ ts0: 0, s: -0, u: 0, h: 0 }, SMALL_CIRC_M), 0)).toBe(
      true,
    );

    let capturedUrl = '';
    const hdrlessClient = createSharedWorldSyncClient({
      origin: 'javascript:alert(1)',
      ringKey: 'amber-hollow',
      circumferenceM: SMALL_CIRC_M,
      sharedMode: true,
      fetchFn: (async (input: RequestInfo | URL) => {
        capturedUrl = String(input);
        return {
          ok: false,
          status: 429,
          json: async () => ({ error: 'slow' }),
        } as unknown as Response;
      }) as unknown as typeof fetch,
      now: () => 20_000,
      doc: null,
      win: null,
      nav: { onLine: true },
    });
    expect(hdrlessClient.enqueueOp(mkOp('op-hdrless'))).toBe(true);
    const flushRes = await hdrlessClient.flushQueue();
    expect(capturedUrl.startsWith('/_/w/amber-hollow/ops')).toBe(true);
    expect(flushRes.remaining).toBe(1);
    hdrlessClient.stop();

    const inheritedPayload = Object.create({
      cairnKind: 'trail',
      pos: makePos(50),
      phrase: VALID_PHRASE,
    });
    expect(
      applyRemoteOpToCairnLog(
        {
          seq: 10,
          ringKey: 'amber-hollow',
          rs: 0,
          ru: 0,
          kind: 'cairn',
          action: 'place',
          entityId: 'c-proto',
          clientOpId: 'op-c-proto',
          authorId: 'guest:a',
          authorKind: 'human',
          simTimeS: 1,
          createdAt: 1000,
          payload: inheritedPayload,
        },
        cairnLog,
        SMALL_CIRC_M,
      ),
    ).toBe(false);
    const sparseVec = new Array(3) as unknown as [number, number, number];
    expect(
      applyRemoteOpToMarkingLog(
        {
          seq: 11,
          ringKey: 'amber-hollow',
          rs: 0,
          ru: 0,
          kind: 'marking',
          action: 'stamp',
          entityId: 'm-sparse',
          clientOpId: 'op-m-sparse',
          authorId: 'guest:a',
          authorKind: 'human',
          simTimeS: 1,
          createdAt: 1000,
          payload: {
            pos: makePos(50),
            normal: sparseVec,
            tangent: [1, 0, 0],
            radiusM: 0.6,
            stampId: 'handprint',
            pigment: 'ochre',
            sheltered: false,
          },
        },
        markLog,
        SMALL_CIRC_M,
      ),
    ).toBe(false);
  });

  it('mounts createSharedWorldStoreBridge in attachSharedWorldSync, hydrates stores, delivers remote ops, and disposes on ring switch & stop (#6139)', async () => {
    const specA = makeFakeSpec('amber-hollow');
    const specB = { ...makeFakeSpec('bishop-vista'), seed: 654321n };
    const rkA = ringKey(specA);
    const rkB = ringKey(specB);
    expect(rkB).not.toBe(rkA);
    const ringListeners: Array<(next: AppRingUpdate) => void> = [];
    const appliedOps: SharedWorldOpRecord[] = [];
    const appliedEvents: Array<{ ringKey: string; op: SharedWorldOpRecord }> = [];
    let currentPathname = `/w/${specA.name}`;

    const opPos = makePos(4200, 120, 80);
    const remoteByRing: Record<string, SharedWorldOpRecord[]> = {
      [rkA]: [
        {
          seq: 1,
          ringKey: rkA,
          rs: 2,
          ru: 0,
          kind: 'cairn',
          action: 'place',
          entityId: 'boot-cairn-a',
          clientOpId: 'rem-boot-c1',
          authorId: 'guest:alice',
          authorKind: 'human',
          simTimeS: 15,
          createdAt: 1000,
          payload: { cairnKind: 'beacon', pos: opPos, phrase: VALID_PHRASE },
        },
        {
          seq: 2,
          ringKey: rkA,
          rs: 2,
          ru: 0,
          kind: 'echo-stone',
          action: 'place',
          entityId: 'boot-echo-a',
          clientOpId: 'rem-boot-e1',
          authorId: 'guest:alice',
          authorKind: 'human',
          simTimeS: 20,
          createdAt: 1100,
          payload: { pos: opPos, timbre: 'brass', cadence: 'wonder', phrase: VALID_PHRASE },
        },
        {
          seq: 3,
          ringKey: rkA,
          rs: 2,
          ru: 0,
          kind: 'marking',
          action: 'stamp',
          entityId: 'boot-mark-a',
          clientOpId: 'rem-boot-m1',
          authorId: 'guest:alice',
          authorKind: 'human',
          simTimeS: 25,
          createdAt: 1200,
          payload: {
            pos: opPos,
            normal: [0, 1, 0],
            tangent: [1, 0, 0],
            radiusM: 0.5,
            stampId: 'glyph-star',
            pigment: 'ochre',
            sheltered: false,
          },
        },
      ],
      [rkB]: [
        {
          seq: 1,
          ringKey: rkB,
          rs: 0,
          ru: 0,
          kind: 'cairn',
          action: 'place',
          entityId: 'boot-cairn-b',
          clientOpId: 'rem-boot-c2',
          authorId: 'guest:bob',
          authorKind: 'human',
          simTimeS: 30,
          createdAt: 2000,
          payload: { cairnKind: 'trail', pos: makePos(100, 100, 10), phrase: VALID_PHRASE },
        },
      ],
    };

    const fetchMock: typeof fetch = async (input) => {
      const url = new URL(String(input));
      const match = /\/_\/w\/([^/]+)\/region\/(-?\d+)\/(-?\d+)/.exec(url.pathname);
      const rk = match ? decodeURIComponent(match[1] ?? '') : '';
      const rs = Number(match?.[2] ?? '0');
      const ru = Number(match?.[3] ?? '0');
      const since = Number(url.searchParams.get('since') ?? '0');
      const ops = since === 0 ? (remoteByRing[rk] ?? []) : [];
      return new Response(
        JSON.stringify({
          ringKey: rk,
          region: { rs, ru, edgeM: 2048 },
          since,
          nextSeq: ops.length,
          hasMore: false,
          ops,
        }),
        { status: 200 },
      );
    };

    // Pre-seed cairn store asynchronously to test concurrent load + in-flight remote op replay.
    const existingSeededLog = new RingCairnLog(rkA);
    existingSeededLog.applyPlace(
      makePos(500, 0, 20),
      'trail',
      VALID_PHRASE,
      5,
      SMALL_CIRC_M,
      'guest:local',
      'seeded-local-cairn',
    );
    const seededSnap = existingSeededLog.exportSnapshot();
    let resolveLoadA: ((snap: typeof seededSnap | null) => void) | undefined;
    const savedCairns: unknown[] = [];
    const flushedCount = { n: 0 };
    const disposedCustomStore = vi.fn();

    const customCairnStore = {
      load: vi.fn(
        (rk: string) =>
          new Promise<typeof seededSnap | null>((resolve) => {
            if (rk === rkA) {
              resolveLoadA = resolve;
            } else {
              resolve(null);
            }
          }),
      ),
      save: vi.fn((snap: unknown) => {
        savedCairns.push(snap);
      }),
      flush: vi.fn(async () => {
        flushedCount.n += 1;
      }),
      dispose: disposedCustomStore,
    };

    const fakeApp = {
      spec: specA,
      readLiveView: () => ({ tick: 1, pos: opPos, look: [0, 0] as const }),
      readCurrentView: () => null,
      onRingChange(cb: (next: AppRingUpdate) => void) {
        ringListeners.push(cb);
        return () => {
          const idx = ringListeners.indexOf(cb);
          if (idx >= 0) ringListeners.splice(idx, 1);
        };
      },
    } as unknown as Pick<App, 'spec' | 'readLiveView' | 'readCurrentView' | 'onRingChange'>;

    const controller = attachSharedWorldSync(fakeApp, {
      pathname: currentPathname,
      origin: 'https://arcward.app',
      fetchFn: fetchMock,
      useWorker: false,
      doc: null,
      win: null,
      nav: { onLine: true },
      cairns: { store: customCairnStore as unknown as never },
      onApplied: (op) => appliedOps.push(op),
      eventDoc: {
        dispatchEvent(ev: Event) {
          if (ev.type === SHARED_WORLD_OP_APPLIED_EVENT) {
            appliedEvents.push(
              (ev as CustomEvent<{ ringKey: string; op: SharedWorldOpRecord }>).detail,
            );
          }
          return true;
        },
      },
    });

    const bridgeA = controller.bridge;
    expect(bridgeA).toBeDefined();

    // `client.start()` automatically syncs on /w/: remote ops arrive immediately while store.load is pending.
    await vi.waitFor(() => {
      expect(appliedOps).toHaveLength(3);
    });
    expect(controller.status().appliedCount).toBe(3);
    expect(controller.status().appliedCount).toBe(3);
    expect(controller.logs?.().cairns?.get('boot-cairn-a')?.kind).toBe('beacon');
    expect(controller.logs?.().echoStones?.get('boot-echo-a')?.timbre).toBe('brass');
    expect(controller.logs?.().markings?.get('boot-mark-a')?.stampId).toBe('glyph-star');
    expect(appliedOps.map((o) => o.entityId)).toEqual([
      'boot-cairn-a',
      'boot-echo-a',
      'boot-mark-a',
    ]);
    expect(appliedEvents).toHaveLength(3);

    // Resolving store.load imports seeded snapshot AND replays the in-flight remote op cleanly.
    resolveLoadA?.(seededSnap);
    await controller.ready;
    expect(controller.logs?.().cairns?.get('seeded-local-cairn')).not.toBeNull();
    expect(controller.logs?.().cairns?.get('boot-cairn-a')?.kind).toBe('beacon');
    expect(savedCairns.length).toBeGreaterThanOrEqual(2);

    // Mismatched ringKey op cannot contaminate active ring's logs via bridge helpers.
    expect(
      applyRemoteOpToCairnLog(
        remoteByRing[rkB]?.[0] as SharedWorldOpRecord,
        controller.logs?.().cairns as RingCairnLog,
        SMALL_CIRC_M,
      ),
    ).toBe(false);

    // Switching ring disposes bridgeA, flushes Ring A stores, swaps to fresh Ring B logs & bridgeB.
    currentPathname = `/w/${specB.name}`;
    for (const cb of [...ringListeners]) {
      cb({
        spec: specB,
        spawn: makePos(100, 100, 10),
      } as unknown as AppRingUpdate);
    }
    const bridgeB = controller.bridge;
    expect(bridgeB).toBeDefined();
    expect(bridgeB).not.toBe(bridgeA);
    expect(flushedCount.n).toBeGreaterThanOrEqual(1);
    expect(controller.logs?.().cairns?.get('boot-cairn-a')).toBeNull();

    // Previous ring's disposed bridge rejects optimistic pushes without mutating queue.
    const ringBCairnLog = controller.logs?.().cairns;
    expect(ringBCairnLog).not.toBeNull();
    const localCairnOp = (ringBCairnLog as RingCairnLog).applyPlace(
      makePos(120, 100, 10),
      'trail',
      VALID_PHRASE,
      50,
      SMALL_CIRC_M,
      'guest:local',
    ).op;
    expect(bridgeA?.pushCairnOp(localCairnOp)).toBe(false);
    expect(controller.status().pendingCount).toBe(0);

    await vi.waitFor(async () => {
      await controller.syncNow();
      expect(controller.logs?.().cairns?.get('boot-cairn-b')?.kind).toBe('trail');
    });
    expect(controller.logs?.().cairns?.get('boot-cairn-a')).toBeNull();

    // Stopping controller disposes bridgeB, stops client, flushes custom store without disposing it.
    controller.stop();
    expect(controller.bridge).toBeUndefined();
    expect(bridgeB?.pushCairnOp(localCairnOp)).toBe(false);
    expect(disposedCustomStore).not.toHaveBeenCalled();

    // Further synthetic remote ops emitted through client or direct pull do not reach stopped bridge.
    const appliedBeforePostStop = appliedOps.length;
    remoteByRing[rkB]?.push({
      seq: 2,
      ringKey: rkB,
      rs: 0,
      ru: 0,
      kind: 'cairn',
      action: 'place',
      entityId: 'post-stop-cairn',
      clientOpId: 'rem-post-stop',
      authorId: 'guest:bob',
      authorKind: 'human',
      simTimeS: 40,
      createdAt: 2500,
      payload: { cairnKind: 'trail', pos: makePos(150, 100, 10), phrase: VALID_PHRASE },
    });
    await controller.client.pullRegion(0, 0);
    expect(appliedOps).toHaveLength(appliedBeforePostStop);
    expect(controller.logs?.().cairns?.get('post-stop-cairn')).toBeNull();
  });
});
