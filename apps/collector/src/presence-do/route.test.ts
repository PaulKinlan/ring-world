import { describe, expect, it } from 'vitest';
import type { Env } from '../env.ts';
import { issueAgentToken } from '../identity/agent.ts';
import { RateLimiter } from '../lib/rate-limit.ts';
import { route } from '../router.ts';
import { decodePosePacket, encodePosePacket, POSE_PACKET_BYTES } from './codec.ts';
import { RegionShardDO } from './region-shard-do.ts';
import { RingPresenceDO } from './ring-presence-do.ts';
import { handlePresenceDo, isPresenceDoPath } from './route.ts';
import type { DoStateLike, DoStorageLike, DoWebSocketLike } from './types.ts';

function createMemoryStorage(): DoStorageLike & { nextAlarm: number | null } {
  const kv = new Map<string, unknown>();
  return {
    nextAlarm: null,
    async get<T = unknown>(key: string) {
      return kv.get(key) as T | undefined;
    },
    async put(key: string, value: unknown) {
      kv.set(key, structuredClone(value));
    },
    async delete(key: string) {
      return kv.delete(key);
    },
    async setAlarm(time: number | Date) {
      this.nextAlarm = typeof time === 'number' ? time : time.getTime();
    },
  };
}

class FakeWebSocket implements DoWebSocketLike {
  attachment: unknown = null;
  readonly sentText: string[] = [];
  readonly sentBinary: Uint8Array[] = [];
  closed = false;
  closeCode: number | undefined;

  send(message: string | ArrayBuffer | ArrayBufferView): void {
    if (typeof message === 'string') {
      this.sentText.push(message);
    } else if (message instanceof ArrayBuffer) {
      this.sentBinary.push(new Uint8Array(message.slice(0)));
    } else {
      this.sentBinary.push(
        new Uint8Array(
          message.buffer.slice(message.byteOffset, message.byteOffset + message.byteLength),
        ),
      );
    }
  }

  close(code?: number): void {
    this.closed = true;
    this.closeCode = code;
  }

  serializeAttachment(value: unknown): void {
    this.attachment = structuredClone(value);
  }

  deserializeAttachment(): unknown {
    return structuredClone(this.attachment);
  }
}

function createFakeDoState(): DoStateLike & {
  readonly storage: ReturnType<typeof createMemoryStorage>;
  readonly sockets: Set<FakeWebSocket>;
} {
  const storage = createMemoryStorage();
  const sockets = new Set<FakeWebSocket>();
  return {
    storage,
    sockets,
    acceptWebSocket(ws: DoWebSocketLike) {
      sockets.add(ws as FakeWebSocket);
    },
    getWebSockets() {
      return [...sockets].filter((s) => !s.closed);
    },
  };
}

function makeFakeNamespace(
  handler: (doName: string, req: Request) => Promise<Response> | Response,
): DurableObjectNamespace {
  return {
    idFromName(name: string): DurableObjectId {
      return { name, toString: () => name };
    },
    get(id: DurableObjectId): DurableObjectStub {
      const doName = id.name ?? id.toString();
      return {
        id,
        name: doName,
        async fetch(input: RequestInfo | URL, init?: RequestInit) {
          const req = input instanceof Request ? input : new Request(String(input), init);
          return handler(doName, req);
        },
      };
    },
  };
}

function makeBaseEnv(extra: Partial<Env> = {}): Env {
  return {
    ASSETS: { fetch: async () => new Response('not found', { status: 404 }) },
    OBS_DB: {} as D1Database,
    ISOLATION_MODE: 'enforce',
    ENV: 'dev',
    ...extra,
  };
}

const CANONICAL_RING_KEY = '1-dev:6e849f727f1b56b4:4cf6d643b0d48af9';
const ENCODED_CANONICAL_RING_KEY = encodeURIComponent(CANONICAL_RING_KEY);

