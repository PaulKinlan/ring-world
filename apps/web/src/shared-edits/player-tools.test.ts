import type { RingPos, RingSpec } from '@arcward/core';
import { ringKey, ringSpecFromName } from '@arcward/ringspec';
import { describe, expect, it, vi } from 'vitest';
import type { App, LiveViewPose } from '../app.ts';
import { attachBuildingBridge } from '../building/boot.ts';
import { createMemoryBuildingStore } from '../building/store.ts';
import { attachDiggingBridge } from '../digging/boot.ts';
import type { DiggingSimSender } from '../digging/sim-bridge.ts';
import { createDiggingStore } from '../digging/store.ts';
import { createPortNetWorkerHost } from '../live-presence/net-worker-host.ts';
import { startNetWorker } from '../live-presence/net-worker-runtime.ts';
import { sharedWorldRing } from '../shared-world/ring-spec-header.ts';
import { attachSharedEdits } from './boot.ts';
import { createSharedEditsClient } from './client.ts';
import {
  buildingPlaceToSharedOp,
  buildingRemoveToSharedOp,
  isSharedEditsBridgeActive,
  sharedOpToBuildingPlace,
  sharedOpToVolumeBrushOp,
  volumeBrushOpToSharedOp,
} from './player-tools.ts';
import { SHARED_EDITS_OP_EVENT } from './types.ts';

async function settleAsync(cycles = 6): Promise<void> {
  for (let i = 0; i < cycles; i++) {
    await new Promise((r) => setTimeout(r, 0));
  }
}

function makeStubDoc() {
  const listeners = new Map<string, Set<(ev: unknown) => void>>();
  const doc = {
    visibilityState: 'visible',
    documentElement: { classList: { contains: () => false } },
    body: null,
    activeElement: null,
    querySelector: () => null,
    addEventListener(type: string, fn: (ev: unknown) => void) {
      let set = listeners.get(type);
      if (!set) {
        set = new Set();
        listeners.set(type, set);
      }
      set.add(fn);
    },
    removeEventListener(type: string, fn: (ev: unknown) => void) {
      listeners.get(type)?.delete(fn);
    },
    dispatchEvent(ev: { type: string; detail?: unknown }) {
      const set = listeners.get(ev.type);
      if (set) for (const fn of [...set]) fn(ev);
      return true;
    },
  };
  return doc as unknown as Document;
}

function makeFakeApp(spec: RingSpec, livePose: LiveViewPose, shared = true): App {
  return {
    spec,
    address: {
      ring: spec.name,
      overrides: {},
      flags: shared ? ['digging', 'building', 'shared-edits'] : ['digging', 'building'],
      shared,
    },
    readLiveView: () => livePose,
    readCurrentView: () => livePose,
    onRingChange: () => () => {},
  } as unknown as App;
}

function createFakeCollector(expectedRingKey: string) {
  let seq = 0;
  const ops: Array<Record<string, unknown>> = [];
  const posts: Array<Record<string, unknown>> = [];
  const spawnCenter: RingPos = { ts0: 0, s: 0, u: 0, h: 0 };

  const makeFetch = (authorId: string, viewer = (): string | null => authorId): typeof fetch => {
    return (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = (init?.method ?? 'GET').toUpperCase();
      if (method === 'POST' && url.endsWith('/edits')) {
        const headers = new Headers(init?.headers);
        if (!headers.get('x-arcward-ring-spec')) {
          return new Response(JSON.stringify({ ok: false, code: 'ring_spec_required' }), {
            status: 400,
          });
        }
        const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
        posts.push({ authorId, body });
        const payload = (body.payload ?? {}) as Record<string, unknown>;
        const pos = payload.pos as RingPos | undefined;
        if (pos) {
          const ds = pos.ts0 * 16 + pos.s - (spawnCenter.ts0 * 16 + spawnCenter.s);
          const du = pos.u - spawnCenter.u;
          if (Math.hypot(ds, du) < 35) {
            return new Response(
              JSON.stringify({
                ok: false,
                code: 'protected_zone',
                error: 'edit blocked inside 35 m protected spawn zone',
              }),
              { status: 403 },
            );
          }
        }
        if (body.kind === 'build') {
          const eid = String(body.entityId ?? '');
          const priorPlace = [...ops]
            .reverse()
            .find((o) => o.kind === 'build' && o.action === 'place' && o.entityId === eid);
          if (priorPlace && priorPlace.authorId !== authorId) {
            return new Response(
              JSON.stringify({
                ok: false,
                code: 'forbidden_owner',
                error: 'cannot modify a build part without ownership',
              }),
              { status: 403 },
            );
          }
        }
        seq += 1;
        const stored = {
          seq,
          ringKey: expectedRingKey,
          ...body,
          chunk: { chunkX: body.chunkX, chunkY: body.chunkY, chunkZ: body.chunkZ },
          authorId,
          authorKind: 'human',
          createdAt: 1_700_000_000_000 + seq,
        };
        ops.push(stored);
        return new Response(JSON.stringify({ ok: true, seq, op: stored }), { status: 201 });
      }
      if (method === 'GET' && url.includes('/edits/')) {
        const parsed = new URL(url, 'https://arcward.app');
        const since = Number(parsed.searchParams.get('since') ?? '0');
        const filtered = ops.filter((o) => Number(o.seq) > since);
        return new Response(
          JSON.stringify({
            snapshot: null,
            ops: filtered,
            nextSeq: seq,
            viewerAuthorId: viewer(),
          }),
          { status: 200 },
        );
      }
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    }) as unknown as typeof fetch;
  };

  return { ops, posts, makeFetch };
}

