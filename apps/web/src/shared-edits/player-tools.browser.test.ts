import type { RingPos, RingSpec } from '@arcward/core';
import { ringKey, ringSpecFromName } from '@arcward/ringspec';
import { describe, expect, it, vi } from 'vitest';
import type { App, LiveViewPose } from '../app.ts';
import { attachBuildingBridge } from '../building/boot.ts';
import { createMemoryBuildingStore } from '../building/store.ts';
import { attachDiggingBridge } from '../digging/boot.ts';
import { createDiggingStore } from '../digging/store.ts';
import { attachSharedEdits } from './boot.ts';

function makeFakeApp(spec: RingSpec, livePose: LiveViewPose): App {
  return {
    spec,
    address: {
      ring: spec.name,
      overrides: {},
      flags: ['digging', 'building', 'shared-edits'],
      shared: true,
    },
    readLiveView: () => livePose,
    readCurrentView: () => livePose,
    onRingChange: () => () => {},
  } as unknown as App;
}

function makeIsoDoc(): Document {
  const listeners = new Map<string, Set<(ev: unknown) => void>>();
  return {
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
  } as unknown as Document;
}

function createFakeSharedServer(expectedRingKey: string) {
  let seq = 0;
  const ops: Array<Record<string, unknown>> = [];

  const fetchFor = (authorId: string): typeof fetch =>
    (async (input: RequestInfo | URL, init?: RequestInit) => {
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
        const payload = (body.payload ?? {}) as Record<string, unknown>;
        const pos = payload.pos as RingPos | undefined;
        if (pos && Math.hypot(pos.ts0 * 16 + pos.s, pos.u) < 35) {
          return new Response(
            JSON.stringify({
              ok: false,
              code: 'protected_zone',
              error: 'edit blocked inside 35 m protected spawn zone',
            }),
            { status: 403 },
          );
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
        const since = Number(new URL(url, 'https://arcward.app').searchParams.get('since') ?? '0');
        return new Response(
          JSON.stringify({
            snapshot: null,
            ops: ops.filter((o) => Number(o.seq) > since),
            nextSeq: seq,
            viewerAuthorId: authorId,
          }),
          { status: 200 },
        );
      }
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    }) as unknown as typeof fetch;

  return { ops, fetchFor };
}