describe('presence-do route matching, security, identity, and DO forwarding (#5490)', () => {
  it('matches shard/presence paths cleanly without colliding with Phase-1 world routes', () => {
    expect(isPresenceDoPath(`/_/w/${ENCODED_CANONICAL_RING_KEY}/shard/437/-93/ws`)).toBe(true);
    expect(isPresenceDoPath('/_/w/amber-hollow/shard/0/0/ws')).toBe(true);
    expect(isPresenceDoPath(`/_/w/${ENCODED_CANONICAL_RING_KEY}/presence/ws`)).toBe(true);
    expect(isPresenceDoPath('/_/w/amber-hollow/presence/heartbeat')).toBe(true);
    expect(isPresenceDoPath('/_/w/amber-hollow/presence/constellations')).toBe(true);

    expect(isPresenceDoPath('/_/w/amber-hollow/region/0/0')).toBe(false);
    expect(isPresenceDoPath('/_/w/amber-hollow/ops')).toBe(false);
    expect(isPresenceDoPath('/_/w/amber-hollow/edits')).toBe(false);
    expect(isPresenceDoPath('/_/w/directory')).toBe(false);
  });

  it('forwards canonical 1-dev ring keys and named slugs with ephemeral guest ID, ro->readOnly, and same-origin checks', async () => {
    const calls: {
      doName: string;
      url: string;
      authorId: string | null;
      actorKind: string | null;
    }[] = [];
    const shardNs = makeFakeNamespace((doName, req) => {
      expect(req.headers.get('x-arcward-shard')).toBe(doName);
      calls.push({
        doName,
        url: req.url,
        authorId: req.headers.get('x-arcward-author-id'),
        actorKind: req.headers.get('x-arcward-actor-kind'),
      });
      return new Response('ok', { status: 200 });
    });
    const env = makeBaseEnv({ REGION_SHARD_DO: shardNs });

    // Exact URL shape reported by Paul in #5490 (without authorId, with same-origin Origin).
    const canonicalReq = new Request(
      `https://arcward.app/_/w/${ENCODED_CANONICAL_RING_KEY}/shard/437/-93/ws?ro=1&hideAgents=1`,
      {
        headers: {
          Upgrade: 'websocket',
          Origin: 'https://arcward.app',
        },
      },
    );
    const res1 = await handlePresenceDo(canonicalReq, env, {
      ipLimiter: new RateLimiter(20, 10),
      createGuestId: () => 'guest:test-uuid-1',
    });
    expect(res1.status).toBe(200);
    expect(calls[0]).toEqual({
      doName: `v1:${CANONICAL_RING_KEY}:437:-93`,
      url: 'https://region-shard.internal/ws?readOnly=1&hideAgents=1',
      authorId: 'guest:test-uuid-1',
      actorKind: 'human',
    });

    // A first writable upgrade mints its own cookie, ignoring the named id.
    const namedReq = new Request(
      'https://arcward.app/_/w/Amber-Hollow/shard/-1/2/ws?authorId=guest:ada',
      {
        headers: {
          'x-arcward-shard': 'v1:another-ring:1:0',
          Upgrade: 'websocket',
          Origin: 'https://arcward.app',
        },
      },
    );
    const res2 = await route(namedReq, env);
    expect(res2.status).toBe(200);
    const id = res2.headers.get('Set-Cookie')?.split('=')[1]?.split('.')[0];
    expect(id).toMatch(/^p_[a-f0-9]{32}$/);
    expect(calls[1]).toEqual({
      doName: 'v1:amber-hollow:-1:2',
      url: 'https://region-shard.internal/ws?readOnly=0&hideAgents=0',
      authorId: id,
      actorKind: 'human',
    });
  });

  it('returns 503 live_presence_unavailable when DO namespaces are unbound', async () => {
    const env = makeBaseEnv();
    const shardRes = await handlePresenceDo(
      new Request(`https://arcward.app/_/w/${ENCODED_CANONICAL_RING_KEY}/shard/437/-93/ws`, {
        headers: { Upgrade: 'websocket', Origin: 'https://arcward.app' },
      }),
      env,
      { ipLimiter: new RateLimiter(20, 10) },
    );
    expect(shardRes.status).toBe(503);
    expect(shardRes.headers.get('Cache-Control')).toBe('no-store');
    expect(shardRes.headers.get('X-Content-Type-Options')).toBe('nosniff');
    expect(await shardRes.json()).toEqual({ error: 'live_presence_unavailable' });

    const presWsRes = await handlePresenceDo(
      new Request(`https://arcward.app/_/w/${ENCODED_CANONICAL_RING_KEY}/presence/ws`, {
        headers: { Upgrade: 'websocket', Origin: 'https://arcward.app' },
      }),
      env,
      { ipLimiter: new RateLimiter(20, 10) },
    );
    expect(presWsRes.status).toBe(503);
    expect(await presWsRes.json()).toEqual({ error: 'live_presence_unavailable' });

    const constRes = await handlePresenceDo(
      new Request(`https://arcward.app/_/w/${ENCODED_CANONICAL_RING_KEY}/presence/constellations`),
      env,
    );
    expect(constRes.status).toBe(503);
    expect(await constRes.json()).toEqual({ error: 'live_presence_unavailable' });
  });

  it('rejects cross-origin WebSocket upgrades (403), invalid credentials (401), bad coords (400), non-upgrades (426), and rate floods (429)', async () => {
    const okNs = makeFakeNamespace(() => new Response('ok', { status: 200 }));
    const env = makeBaseEnv({ REGION_SHARD_DO: okNs, RING_PRESENCE_DO: okNs });
    const opts = { ipLimiter: new RateLimiter(50, 10) };

    // Cross-origin & malformed Origin headers -> 403.
    for (const badOrigin of [
      'https://evil.example',
      'http://arcward.app',
      'null',
      'not-a-valid-origin',
    ]) {
      const r = await handlePresenceDo(
        new Request(`https://arcward.app/_/w/${ENCODED_CANONICAL_RING_KEY}/shard/0/0/ws`, {
          headers: { Upgrade: 'websocket', Origin: badOrigin },
        }),
        env,
        opts,
      );
      expect(r.status, badOrigin).toBe(403);
    }

    // Invalid bearer credentials never fall back to a human.
    for (const req of [
      new Request(
        `https://arcward.app/_/w/${ENCODED_CANONICAL_RING_KEY}/shard/0/0/ws?authorId=agent:claude:spoof`,
        { headers: { Upgrade: 'websocket' } },
      ),
      new Request(`https://arcward.app/_/w/${ENCODED_CANONICAL_RING_KEY}/presence/ws`, {
        headers: { Upgrade: 'websocket', 'x-arcward-author-id': 'AGENT:evil:bot' },
      }),
      new Request(
        `https://arcward.app/_/w/${ENCODED_CANONICAL_RING_KEY}/shard/0/0/ws?actorKind=agent`,
        { headers: { Upgrade: 'websocket' } },
      ),
    ]) {
      req.headers.set('Authorization', 'Bearer invalid');
      const r = await handlePresenceDo(req, env, opts);
      expect(r.status).toBe(401);
    }

    // Missing Upgrade header -> 426; bad method -> 405; bad coords / ringKey -> 400.
    const noUpgrade = await handlePresenceDo(
      new Request(`https://arcward.app/_/w/${ENCODED_CANONICAL_RING_KEY}/shard/0/0/ws`),
      env,
      opts,
    );
    expect(noUpgrade.status).toBe(426);
    expect(noUpgrade.headers.get('Upgrade')).toBe('websocket');

    const badMethod = await handlePresenceDo(
      new Request(`https://arcward.app/_/w/${ENCODED_CANONICAL_RING_KEY}/shard/0/0/ws`, {
        method: 'POST',
      }),
      env,
      opts,
    );
    expect(badMethod.status).toBe(405);
    expect(badMethod.headers.get('Allow')).toBe('GET');

    const badCoords = await handlePresenceDo(
      new Request(`https://arcward.app/_/w/${ENCODED_CANONICAL_RING_KEY}/shard/1.5/0/ws`, {
        headers: { Upgrade: 'websocket' },
      }),
      env,
      opts,
    );
    expect(badCoords.status).toBe(400);

    const badRing = await handlePresenceDo(
      new Request('https://arcward.app/_/w/bad..ring/presence/ws', {
        headers: { Upgrade: 'websocket' },
      }),
      env,
      opts,
    );
    expect(badRing.status).toBe(400);

    // Rate limiting via RL_WORLD_WRITE_IP binding -> 429.
    const rlEnv = makeBaseEnv({
      REGION_SHARD_DO: okNs,
      RL_WORLD_WRITE_IP: { limit: async () => ({ success: false }) },
    });
    const limited = await handlePresenceDo(
      new Request(`https://arcward.app/_/w/${ENCODED_CANONICAL_RING_KEY}/shard/0/0/ws`, {
        headers: { Upgrade: 'websocket', 'CF-Connecting-IP': '203.0.113.1' },
      }),
      rlEnv,
      opts,
    );
    expect(limited.status).toBe(429);
  });

  it('attributes heartbeats to the signed caller and rejects cross-origin writes', async () => {
    const forwarded: { method: string; url: string; body: unknown; ringKey: string | null }[] = [];
    const presenceNs = makeFakeNamespace(async (_doName, req) => {
      const body = req.method === 'POST' ? await req.json() : null;
      forwarded.push({
        method: req.method,
        url: req.url,
        body,
        ringKey: req.headers.get('x-arcward-ring-key'),
      });
      return new Response(JSON.stringify({ ok: true }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    });
    const env = makeBaseEnv({ RING_PRESENCE_DO: presenceNs });
    const opts = { ipLimiter: new RateLimiter(50, 10) };
    const hbUrl = `https://arcward.app/_/w/${ENCODED_CANONICAL_RING_KEY}/presence/heartbeat`;

    // Client claims never select an actor, even when naming an agent.
    for (const payload of [
      {
        authorId: 'agent:claude:spoof',
        actorKind: 'agent',
        visibility: 'public',
        sectorKey: 'tavu-mirel',
        activity: 'surveying',
      },
      {
        authorId: 'guest:spoof',
        actorKind: 'agent',
        visibility: 'public',
        sectorKey: 'tavu-mirel',
        activity: 'exploring',
      },
      {
        authorId: 'agent:claude:spoof',
        actorKind: 'human',
        visibility: 'public',
        sectorKey: 'tavu-mirel',
        activity: 'exploring',
      },
      {
        authorId: '  AGENT:evil:bot  ',
        actorKind: 'human',
        visibility: 'public',
        sectorKey: 'tavu-mirel',
        activity: 'exploring',
      },
    ]) {
      const res = await handlePresenceDo(
        new Request(hbUrl, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Origin: 'https://arcward.app' },
          body: JSON.stringify(payload),
        }),
        env,
        opts,
      );
      expect(res.status, JSON.stringify(payload)).toBe(200);
      expect(forwarded.pop()?.body).toMatchObject({
        authorId: expect.stringMatching(/^p_[a-f0-9]{32}$/),
        actorKind: 'human',
      });
    }

    // Cross-origin POST & DELETE -> 403.
    const crossPost = await handlePresenceDo(
      new Request(hbUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Origin: 'https://evil.example' },
        body: JSON.stringify({
          authorId: 'guest:ada',
          actorKind: 'human',
          sectorKey: 'tavu-mirel',
          activity: 'exploring',
        }),
      }),
      env,
      opts,
    );
    expect(crossPost.status).toBe(403);

    const crossDelete = await handlePresenceDo(
      new Request(`${hbUrl}?authorId=guest:ada`, {
        method: 'DELETE',
        headers: { Origin: 'https://evil.example' },
      }),
      env,
      opts,
    );
    expect(crossDelete.status).toBe(403);

    // Mismatched or ambiguous targets do nothing.
    for (const qs of [
      '?authorId=agent:claude:scout-1',
      '?authorId=%20AGENT%3Aevil%3Abot',
      '?authorId=guest:ada&authorId=agent:claude:scout-1',
    ]) {
      const del = await handlePresenceDo(
        new Request(`${hbUrl}${qs}`, {
          method: 'DELETE',
          headers: { Origin: 'https://arcward.app' },
        }),
        env,
        opts,
      );
      expect(await del.json(), qs).toEqual({ ok: true, removed: false });
    }

    // Bad Content-Type (415), oversized body (413), malformed JSON / non-object (400).
    expect(
      (
        await handlePresenceDo(
          new Request(hbUrl, {
            method: 'POST',
            headers: { 'Content-Type': 'text/plain' },
            body: '{}',
          }),
          env,
          opts,
        )
      ).status,
    ).toBe(415);

    expect(
      (
        await handlePresenceDo(
          new Request(hbUrl, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              authorId: 'guest:ada',
              actorKind: 'human',
              pad: 'x'.repeat(5_000),
            }),
          }),
          env,
          opts,
        )
      ).status,
    ).toBe(413);

    expect(
      (
        await handlePresenceDo(
          new Request(hbUrl, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: '{bad-json',
          }),
          env,
          opts,
        )
      ).status,
    ).toBe(400);

    expect(
      (
        await handlePresenceDo(
          new Request(hbUrl, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: '[]',
          }),
          env,
          opts,
        )
      ).status,
    ).toBe(400);

    expect(
      (
        await handlePresenceDo(
          new Request(`${hbUrl}?authorId=guest:a&authorId=guest:b`, { method: 'DELETE' }),
          env,
          opts,
        )
      ).status,
    ).toBe(200);

    // None of the rejected requests reached RingPresenceDO.
    expect(forwarded).toHaveLength(0);

    // Valid human POST and DELETE forward cleanly with sanitized payload and query.
    const okPost = await handlePresenceDo(
      new Request(hbUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Origin: 'https://arcward.app' },
        body: JSON.stringify({
          authorId: ' guest:ada ',
          actorKind: 'human',
          visibility: 'public',
          sectorKey: 'tavu-mirel',
          activity: 'exploring',
          extraUntrusted: 'dropped',
        }),
      }),
      env,
      opts,
    );
    expect(okPost.status).toBe(200);
    const cookie = okPost.headers.get('Set-Cookie')?.split(';')[0] ?? '';
    const caller = cookie.split('=')[1]?.split('.')[0];
    expect(caller).toMatch(/^p_[a-f0-9]{32}$/);
    expect(forwarded[0]).toEqual({
      method: 'POST',
      url: 'https://ring-presence.internal/heartbeat',
      ringKey: CANONICAL_RING_KEY,
      body: {
        authorId: caller,
        actorKind: 'human',
        visibility: 'public',
        sectorKey: 'tavu-mirel',
        activity: 'exploring',
      },
    });

    const other = await handlePresenceDo(
      new Request(`${hbUrl}?authorId=guest:ada`, { method: 'DELETE', headers: { Cookie: cookie } }),
      env,
      opts,
    );
    expect(await other.json()).toEqual({ ok: true, removed: false });
    expect(forwarded).toHaveLength(1);
    const okDelete = await handlePresenceDo(
      new Request(hbUrl, {
        method: 'DELETE',
        headers: { Origin: 'https://arcward.app', Cookie: cookie },
      }),
      env,
      opts,
    );
    expect(okDelete.status).toBe(200);
    expect(forwarded[1]).toEqual({
      method: 'DELETE',
      url: `https://ring-presence.internal/heartbeat?authorId=${caller}`,
      ringKey: CANONICAL_RING_KEY,
      body: null,
    });
  });
});

