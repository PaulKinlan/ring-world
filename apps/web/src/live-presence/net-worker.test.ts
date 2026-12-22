// Node unit tests for the dedicated multiplayer `net` Web Worker runtime, packed Float32Array
// Transferable & SharedArrayBuffer seqlock avatar codec, direct `net -> render` avatar feed
// (zero main-thread CustomEvent / setInterval relay), and worker-backed shared-world / shared-edits sync.
import type { RenderPass, RingSpec } from '@arcward/core';
import { obs } from '@arcward/obs';
import { ringKey, ringSpecFromName } from '@arcward/ringspec';
import { describe, expect, it, vi } from 'vitest';
import type { App } from '../app.ts';
import { attachExplorerAvatars, buildPreviewAvatars } from '../avatars/boot.ts';
import {
  AVATAR_PACKED_STRIDE_FLOATS,
  AVATAR_SAB_BYTES,
  clearAvatarsSab,
  createAvatarSab,
  packAvatarsToFloat32,
  readAvatarsFromSab,
  unpackAvatarsFromFloat32,
  writeAvatarsToSab,
} from '../avatars/packed.ts';
import {
  type AvatarBridgeItem,
  attachExplorerAvatarsRenderBridge,
  createExplorerAvatarsSender,
  type ExplorerAvatarsPassTaker,
} from '../avatars/render-bridge.ts';
import { createSharedEditsClient } from '../shared-edits/client.ts';
import { createSharedWorldSyncClient } from '../shared-world/client.ts';
import { attachLivePresence, EXPLORER_AVATARS_EVENT } from './boot.ts';
import { createLivePresenceClient } from './client.ts';
import { createPortNetWorkerHost } from './net-worker-host.ts';
import { startNetWorker } from './net-worker-runtime.ts';
import { encodePosePacket, type WebSocketLike } from './wire.ts';

function makeSpec(name = 'amber-hollow'): RingSpec {
  return ringSpecFromName(name, { gravityG: 1 }).spec;
}

const WORKER_WAIT_OPTS = { interval: 10, timeout: 15_000 } as const;

class WorkerMockSocket implements WebSocketLike {
  readyState = 0;
  binaryType = 'arraybuffer';
  readonly url: string;
  readonly sent: (string | Uint8Array | ArrayBuffer)[] = [];
  readonly #listeners = new Map<string, Set<(ev: unknown) => void>>();

  constructor(url: string) {
    this.url = url;
  }

  addEventListener(type: string, fn: (ev: unknown) => void): void {
    let set = this.#listeners.get(type);
    if (!set) {
      set = new Set();
      this.#listeners.set(type, set);
    }
    set.add(fn);
  }

  removeEventListener(type: string, fn: (ev: unknown) => void): void {
    this.#listeners.get(type)?.delete(fn);
  }

  send(data: string | Uint8Array | ArrayBuffer): void {
    this.sent.push(data);
  }

