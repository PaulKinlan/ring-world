import type { RingPos, RingSpec } from '@arcward/core';
import { describe, expect, it } from 'vitest';
import type { App, LiveViewPose } from '../app.ts';
import flag, { SHARED_EDITS_FLAG } from '../flags/shared-edits.ts';
import { attachSharedEdits } from './boot.ts';
import { createSharedEditsClient } from './client.ts';
import {
  chunkAndRegionForPos,
  isSharedWorldPathname,
  SHARED_EDIT_CHUNK_EDGE_M,
  SHARED_EDIT_MAX_DIG_RADIUS_M,
  SHARED_EDIT_MIN_DIG_RADIUS_M,
  type SharedEditDeltaEventDetail,
  shouldToggleSharedEditsHud,
  validateClientSharedEditOp,
} from './types.ts';

function makeSpec(name = 'amber-arch', circumferenceM = 262_144): RingSpec {
  return {
    gen: '1',
    name,
    seed: 0x42n,
    ringClass: 'bishop',
    radiusM: circumferenceM / (2 * Math.PI),
    widthM: 64_000,
    circumferenceM,
    rimWallHeightM: 64_000,
    gravityG: 1,
    spinMps: 1000,
    rotationS: 1000,
    star: {
      starClass: 'yellow',
      luminositySun: 1,
      colorRGB: [1, 1, 1],
      angularRadiusRad: 0.0046,
    },
    light: {
      kind: 'squares',
      plates: { count: 8, plateRadiusM: 1e6, angularLength: 0.25, periodS: 86_400, phase: 0 },
    },
    oceanFraction: 0.4,
    atmosphere: { density: 1, tintRGB: [0.6, 0.8, 1], haze: 0.2 },
    condition: 'pristine',
  };
}

function makeFakeApp(spec = makeSpec()): App {
  const live: LiveViewPose = {
    tick: 1,
    pos: { ts0: 0, s: 100, u: 64, h: 12 },
    look: [0, 0],
  };
  return {
    spec,
    readLiveView: () => live,
    onRingChange: () => () => {},
  } as unknown as App;
}

