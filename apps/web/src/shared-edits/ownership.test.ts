import type { RingPos } from '@arcward/core';
import { describe, expect, it } from 'vitest';
import type { NetWorkerInMessage, NetWorkerOutMessage } from '../live-presence/net-protocol.ts';
import type { NetWorkerHost } from '../live-presence/net-worker-host.ts';
import { startNetWorker } from '../live-presence/net-worker-runtime.ts';
import { createSharedEditsClient } from './client.ts';
import {
  type AuthorOwnershipState,
  applySyncViewerAuthor,
  applyVerifiedWriteAck,
  DEFAULT_LOCAL_AUTHOR_ID,
  isTrustedSameOrigin,
  syncAuthorOwnershipFromWorker,
  wireAuthorId,
} from './ownership.ts';
import type { SharedEditOverlayEntry } from './types.ts';

const ORIGIN = 'https://arcward.app';
const RING_KEY = 'amber-arch';
const CIRC_M = 262_144;
const SAFE_POS: RingPos = { ts0: 0, s: 128, u: 16, h: 6 };
const HMAC_SECRET = 'test-only-arcward-hmac-secret-5571';

interface StoredServerOp {
  readonly seq: number;
  readonly kind: 'dig' | 'build';
  readonly action: string;
  readonly entityId: string;
  readonly clientOpId: string;
  readonly authorId: string;
  readonly authorKind: 'human' | 'agent';
  readonly simTimeS: number;
  readonly chunkX: number;
  readonly chunkY: number;
  readonly chunkZ: number;
  readonly rs: number;
  readonly ru: number;
  readonly createdAt: number;
  readonly payload: Record<string, unknown>;
}

interface CookieJar {
  cookieHeader: string | null;
  lastSetCookie: string | null;
}

const enc = new TextEncoder();

function toHex(buf: ArrayBuffer | Uint8Array): string {
  const bytes = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
  let out = '';
  for (let i = 0; i < bytes.length; i++) {
    out += (bytes[i] ?? 0).toString(16).padStart(2, '0');
  }
  return out;
}