function makeMockSimSender() {
  const calls: Array<{ type: string; op?: unknown }> = [];
  const sender: DiggingSimSender = {
    applyOp(op) {
      calls.push({ type: 'applyOp', op });
    },
    undo() {
      calls.push({ type: 'undo' });
    },
    clear() {
      calls.push({ type: 'clear' });
    },
    restore(ops) {
      calls.push({ type: 'restore', op: ops.length });
    },
    close() {},
  };
  return { calls, sender };
}

describe('shared-edits player-tools bridge (#6195)', () => {
  it('round-trips build and dig ops cleanly across closed vocabularies and respects opt-outs', () => {
    const spec = ringSpecFromName('delvor-furraszen').spec;
    expect(
      isSharedEditsBridgeActive(
        makeFakeApp(spec, { tick: 1, pos: { ts0: 0, s: 0, u: 0, h: 0 }, look: [0, 0] }, true),
        { pathname: '/w/delvor-furraszen' },
      ),
    ).toBe(true);
    expect(
      isSharedEditsBridgeActive(
        makeFakeApp(spec, { tick: 1, pos: { ts0: 0, s: 0, u: 0, h: 0 }, look: [0, 0] }, false),
        { pathname: '/r/delvor-furraszen' },
      ),
    ).toBe(false);
    expect(
      isSharedEditsBridgeActive(
        { address: { shared: true, flags: ['no-shared-edits'] } },
        { pathname: '/w/delvor-furraszen' },
      ),
    ).toBe(false);

    const pos: RingPos = { ts0: 5, s: 8, u: 4, h: 12 };
    for (const kind of [
      'stone-wall',
      'timber-beam',
      'roof-slate',
      'alloy-strut',
      'shelter-beacon',
    ] as const) {
      const op = buildingPlaceToSharedOp({
        kind,
        pos,
        yawDeg: 90,
        entityId: `bld-${kind}`,
        clientOpId: `op-${kind}`,
      });
      if (!op) throw new Error(`Missing legacy mapping for ${kind}`);
      const parsed = sharedOpToBuildingPlace({
        ...op,
        action: op.action as 'place',
        chunk: { chunkX: 0, chunkY: 0, chunkZ: 0 },
        rs: 0,
        ru: 0,
        authorId: 'p_1',
        authorKind: 'human',
        simTimeS: 0,
        payload: op.payload as never,
        clientOpId: op.clientOpId ?? `op-${kind}`,
        state: 'confirmed',
        seq: 1,
        createdAt: 1,
      });
      expect(parsed?.kind).toBe(kind);
      expect(parsed?.yawDeg).toBe(90);
    }

    expect(
      buildingPlaceToSharedOp({
        kind: 'arch',
        pos,
        yawDeg: 0,
        entityId: 'bld-arch',
        clientOpId: 'op-arch',
      }),
    ).toBeNull();
    const rem = buildingRemoveToSharedOp({
      pos,
      entityId: 'bld-1',
      circumferenceM: spec.circumferenceM,
      clientOpId: 'op-rem-1',
    });
    expect(rem.action).toBe('remove');
    expect(rem.chunk).toBeDefined();
    expect(typeof rem.rs).toBe('number');
    expect(typeof rem.ru).toBe('number');

    const digInput = volumeBrushOpToSharedOp({
      op: { kind: 'dig', centre: pos, radiusM: 5, strength: 1.5 },
      entityId: 'dig-1',
      clientOpId: 'op-dig-1',
    });
    expect(digInput.action).toBe('carve');
    expect(digInput.payload.radiusM).toBe(3);
    expect(digInput.payload.strength).toBe(1);

    const decodedDig = sharedOpToVolumeBrushOp(
      {
        ...digInput,
        action: 'carve',
        chunk: { chunkX: 0, chunkY: 0, chunkZ: 0 },
        rs: 0,
        ru: 0,
        authorId: 'p_1',
        authorKind: 'human',
        simTimeS: 0,
        payload: digInput.payload as never,
        clientOpId: digInput.clientOpId ?? 'op-dig-1',
        state: 'confirmed',
        seq: 2,
        createdAt: 2,
      },
      1 as never,
    );
    expect(decodedDig).toEqual({ kind: 'dig', centre: pos, radiusM: 3, strength: 1 });

    const smoothInput = volumeBrushOpToSharedOp({
      op: { kind: 'smooth', centre: pos, radiusM: 1.5, strength: 0.6 },
      entityId: 'dig-2',
      clientOpId: 'op-dig-2',
    });
    expect(smoothInput.action).toBe('smooth');
    const decodedSmooth = sharedOpToVolumeBrushOp(
      {
        ...smoothInput,
        action: 'smooth',
        chunk: { chunkX: 0, chunkY: 0, chunkZ: 0 },
        rs: 0,
        ru: 0,
        authorId: 'p_1',
        authorKind: 'human',
        simTimeS: 0,
        payload: smoothInput.payload as never,
        clientOpId: 'op-dig-2',
        state: 'pending',
        seq: 0,
        createdAt: 3,
      } as never,
      1 as never,
    );
    expect(decodedSmooth).toEqual({ kind: 'smooth', centre: pos, radiusM: 1.5, strength: 0.6 });
  });

  it('syncs local build place/rotate/undo and dig ops between two /w/ contexts and survives reload without touching solo saves', async () => {
    const spec = ringSpecFromName('delvor-furraszen').spec;
    const rk = ringKey(spec);
    const collector = createFakeCollector(rk);
    const farPos: RingPos = { ts0: 8, s: 4, u: 12, h: 2 };
    const poseA: { tick: number; pos: RingPos; look: readonly [number, number] } = {
      tick: 1,
      pos: farPos,
      look: [0, -1.48],
    };
    const poseB: LiveViewPose = { tick: 1, pos: farPos, look: [0, -0.45] };

    const docA = makeStubDoc();
    const docB = makeStubDoc();
    const soloBuildStoreA = createMemoryBuildingStore();
    const soloDigStoreA = createDiggingStore({
      getOpfsRoot: null,
      indexedDB: null,
      eventTarget: null,
    });

    const renderBuildsB: number[] = [];
    const masks: number[][] = [];
    const renderPort = {
      postMessage(message: { batch?: { ownedByLocal?: Uint8Array } }) {
        if (message.batch) masks.push(Array.from(message.batch.ownedByLocal ?? []));
      },
    } as unknown as MessagePort;
    const renderDigsB: Array<{ upserts: number; removals: number }> = [];
    const simB = makeMockSimSender();

    const seA = attachSharedEdits(makeFakeApp(spec, poseA, true), {
      pathname: '/w/delvor-furraszen',
      origin: 'https://arcward.app',
      doc: docA,
      win: null,
      fetchFn: collector.makeFetch('p_alice'),
      pollIntervalMs: 0,
      mountHud: false,
    });
    const bldA = attachBuildingBridge(makeFakeApp(spec, poseA, true), {
      doc: docA,
      store: soloBuildStoreA,
      pathname: '/w/delvor-furraszen',
      enableAudio: false,
    });
    const digA = attachDiggingBridge(makeFakeApp(spec, poseA, true), {
      doc: docA,
      store: soloDigStoreA,
      mountHud: false,
      pathname: '/w/delvor-furraszen',
    });

    const seB = attachSharedEdits(makeFakeApp(spec, poseB, true), {
      pathname: '/w/delvor-furraszen',
      origin: 'https://arcward.app',
      doc: docB,
      win: null,
      fetchFn: collector.makeFetch('p_bob'),
      pollIntervalMs: 0,
      mountHud: false,
    });
    const bldB = attachBuildingBridge(makeFakeApp(spec, poseB, true), {
      doc: docB,
      renderPort,
      store: createMemoryBuildingStore(),
      pathname: '/w/delvor-furraszen',
      enableAudio: false,
      onRenderSync: (snap) => {
        if (snap) renderBuildsB.push(snap.count);
      },
    });
    const digB = attachDiggingBridge(makeFakeApp(spec, poseB, true), {
      doc: docB,
      store: createDiggingStore({ getOpfsRoot: null, indexedDB: null, eventTarget: null }),
      simSender: simB.sender,
      mountHud: false,
      pathname: '/w/delvor-furraszen',
      onRenderSync: (batch) => {
        renderDigsB.push({ upserts: batch.upserts.length, removals: batch.removals.length });
      },
    });

    await Promise.all([digA.ready, digB.ready]);

    // 1. Client A places a valid part outside protected spawn -> POST /edits -> Client B receives it.
    expect(bldA.placePartAt('stone-wall', farPos, 0)).toBe(true);
    await settleAsync();
    await seA.client.flushQueue();
    await settleAsync();
    expect(collector.posts.filter((p) => p.authorId === 'p_alice')).toHaveLength(1);

    await seB.client.syncNow();
    await settleAsync();
    expect(bldB.getState().count).toBe(1);
    expect(renderBuildsB.at(-1)).toBe(1);
    expect(masks.at(-1)).toEqual([0]);
    expect(collector.posts.filter((p) => p.authorId === 'p_bob')).toHaveLength(0);

    // 2. Client A carves terrain -> POST /edits -> Client B applies chunk + sim update without re-exporting.
    const digOutcome = digA.applyOp(
      { kind: 'dig', centre: farPos, radiusM: 2.5, strength: 1.0 },
      { ignoreCadence: true },
    );
    expect(digOutcome.applied).toBe(true);
    await settleAsync();
    await seA.client.flushQueue();
    await settleAsync();
    expect(collector.posts.filter((p) => p.authorId === 'p_alice')).toHaveLength(2);

    await seB.client.syncNow();
    await settleAsync();
    expect(digB.getStats().editCount).toBe(1);
    expect(digB.getStats().editedChunkCount).toBeGreaterThan(0);
    expect(renderDigsB.some((r) => r.upserts > 0)).toBe(true);
    expect(simB.calls.some((c) => c.type === 'applyOp')).toBe(true);
    expect(collector.posts.filter((p) => p.authorId === 'p_bob')).toHaveLength(0);

    // 3. Reload Client A cleanly — private solo stores were NOT written, yet server restores both build + dig!
    bldA.stop();
    digA.stop();
    seA.stop();
    expect(soloBuildStoreA.load(rk).parts).toHaveLength(0);
    expect(await soloDigStoreA.load(rk)).toBeNull();

    const docA2 = makeStubDoc();
    let viewer: string | null = 'p_alice';
    const seA2 = attachSharedEdits(makeFakeApp(spec, poseA, true), {
      pathname: '/w/delvor-furraszen',
      origin: 'https://arcward.app',
      doc: docA2,
      win: null,
      fetchFn: collector.makeFetch('p_alice', () => viewer),
      pollIntervalMs: 0,
      mountHud: false,
    });
    await seA2.client.syncNow();
    await settleAsync();
    const bldA2 = attachBuildingBridge(makeFakeApp(spec, poseA, true), {
      doc: docA2,
      renderPort,
      store: soloBuildStoreA,
      pathname: '/w/delvor-furraszen',
      enableAudio: false,
    });
    const digA2 = attachDiggingBridge(makeFakeApp(spec, poseA, true), {
      doc: docA2,
      store: soloDigStoreA,
      mountHud: false,
      pathname: '/w/delvor-furraszen',
    });
    await digA2.ready;
    await settleAsync();
    expect(bldA2.getState().count).toBe(1);
    // Same shared row after reload, now viewed by its verified author.
    expect(masks.at(-1)).toEqual([1]);
    // Logout and login with no new geometry must invalidate the replayed mask.
    viewer = null;
    await seA2.client.syncNow();
    expect(masks.at(-1)).toEqual([0]);
    viewer = 'p_alice';
    await seA2.client.syncNow();
    expect(masks.at(-1)).toEqual([1]);
    expect(digA2.getStats().editCount).toBe(1);
    expect(digA2.getStats().editedChunkCount).toBeGreaterThan(0);

    // Client B cannot undo Client A's remote build part via local Ctrl+Z.
    expect(bldB.undoLastPart()).toBe(false);
    expect(bldB.getState().count).toBe(1);

    // Client A' rotates the reloaded part via rotateAimed -> Client B sees updated yawDeg!
    bldA2.setPanelOpen(true);
    expect(bldA2.rotateAimed()).toBe(true);
    await settleAsync();
    await seA2.client.flushQueue();
    await settleAsync();
    await seB.client.syncNow();
    await settleAsync();
    expect(bldB.getState().parts.yawRad[0]).toBeCloseTo(Math.PI / 2, 3);

    // Client A' undoes its own build part -> Client B removes it cleanly!
    expect(bldA2.undoLastPart()).toBe(true);
    await settleAsync();
    await seA2.client.flushQueue();
    await settleAsync();
    await seB.client.syncNow();
    await settleAsync();
    expect(bldB.getState().count).toBe(0);

    // Shared dig undo/clearAll refuse local-only divergence against shared-edits log.
    const countBeforeDigUndo = digA2.getStats().editCount;
    expect(countBeforeDigUndo).toBeGreaterThan(0);
    expect(digA2.undo()).toBe(false);
    expect(digA2.getStats().lastReason).toBe('shared-undo-unsupported');
    expect(digA2.clearAll()).toBe(false);
    expect(digA2.getStats().lastReason).toBe('shared-clear-unsupported');
    expect(digA2.getStats().editCount).toBe(countBeforeDigUndo);

    bldA2.stop();
    digA2.stop();
    seA2.stop();
    bldB.stop();
    digB.stop();
    seB.stop();
  });

  it('rolls back rejected optimistic builds and digs (403 protected_zone & forbidden_owner)', async () => {
    const spec = ringSpecFromName('delvor-furraszen').spec;
    const rk = ringKey(spec);
    const collector = createFakeCollector(rk);
    const spawnPos: RingPos = { ts0: 0, s: 10, u: 0, h: 0 };
    const farPos: RingPos = { ts0: 10, s: 4, u: 20, h: 2 };
    const pose: { tick: number; pos: RingPos; look: readonly [number, number] } = {
      tick: 1,
      pos: spawnPos,
      look: [0, -0.45],
    };

    const docA = makeStubDoc();
    const docB = makeStubDoc();
    const simA = makeMockSimSender();
    const renderCountsA: number[] = [];

    const seA = attachSharedEdits(makeFakeApp(spec, pose, true), {
      pathname: '/w/delvor-furraszen',
      origin: 'https://arcward.app',
      doc: docA,
      win: null,
      fetchFn: collector.makeFetch('p_alice'),
      pollIntervalMs: 0,
      mountHud: false,
    });
    const bldA = attachBuildingBridge(makeFakeApp(spec, pose, true), {
      doc: docA,
      store: createMemoryBuildingStore(),
      pathname: '/w/delvor-furraszen',
      enableAudio: false,
      onRenderSync: (snap) => {
        if (snap) renderCountsA.push(snap.count);
      },
    });
    const digA = attachDiggingBridge(makeFakeApp(spec, pose, true), {
      doc: docA,
      store: createDiggingStore({ getOpfsRoot: null, indexedDB: null, eventTarget: null }),
      simSender: simA.sender,
      mountHud: false,
      pathname: '/w/delvor-furraszen',
    });
    await digA.ready;

    // 1. Place inside 35 m protected zone -> optimistic count=1, then rolled back to 0 on 403.
    expect(bldA.placePartAt('stone-wall', spawnPos, 0)).toBe(true);
    expect(bldA.getState().count).toBe(1);
    await settleAsync();
    await seA.client.flushQueue();
    await settleAsync();
    expect(bldA.getState().count).toBe(0);
    expect(renderCountsA.at(-1)).toBe(0);

    // 2. Carve inside 35 m protected zone -> optimistic chunk created, then rolled back to 0 chunks + sim undo!
    expect(
      digA.applyOp(
        { kind: 'dig', centre: spawnPos, radiusM: 2.5, strength: 1.0 },
        { ignoreCadence: true },
      ).applied,
    ).toBe(true);
    expect(digA.getStats().editedChunkCount).toBeGreaterThan(0);
    await settleAsync();
    await seA.client.flushQueue();
    await settleAsync();
    expect(digA.getStats().editedChunkCount).toBe(0);
    expect(digA.getStats().editCount).toBe(0);
    expect(simA.calls.some((c) => c.type === 'undo')).toBe(true);

    // 3. Peer Bob places a wall at farPos -> Alice tries to remove it -> 403 forbidden_owner restores it!
    const seB = attachSharedEdits(makeFakeApp(spec, { tick: 1, pos: farPos, look: [0, 0] }, true), {
      pathname: '/w/delvor-furraszen',
      origin: 'https://arcward.app',
      doc: docB,
      win: null,
      fetchFn: collector.makeFetch('p_bob'),
      pollIntervalMs: 0,
      mountHud: false,
    });
    const bldB = attachBuildingBridge(
      makeFakeApp(spec, { tick: 1, pos: farPos, look: [0, 0] }, true),
      {
        doc: docB,
        store: createMemoryBuildingStore(),
        pathname: '/w/delvor-furraszen',
        enableAudio: false,
      },
    );
    expect(bldB.placePartAt('roof-slate', farPos, 0)).toBe(true);
    await settleAsync();
    await seB.client.flushQueue();
    await settleAsync();

    await seA.client.syncNow();
    await settleAsync();
    expect(bldA.getState().count).toBe(1);
    bldA.setPanelOpen(true);
    // Remove Bob's part via action event (remove-nearest at farPos).
    pose.pos = farPos;
    docA.dispatchEvent(
      new CustomEvent('arcward:building-action', { detail: { action: 'remove-nearest' } }),
    );
    expect(bldA.getState().count).toBe(0);
    await settleAsync();
    await seA.client.flushQueue();
    await settleAsync();
    expect(bldA.getState().count).toBe(1);

    bldA.stop();
    digA.stop();
    seA.stop();
    bldB.stop();
    seB.stop();
  });

  it('never leaks or uploads private /r/ solo saves onto /w/ and flushes pre-mount ops', async () => {
    const spec = ringSpecFromName('delvor-furraszen').spec;
    const rk = ringKey(spec);
    const collector = createFakeCollector(rk);
    const farPos: RingPos = { ts0: 12, s: 4, u: 16, h: 2 };
    const pose: LiveViewPose = { tick: 1, pos: farPos, look: [0, -0.45] };

    const soloBuildStore = createMemoryBuildingStore();
    const soloDigStore = createDiggingStore({
      debounceMs: 0,
      getOpfsRoot: null,
      indexedDB: null,
      eventTarget: null,
    });
    const docSolo = makeStubDoc();
    const opSpy = vi.fn();
    docSolo.addEventListener(SHARED_EDITS_OP_EVENT, opSpy);

    const bldSolo = attachBuildingBridge(makeFakeApp(spec, pose, false), {
      doc: docSolo,
      store: soloBuildStore,
      pathname: '/r/delvor-furraszen',
      enableAudio: false,
    });
    const digSolo = attachDiggingBridge(makeFakeApp(spec, pose, false), {
      doc: docSolo,
      store: soloDigStore,
      mountHud: false,
      pathname: '/r/delvor-furraszen',
    });
    await digSolo.ready;
    expect(bldSolo.placePartAt('alloy-strut', farPos, 0)).toBe(true);
    expect(
      digSolo.applyOp(
        { kind: 'dig', centre: farPos, radiusM: 2, strength: 1 },
        { ignoreCadence: true },
      ).applied,
    ).toBe(true);
    await digSolo.flush();
    expect(opSpy).not.toHaveBeenCalled();
    bldSolo.stop();
    digSolo.stop();

    // Open /w/ using the exact same solo stores, and also mount tools BEFORE shared-edits!
    const docShared = makeStubDoc();
    const bldShared = attachBuildingBridge(makeFakeApp(spec, pose, true), {
      doc: docShared,
      store: soloBuildStore,
      pathname: '/w/delvor-furraszen',
      enableAudio: false,
    });
    const digShared = attachDiggingBridge(makeFakeApp(spec, pose, true), {
      doc: docShared,
      store: soloDigStore,
      mountHud: false,
      pathname: '/w/delvor-furraszen',
    });
    await digShared.ready;
    expect(bldShared.getState().count).toBe(0);
    expect(digShared.getStats().editCount).toBe(0);
    expect(collector.posts).toHaveLength(0);

    // Place a shared part, carve, and smooth BEFORE shared-edits attaches, then attach shared-edits -> buffered ops submit!
    expect(bldShared.placePartAt('shelter-beacon', farPos, 0)).toBe(true);
    expect(
      digShared.applyOp(
        { kind: 'dig', centre: farPos, radiusM: 2.5, strength: 1.0 },
        { ignoreCadence: true },
      ).applied,
    ).toBe(true);
    expect(
      digShared.applyOp(
        { kind: 'smooth', centre: farPos, radiusM: 2.5, strength: 0.8 },
        { ignoreCadence: true },
      ).applied,
    ).toBe(true);
    const seShared = attachSharedEdits(makeFakeApp(spec, pose, true), {
      pathname: '/w/delvor-furraszen',
      origin: 'https://arcward.app',
      doc: docShared,
      win: null,
      fetchFn: collector.makeFetch('p_alice'),
      pollIntervalMs: 0,
      mountHud: false,
    });
    await settleAsync(12);
    await seShared.client.flushQueue();
    await settleAsync();
    expect(collector.posts).toHaveLength(3);
    expect(collector.ops.filter((o) => o.kind === 'dig')).toHaveLength(2);
    expect(collector.ops.some((o) => o.kind === 'dig' && o.action === 'flatten')).toBe(true);
    // Re-mounting digging on the same doc hydrates buffered/pending smooth op cleanly.
    const digSharedReload = attachDiggingBridge(makeFakeApp(spec, pose, true), {
      doc: docShared,
      store: createDiggingStore({ getOpfsRoot: null, indexedDB: null, eventTarget: null }),
      mountHud: false,
      pathname: '/w/delvor-furraszen',
    });
    await digSharedReload.ready;
    expect(digSharedReload.getStats().editCount).toBeGreaterThanOrEqual(1);
    digSharedReload.stop();
    expect(soloBuildStore.load(rk).parts).toHaveLength(1);
    expect((await soloDigStore.load(rk))?.entries).toHaveLength(1);

    bldShared.stop();
    digShared.stop();
    seShared.stop();
  });

  it('forwards ringSpecHeader through the net worker on POST /edits (#6195)', async () => {
    const spec = ringSpecFromName('delvor-furraszen').spec;
    const ring = sharedWorldRing(spec);
    if (!ring) throw new Error('expected shared world ring');
    const headersSeen: Array<string | null> = [];

    const ch = new MessageChannel();
    const disposeRuntime = startNetWorker(ch.port2, {
      fetchFn: (async (_input: RequestInfo | URL, init?: RequestInit) => {
        const h = new Headers(init?.headers);
        headersSeen.push(h.get('x-arcward-ring-spec'));
        return new Response(JSON.stringify({ ok: true, seq: 1 }), { status: 201 });
      }) as unknown as typeof fetch,
      nowMs: () => 50_000,
    });
    const host = createPortNetWorkerHost(ch.port1);
    const client = createSharedEditsClient({
      origin: 'https://arcward.app',
      ringKey: ring.ringKey,
      ringSpecHeader: ring.specHeader,
      circumferenceM: spec.circumferenceM,
      sharedMode: true,
      pollIntervalMs: 0,
      netHost: host,
      doc: null,
      win: null,
    });
    try {
      client.start();
      const pos: RingPos = { ts0: 8, s: 4, u: 12, h: 2 };
      expect(
        client.submitEdit({
          kind: 'dig',
          action: 'carve',
          entityId: 'dig-worker-1',
          clientOpId: 'op-worker-1',
          payload: { pos, radiusM: 2.0, strength: 1.0 },
        }).ok,
      ).toBe(true);
      const res = await client.flushQueue();
      expect(res.sent).toBe(1);
      expect(headersSeen).toContain(ring.specHeader);
    } finally {
      client.stop();
      host.release();
      disposeRuntime();
      ch.port2.close();
    }
  });
});