describe('RingPresenceDO & RegionShardDO workerd constructor + client WebSocket parity (#5490)', () => {
  it('handles RingPresenceDO Hibernating WebSocket hello, heartbeat, ping, visibility, hideAgents, and close', async () => {
    let clock = 50_000;
    const state = createFakeDoState();
    // Construct with a real Env object (matching workerd `new RingPresenceDO(state, env)`) first.
    const workerdPresence = new RingPresenceDO(state, makeBaseEnv());
    expect(await workerdPresence.getConstellations()).toMatchObject({ totalHumans: 0 });

    const serverWs = new FakeWebSocket();
    const presence = new RingPresenceDO(state, {
      ringKey: CANONICAL_RING_KEY,
      now: () => clock,
      limiter: new RateLimiter(20, 10),
      createSocketPair: () => ({ client: {}, server: serverWs }),
    });

    // Simulate GET /ws upgrade (Node Response rejects 101 outside workerd; attachment + summary already ran).
    try {
      await presence.fetch(
        new Request('https://ring-presence.internal/ws?hideAgents=0', {
          headers: {
            Upgrade: 'websocket',
            'x-arcward-author-id': 'guest:ws-1',
            'x-arcward-actor-kind': 'human',
            'x-arcward-ring-key': CANONICAL_RING_KEY,
          },
        }),
      );
    } catch {
      // Node global Response does not accept status 101.
    }
    expect(serverWs.attachment).toMatchObject({
      authorId: 'guest:ws-1',
      actorKind: 'human',
      visibility: 'stealth',
      hideAgents: false,
    });
    expect(serverWs.sentText.map((s) => JSON.parse(s))).toContainEqual({
      type: 'summary',
      humanCount: 1,
      agentCount: 0,
    });

    // hello -> hello_ack + summary
    serverWs.sentText.length = 0;
    await presence.webSocketMessage(
      serverWs,
      JSON.stringify({
        type: 'hello',
        entityId: 42,
        actorKind: 'human',
        visibility: 'stealth',
        hideAgents: false,
      }),
    );
    expect(serverWs.sentText.map((s) => JSON.parse(s))).toContainEqual({
      type: 'hello_ack',
      authorId: 'guest:ws-1',
      visibility: 'stealth',
      hideAgents: false,
    });

    // Add a public AI agent heartbeat so hideAgents filtering is exercised.
    await presence.fetch(
      new Request('https://ring-presence.internal/heartbeat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          authorId: 'agent:claude:scout-1',
          actorKind: 'agent',
          visibility: 'public',
          sectorKey: 'r437:-93',
          activity: 'surveying',
        }),
      }),
    );

    // Client sends public heartbeat with locomotion mode 'flycycle' + (rs, ru) + ts -> heartbeat_ack + summary.
    serverWs.sentText.length = 0;
    clock += 1_000;
    await presence.webSocketMessage(
      serverWs,
      JSON.stringify({
        type: 'heartbeat',
        entityId: 42,
        actorKind: 'human',
        visibility: 'public',
        activity: 'flycycle',
        ts: 51_000,
        rs: 437,
        ru: -93,
      }),
    );
    const afterHb = serverWs.sentText.map((s) => JSON.parse(s));
    expect(afterHb).toContainEqual({ type: 'heartbeat_ack', ts: 51_000 });
    expect(afterHb).toContainEqual({
      type: 'summary',
      humanCount: 1,
      agentCount: 1,
      ts: 51_000,
    });
    const constellations = await presence.getConstellations(false);
    expect(constellations.sectors[0]).toMatchObject({
      sectorKey: 'r437:-93',
      humanCount: 1,
      agentCount: 1,
    });

    // set_hide_agents: true -> hide_agents_ack + summary with agentCount: 0.
    serverWs.sentText.length = 0;
    await presence.webSocketMessage(
      serverWs,
      JSON.stringify({ type: 'set_hide_agents', hideAgents: true }),
    );
    expect(serverWs.sentText.map((s) => JSON.parse(s))).toContainEqual({
      type: 'hide_agents_ack',
      hideAgents: true,
    });
    expect(serverWs.sentText.map((s) => JSON.parse(s))).toContainEqual({
      type: 'summary',
      humanCount: 1,
      agentCount: 0,
    });

    // ping -> pong
    serverWs.sentText.length = 0;
    await presence.webSocketMessage(serverWs, JSON.stringify({ type: 'ping', ts: 99_123 }));
    expect(serverWs.sentText.map((s) => JSON.parse(s))).toContainEqual({
      type: 'pong',
      ts: 99_123,
    });

    // Close removes guest:ws-1 cleanly.
    serverWs.close(1000);
    await presence.webSocketClose(serverWs);
    expect((await presence.getConstellations(false)).totalHumans).toBe(0);
  });

  it('supports RegionShardDO workerd (state, env) constructor, ?ro=1, subscribe promotion, visibility stealth, and client wire.ts byte parity', () => {
    const state = createFakeDoState();
    const shard = new RegionShardDO(state, makeBaseEnv());
    const wsA = new FakeWebSocket();
    const wsB = new FakeWebSocket();
    const attA = shard.attachSocket(wsA, {
      authorId: 'p_0123456789abcdef0123456789abcdef',
      actorKind: 'human',
      readOnly: true,
    });
    shard.attachSocket(wsB, { authorId: 'guest:b', actorKind: 'human' });
    expect(attA?.readOnly).toBe(true);
    const guest = new FakeWebSocket();
    shard.attachSocket(guest, { authorId: 'guest:spectator', actorKind: 'human', readOnly: true });
    shard.webSocketMessage(guest, JSON.stringify({ type: 'subscribe', readOnly: false }));
    expect(guest.attachment).toMatchObject({ readOnly: true });

    // Promote wsA from read-only neighbor to active writable shard via client `subscribe` control.
    shard.webSocketMessage(
      wsA,
      JSON.stringify({ type: 'subscribe', readOnly: false, hideAgents: false }),
    );
    expect(wsA.sentText.map((s) => JSON.parse(s))).toContainEqual({
      type: 'subscribe_ack',
      entityId: attA?.entityId,
      readOnly: false,
      hideAgents: false,
    });

    // Encode a binary pose using apps/web/src/live-presence/wire.ts bit layout:
    // byte 0: version (bits 0..3 = 1) | actorKind (bit 4 = 0) | mode (bits 5..7 = flycycle = 3 -> 0x61).
    const wireFrame = encodePosePacket({
      version: 1,
      actorKind: 'human',
      mode: 'flycycle',
      emote: 'survey',
      entityId: 999,
      simTick: 12,
      sRegionM: 250,
      uRegionM: 120,
      h: 45,
      yawRad: 1.25,
      pitchRad: -0.2,
      vx: 15,
      vy: 0,
      vz: 0,
      rs: 437,
      ru: -93,
    });
    expect(wireFrame.byteLength).toBe(POSE_PACKET_BYTES);
    expect(wireFrame[0]).toBe((1 & 0x0f) | (0 << 4) | (3 << 5));

    shard.webSocketMessage(wsA, wireFrame);
    expect(wsB.sentBinary).toHaveLength(1);
    const decoded = decodePosePacket(wsB.sentBinary[0] as Uint8Array);
    expect(decoded?.entityId).toBe(attA?.entityId);
    expect(decoded?.mode).toBe('flycycle');
    expect(decoded?.yawRad).toBeCloseTo(1.25, 3);

    // Switching to stealth emits visibility_ack and broadcasts peer_left to wsB.
    wsB.sentText.length = 0;
    shard.webSocketMessage(wsA, JSON.stringify({ type: 'visibility', visibility: 'stealth' }));
    expect(wsA.sentText.map((s) => JSON.parse(s))).toContainEqual({
      type: 'visibility_ack',
      visibility: 'stealth',
    });
    expect(wsB.sentText.map((s) => JSON.parse(s))).toContainEqual({
      type: 'peer_left',
      entityId: attA?.entityId,
    });
  });

  it('uses verified human and agent identities on both socket routes and HTTP heartbeats', async () => {
    const calls: Request[] = [];
    const ns = makeFakeNamespace((_, req) => {
      calls.push(req);
      return new Response('ok');
    });
    const env = makeBaseEnv({ REGION_SHARD_DO: ns, RING_PRESENCE_DO: ns });
    const base = 'https://arcward.app/_/w/amber-hollow/';
    const issued = await issueAgentToken(
      new Request(base, { method: 'POST', headers: { 'Content-Type': 'application/json' } }),
      env,
    );
    const { agentId, token } = (await issued.json()) as { agentId: string; token: string };
    const cookie = issued.headers.get('Set-Cookie')?.split(';')[0] ?? '';
    for (const kind of ['human', 'agent']) {
      const id = kind === 'human' ? agentId.split(':')[1] : agentId;
      const headers = new Headers({
        'x-arcward-author-id': 'guest:other',
        'x-arcward-actor-kind': 'agent',
        Cookie: cookie,
      });
      if (kind === 'agent') headers.set('Authorization', `Bearer ${token}`);
      for (const path of ['presence/ws', 'shard/0/0/ws']) {
        headers.set('Upgrade', 'websocket');
        const res = await handlePresenceDo(
          new Request(`${base}${path}?authorId=guest:other&actorKind=agent`, { headers }),
          env,
        );
        expect(res.status).toBe(200);
        const forwarded = calls.pop()?.headers;
        expect(forwarded?.get('x-arcward-author-id')).toBe(id);
        expect(forwarded?.get('x-arcward-actor-kind')).toBe(kind);
        expect(forwarded?.has('Cookie')).toBe(false);
        expect(forwarded?.has('Authorization')).toBe(false);
      }
      headers.delete('Upgrade');
      headers.set('Content-Type', 'application/json');
      const res = await handlePresenceDo(
        new Request(`${base}presence/heartbeat`, {
          method: 'POST',
          headers,
          body: JSON.stringify({
            authorId: 'guest:other',
            actorKind: 'human',
            visibility: 'public',
            sectorKey: 'test',
            activity: 'exploring',
          }),
        }),
        env,
      );
      expect(res.status).toBe(200);
      const req = calls.pop();
      if (!req) throw new Error('missing heartbeat');
      expect(await req.clone().json()).toMatchObject({ authorId: id, actorKind: kind });
      expect(
        (await new RingPresenceDO(createFakeDoState(), { ringKey: 'amber-hollow' }).fetch(req))
          .status,
      ).toBe(200);
    }
  });

  it('keeps rally authors private across reads and limits sign-off to the caller', async () => {
    const presence = new RingPresenceDO(createFakeDoState(), { ringKey: 'amber-hollow' });
    const env = makeBaseEnv({
      RING_PRESENCE_DO: makeFakeNamespace((_, req) => presence.fetch(req)),
    });
    const base = 'https://arcward.app/_/w/amber-hollow/presence/';
    const send = (path: string, init?: RequestInit) =>
      handlePresenceDo(new Request(base + path, init), env);
    const post = await send('heartbeat', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        visibility: 'rally',
        sectorKey: 'test',
        activity: 'exploring',
        exactPos: { ts0: 1, s: 25, u: -10, h: 140 },
      }),
    });
    expect(post.status).toBe(200);
    const cookie = post.headers.get('Set-Cookie')?.split(';')[0] ?? '';
    const id = cookie.split('=')[1]?.split('.')[0] ?? '';
    expect(id).toMatch(/^p_[a-f0-9]{32}$/);
    const other = await send(`heartbeat?authorId=${id}`, { method: 'DELETE' });
    expect(await other.json()).toEqual({ ok: true, removed: false });
    const readAlias = async () => {
      const snapshot = await (await send('constellations')).text();
      expect(snapshot).not.toContain(id);
      const alias = JSON.parse(snapshot).sectors[0].rallyPoints[0].authorId;
      expect(alias).toMatch(/^rally:/);
      return alias;
    };
    expect(await readAlias()).not.toBe(await readAlias());
    const own = await send(`heartbeat?authorId=${id}`, {
      method: 'DELETE',
      headers: { Cookie: cookie },
    });
    expect(await own.json()).toEqual({ ok: true, removed: true });
  });

  it('ignores server-minted agent owner names supplied by clients (#5570)', async () => {
    const serverMinted = 'agent:p_0123456789abcdef0123456789abcdef:1';
    let forwardedCalls = 0;
    const spyNs = makeFakeNamespace(async (_, req) => {
      expect(req.headers.get('x-arcward-author-id')).not.toBe(serverMinted);
      expect(await req.text()).not.toContain(serverMinted);
      forwardedCalls += 1;
      return new Response('ok', { status: 200 });
    });
    const env = makeBaseEnv({ REGION_SHARD_DO: spyNs, RING_PRESENCE_DO: spyNs });
    const opts = { ipLimiter: new RateLimiter(50, 10) };

    for (const actorKind of ['human', 'agent'] as const) {
      const postHb = await handlePresenceDo(
        new Request(`https://arcward.app/_/w/${ENCODED_CANONICAL_RING_KEY}/presence/heartbeat`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Origin: 'https://arcward.app',
          },
          body: JSON.stringify({
            authorId: serverMinted,
            actorKind,
            visibility: 'public',
            sectorKey: 'tavu-mirel',
            activity: 'exploring',
          }),
        }),
        env,
        opts,
      );
      expect(postHb.status, `public POST heartbeat (${actorKind})`).toBe(200);
    }

    const delHb = await handlePresenceDo(
      new Request(
        `https://arcward.app/_/w/${ENCODED_CANONICAL_RING_KEY}/presence/heartbeat?authorId=${encodeURIComponent(serverMinted)}`,
        {
          method: 'DELETE',
          headers: { Origin: 'https://arcward.app' },
        },
      ),
      env,
      opts,
    );
    expect(await delHb.json()).toEqual({ ok: true, removed: false });

    for (const path of ['presence/ws', 'shard/0/0/ws']) {
      for (const query of [
        `authorId=${encodeURIComponent(serverMinted)}`,
        `authorId=${encodeURIComponent(serverMinted)}&actorKind=agent`,
      ]) {
        const wsRes = await handlePresenceDo(
          new Request(`https://arcward.app/_/w/${ENCODED_CANONICAL_RING_KEY}/${path}?${query}`, {
            headers: { Upgrade: 'websocket', Origin: 'https://arcward.app' },
          }),
          env,
          opts,
        );
        expect(wsRes.status, `public ${path}?${query}`).toBe(200);
      }
    }

    expect(forwardedCalls).toBe(6);
  });
});