describe('apps/web/src/shared-edits', () => {
  it('computes wrap-safe 32 m chunk & Level-5 2,048 m region coordinates and enforces client validation', () => {
    const C = 262_144; // 8,192 chunks of 32 m; 128 regions of 2,048 m
    expect(isSharedWorldPathname('/w/amber-arch')).toBe(true);
    expect(isSharedWorldPathname('/w')).toBe(true);
    expect(isSharedWorldPathname('/r/amber-arch')).toBe(false);
    expect(isSharedWorldPathname('/')).toBe(false);

    // Exact wrap across s = 0 / C seam
    const wrapped = chunkAndRegionForPos({ ts0: 4096, s: 10, u: -64, h: 35 }, C);
    expect(wrapped.chunk).toEqual({ chunkX: 0, chunkY: 1, chunkZ: -2 });
    expect(wrapped.rs).toBe(0);
    expect(wrapped.ru).toBe(-1);

    const negWrap = chunkAndRegionForPos({ ts0: 0, s: -1, u: 0, h: 0 }, C);
    expect(negWrap.chunk.chunkX).toBe(C / SHARED_EDIT_CHUNK_EDGE_M - 1);
    expect(negWrap.rs).toBe(127);

    const defaults = { authorId: 'player-1', clientOpId: 'op-1', simTimeS: 10 };
    const pos: RingPos = { ts0: 0, s: 120, u: 20, h: 5 };

    // Rejects dig radius > 3.0 m or < 0.2 m
    expect(
      validateClientSharedEditOp(
        {
          kind: 'dig',
          action: 'carve',
          entityId: 'd1',
          payload: { pos, radiusM: SHARED_EDIT_MAX_DIG_RADIUS_M + 0.5 },
        },
        C,
        defaults,
      ).ok,
    ).toBe(false);
    expect(
      validateClientSharedEditOp(
        {
          kind: 'dig',
          action: 'carve',
          entityId: 'd1',
          payload: { pos, radiusM: SHARED_EDIT_MIN_DIG_RADIUS_M - 0.1 },
        },
        C,
        defaults,
      ).ok,
    ).toBe(false);

    // Rejects unknown build partKind / material and spoofed agent: prefix on human
    expect(
      validateClientSharedEditOp(
        {
          kind: 'build',
          action: 'place',
          entityId: 'b1',
          payload: { pos, partKind: 'castle', material: 'stone' },
        },
        C,
        defaults,
      ).ok,
    ).toBe(false);
    expect(
      validateClientSharedEditOp(
        {
          kind: 'build',
          action: 'place',
          entityId: 'b1',
          authorId: 'agent:openai:spoof',
          authorKind: 'human',
          payload: { pos, partKind: 'wall', material: 'stone' },
        },
        C,
        defaults,
      ).ok,
    ).toBe(false);

    // Valid dig & build pass and derive exact 32 m chunk
    const goodDig = validateClientSharedEditOp(
      {
        kind: 'dig',
        action: 'carve',
        entityId: 'd1',
        payload: { pos, radiusM: 2.5, strength: 0.8 },
      },
      C,
      defaults,
    );
    expect(goodDig.ok).toBe(true);
    if (goodDig.ok) {
      expect(goodDig.value.chunk).toEqual({ chunkX: 3, chunkY: 0, chunkZ: 0 });
    }
  });

  it('enforces strict /r/ zero-network silence while preserving pure local overlay & undo', async () => {
    let fetchCalls = 0;
    const fetchFn = (async () => {
      fetchCalls += 1;
      return new Response('{}', { status: 200 });
    }) as unknown as typeof fetch;

    const ctrl = attachSharedEdits(makeFakeApp(), {
      pathname: '/r/amber-arch',
      doc: null,
      win: null,
      fetchFn,
      pollIntervalMs: 0,
      mountHud: false,
    });

    const pos: RingPos = { ts0: 0, s: 120, u: 20, h: 5 };
    const res = ctrl.submitEdit({
      kind: 'dig',
      action: 'carve',
      entityId: 'dig-local-1',
      payload: { pos, radiusM: 2.0 },
    });
    expect(res.ok).toBe(true);
    if (res.ok) expect(res.queuedForNetwork).toBe(false);

    await ctrl.client.syncNow();
    await ctrl.client.rollbackAuthorEdits();
    expect(fetchCalls).toBe(0);

    ctrl.stop();
  });

  it('handles optimistic delta -> 200 ack, 403 protected_zone rollback, 409 conflict rollback, hideAgents & author rollback on /w/', async () => {
    let now = 1_000;
    const calls: Array<{ url: string; method: string; body?: string }> = [];
    const deltas: SharedEditDeltaEventDetail[] = [];

    const fetchFn = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method ?? 'GET';
      const body = typeof init?.body === 'string' ? init.body : undefined;
      calls.push({ url, method, body });

      if (method === 'POST' && url.endsWith('/edits')) {
        const parsed = JSON.parse(body ?? '{}') as { clientOpId?: string };
        if (parsed.clientOpId === 'op-ok') {
          return new Response(JSON.stringify({ ok: true, seq: 11 }), { status: 201 });
        }
        if (parsed.clientOpId === 'op-protected') {
          return new Response(
            JSON.stringify({ ok: false, code: 'protected_zone', error: 'inside 35 m spawn' }),
            { status: 403 },
          );
        }
        if (parsed.clientOpId === 'op-conflict') {
          return new Response(
            JSON.stringify({ ok: false, code: 'conflict', error: 'clientOpId mismatch' }),
            { status: 409 },
          );
        }
      }

      if (method === 'GET' && url.includes('/edits/3/0/0')) {
        const hide = url.includes('hideAgents=1');
        const ops = [
          {
            seq: 20,
            kind: 'build',
            action: 'place',
            entityId: 'human-wall',
            clientOpId: 'remote-h1',
            authorId: 'explorer-2',
            authorKind: 'human',
            simTimeS: 50,
            createdAt: 1500,
            payload: {
              pos: { ts0: 0, s: 110, u: 10, h: 4 },
              partKind: 'wall',
              material: 'stone',
              yawDeg: 0,
            },
          },
          ...(hide
            ? []
            : [
                {
                  seq: 21,
                  kind: 'build',
                  action: 'place',
                  entityId: 'agent-pillar',
                  clientOpId: 'remote-a1',
                  authorId: 'agent:claude:scout',
                  authorKind: 'agent',
                  simTimeS: 51,
                  createdAt: 1501,
                  payload: {
                    pos: { ts0: 0, s: 112, u: 12, h: 4 },
                    partKind: 'pillar',
                    material: 'basalt',
                    yawDeg: 0,
                  },
                },
              ]),
        ];
        return new Response(JSON.stringify({ snapshot: null, ops, nextSeq: hide ? 20 : 21 }), {
          status: 200,
        });
      }

      if (method === 'POST' && url.endsWith('/edits/rollback')) {
        return new Response(JSON.stringify({ hiddenCount: 1, invalidatedChunks: 1 }), {
          status: 200,
        });
      }

      return new Response('{}', { status: 404 });
    }) as unknown as typeof fetch;

    const client = createSharedEditsClient({
      origin: 'https://arcward.app',
      ringKey: 'amber-arch',
      circumferenceM: 262_144,
      authorId: 'explorer-1',
      sharedMode: true,
      fetchFn,
      now: () => now,
      pollIntervalMs: 0,
      doc: null,
      win: null,
      nav: { onLine: true },
      onDelta: (d) => deltas.push(d),
    });

    const pos: RingPos = { ts0: 0, s: 115, u: 10, h: 4 };
    client.setPosition(pos);

    // 1. Optimistic local overlay queues 3 ops
    expect(
      client.submitEdit({
        kind: 'build',
        action: 'place',
        entityId: 'wall-1',
        clientOpId: 'op-ok',
        payload: { pos, partKind: 'wall', material: 'timber', yawDeg: 45 },
      }).ok,
    ).toBe(true);
    expect(
      client.submitEdit({
        kind: 'dig',
        action: 'carve',
        entityId: 'dig-spawn',
        clientOpId: 'op-protected',
        payload: { pos, radiusM: 1.5 },
      }).ok,
    ).toBe(true);
    expect(
      client.submitEdit({
        kind: 'dig',
        action: 'flatten',
        entityId: 'dig-dup',
        clientOpId: 'op-conflict',
        payload: { pos, radiusM: 1.0 },
      }).ok,
    ).toBe(true);

    expect(client.status().pendingCount).toBe(3);

    // 2. Flush -> 1 confirmed (seq 11), 2 rolled back (403 protected_zone + 409 conflict)
    const flushRes = await client.flushQueue();
    expect(flushRes).toEqual({ sent: 1, rolledBack: 2, retried: 0, remaining: 0 });
    expect(client.status().pendingCount).toBe(0);
    expect(client.status().syncedCount).toBe(1);
    expect(client.status().rolledBackCount).toBe(2);
    expect(deltas.some((d) => d.reason === 'rollback' && d.code === 'protected_zone')).toBe(true);
    expect(deltas.some((d) => d.reason === 'rollback' && d.status === 409)).toBe(true);

    // 3. Pull chunk with hideAgents=true -> omits agent op; toggle hideAgents=false -> rewinds & pulls agent op!
    client.setHideAgents(true);
    const pullHidden = await client.pullChunk({ chunkX: 3, chunkY: 0, chunkZ: 0 });
    expect(pullHidden.applied).toBe(1);
    expect(client.activeOps().some((o) => o.authorKind === 'agent')).toBe(false);

    client.setHideAgents(false);
    const pullAll = await client.pullChunk({ chunkX: 3, chunkY: 0, chunkZ: 0 });
    expect(pullAll.applied).toBe(1);
    expect(client.activeOps().some((o) => o.entityId === 'agent-pillar')).toBe(true);

    // Toggle hideAgents=true again immediately hides cached agent op locally
    client.setHideAgents(true);
    expect(client.activeOps().some((o) => o.authorKind === 'agent')).toBe(false);

    // 4. Local Undo + 1-action Author Rollback
    now += 100;
    client.submitEdit({
      kind: 'dig',
      action: 'fill',
      entityId: 'pending-undo',
      clientOpId: 'op-undo-me',
      payload: { pos, radiusM: 1.0 },
    });
    const undone = client.undoLastLocalOp();
    expect(undone?.clientOpId).toBe('op-undo-me');
    expect(client.status().pendingCount).toBe(0);

    const rb = await client.rollbackAuthorEdits('explorer-1');
    expect(rb.removedLocal).toBe(1);
    expect(rb.serverSynced).toBe(true);
    expect(calls.some((c) => c.url.endsWith('/edits/rollback') && c.method === 'POST')).toBe(true);

    client.stop();
  });

  it('guards Alt+Shift+X cleanly against bare KeyX, modifiers, IME, inputs, modals & Clean View', () => {
    expect(SHARED_EDITS_FLAG).toBe('shared-edits');
    expect(flag.name).toBe('shared-edits');

    // Bare KeyX (world-markings) must NOT trigger shared-edits
    expect(shouldToggleSharedEditsHud({ code: 'KeyX' })).toBe(false);
    expect(shouldToggleSharedEditsHud({ code: 'KeyX', altKey: true, shiftKey: true })).toBe(true);
    expect(
      shouldToggleSharedEditsHud({ code: 'KeyX', altKey: true, shiftKey: true, ctrlKey: true }),
    ).toBe(false);
    expect(
      shouldToggleSharedEditsHud({ code: 'KeyX', altKey: true, shiftKey: true, isComposing: true }),
    ).toBe(false);
    expect(
      shouldToggleSharedEditsHud({ code: 'KeyX', altKey: true, shiftKey: true, repeat: true }),
    ).toBe(false);
    expect(
      shouldToggleSharedEditsHud({
        code: 'KeyX',
        altKey: true,
        shiftKey: true,
        composedPath: () => [{ tagName: 'INPUT' }],
      }),
    ).toBe(false);
    expect(
      shouldToggleSharedEditsHud(
        { code: 'KeyX', altKey: true, shiftKey: true },
        { querySelector: (sel: string) => (sel === '.aw-ui.aw-clean' ? ({} as Element) : null) },
      ),
    ).toBe(false);
  });

  it('guards in-flight flushQueue() against concurrent undoLastLocalOp() and setRing() races', async () => {
    const pos: RingPos = { ts0: 0, s: 115, u: 10, h: 4 };
    const resolvers: Array<() => void> = [];
    const waiters: Array<(resolve: () => void) => void> = [];

    const fetchFn = ((_input: RequestInfo | URL, _init?: RequestInit) =>
      new Promise<Response>((resolve) => {
        const complete = () =>
          resolve(new Response(JSON.stringify({ ok: true, seq: 99 }), { status: 201 }));
        const waiter = waiters.shift();
        if (waiter) {
          waiter(complete);
        } else {
          resolvers.push(complete);
        }
      })) as unknown as typeof fetch;

    const nextRequestResolver = (): Promise<() => void> => {
      const existing = resolvers.shift();
      if (existing) return Promise.resolve(existing);
      return new Promise<() => void>((resolve) => {
        waiters.push(resolve);
      });
    };

    const client = createSharedEditsClient({
      origin: 'https://arcward.app',
      ringKey: 'amber-arch',
      circumferenceM: 262_144,
      authorId: 'explorer-1',
      sharedMode: true,
      fetchFn,
      now: () => 1_000,
      pollIntervalMs: 0,
      doc: null,
      win: null,
      nav: { onLine: true },
    });

    // Case 1: undoLastLocalOp() removes op-2 while op-1 is in flight; neither op-2 is re-added nor op-1 corrupted
    client.submitEdit({
      kind: 'dig',
      action: 'carve',
      entityId: 'd1',
      clientOpId: 'op-1',
      payload: { pos, radiusM: 1.0 },
    });
    const flush1 = client.flushQueue();
    // Undo op-1 while its POST is still pending!
    const undone = client.undoLastLocalOp();
    expect(undone?.clientOpId).toBe('op-1');
    // Queue a fresh op-2 before op-1's stale POST resolves
    client.submitEdit({
      kind: 'dig',
      action: 'fill',
      entityId: 'd2',
      clientOpId: 'op-2',
      payload: { pos, radiusM: 1.2 },
    });
    // Resolve op-1's stale POST -> must NOT confirm op-1 and must NOT splice op-2!
    (await nextRequestResolver())();
    // Wait deterministically for op-2's POST to arrive in fetchFn, then resolve op-2
    (await nextRequestResolver())();
    await flush1;

    expect(client.activeOps().map((o) => o.clientOpId)).toEqual(['op-2']);
    expect(client.status().syncedCount).toBe(1);

    // Case 2: setRing() mid-flight must NOT leak the old ring's op into the new ring
    client.submitEdit({
      kind: 'dig',
      action: 'carve',
      entityId: 'old-ring-op',
      clientOpId: 'op-old-ring',
      payload: { pos, radiusM: 1.0 },
    });
    const flush2 = client.flushQueue();
    client.setRing('velvet-ridge', 262_144, true);
    (await nextRequestResolver())();
    await flush2;

    expect(client.activeOps()).toEqual([]);
    expect(client.status().ringKey).toBe('velvet-ridge');
    expect(client.status().syncedCount).toBe(0);
    client.stop();
  });
});