  close(): void {
    this.readyState = 3;
    for (const fn of this.#listeners.get('close') ?? []) fn({ code: 1000, reason: '' });
  }

  open(): void {
    this.readyState = 1;
    for (const fn of this.#listeners.get('open') ?? []) fn({});
  }

  receiveBinary(bytes: Uint8Array): void {
    for (const fn of this.#listeners.get('message') ?? []) fn({ data: bytes });
  }

  fail(code = 1006, withError = true): void {
    if (withError) {
      for (const fn of [...(this.#listeners.get('error') ?? [])]) {
        fn(new Error(`WS ${code} token=leak`));
      }
    }
    this.readyState = 3;
    for (const fn of [...(this.#listeners.get('close') ?? [])]) {
      fn({ code, wasClean: code === 1000, reason: '' });
    }
  }
}

describe('packed Float32Array & SharedArrayBuffer avatar codec', () => {
  it('packs canonical live-presence numeric ids with zero string arrays and preserves custom ids', () => {
    const numericAvatars: AvatarBridgeItem[] = [
      {
        id: 'human:42',
        actorKind: 'human',
        form: 'explorer',
        pos: { ts0: 2, s: 120.5, u: -14.25, h: 18 },
        yawRad: 1.25,
        pitchRad: -0.1,
        velS: 4.5,
        velU: -1.5,
        velH: 0.25,
      },
      {
        id: 'agent:9001',
        actorKind: 'agent',
        form: 'flycycle',
        pos: { ts0: 2, s: 145, u: 8.5, h: 24 },
        yawRad: -0.75,
        pitchRad: 0.15,
        velS: 32,
        velU: 2,
        velH: 1,
        accentHue: 0.65,
      },
    ];

    const packed = packAvatarsToFloat32(numericAvatars);
    expect(packed.count).toBe(2);
    expect(packed.ids).toBeNull();
    expect(packed.data.length).toBe(2 * AVATAR_PACKED_STRIDE_FLOATS);

    const unpacked = unpackAvatarsFromFloat32(packed.data, packed.count, packed.ids);
    expect(unpacked).toHaveLength(2);
    expect(unpacked[0]?.id).toBe('human:42');
    expect(unpacked[0]?.actorKind).toBe('human');
    expect(unpacked[0]?.form).toBe('explorer');
    expect(unpacked[0]?.pos).toEqual({ ts0: 2, s: 120.5, u: -14.25, h: 18 });
    expect(unpacked[0]?.accentHue).toBeUndefined();
    expect(unpacked[1]?.id).toBe('agent:9001');
    expect(unpacked[1]?.actorKind).toBe('agent');
    expect(unpacked[1]?.form).toBe('flycycle');
    expect(unpacked[1]?.accentHue).toBeCloseTo(0.65, 5);

    const preview = buildPreviewAvatars({ ts0: 1, s: 50, u: 0, h: 10 });
    const packedCustom = packAvatarsToFloat32(preview);
    expect(packedCustom.ids).toEqual(['human-wayfarer', 'agent:surveyor-01']);
    const unpackedCustom = unpackAvatarsFromFloat32(
      packedCustom.data,
      packedCustom.count,
      packedCustom.ids,
    );
    expect(unpackedCustom.map((a) => a.id)).toEqual(['human-wayfarer', 'agent:surveyor-01']);
  });

  it('writes and reads consistent snapshots through the lock-free SharedArrayBuffer seqlock', () => {
    const sab = createAvatarSab();
    expect(sab).toBeInstanceOf(SharedArrayBuffer);
    expect(sab?.byteLength).toBe(AVATAR_SAB_BYTES);
    if (!sab) return;

    const avatars: AvatarBridgeItem[] = [
      {
        id: 'human:7',
        actorKind: 'human',
        form: 'ship',
        pos: { ts0: 0, s: 400, u: 12, h: 85 },
        yawRad: 0.5,
        velS: 120,
      },
    ];
    const writeRes = writeAvatarsToSab(sab, 'amber-hollow', avatars, {
      active: true,
      hideAgents: true,
      reducedMotion: false,
    });
    expect(writeRes.count).toBe(1);
    expect(writeRes.seq % 2).toBe(0);
    expect(writeRes.ids).toBeNull();

    const snap = readAvatarsFromSab(sab, 'amber-hollow');
    expect(snap?.avatars).toHaveLength(1);
    expect(snap?.avatars[0]?.id).toBe('human:7');
    expect(snap?.avatars[0]?.form).toBe('ship');
    expect(snap?.hideAgents).toBe(true);

    // Mismatched ringKey gates to 0 avatars cleanly.
    const wrongRing = readAvatarsFromSab(sab, 'other-ring');
    expect(wrongRing?.avatars).toEqual([]);

    clearAvatarsSab(sab, 'amber-hollow');
    expect(readAvatarsFromSab(sab, 'amber-hollow')?.avatars).toEqual([]);
  });

  it('sends packed Float32Array Transferables from createExplorerAvatarsSender to attachExplorerAvatarsRenderBridge', async () => {
    const spec = makeSpec('amber-hollow');
    const key = ringKey(spec);
    const scopeListeners: ((ev: MessageEvent) => void)[] = [];
    const hooks = attachExplorerAvatarsRenderBridge({
      addEventListener: (_type, fn) => scopeListeners.push(fn as (ev: MessageEvent) => void),
    });

    const received: AvatarBridgeItem[][] = [];
    const rawMsgTypes: string[] = [];
    const taker: ExplorerAvatarsPassTaker = {
      name: 'explorer-avatars',
      order: 349,
      async init() {},
      setRing() {},
      encode() {},
      destroy() {},
      setAvatars(list) {
        received.push([...list]);
      },
      clearAvatars() {
        received.push([]);
      },
    };

    const channel = new MessageChannel();
    channel.port2.addEventListener('message', (ev) => {
      if (ev.data && typeof ev.data.type === 'string') rawMsgTypes.push(ev.data.type);
    });
    for (const fn of scopeListeners) {
      fn({ data: { __arcwardExplorerAvatarsPort: true, port: channel.port2 } } as MessageEvent);
    }
    hooks.onRing?.(spec);
    hooks.onPasses?.([taker as RenderPass], spec);

    const sender = createExplorerAvatarsSender(channel.port1, { useSab: false });
    expect(sender.transportMode).toBe('transferable');

    try {
      sender.send(key, [
        {
          id: 'human:55',
          actorKind: 'human',
          form: 'explorer',
          pos: { ts0: 0, s: 25, u: 5, h: 12 },
          yawRad: 0.4,
        },
      ]);
      await vi.waitFor(
        () => expect(received.some((r) => r.length === 1)).toBe(true),
        WORKER_WAIT_OPTS,
      );
      expect(rawMsgTypes).toContain('setAvatarsPacked');
      expect(received.at(-1)?.[0]?.id).toBe('human:55');
    } finally {
      sender.close();
      channel.port2.close();
    }
  });

  it('never leaks placeholder slot IDs during SharedArrayBuffer attachAvatarsSab + sabUpdate (#4986/#4987)', async () => {
    const spec = makeSpec('amber-hollow');
    const key = ringKey(spec);
    const scopeListeners: ((ev: MessageEvent) => void)[] = [];
    const hooks = attachExplorerAvatarsRenderBridge({
      addEventListener: (_type, fn) => scopeListeners.push(fn as (ev: MessageEvent) => void),
    });

    const received: AvatarBridgeItem[][] = [];
    const rawMsgTypes: string[] = [];
    const taker: ExplorerAvatarsPassTaker = {
      name: 'explorer-avatars',
      order: 349,
      async init() {},
      setRing() {},
      encode() {},
      destroy() {},
      setAvatars(list) {
        received.push([...list]);
      },
      clearAvatars() {
        received.push([]);
      },
    };

    const channel = new MessageChannel();
    channel.port2.addEventListener('message', (ev) => {
      if (ev.data && typeof ev.data.type === 'string') rawMsgTypes.push(ev.data.type);
    });
    for (const fn of scopeListeners) {
      fn({ data: { __arcwardExplorerAvatarsPort: true, port: channel.port2 } } as MessageEvent);
    }
    hooks.onRing?.(spec);
    hooks.onPasses?.([taker as RenderPass], spec);

    const sender = createExplorerAvatarsSender(channel.port1, { useSab: true });
    try {
      sender.send(key, [
        {
          id: 'human-wayfarer',
          actorKind: 'human',
          form: 'explorer',
          pos: { ts0: 0, s: 250, u: 0, h: 20 },
          yawRad: 0,
        },
        {
          id: 'agent:surveyor-01',
          actorKind: 'agent',
          form: 'flycycle',
          pos: { ts0: 0, s: 260, u: 4, h: 22 },
          yawRad: 0.2,
        },
      ]);

      await vi.waitFor(
        () =>
          expect((received.at(-1) ?? []).map((a) => a.id)).toEqual([
            'human-wayfarer',
            'agent:surveyor-01',
          ]),
        WORKER_WAIT_OPTS,
      );

      if (sender.transportMode === 'sab') {
        expect(rawMsgTypes).toContain('attachAvatarsSab');
        expect(rawMsgTypes).toContain('sabUpdate');
      }
      for (const batch of received) {
        for (const item of batch) {
          expect(item.id).not.toContain(':slot-');
        }
      }
    } finally {
      sender.close();
      channel.port2.close();
    }
  });
});

describe('dedicated multiplayer net Web Worker runtime (live-presence + direct avatars + shared-world + shared-edits)', () => {
  it('routes WebSocket 44 B PosePacket -> WebAvatarInterpolator -> Render Worker packed feed directly with zero main-thread CustomEvent hop', async () => {
    const spec = makeSpec('amber-hollow');
    const key = ringKey(spec);
    const sockets: WorkerMockSocket[] = [];
    let clockMs = 100_000;

    // 1. Spin up the net worker runtime on one end of a MessageChannel.
    const workerCh = new MessageChannel();
    const disposeRuntime = startNetWorker(workerCh.port2, {
      createSocket: (url) => {
        const s = new WorkerMockSocket(url);
        sockets.push(s);
        return s;
      },
      nowMs: () => clockMs,
      nowS: () => clockMs / 1000,
    });
    const host = createPortNetWorkerHost(workerCh.port1);

    // 2. Wire Render Worker avatar bridge on its own MessageChannel.
    const renderCh = new MessageChannel();
    const scopeListeners: ((ev: MessageEvent) => void)[] = [];
    const hooks = attachExplorerAvatarsRenderBridge({
      addEventListener: (_type, fn) => scopeListeners.push(fn as (ev: MessageEvent) => void),
    });
    const renderedBatches: AvatarBridgeItem[][] = [];
    const taker: ExplorerAvatarsPassTaker = {
      name: 'explorer-avatars',
      order: 349,
      async init() {},
      setRing() {},
      encode() {},
      destroy() {},
      setAvatars(list) {
        renderedBatches.push([...list]);
      },
      clearAvatars() {
        renderedBatches.push([]);
      },
    };
    for (const fn of scopeListeners) {
      fn({ data: { __arcwardExplorerAvatarsPort: true, port: renderCh.port2 } } as MessageEvent);
    }
    hooks.onRing?.(spec);
    hooks.onPasses?.([taker as RenderPass], spec);

    // 3. Attach BOTH explorer-avatars and live-presence to the shared NetWorkerHost.
    const dispatchedAvatarEvents: unknown[] = [];
    const fakeDoc = {
      visibilityState: 'visible',
      addEventListener() {},
      removeEventListener() {},
      dispatchEvent(ev: Event) {
        if (ev.type === EXPLORER_AVATARS_EVENT) dispatchedAvatarEvents.push(ev);
        return true;
      },
      querySelector: () => null,
    } as unknown as Document;

    const fakeApp = {
      spec,
      readLiveView: () => ({
        tick: 1,
        pos: { ts0: 0, s: 100, u: 0, h: 12 },
        look: [0, 0] as [number, number],
      }),
      readCurrentView: () => null,
      onRingChange: () => () => {},
    } as unknown as App;

    const avatarsCtrl = attachExplorerAvatars(fakeApp, {
      renderPort: renderCh.port1,
      netHost: host,
      doc: fakeDoc,
      tickMs: 60_000,
    });

    const lpCtrl = attachLivePresence(fakeApp, {
      pathname: `/w/${key}`,
      origin: 'https://arcward.app',
      manualTickOnly: true,
      netHost: host,
      doc: fakeDoc,
    });

    try {
      // Trigger initial region shard subscription inside the net worker.
      lpCtrl.tickNow();
      await vi.waitFor(() => expect(sockets.length).toBeGreaterThanOrEqual(2), WORKER_WAIT_OPTS);

      for (const s of sockets) s.open();
      const shardSock = sockets.find((s) => s.url.includes('/shard/'));
      expect(shardSock).toBeDefined();

      // Deliver 2 binary 44 B PosePackets (1 human + 1 AI agent) straight into the worker's WebSocket.
      const humanPkt = encodePosePacket({
        entityId: 101,
        actorKind: 'human',
        mode: 'walk',
        emote: 'none',
        rs: 0,
        ru: 0,
        sRegionM: 120,
        uRegionM: 4,
        h: 12,
        yaw: 0.5,
        pitch: 0,
        vx: 0,
        vy: 0,
        vz: 0,
        simTick: 10,
      });
      const agentPkt = encodePosePacket({
        entityId: 202,
        actorKind: 'agent',
        mode: 'flycycle',
        emote: 'wave',
        rs: 0,
        ru: 0,
        sRegionM: 140,
        uRegionM: -8,
        h: 22,
        yaw: -0.25,
        pitch: 0.1,
        vx: 15,
        vy: 0,
        vz: 0,
        simTick: 10,
      });
      shardSock?.receiveBinary(humanPkt);
      shardSock?.receiveBinary(agentPkt);

      // Render Worker receives BOTH avatars directly over packed binary transport!
      await vi.waitFor(
        () => expect(renderedBatches.some((b) => b.length === 2)).toBe(true),
        WORKER_WAIT_OPTS,
      );
      const latestBatch = renderedBatches.at(-1) ?? [];
      expect(latestBatch.map((a) => a.id).sort()).toEqual(['agent:202', 'human:101']);
      // Both walkers' eyes are at 12 m; the near suit starts at the floor.
      expect(latestBatch.find((a) => a.id === 'human:101')?.pos.h).toBeCloseTo(10.35, 5);
      expect(latestBatch.find((a) => a.id === 'agent:202')).toMatchObject({
        form: 'flycycle',
        pos: { h: 22 },
      });

      // ZERO redundant main-thread DOM CustomEvent('arcward:explorer-avatars') hops!
      expect(dispatchedAvatarEvents).toHaveLength(0);

      // Human sovereignty: hideAgents filters AI agent inside the net worker.
      clockMs += 100;
      avatarsCtrl.setHideAgents(true);
      await vi.waitFor(() => {
        const last = renderedBatches.at(-1);
        expect(last?.map((a) => a.id)).toEqual(['human:101']);
      }, WORKER_WAIT_OPTS);
    } finally {
      lpCtrl.stop();
      avatarsCtrl.stop();
      host.release();
      expect(host.closed).toBe(true);
      disposeRuntime();
      renderCh.port2.close();
      workerCh.port2.close();
    }
  });

  it('offloads shared-world & shared-edits HTTP polling and JSON parsing into the net worker', async () => {
    const spec = makeSpec('amber-hollow');
    const key = ringKey(spec);
    const workerFetchUrls: string[] = [];

    const workerFetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      workerFetchUrls.push(`${init?.method ?? 'GET'} ${url}`);
      if (url.includes('/ops') && init?.method === 'POST') {
        return new Response(JSON.stringify({ ok: true, seq: 11, duplicate: false }), {
          status: 200,
        });
      }
      if (url.includes('/region/')) {
        return new Response(
          JSON.stringify({
            ops: [
              {
                seq: 12,
                ringKey: key,
                rs: 0,
                ru: 0,
                kind: 'marking',
                action: 'place',
                entityId: 'm-1',
                clientOpId: 'remote-op-12',
                authorId: 'peer-1',
                authorKind: 'human',
                simTimeS: 10,
                createdAt: 1000,
                payload: { note: 'hello' },
              },
            ],
            nextSeq: 12,
            hasMore: false,
          }),
          { status: 200 },
        );
      }
      if (url.includes('/edits') && init?.method === 'POST') {
        return new Response(JSON.stringify({ ok: true, seq: 7 }), { status: 200 });
      }
      if (url.includes('/edits/')) {
        return new Response(JSON.stringify({ snapshot: null, ops: [], nextSeq: 7 }), {
          status: 200,
        });
      }
      return new Response('{}', { status: 200 });
    }) as unknown as typeof fetch;

    const workerCh = new MessageChannel();
    const disposeRuntime = startNetWorker(workerCh.port2, {
      fetchFn: workerFetch,
      nowMs: () => 50_000,
    });
    const host = createPortNetWorkerHost(workerCh.port1);

    const pulledOps: string[] = [];
    const ackedIds: string[] = [];
    const swClient = createSharedWorldSyncClient({
      origin: 'https://arcward.app',
      ringKey: key,
      circumferenceM: spec.circumferenceM,
      sharedMode: true,
      pollIntervalMs: 60_000,
      netHost: host,
      doc: null,
      win: null,
      nav: { onLine: true },
      onOpAck: (a) => ackedIds.push(a.op.clientOpId),
    });
    swClient.onRemoteOp((op) => pulledOps.push(op.clientOpId));
    swClient.setPosition({ ts0: 0, s: 100, u: 0, h: 10 });

    const seClient = createSharedEditsClient({
      origin: 'https://arcward.app',
      ringKey: key,
      circumferenceM: spec.circumferenceM,
      sharedMode: true,
      pollIntervalMs: 0,
      netHost: host,
      doc: null,
      win: null,
      nav: { onLine: true },
    });
    seClient.setPosition({ ts0: 0, s: 100, u: 0, h: 10 });

    try {
      expect(
        swClient.enqueueOp({
          rs: 0,
          ru: 0,
          kind: 'marking',
          action: 'place',
          entityId: 'local-1',
          clientOpId: 'local-op-1',
          authorId: 'me',
          authorKind: 'human',
          simTimeS: 5,
          payload: {},
        }),
      ).toBe(true);

      const swRes = await swClient.syncNow();
      expect(swRes.sent).toBe(1);
      expect(swRes.applied).toBe(1);
      expect(ackedIds).toEqual(['local-op-1']);
      expect(pulledOps).toEqual(['remote-op-12']);
      expect(workerFetchUrls.some((u) => u.startsWith('POST ') && u.includes('/ops'))).toBe(true);
      expect(workerFetchUrls.some((u) => u.startsWith('GET ') && u.includes('/region/'))).toBe(
        true,
      );

      const submitted = seClient.submitEdit({
        kind: 'build',
        action: 'place',
        entityId: 'wall-1',
        payload: {
          pos: { ts0: 0, s: 100, u: 0, h: 10 },
          partKind: 'wall',
          material: 'stone',
          yawDeg: 0,
        },
      });
      expect(submitted.ok).toBe(true);

      const seRes = await seClient.syncNow();
      expect(seRes.sent).toBe(1);
      expect(workerFetchUrls.some((u) => u.startsWith('POST ') && u.includes('/edits'))).toBe(true);
      expect(workerFetchUrls.some((u) => u.startsWith('GET ') && u.includes('/edits/'))).toBe(true);
    } finally {
      swClient.stop();
      seClient.stop();
      host.release();
      expect(host.closed).toBe(true);
      disposeRuntime();
      workerCh.port2.close();
    }
  });

  it('forwards scrubbed lp:wsError payloads from net worker to main-thread obs telemetry (#5507)', async () => {
    const spec = makeSpec('amber-hollow');
    const key = ringKey(spec);
    const sockets: WorkerMockSocket[] = [];
    const eventSpy = vi.spyOn(obs, 'event').mockImplementation(() => {});
    const countSpy = vi.spyOn(obs, 'count').mockImplementation(() => {});

    const workerCh = new MessageChannel();
    const disposeRuntime = startNetWorker(workerCh.port2, {
      createSocket: (url) => {
        const s = new WorkerMockSocket(url);
        sockets.push(s);
        return s;
      },
      nowMs: () => 50_000,
    });
    const host = createPortNetWorkerHost(workerCh.port1);
    const forwardedTypes: string[] = [];
    const unsubRaw = host.subscribe((m) => {
      if (m.type === 'lp:wsError') forwardedTypes.push(`${m.channel}:${m.code}:${m.retries}`);
    });

    const client = createLivePresenceClient({
      ringKey: key,
      circumferenceM: spec.circumferenceM,
      sharedMode: true,
      origin: 'https://arcward.app?token=worker-secret',
      netHost: host,
    });

    try {
      client.tick({
        pos: { ts0: 0, s: 100, u: 0, h: 12 },
        yaw: 0,
        pitch: 0,
      });
      await vi.waitFor(() => expect(sockets.length).toBeGreaterThanOrEqual(2), WORKER_WAIT_OPTS);

      const presenceSock = sockets.find((s) => s.url.includes('/presence/'));
      const shardSock = sockets.find((s) => s.url.includes('/shard/'));
      expect(presenceSock).toBeDefined();
      expect(shardSock).toBeDefined();

      // Normal 1000 close emits zero lp:wsError messages.
      presenceSock?.fail(1000, false);
      // Abnormal 1006 handshake failure on shard socket forwards exactly one scrubbed lp:wsError -> obs.
      shardSock?.fail(1006, true);

      await vi.waitFor(
        () => expect(eventSpy.mock.calls.some(([name]) => name === 'net.ws_error')).toBe(true),
        WORKER_WAIT_OPTS,
      );
      expect(forwardedTypes).toEqual(['shard:0:0']);
      const wsEvents = eventSpy.mock.calls.filter(([name]) => name === 'net.ws_error');
      expect(wsEvents).toEqual([
        ['net.ws_error', { channel: 'shard', code: 0, wasClean: false, retries: 0 }],
      ]);
      expect(countSpy.mock.calls.filter(([name]) => name === 'net.ws_error')).toEqual([
        ['net.ws_error', 1],
      ]);
    } finally {
      unsubRaw();
      client.stop();
      host.release();
      disposeRuntime();
      workerCh.port2.close();
      vi.restoreAllMocks();
    }
  });
});