describe('shared-edits player tools (browser)', () => {
  it('connects real Shift+B / B / Q controls to /edits POST, peer rendering, reload, and 403 rollback', async () => {
    const spec = ringSpecFromName('delvor-furraszen').spec;
    const rk = ringKey(spec);
    const server = createFakeSharedServer(rk);
    const farPos: RingPos = { ts0: 8, s: 4, u: 12, h: 1.8 };
    const poseA = { tick: 1, pos: { ...farPos }, look: [0, -0.55] as [number, number] };

    const soloBuildStore = createMemoryBuildingStore();
    const soloDigStore = createDiggingStore({
      getOpfsRoot: null,
      indexedDB: null,
      eventTarget: null,
    });

    const seA = attachSharedEdits(makeFakeApp(spec, poseA), {
      pathname: '/w/delvor-furraszen',
      origin: 'https://arcward.app',
      fetchFn: server.fetchFor('p_alice'),
      pollIntervalMs: 0,
      mountHud: false,
    });
    const bldA = attachBuildingBridge(makeFakeApp(spec, poseA), {
      store: soloBuildStore,
      pathname: '/w/delvor-furraszen',
      enableAudio: false,
    });
    const digA = attachDiggingBridge(makeFakeApp(spec, poseA), {
      store: soloDigStore,
      pathname: '/w/delvor-furraszen',
    });
    await digA.ready;

    // Keyboard Shift+B opens build kit, B places a part, Q carves terrain.
    window.dispatchEvent(
      new KeyboardEvent('keydown', { code: 'KeyB', shiftKey: true, bubbles: true }),
    );
    expect(bldA.panelOpen).toBe(true);
    window.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyB', bubbles: true }));
    expect(bldA.getState().count).toBe(1);

    window.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyQ', bubbles: true }));
    expect(digA.getStats().editCount).toBe(1);

    await vi.waitFor(async () => {
      await seA.client.flushQueue();
      expect(server.ops).toHaveLength(2);
    });

    // Peer context syncs both ops visibly without re-exporting.
    const docB = makeIsoDoc();
    const peerBuildCounts: number[] = [];
    const peerDigUpserts: number[] = [];
    const seB = attachSharedEdits(makeFakeApp(spec, poseA), {
      pathname: '/w/delvor-furraszen',
      origin: 'https://arcward.app',
      doc: docB,
      win: null,
      fetchFn: server.fetchFor('p_bob'),
      pollIntervalMs: 0,
      mountHud: false,
    });
    const bldB = attachBuildingBridge(makeFakeApp(spec, poseA), {
      doc: docB,
      store: createMemoryBuildingStore(),
      pathname: '/w/delvor-furraszen',
      enableAudio: false,
      onRenderSync: (snap) => {
        if (snap) peerBuildCounts.push(snap.count);
      },
    });
    const digB = attachDiggingBridge(makeFakeApp(spec, poseA), {
      doc: docB,
      store: createDiggingStore({ getOpfsRoot: null, indexedDB: null, eventTarget: null }),
      pathname: '/w/delvor-furraszen',
      mountHud: false,
      onRenderSync: (batch) => {
        peerDigUpserts.push(batch.upserts.length);
      },
    });
    await digB.ready;
    await vi.waitFor(async () => {
      await seB.client.syncNow();
      expect(bldB.getState().count).toBe(1);
      expect(digB.getStats().editCount).toBe(1);
    });
    expect(peerBuildCounts.at(-1)).toBe(1);
    expect(peerDigUpserts.some((n) => n > 0)).toBe(true);
    expect(server.ops).toHaveLength(2);

    // Reload Client A: solo stores stayed empty; server restores both!
    bldA.stop();
    digA.stop();
    seA.stop();
    expect(soloBuildStore.load(rk).parts).toHaveLength(0);

    const seA2 = attachSharedEdits(makeFakeApp(spec, poseA), {
      pathname: '/w/delvor-furraszen',
      origin: 'https://arcward.app',
      fetchFn: server.fetchFor('p_alice'),
      pollIntervalMs: 0,
      mountHud: false,
    });
    const bldA2 = attachBuildingBridge(makeFakeApp(spec, poseA), {
      store: soloBuildStore,
      pathname: '/w/delvor-furraszen',
      enableAudio: false,
    });
    const digA2 = attachDiggingBridge(makeFakeApp(spec, poseA), {
      store: soloDigStore,
      pathname: '/w/delvor-furraszen',
    });
    await digA2.ready;
    await vi.waitFor(async () => {
      await seA2.client.syncNow();
      expect(bldA2.getState().count).toBe(1);
      expect(digA2.getStats().editCount).toBe(1);
    });

    // Protected 35 m zone attempt rolls back cleanly.
    const spawnPos: RingPos = { ts0: 0, s: 10, u: 0, h: 0 };
    poseA.pos = { ...spawnPos };
    expect(bldA2.placePartAt('stone-wall', spawnPos, 0)).toBe(true);
    expect(bldA2.getState().count).toBe(2);
    expect(
      digA2.applyOp(
        { kind: 'dig', centre: spawnPos, radiusM: 2.5, strength: 1.0 },
        { ignoreCadence: true },
      ).applied,
    ).toBe(true);
    expect(digA2.getStats().editCount).toBe(2);
    await vi.waitFor(async () => {
      await seA2.client.flushQueue();
      expect(bldA2.getState().count).toBe(1);
      expect(digA2.getStats().editCount).toBe(1);
    });

    bldA2.stop();
    digA2.stop();
    seA2.stop();
    bldB.stop();
    digB.stop();
    seB.stop();
  });
});