async function signPlayer(playerId: string): Promise<string> {
  const key = await crypto.subtle.importKey(
    'raw',
    enc.encode(HMAC_SECRET),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  const sig = await crypto.subtle.sign('HMAC', key, enc.encode(`arcward-id-v1:${playerId}`));
  return toHex(sig);
}

async function verifyCookie(
  cookieHeader: string | null,
): Promise<{ ok: true; playerId: string } | { ok: false; present: boolean }> {
  if (!cookieHeader) return { ok: false, present: false };
  const match = cookieHeader.match(/(?:^|;\s*)arcward_id=([^;]+)/);
  if (!match?.[1]) return { ok: false, present: false };
  const raw = match[1].trim();
  const dot = raw.indexOf('.');
  if (dot <= 0 || raw.indexOf('.', dot + 1) !== -1) return { ok: false, present: true };
  const playerId = raw.slice(0, dot);
  const sigHex = raw.slice(dot + 1).toLowerCase();
  if (!/^p_[0-9a-f]{32}$/.test(playerId) || !/^[0-9a-f]{64}$/.test(sigHex)) {
    return { ok: false, present: true };
  }
  const expected = await signPlayer(playerId);
  return sigHex === expected ? { ok: true, playerId } : { ok: false, present: true };
}

/**
 * In-memory collector harness mirroring `#4859` / `#5571`:
 * - POST ignores untrusted body `authorId`, verifies or mints an HMAC-signed `arcward_id` cookie,
 *   and returns the verified `op.authorId` without ever exposing the HMAC signature.
 * - GET verifies an existing `arcward_id` cookie for `viewerAuthorId` without minting cookies.
 */
function createSignedServerHarness() {
  const ops: StoredServerOp[] = [];
  const rawResponses: string[] = [];
  const seenCredentials: Array<RequestCredentials | undefined> = [];
  let nextSeq = 1;
  let nextPlayerIdx = 1;
  let serverClock = 10_000;

  async function mintCookie(): Promise<{ playerId: string; sig: string; setCookie: string }> {
    const hex = (nextPlayerIdx++).toString(16).padStart(32, 'a');
    const playerId = `p_${hex}`;
    const sig = await signPlayer(playerId);
    const setCookie = `arcward_id=${playerId}.${sig}; Path=/; Max-Age=31536000; HttpOnly; SameSite=Strict; Secure`;
    return { playerId, sig, setCookie };
  }

  function fetchForJar(jar: CookieJar): typeof fetch {
    return (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(String(input));
      const method = (init?.method ?? 'GET').toUpperCase();
      seenCredentials.push(init?.credentials);

      if (method === 'POST' && url.pathname.endsWith('/edits')) {
        const verified = await verifyCookie(jar.cookieHeader);
        let playerId: string;
        let setCookie: string | null = null;
        if (verified.ok) {
          playerId = verified.playerId;
        } else if (verified.present) {
          return new Response(JSON.stringify({ ok: false, code: 'invalid_identity' }), {
            status: 401,
            headers: { 'Cache-Control': 'no-store' },
          });
        } else {
          const minted = await mintCookie();
          playerId = minted.playerId;
          setCookie = minted.setCookie;
          jar.cookieHeader = `arcward_id=${minted.playerId}.${minted.sig}`;
          jar.lastSetCookie = setCookie;
        }

        const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
        serverClock += 10;
        const stored: StoredServerOp = {
          seq: nextSeq++,
          kind: body.kind as 'dig' | 'build',
          action: String(body.action),
          entityId: String(body.entityId),
          clientOpId: String(body.clientOpId),
          // Server strictly ignores untrusted body.authorId (`explorer-local`)!
          authorId: playerId,
          authorKind: 'human',
          simTimeS: Number(body.simTimeS ?? 0),
          chunkX: Number(body.chunkX ?? 0),
          chunkY: Number(body.chunkY ?? 0),
          chunkZ: Number(body.chunkZ ?? 0),
          rs: Number(body.rs ?? 0),
          ru: Number(body.ru ?? 0),
          createdAt: serverClock,
          payload: (body.payload as Record<string, unknown>) ?? {},
        };
        ops.push(stored);
        const text = JSON.stringify({
          ok: true,
          duplicate: false,
          seq: stored.seq,
          op: stored,
        });
        rawResponses.push(text);
        const headers = new Headers({
          'Content-Type': 'application/json',
          'Cache-Control': 'no-store',
        });
        if (setCookie) headers.set('Set-Cookie', setCookie);
        return new Response(text, { status: 201, headers });
      }

      if (method === 'GET' && url.pathname.includes('/edits/')) {
        const since = Number(url.searchParams.get('since') ?? '0');
        const verified = await verifyCookie(jar.cookieHeader);
        const viewerAuthorId = verified.ok ? verified.playerId : null;
        const matching = ops.filter((o) => o.seq > since);
        const text = JSON.stringify({
          ringKey: RING_KEY,
          since,
          nextSeq: ops.at(-1)?.seq ?? since,
          snapshot: null,
          ops: matching,
          viewerAuthorId,
        });
        rawResponses.push(text);
        return new Response(text, {
          status: 200,
          headers: {
            'Content-Type': 'application/json',
            'Cache-Control': 'no-store',
            Vary: 'Cookie',
          },
        });
      }

      return new Response('{}', { status: 404 });
    }) as unknown as typeof fetch;
  }

  return { ops, rawResponses, seenCredentials, fetchForJar };
}

/**
 * In-memory `NetWorkerHost` wired directly to the real `createNetWorkerRuntime`, preserving
 * exact message ordering (`se:status` / `se:delta` / `se:reply`) for worker-path tests.
 */
