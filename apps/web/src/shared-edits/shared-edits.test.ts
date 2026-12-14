import type { RingPos, RingSpec } from '@arcward/core';
import { ringKey, ringSpecFromName } from '@arcward/ringspec';
import { describe, expect, it } from 'vitest';
import type { App, LiveViewPose } from '../app.ts';
import flag, { SHARED_EDITS_FLAG } from '../flags/shared-edits.ts';
import { attachSharedEdits } from './boot.ts';
import { createSharedEditsClient } from './client.ts';
import {
  chunkAndRegionForPos,
  isSharedWorldPathname,
  parseSharedWorldSyncFeedback,
  resolveOptionBStripCount,
  SHARED_EDIT_CHUNK_EDGE_M,
  SHARED_EDIT_MAX_DIG_RADIUS_M,
  SHARED_EDIT_MAX_REGION_COORD,
  SHARED_EDIT_MIN_DIG_RADIUS_M,
  type SharedEditDeltaEventDetail,
  type SharedEditOpInput,
  shouldToggleSharedEditsHud,
  validateClientSharedEditOp,
  wrapSharedEditAbsS,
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
  it('stores /w/ edits under the canonical ring key and proves it with the spec header (#5901)', async () => {
    const spec = ringSpecFromName('delvor-furraszen', {}, { classAtmosphere: true }).spec;
    const calls: Array<{ url: string; header: string | null }> = [];
    const fetchFn = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if ((init?.method ?? 'GET') === 'POST') {
        const h = new Headers(init?.headers);
        calls.push({ url, header: h.get('x-arcward-ring-spec') });
        return new Response(JSON.stringify({ ok: true, seq: 1 }), { status: 201 });
      }
      return Response.json({ snapshot: null, ops: [], nextSeq: 0 });
    }) as unknown as typeof fetch;

    const ctrl = attachSharedEdits(makeFakeApp(spec), {
      pathname: '/w/delvor-furraszen',
      origin: 'https://arcward.app',
      doc: null,
      win: null,
      fetchFn,
      pollIntervalMs: 0,
      mountHud: false,
    });
    const pos: RingPos = { ts0: 0, s: 900, u: 300, h: 5 };
    ctrl.client.setPosition(pos);
    expect(
      ctrl.submitEdit({
        kind: 'dig',
        action: 'carve',
        entityId: 'dig-key',
        clientOpId: 'op-key',
        payload: { pos, radiusM: 1 },
      }).ok,
    ).toBe(true);
    await ctrl.client.flushQueue();
    expect(calls).toHaveLength(1);
    expect(calls[0]?.url).toBe(
      `https://arcward.app/_/w/${encodeURIComponent(ringKey(spec))}/edits`,
    );
    expect(calls[0]?.url).not.toContain('delvor-furraszen');
    expect(calls[0]?.header).toMatch(/^[A-Za-z0-9_-]{200,}$/);
    ctrl.stop();
  });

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

  it('canonicalizes smooth like D1 and retains the target when replaying flatten', () => {
    const pos = { ts0: 0, s: 120, u: 20, h: 5.1236 };
    const payload = { pos, radiusM: 1.5 };
    const defaults = { authorId: 'player-1', clientOpId: 'op-1', simTimeS: 10 };
    const input = { kind: 'dig', action: 'smooth', entityId: 'd1', payload } as const;
    const validate = (op: SharedEditOpInput) => validateClientSharedEditOp(op, 262_144, defaults);

    expect(validate(input)).toMatchObject({
      ok: true,
      value: { action: 'flatten', payload: { targetHM: 5.124 } },
    });
    for (const action of ['smooth', 'flatten'] as const) {
      expect(
        validate({ ...input, action, payload: { ...payload, targetHM: -2.3451 } }),
      ).toMatchObject({
        ok: true,
        value: { action: 'flatten', payload: { targetHM: -2.345 } },
      });
      for (const targetHM of [null, '5', NaN, Infinity, -10_000_001]) {
        expect(validate({ ...input, action, payload: { ...payload, targetHM } }).ok).toBe(false);
      }
    }
    const legacy = validate({ ...input, action: 'flatten' });
    expect(legacy.ok).toBe(true);
    if (legacy.ok) expect(Object.hasOwn(legacy.value.payload, 'targetHM')).toBe(false);
  });

  it('keeps the server flatten height in the confirmed overlay after a chunk pull', async () => {
    const pos = { ts0: 0, s: 120, u: 20, h: 5 };
    const op = {
      seq: 1,
      kind: 'dig',
      action: 'flatten',
      entityId: 'd1',
      clientOpId: 'remote-1',
      authorId: 'player-1',
      payload: { pos, radiusM: 1.5, strength: 1, targetHM: 0 },
    };
    const client = createSharedEditsClient({
      origin: 'https://arcward.app',
      ringKey: 'amber-arch',
      circumferenceM: 262_144,
      authorId: 'player-2',
      sharedMode: true,
      pollIntervalMs: 0,
      fetchFn: async () => Response.json({ snapshot: null, ops: [op], nextSeq: 1 }),
    });
    client.setPosition(pos);
    await client.pullChunk({ chunkX: 3, chunkY: 0, chunkZ: 0 });
    expect(client.activeOps()).toMatchObject([{ ...op, state: 'confirmed' }]);
    client.stop();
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
    const fetchWaiters: Array<() => void> = [];
    const waitForFetchCall = (): Promise<void> =>
      resolvers.length > 0
        ? Promise.resolve()
        : new Promise<void>((resolve) => {
            fetchWaiters.push(resolve);
          });

    const fetchFn = ((_input: RequestInfo | URL, _init?: RequestInit) =>
      new Promise<Response>((resolve) => {
        resolvers.push(() =>
          resolve(new Response(JSON.stringify({ ok: true, seq: 99 }), { status: 201 })),
        );
        fetchWaiters.shift()?.();
      })) as unknown as typeof fetch;

    const client = createSharedEditsClient({
      origin: 'https://arcward.app',
      ringKey: 'amber-arch',
      circumferenceM: 262_144,
      authorId: 'explorer-1',
      sharedMode: true,
      fetchFn,
      now: () => 10_000,
      pollIntervalMs: 0,
      doc: null,
      win: null,
      nav: { onLine: true },
    });

    // Case 1: undoLastLocalOp() removes op-1 while op-1 is in flight; neither op-1 is re-added nor op-2 corrupted
    client.submitEdit({
      kind: 'dig',
      action: 'carve',
      entityId: 'd1',
      clientOpId: 'op-1',
      payload: { pos, radiusM: 1.0 },
    });
    const flush1 = client.flushQueue();
    await waitForFetchCall();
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
    resolvers.shift()?.();
    // Deterministically await op-2's POST start, then resolve op-2
    await waitForFetchCall();
    resolvers.shift()?.();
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
    await waitForFetchCall();
    client.setRing('velvet-ridge', 262_144, true);
    resolvers.shift()?.();
    await flush2;

    expect(client.activeOps()).toEqual([]);
    expect(client.status().ringKey).toBe('velvet-ridge');
    expect(client.status().syncedCount).toBe(0);
    client.stop();
  });

  it('hardens client-side int32/region bounds, Option B normalization, prototype safety, 415/405 permanent reject, Retry-After backoff, and malformed pullChunk ops', async () => {
    // 1. int32 ts0 & WORLD_MAX_REGION_COORD pre-validation (matches collector bounds)
    const defaults = { authorId: 'explorer-1', clientOpId: 'op-bounds', simTimeS: 5 };
    for (const badPos of [
      { ts0: 0x80000000, s: 10, u: 10, h: 5 },
      { ts0: 0, s: 1e300, u: 10, h: 5 },
      { ts0: 0, s: 10, u: 1e300, h: 5 },
      { ts0: 0, s: 10, u: 10, h: 1e300 },
    ]) {
      expect(
        validateClientSharedEditOp(
          {
            kind: 'dig',
            action: 'carve',
            entityId: 'd-oob',
            payload: { pos: badPos, radiusM: 1.0 },
          },
          262_144,
          defaults,
        ).ok,
      ).toBe(false);
    }

    // Explicit out-of-bounds chunk/region coordinates rejected cleanly
    expect(
      validateClientSharedEditOp(
        {
          kind: 'build',
          action: 'remove',
          entityId: 'w-oob',
          chunk: { chunkX: SHARED_EDIT_MAX_REGION_COORD + 1, chunkY: 0, chunkZ: 0 },
          rs: 0,
          ru: 0,
          payload: {},
        },
        262_144,
        defaults,
      ).ok,
    ).toBe(false);

    // 2. Option B 3L+3W handles uppercase/whitespace generator & NaN bands while honoring explicit bands: 1 Option A
    expect(
      resolveOptionBStripCount({ ends: 'caps', bands: undefined, generator: ' ONEILL-BANDED-V1 ' }),
    ).toBe(6);
    expect(
      resolveOptionBStripCount({ ends: 'caps', bands: Number.NaN, generator: 'oneill-banded-v1' }),
    ).toBe(6);
    expect(
      resolveOptionBStripCount({ ends: 'caps', bands: 1, generator: 'oneill-banded-v1' }),
    ).toBe(0);

    // 3. Object.hasOwn prototype-key safety on feedback parser & op validator
    const inheritedFb = Object.create({ handoffCount: 5, sharedMode: true });
    expect(parseSharedWorldSyncFeedback(inheritedFb)).toBeNull();
    const inheritedOp = Object.create({
      kind: 'build',
      action: 'remove',
      entityId: 'proto-wall',
      payload: {},
    });
    expect(validateClientSharedEditOp(inheritedOp, 262_144, defaults).ok).toBe(false);

    // 4. 415/405 permanent reject rolls back immediately (no retries), 429 Retry-After delays retry,
    //    and pullChunk skips null/non-object ops without throwing!
    let clock = 50_000;
    let postCalls = 0;
    const fetchFn = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (init?.method === 'POST' && url.endsWith('/edits')) {
        postCalls += 1;
        const parsed = JSON.parse(String(init.body)) as { clientOpId: string };
        if (parsed.clientOpId === 'op-415') {
          return new Response(
            JSON.stringify({ ok: false, code: 'unsupported_media_type', error: 'bad ct' }),
            { status: 415 },
          );
        }
        return new Response(
          JSON.stringify({ ok: false, code: 'rate_limited', error: 'slow down' }),
          {
            status: 429,
            headers: { 'Retry-After': '5' },
          },
        );
      }
      if (init?.method === 'GET' && url.includes('/edits/')) {
        return new Response(
          JSON.stringify({
            snapshot: null,
            ops: [null, 42, 'bad', { seq: 1, clientOpId: 'remote-bad', kind: 'unknown' }],
            nextSeq: 1,
          }),
          { status: 200 },
        );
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
      now: () => clock,
      pollIntervalMs: 0,
      baseBackoffMs: 1_000,
      doc: null,
      win: null,
      nav: { onLine: true },
    });

    const validPos: RingPos = { ts0: 0, s: 120, u: 10, h: 4 };
    client.submitEdit({
      kind: 'dig',
      action: 'carve',
      entityId: 'e-415',
      clientOpId: 'op-415',
      payload: { pos: validPos, radiusM: 1.0 },
    });
    client.submitEdit({
      kind: 'dig',
      action: 'carve',
      entityId: 'e-429',
      clientOpId: 'op-429',
      payload: { pos: validPos, radiusM: 1.0 },
    });

    const f1 = await client.flushQueue();
    expect(f1).toEqual({ sent: 0, rolledBack: 1, retried: 1, remaining: 1 });
    expect(postCalls).toBe(2);

    // 2s later (< 5s Retry-After): op-429 still backed off (0 new POSTs)
    clock += 2_000;
    const f2 = await client.flushQueue();
    expect(f2.remaining).toBe(1);
    expect(postCalls).toBe(2);

    // 3s more (= 5s Retry-After): op-429 retries
    clock += 3_000;
    await client.flushQueue();
    expect(postCalls).toBe(3);

    // pullChunk tolerates null/primitive entries in ops and rejects out-of-bounds chunk coords
    const pullRes = await client.pullChunk({ chunkX: 3, chunkY: 0, chunkZ: 0 });
    expect(pullRes).toEqual({ applied: 0, nextSeq: 1 });
    const oobPull = await client.pullChunk({
      chunkX: SHARED_EDIT_MAX_REGION_COORD + 5,
      chunkY: 0,
      chunkZ: 0,
    });
    expect(oobPull).toEqual({ applied: 0, nextSeq: 0 });
    client.stop();

    // 5. Overflow-safe wrapSharedEditAbsS at ts0 = 1e305 / s = 1e308, nullish opts/non-http origin, and non-string rollbackAuthorEdits.
    const wrapped = wrapSharedEditAbsS({ ts0: 1e305, s: 1e308, u: 0, h: 0 }, 262_144);
    expect(Number.isFinite(wrapped)).toBe(true);
    expect(wrapped).toBeGreaterThanOrEqual(0);
    expect(wrapped).toBeLessThan(262_144);
    expect(Object.is(wrapSharedEditAbsS({ ts0: 0, s: -0, u: 0, h: 0 }, 262_144), 0)).toBe(true);

    const nullClient = createSharedEditsClient(
      null as unknown as Parameters<typeof createSharedEditsClient>[0],
    );
    expect(await nullClient.rollbackAuthorEdits(null as unknown as string)).toEqual({
      removedLocal: 0,
      serverSynced: false,
    });
    nullClient.stop();
  });

  it('omits explorer-local from POST /edits and rollback bodies before ack while reconciling overlay (#5939)', async () => {
    const sentBodies: Array<{ url: string; body: Record<string, unknown> }> = [];
    const fetchFn = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (init?.method === 'POST' && typeof init.body === 'string') {
        const parsed = JSON.parse(init.body) as Record<string, unknown>;
        sentBodies.push({ url, body: parsed });
        if (url.endsWith('/edits')) {
          return new Response(
            JSON.stringify({
              ok: true,
              op: {
                seq: 1,
                kind: 'dig',
                action: 'carve',
                entityId: parsed.entityId,
                clientOpId: parsed.clientOpId,
                authorId: 'p_00112233445566778899aabbccddeeff',
                authorKind: 'human',
                simTimeS: 4,
                rs: 0,
                ru: 0,
                chunkX: parsed.chunkX,
                chunkY: parsed.chunkY,
                chunkZ: parsed.chunkZ,
                payload: parsed.payload,
              },
            }),
            { status: 200 },
          );
        }
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      }
      return new Response('{}', { status: 404 });
    }) as unknown as typeof fetch;

    const client = createSharedEditsClient({
      origin: 'https://arcward.app',
      ringKey: 'amber-arch',
      circumferenceM: 262_144,
      sharedMode: true,
      fetchFn,
      pollIntervalMs: 0,
      doc: null,
      win: null,
      nav: { onLine: true },
    });

    const pos: RingPos = { ts0: 0, s: 120, u: 10, h: 4 };
    client.submitEdit({
      kind: 'dig',
      action: 'carve',
      entityId: 'e-first',
      clientOpId: 'op-first',
      payload: { pos, radiusM: 1.0 },
    });
    // Local overlay keeps explorer-local prior to ack so rollback/migration stay intact.
    expect(client.activeOps()[0]?.authorId).toBe('explorer-local');

    await client.rollbackAuthorEdits('explorer-local');
    expect(sentBodies[0]?.url).toContain('/edits/rollback');
    expect(sentBodies[0]?.body).toEqual({});
    expect(JSON.stringify(sentBodies[0]?.body)).not.toContain('explorer-local');

    client.submitEdit({
      kind: 'dig',
      action: 'carve',
      entityId: 'e-second',
      clientOpId: 'op-second',
      payload: { pos, radiusM: 1.0 },
    });
    const flushRes = await client.flushQueue();
    expect(flushRes.sent).toBe(1);
    const editPost = sentBodies.find((b) => b.url.endsWith('/edits'));
    expect(editPost).toBeDefined();
    expect('authorId' in (editPost?.body ?? {})).toBe(false);
    expect('authorKind' in (editPost?.body ?? {})).toBe(false);
    expect(JSON.stringify(editPost?.body)).not.toContain('explorer-local');

    // Subsequent edits after server ack send the reconciled verified authorId/authorKind.
    client.submitEdit({
      kind: 'dig',
      action: 'carve',
      entityId: 'e-third',
      clientOpId: 'op-third',
      payload: { pos, radiusM: 1.0 },
    });
    await client.flushQueue();
    const postAck = sentBodies.filter((b) => b.url.endsWith('/edits'))[1];
    expect(postAck?.body.authorId).toBe('p_00112233445566778899aabbccddeeff');
    expect(postAck?.body.authorKind).toBe('human');
    client.stop();
  });

  it('preserves confirmed edits on /w/ when rollback returns 403 forbidden and supports pending-only undo (#6205)', async () => {
    let seq = 0;
    const rollbackCalls: string[] = [];
    const deltas: SharedEditDeltaEventDetail[] = [];
    const fetchFn = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (init?.method === 'POST' && url.endsWith('/edits')) {
        const body = JSON.parse(String(init.body ?? '{}')) as Record<string, unknown>;
        seq += 1;
        return new Response(
          JSON.stringify({
            ok: true,
            seq,
            op: {
              seq,
              kind: body.kind,
              action: body.action,
              entityId: body.entityId,
              clientOpId: body.clientOpId,
              authorId: 'p_00112233445566778899aabbccddeeff',
              authorKind: 'human',
              simTimeS: 10,
              rs: 0,
              ru: 0,
              chunkX: body.chunkX,
              chunkY: body.chunkY,
              chunkZ: body.chunkZ,
              payload: body.payload,
            },
          }),
          { status: 201 },
        );
      }
      if (init?.method === 'POST' && url.endsWith('/edits/rollback')) {
        rollbackCalls.push(url);
        return new Response(
          JSON.stringify({ ok: false, code: 'forbidden', error: 'public rollback disabled' }),
          { status: 403 },
        );
      }
      return new Response(JSON.stringify({ snapshot: null, ops: [], nextSeq: seq }), {
        status: 200,
      });
    }) as unknown as typeof fetch;

    const client = createSharedEditsClient({
      origin: 'https://arcward.app',
      ringKey: 'amber-arch',
      circumferenceM: 262_144,
      sharedMode: true,
      fetchFn,
      pollIntervalMs: 0,
      doc: null,
      win: null,
      nav: { onLine: true },
      onDelta: (d) => deltas.push(d),
    });

    const pos: RingPos = { ts0: 0, s: 140, u: 12, h: 4 };
    client.setPosition(pos);
    client.submitEdit({
      kind: 'build',
      action: 'place',
      entityId: 'synced-cairn',
      clientOpId: 'op-synced-1',
      payload: { pos, partKind: 'beacon-mount', material: 'stone', yawDeg: 0 },
    });
    await client.flushQueue();
    expect(client.status().syncedCount).toBe(1);
    expect(client.status().pendingCount).toBe(0);

    // undoPendingLocalOp cancels ONLY unsynced pending ops and never removes confirmed server edits.
    expect(client.undoPendingLocalOp()).toBeNull();
    expect(client.activeOps().map((o) => o.clientOpId)).toEqual(['op-synced-1']);

    // Queue an unsynced op alongside the confirmed one, then cancel it via undoPendingLocalOp.
    client.submitEdit({
      kind: 'dig',
      action: 'carve',
      entityId: 'pending-dig',
      clientOpId: 'op-pending-2',
      payload: { pos, radiusM: 1.2 },
    });
    expect(client.status().pendingCount).toBe(1);
    expect(client.undoPendingLocalOp()?.clientOpId).toBe('op-pending-2');
    expect(client.status().pendingCount).toBe(0);
    expect(client.activeOps().map((o) => o.clientOpId)).toEqual(['op-synced-1']);

    // Queue another pending op, then call rollbackAuthorEdits against collector 403:
    // pending op cancels cleanly, confirmed edit remains in overlay, notice is truthful.
    client.submitEdit({
      kind: 'dig',
      action: 'fill',
      entityId: 'pending-dig-3',
      clientOpId: 'op-pending-3',
      payload: { pos, radiusM: 1.0 },
    });
    const rb1 = await client.rollbackAuthorEdits();
    expect(rollbackCalls).toHaveLength(1);
    expect(rb1).toEqual({ removedLocal: 1, serverSynced: false });
    expect(client.activeOps().map((o) => o.clientOpId)).toEqual(['op-synced-1']);
    expect(client.status().syncedCount).toBe(1);
    expect(client.status().lastNotice).toContain('confirmed edits stay on server');
    expect(deltas.some((d) => d.code === 'rollback_forbidden' && d.status === 403)).toBe(true);

    // Calling rollbackAuthorEdits with only confirmed ops leaves overlay intact and removes 0 ops.
    const rb2 = await client.rollbackAuthorEdits();
    expect(rb2).toEqual({ removedLocal: 0, serverSynced: false });
    expect(client.activeOps().map((o) => o.clientOpId)).toEqual(['op-synced-1']);
    expect(client.status().lastNotice).toContain('admin-only');
    client.stop();
  });
});