function createWorkerBridgeHost(fetchFn: typeof fetch): {
  host: NetWorkerHost;
  outbound: NetWorkerOutMessage[];
  dispose: () => void;
} {
  const workerListeners = new Set<(ev: MessageEvent) => void>();
  const hostListeners = new Set<(msg: NetWorkerOutMessage) => void>();
  const outbound: NetWorkerOutMessage[] = [];
  let nextId = 1;
  let refCount = 0;
  let closed = false;

  const disposeRuntime = startNetWorker(
    {
      addEventListener(_type, fn) {
        workerListeners.add(fn);
      },
      removeEventListener(_type, fn) {
        workerListeners.delete(fn);
      },
      postMessage(msg: NetWorkerOutMessage) {
        outbound.push(msg);
        for (const fn of [...hostListeners]) fn(msg);
      },
    },
    { fetchFn },
  );

  const host: NetWorkerHost = {
    mode: 'worker',
    get closed() {
      return closed;
    },
    setAvatarsDirectAttached() {},
    isAvatarsDirectAttached() {
      return false;
    },
    retain() {
      refCount += 1;
    },
    release() {
      refCount = Math.max(0, refCount - 1);
      if (refCount === 0 && !closed) {
        closed = true;
        disposeRuntime();
        hostListeners.clear();
      }
    },
    nextClientId() {
      return nextId++;
    },
    post(msg: NetWorkerInMessage) {
      if (closed) return;
      const ev = { data: msg } as MessageEvent;
      for (const fn of [...workerListeners]) fn(ev);
    },
    subscribe(fn) {
      hostListeners.add(fn);
      return () => hostListeners.delete(fn);
    },
  };

  return {
    host,
    outbound,
    dispose: () => {
      if (!closed) {
        closed = true;
        disposeRuntime();
        hostListeners.clear();
      }
    },
  };
}

function extractCookieSig(jar: CookieJar): string {
  const match = jar.cookieHeader?.match(/arcward_id=p_[0-9a-f]{32}\.([0-9a-f]{64})/);
  if (!match?.[1]) throw new Error('expected signed cookie in jar');
  return match[1];
}

describe('shared-edits verified author reconciliation (#5571)', () => {
  it('reconciles placeholder authorId from write acks, survives reload across two cookie jars, and never exposes cookie signatures', async () => {
    const server = createSignedServerHarness();
    const jarA: CookieJar = { cookieHeader: null, lastSetCookie: null };
    const jarB: CookieJar = { cookieHeader: null, lastSetCookie: null };
    let now = 50_000;

    // 1. Player A starts with default placeholder `explorer-local`, queues 2 edits, and flushes.
    const clientA1 = createSharedEditsClient({
      origin: ORIGIN,
      ringKey: RING_KEY,
      circumferenceM: CIRC_M,
      sharedMode: true,
      fetchFn: server.fetchForJar(jarA),
      now: () => (now += 5),
      pollIntervalMs: 0,
      doc: null,
      win: null,
      nav: { onLine: true },
    });
    expect(clientA1.status().authorId).toBe(DEFAULT_LOCAL_AUTHOR_ID);
    clientA1.setPosition(SAFE_POS);

    const subA1 = clientA1.submitEdit({
      kind: 'build',
      action: 'place',
      entityId: 'wall-a1',
      clientOpId: 'op-a1',
      payload: { pos: SAFE_POS, partKind: 'wall', material: 'timber', yawDeg: 0 },
    });
    const subA2 = clientA1.submitEdit({
      kind: 'dig',
      action: 'carve',
      entityId: 'dig-a2',
      clientOpId: 'op-a2',
      payload: { pos: SAFE_POS, radiusM: 1.2 },
    });
    expect(subA1.ok && subA2.ok).toBe(true);

    const flushA = await clientA1.flushQueue();
    expect(flushA).toEqual({ sent: 2, rolledBack: 0, retried: 0, remaining: 0 });

    const playerA = clientA1.status().authorId;
    expect(playerA).toMatch(/^p_[0-9a-f]{32}$/);
    expect(clientA1.activeOps().map((o) => o.authorId)).toEqual([playerA, playerA]);
    // Same-origin credentials are always sent on write requests.
    expect(server.seenCredentials.every((c) => c === 'same-origin')).toBe(true);
    clientA1.stop();

    // 2. Player B (separate cookie jar) writes a confirmed edit in the same chunk.
    const clientB1 = createSharedEditsClient({
      origin: ORIGIN,
      ringKey: RING_KEY,
      circumferenceM: CIRC_M,
      sharedMode: true,
      fetchFn: server.fetchForJar(jarB),
      now: () => (now += 5),
      pollIntervalMs: 0,
      doc: null,
      win: null,
      nav: { onLine: true },
    });
    clientB1.setPosition(SAFE_POS);
    clientB1.submitEdit({
      kind: 'build',
      action: 'place',
      entityId: 'pillar-b1',
      clientOpId: 'op-b1',
      payload: { pos: SAFE_POS, partKind: 'pillar', material: 'stone', yawDeg: 90 },
    });
    await clientB1.flushQueue();
    const playerB = clientB1.status().authorId;
    expect(playerB).toMatch(/^p_[0-9a-f]{32}$/);
    expect(playerB).not.toBe(playerA);
    clientB1.stop();

    // 3. Reload Player A (fresh client starting as `explorer-local` with Jar A).
    const clientA2 = createSharedEditsClient({
      origin: ORIGIN,
      ringKey: RING_KEY,
      circumferenceM: CIRC_M,
      sharedMode: true,
      fetchFn: server.fetchForJar(jarA),
      now: () => (now += 5),
      pollIntervalMs: 0,
      doc: null,
      win: null,
      nav: { onLine: true },
    });
    expect(clientA2.status().authorId).toBe(DEFAULT_LOCAL_AUTHOR_ID);
    clientA2.setPosition(SAFE_POS);
    const syncA = await clientA2.syncNow();
    expect(syncA.applied).toBe(3);
    expect(clientA2.status().authorId).toBe(playerA);

    // Local undo after reload removes ONLY Player A's edits (newest first), never Player B's.
    expect(clientA2.undoLastLocalOp()?.clientOpId).toBe('op-a2');
    expect(clientA2.undoLastLocalOp()?.clientOpId).toBe('op-a1');
    expect(clientA2.undoLastLocalOp()).toBeNull();
    expect(clientA2.activeOps().map((o) => o.clientOpId)).toEqual(['op-b1']);
    clientA2.stop();

    // 4. Reload Player B (fresh client with Jar B) -> undoes ONLY Player B's edit.
    const clientB2 = createSharedEditsClient({
      origin: ORIGIN,
      ringKey: RING_KEY,
      circumferenceM: CIRC_M,
      sharedMode: true,
      fetchFn: server.fetchForJar(jarB),
      now: () => (now += 5),
      pollIntervalMs: 0,
      doc: null,
      win: null,
      nav: { onLine: true },
    });
    clientB2.setPosition(SAFE_POS);
    await clientB2.syncNow();
    expect(clientB2.status().authorId).toBe(playerB);
    expect(clientB2.undoLastLocalOp()?.clientOpId).toBe('op-b1');
    expect(clientB2.undoLastLocalOp()).toBeNull();
    expect(clientB2.activeOps().map((o) => o.clientOpId)).toEqual(['op-a1', 'op-a2']);
    clientB2.stop();

    // 5. Anonymous & tampered jars get viewerAuthorId: null, mint no cookie, and cannot undo anyone's edit.
    const anonJar: CookieJar = { cookieHeader: null, lastSetCookie: null };
    const tamperedJar: CookieJar = {
      cookieHeader: `arcward_id=${playerA}.${'0'.repeat(64)}`,
      lastSetCookie: null,
    };
    for (const jar of [anonJar, tamperedJar]) {
      const guest = createSharedEditsClient({
        origin: ORIGIN,
        ringKey: RING_KEY,
        circumferenceM: CIRC_M,
        sharedMode: true,
        fetchFn: server.fetchForJar(jar),
        now: () => (now += 5),
        pollIntervalMs: 0,
        doc: null,
        win: null,
        nav: { onLine: true },
      });
      guest.setPosition(SAFE_POS);
      await guest.syncNow();
      expect(guest.status().authorId).toBe(DEFAULT_LOCAL_AUTHOR_ID);
      expect(jar.lastSetCookie).toBeNull();
      expect(guest.undoLastLocalOp()).toBeNull();
      guest.stop();
    }

    // 6. Mid-session cookie switch / clear: switching from Jar A -> Jar B does NOT hijack A's edits;
    //    clearing cookies resets reconciled author back to placeholder so undo returns null.
    const switcherJar: CookieJar = { cookieHeader: jarA.cookieHeader, lastSetCookie: null };
    const switcher = createSharedEditsClient({
      origin: ORIGIN,
      ringKey: RING_KEY,
      circumferenceM: CIRC_M,
      sharedMode: true,
      fetchFn: server.fetchForJar(switcherJar),
      now: () => (now += 5),
      pollIntervalMs: 0,
      doc: null,
      win: null,
      nav: { onLine: true },
    });
    const switcherChunk = switcher.setPosition(SAFE_POS);
    expect(switcherChunk).not.toBeNull();
    if (!switcherChunk) throw new Error('expected active chunk');
    await switcher.syncNow();
    expect(switcher.status().authorId).toBe(playerA);

    // Swap cookie to Jar B and pull again.
    switcherJar.cookieHeader = jarB.cookieHeader;
    await switcher.pullChunk(switcherChunk);
    expect(switcher.status().authorId).toBe(playerB);
    expect(switcher.activeOps().find((o) => o.clientOpId === 'op-a1')?.authorId).toBe(playerA);
    expect(switcher.undoLastLocalOp()?.clientOpId).toBe('op-b1');
    expect(switcher.undoLastLocalOp()).toBeNull();

    // Clear cookie completely and pull again -> resets to placeholder.
    switcherJar.cookieHeader = null;
    await switcher.pullChunk(switcherChunk);
    expect(switcher.status().authorId).toBe(DEFAULT_LOCAL_AUTHOR_ID);
    expect(switcher.undoLastLocalOp()).toBeNull();
    switcher.stop();

    // 7. Security: neither cookie's HMAC signature ever appears in API responses or client state.
    const sigA = extractCookieSig(jarA);
    const sigB = extractCookieSig(jarB);
    expect(playerA).not.toContain(sigA);
    expect(playerB).not.toContain(sigB);
    for (const raw of server.rawResponses) {
      expect(raw).not.toContain(sigA);
      expect(raw).not.toContain(sigB);
      expect(raw).not.toContain('arcward_id=');
    }
  });

  it('does not roll back a second control input on a worker snapshot predating it', () => {
    const bridge = createWorkerBridgeHost(async () => Response.json({}));
    const messages: (() => void)[] = [];
    const host = {
      ...bridge.host,
      subscribe: (fn: (msg: NetWorkerOutMessage) => void) =>
        bridge.host.subscribe((msg) => messages.push(() => fn(msg))),
    };
    const client = createSharedEditsClient({
      origin: ORIGIN,
      ringKey: RING_KEY,
      circumferenceM: CIRC_M,
      sharedMode: true,
      netHost: host,
      pollIntervalMs: 0,
    });
    try {
      client.start();
      for (const entityId of ['one', 'two']) {
        client.submitEdit({
          kind: 'build',
          action: 'place',
          entityId,
          payload: { pos: SAFE_POS, partKind: 'wall', material: 'timber' },
        });
      }
      expect(messages.length).toBeGreaterThan(1);
      for (const deliver of messages) {
        deliver();
        expect(client.activeOps().map((op) => op.entityId)).toEqual(['one', 'two']);
      }
    } finally {
      client.stop();
    }
  });

  it('sends the ring proof through the real network worker on boot and ring change', async () => {
    const proofs: (string | null)[] = [];
    const bridge = createWorkerBridgeHost(async (_, init) => {
      proofs.push(new Headers(init?.headers).get('x-arcward-ring-spec'));
      return Response.json({ seq: proofs.length });
    });
    const client = createSharedEditsClient({
      origin: ORIGIN,
      ringKey: RING_KEY,
      ringSpecHeader: 'first',
      circumferenceM: CIRC_M,
      sharedMode: true,
      netHost: bridge.host,
      pollIntervalMs: 0,
    });
    try {
      for (const entityId of ['one', 'two']) {
        if (entityId === 'two') client.setRing('another-ring', CIRC_M, true, undefined, 'second');
        client.submitEdit({
          kind: 'build',
          action: 'place',
          entityId,
          payload: { pos: SAFE_POS, partKind: 'wall', material: 'timber', yawDeg: 0 },
        });
        await client.flushQueue();
      }
      expect(proofs).toEqual(['first', 'second']);
    } finally {
      client.stop();
    }
  });

  it('reconciles ownership and prunes pendingQueue across the dedicated network worker path on write and reload', async () => {
    const server = createSignedServerHarness();
    const jarA: CookieJar = { cookieHeader: null, lastSetCookie: null };
    const jarB: CookieJar = { cookieHeader: null, lastSetCookie: null };

    // 1. Player A writes through the dedicated net worker runtime.
    const bridgeA1 = createWorkerBridgeHost(server.fetchForJar(jarA));
    const workerClientA1 = createSharedEditsClient({
      origin: ORIGIN,
      ringKey: RING_KEY,
      circumferenceM: CIRC_M,
      sharedMode: true,
      useWorker: true,
      netHost: bridgeA1.host,
      pollIntervalMs: 0,
      doc: null,
      win: null,
      nav: { onLine: true },
    });
    workerClientA1.setPosition(SAFE_POS);
    workerClientA1.submitEdit({
      kind: 'build',
      action: 'place',
      entityId: 'worker-wall-a',
      clientOpId: 'op-wa1',
      payload: { pos: SAFE_POS, partKind: 'wall', material: 'timber', yawDeg: 0 },
    });
    expect(workerClientA1.status().pendingCount).toBe(1);

    const flushResA = await workerClientA1.flushQueue();
    expect(flushResA).toEqual({ sent: 1, rolledBack: 0, retried: 0, remaining: 0 });

    const playerA = workerClientA1.status().authorId;
    expect(playerA).toMatch(/^p_[0-9a-f]{32}$/);
    expect(workerClientA1.status().pendingCount).toBe(0);
    expect(workerClientA1.status().syncedCount).toBe(1);
    expect(workerClientA1.activeOps()[0]?.authorId).toBe(playerA);
    // Main-thread #pendingQueue was pruned on worker confirmation, so undo targets confirmed op-wa1 directly.
    expect(workerClientA1.undoLastLocalOp()?.clientOpId).toBe('op-wa1');
    expect(workerClientA1.undoLastLocalOp()).toBeNull();
    expect(workerClientA1.activeOps()).toEqual([]);
    workerClientA1.stop();
    bridgeA1.dispose();

    // 2. Player B writes through a second cookie-jar worker.
    const bridgeB1 = createWorkerBridgeHost(server.fetchForJar(jarB));
    const workerClientB1 = createSharedEditsClient({
      origin: ORIGIN,
      ringKey: RING_KEY,
      circumferenceM: CIRC_M,
      sharedMode: true,
      useWorker: true,
      netHost: bridgeB1.host,
      pollIntervalMs: 0,
      doc: null,
      win: null,
      nav: { onLine: true },
    });
    workerClientB1.setPosition(SAFE_POS);
    workerClientB1.submitEdit({
      kind: 'dig',
      action: 'carve',
      entityId: 'worker-dig-b',
      clientOpId: 'op-wb1',
      payload: { pos: SAFE_POS, radiusM: 1.5 },
    });
    await workerClientB1.flushQueue();
    const playerB = workerClientB1.status().authorId;
    expect(playerB).toMatch(/^p_[0-9a-f]{32}$/);
    expect(playerB).not.toBe(playerA);
    workerClientB1.stop();
    bridgeB1.dispose();

    // 3. Reload Player A on worker path -> syncNow reconciles main-thread authorId and enables local undo.
    const bridgeA2 = createWorkerBridgeHost(server.fetchForJar(jarA));
    const workerClientA2 = createSharedEditsClient({
      origin: ORIGIN,
      ringKey: RING_KEY,
      circumferenceM: CIRC_M,
      sharedMode: true,
      useWorker: true,
      netHost: bridgeA2.host,
      pollIntervalMs: 0,
      doc: null,
      win: null,
      nav: { onLine: true },
    });
    expect(workerClientA2.status().authorId).toBe(DEFAULT_LOCAL_AUTHOR_ID);
    const chunkA2 = workerClientA2.setPosition(SAFE_POS);
    expect(chunkA2).not.toBeNull();
    if (!chunkA2) throw new Error('expected worker active chunk');
    await workerClientA2.syncNow();
    expect(workerClientA2.status().authorId).toBe(playerA);
    expect(workerClientA2.undoLastLocalOp()?.clientOpId).toBe('op-wa1');
    expect(workerClientA2.undoLastLocalOp()).toBeNull();
    expect(workerClientA2.activeOps().map((o) => o.clientOpId)).toEqual(['op-wb1']);

    // Verify anonymous reset propagates back from worker to main thread.
    jarA.cookieHeader = null;
    await workerClientA2.pullChunk(chunkA2);
    expect(workerClientA2.status().authorId).toBe(DEFAULT_LOCAL_AUTHOR_ID);
    workerClientA2.stop();
    bridgeA2.dispose();

    // 4. Reload Player B on worker path -> undoes ONLY op-wb1.
    const bridgeB2 = createWorkerBridgeHost(server.fetchForJar(jarB));
    const workerClientB2 = createSharedEditsClient({
      origin: ORIGIN,
      ringKey: RING_KEY,
      circumferenceM: CIRC_M,
      sharedMode: true,
      useWorker: true,
      netHost: bridgeB2.host,
      pollIntervalMs: 0,
      doc: null,
      win: null,
      nav: { onLine: true },
    });
    workerClientB2.setPosition(SAFE_POS);
    await workerClientB2.syncNow();
    expect(workerClientB2.status().authorId).toBe(playerB);
    expect(workerClientB2.undoLastLocalOp()?.clientOpId).toBe('op-wb1');
    expect(workerClientB2.undoLastLocalOp()).toBeNull();
    workerClientB2.stop();
    bridgeB2.dispose();

    // 5. No HMAC signature ever crossed the worker message channel.
    const sigB = extractCookieSig(jarB);
    for (const msg of [
      ...bridgeA1.outbound,
      ...bridgeB1.outbound,
      ...bridgeA2.outbound,
      ...bridgeB2.outbound,
    ]) {
      const serialized = JSON.stringify(msg);
      expect(serialized).not.toContain(sigB);
      expect(serialized).not.toContain('arcward_id=');
    }
  });

  it('rejects cookie signature fragments, malformed author strings, and cross-origin reconciliation', () => {
    expect(isTrustedSameOrigin('https://arcward.app', 'https://arcward.app')).toBe(true);
    expect(isTrustedSameOrigin('', 'https://arcward.app')).toBe(true);
    expect(isTrustedSameOrigin('https://evil.example', 'https://arcward.app')).toBe(false);

    const state: AuthorOwnershipState = {
      initialAuthorId: DEFAULT_LOCAL_AUTHOR_ID,
      authorId: DEFAULT_LOCAL_AUTHOR_ID,
      serverAuthorReconciled: false,
    };
    const pending: [] = [];
    const optimistic = new Map<string, SharedEditOverlayEntry>();
    const confirmed = new Map<string, SharedEditOverlayEntry>();

    const maliciousValues = [
      `p_${'a'.repeat(32)}.${'f'.repeat(64)}`,
      `p_short.${'0123456789abcdef'.repeat(2)}`,
      `arcward_id=p_${'a'.repeat(32)}`,
      'p_abc; HttpOnly',
      'agent:bad space:1',
    ];

    for (const bad of maliciousValues) {
      expect(
        applySyncViewerAuthor({ viewerAuthorId: bad }, true, state, pending, optimistic, confirmed),
      ).toBe(false);
      expect(state.authorId).toBe(DEFAULT_LOCAL_AUTHOR_ID);

      syncAuthorOwnershipFromWorker(state, bad);
      expect(state.authorId).toBe(DEFAULT_LOCAL_AUTHOR_ID);
    }

    // Cross-origin write ack or viewer lookup must NOT adopt a remote authorId.
    const fakeEntry: SharedEditOverlayEntry = {
      kind: 'dig',
      action: 'carve',
      entityId: 'd-xorigin',
      clientOpId: 'op-xorigin',
      authorId: DEFAULT_LOCAL_AUTHOR_ID,
      authorKind: 'human',
      simTimeS: 1,
      chunk: { chunkX: 4, chunkY: 0, chunkZ: 0 },
      rs: 0,
      ru: 0,
      payload: { pos: SAFE_POS, radiusM: 1, strength: 0.5 },
      state: 'pending',
      seq: null,
      createdAt: 1,
    };
    const crossAck = applyVerifiedWriteAck(
      fakeEntry,
      { ok: true, seq: 5, op: { authorId: `p_${'b'.repeat(32)}`, authorKind: 'human' } },
      false,
      state,
      pending,
      optimistic,
      confirmed,
    );
    expect(crossAck.authorChanged).toBe(false);
    expect(crossAck.confirmed.authorId).toBe(DEFAULT_LOCAL_AUTHOR_ID);
    expect(state.authorId).toBe(DEFAULT_LOCAL_AUTHOR_ID);

    expect(
      applySyncViewerAuthor(
        { viewerAuthorId: `p_${'b'.repeat(32)}` },
        false,
        state,
        pending,
        optimistic,
        confirmed,
      ),
    ).toBe(false);
    expect(state.authorId).toBe(DEFAULT_LOCAL_AUTHOR_ID);
  });

  it('never puts the explorer-local placeholder or unverified strings on the wire (#5902)', () => {
    expect(wireAuthorId(DEFAULT_LOCAL_AUTHOR_ID)).toBeUndefined();
    expect(wireAuthorId(` ${DEFAULT_LOCAL_AUTHOR_ID} `)).toBeUndefined();
    expect(wireAuthorId(undefined)).toBeUndefined();
    expect(wireAuthorId(null)).toBeUndefined();
    expect(wireAuthorId('')).toBeUndefined();
    expect(wireAuthorId('arcward_id=p_abc')).toBeUndefined();
    expect(wireAuthorId('p_0123456789abcdef0123456789abcdef.0123456789abcdef0123')).toBeUndefined();
    expect(wireAuthorId('agent:bad id')).toBeUndefined();
    expect(wireAuthorId('p_0123456789abcdef0123456789abcdef')).toBe(
      'p_0123456789abcdef0123456789abcdef',
    );
    expect(wireAuthorId('agent:claude:builder')).toBe('agent:claude:builder');
  });
});
