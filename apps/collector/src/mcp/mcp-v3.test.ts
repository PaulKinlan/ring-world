import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { ringKey as computeRingKey, ringSpecFromName } from '@arcward/ringspec';
import {
  registerWorldGenerator,
  ringV1Generator,
  unregisterWorldGenerator,
} from '@arcward/worldgen';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { testSession } from '../identity/fixtures.ts';
import { RateLimiter } from '../lib/rate-limit.ts';
import { HourlyEditRateLimiter } from '../shared-edits/store.ts';
import { startTestWorker, type TestWorker } from '../test/worker.ts';
import { handleMcp } from './handler.ts';
import type {
  EnvWithOptionalShardDo,
  McpAgentPresenceEvent,
  RegionShardNamespaceLike,
} from './presence-hook.ts';
import { JSONRPC_FORBIDDEN, JSONRPC_RATE_LIMITED } from './types.ts';

const here = dirname(fileURLToPath(import.meta.url));
const sharedWorldSql = readFileSync(
  join(here, '..', '..', 'migrations', '2026-12-09-shared-world.sql'),
  'utf8',
);
const sharedEditsSql = readFileSync(
  join(here, '..', '..', 'migrations', '2026-12-09-shared-edits.sql'),
  'utf8',
);

function createSqliteD1(): { db: D1Database; close: () => void } {
  const sqlite = new DatabaseSync(':memory:');
  sqlite.exec(sharedWorldSql);
  sqlite.exec(sharedEditsSql);

  const wrap = (sql: string, params: unknown[]): D1PreparedStatement =>
    ({
      bind(...next: unknown[]) {
        return wrap(sql, next);
      },
      async first<T = unknown>() {
        const row = sqlite.prepare(sql).get(...(params as never[])) as T | undefined;
        return row ?? null;
      },
      async all<T = unknown>() {
        const results = sqlite.prepare(sql).all(...(params as never[])) as T[];
        return {
          results,
          success: true,
          meta: {
            changed_db: false,
            changes: 0,
            duration: 0,
            last_row_id: 0,
            rows_read: results.length,
            rows_written: 0,
            size_after: 0,
          },
        };
      },
      async run() {
        const info = sqlite.prepare(sql).run(...(params as never[]));
        return {
          results: [],
          success: true,
          meta: {
            changed_db: Number(info.changes) > 0,
            changes: Number(info.changes),
            duration: 0,
            last_row_id: Number(info.lastInsertRowid),
            rows_read: 0,
            rows_written: Number(info.changes),
            size_after: 0,
          },
        };
      },
    }) as unknown as D1PreparedStatement;

  const db = {
    prepare(sql: string) {
      return wrap(sql, []);
    },
  } as unknown as D1Database;

  return { db, close: () => sqlite.close() };
}

function makeEnv(
  db: D1Database,
  extra: Partial<EnvWithOptionalShardDo> = {},
): EnvWithOptionalShardDo {
  return {
    ASSETS: { fetch: async () => new Response('ok') } as unknown as Fetcher,
    OBS_DB: db,
    ISOLATION_MODE: 'enforce',
    ENV: 'dev',
    ...extra,
  };
}

const AGENT_HEADERS = {
  'Content-Type': 'application/json',
  'X-Arcward-Agent-Id': 'agent:gemini:mcp-v3-scout',
};

function toolRequest(headers: HeadersInit, name: string, args: Record<string, unknown>): Request {
  return new Request('https://arcward.app/mcp', {
    method: 'POST',
    headers,
    body: JSON.stringify({
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/call',
      params: { name, arguments: args },
    }),
  });
}

describe('Remote Headless MCP v3: generators, shared edits & optional presence hook', () => {
  it('lists live registered WorldGenerators and curated Ringworld / O’Neill Cylinder presets without ringKey', async () => {
    const { db, close } = createSqliteD1();
    const customId = 'mcp-v3-test-custom-v1';
    registerWorldGenerator({
      ...ringV1Generator,
      id: customId,
      label: 'Custom Test Archipelago',
      summary: 'Temporary generator registered for MCP v3 discovery check.',
    });
    try {
      const env = makeEnv(db);
      const res = await handleMcp(toolRequest(AGENT_HEADERS, 'list_world_generators', {}), env, {
        readLimiter: new RateLimiter(50, 50),
      });
      expect(res.status).toBe(200);
      const body = (await res.json()) as {
        result: {
          structuredContent: {
            generators: { id: string; label: string; supportsEnds: string[] }[];
            presets: {
              id: string;
              ends: string;
              bands: number;
              generator: string;
              radiusM: number;
              widthM: number;
              circumferenceM: number;
              gravityG: number;
            }[];
          };
        };
      };
      const genIds = body.result.structuredContent.generators.map((g) => g.id);
      expect(genIds).toContain('ring-v1');
      expect(genIds).toContain('oneill-habitat-v1');
      expect(genIds).toContain('oneill-banded-v1');
      expect(genIds).toContain(customId);

      const presets = body.result.structuredContent.presets;
      const banded = presets.find((p) => p.id === 'island-three-banded');
      const rama = presets.find((p) => p.id === 'rama');
      const classic = presets.find((p) => p.id === 'amber-hollow');
      expect(banded).toMatchObject({
        ends: 'caps',
        bands: 6,
        generator: 'oneill-banded-v1',
        gravityG: 1,
      });
      expect(banded?.radiusM).toBeGreaterThan(3_000);
      expect(rama).toMatchObject({
        ends: 'caps',
        bands: 1,
        gravityG: 0.7,
      });
      expect(classic?.ends).toBe('rim');
    } finally {
      unregisterWorldGenerator(customId);
      close();
    }
  });

  it('persists /w/ shared edits, enforces 35 m spawn protection & agent quota, and rejects private /r/ worlds', async () => {
    const { db, close } = createSqliteD1();
    try {
      const env = makeEnv(db);
      const session = await testSession(env);
      // Keep a conflicting client hint: the credential must determine the stored author.
      const callTool = toolRequest.bind(null, { ...AGENT_HEADERS, ...session.agent });
      const opts = {
        writeLimiter: new RateLimiter(50, 50),
        sharedEditLimiter: new HourlyEditRateLimiter(256, 2),
        now: () => 1_700_000_000_000,
      };
      const safePos = { ts0: 5, s: 32, u: 120, h: 12 };

      // 1. Private /r/ worlds strictly rejected with 403 JSONRPC_FORBIDDEN
      for (const privateArgs of [
        {
          ringKey: 'amber-hollow',
          worldMode: 'private',
          kind: 'dig',
          action: 'carve',
          payload: { pos: safePos, radiusM: 1.0, strength: 0.5 },
        },
        {
          ringKey: 'amber-hollow',
          worldPath: '/r/amber-hollow',
          kind: 'dig',
          action: 'carve',
          payload: { pos: safePos, radiusM: 1.0, strength: 0.5 },
        },
        {
          ringKey: '/r/amber-hollow',
          kind: 'dig',
          action: 'carve',
          payload: { pos: safePos, radiusM: 1.0, strength: 0.5 },
        },
      ]) {
        const rejected = await handleMcp(callTool('submit_shared_edit', privateArgs), env, opts);
        expect(rejected.status).toBe(403);
        const err = (await rejected.json()) as { error: { code: number; message: string } };
        expect(err.error.code).toBe(JSONRPC_FORBIDDEN);
        expect(err.error.message).toContain('/r/');
      }

      // 2. Spawn-origin 35 m protected zone rejected with 403
      const nearSpawn = await handleMcp(
        callTool('submit_shared_edit', {
          ringKey: 'amber-hollow',
          worldPath: '/w/amber-hollow',
          kind: 'dig',
          action: 'carve',
          clientOpId: 'mcp-v3-spawn-1',
          payload: { pos: { ts0: 0, s: 8, u: 4, h: 5 }, radiusM: 1.0, strength: 0.5 },
        }),
        env,
        opts,
      );
      expect(nearSpawn.status).toBe(403);

      // 3. Valid closed-catalog build place persists in D1 under authoritative agent: identity
      const buildArgs = {
        ringKey: 'amber-hollow',
        worldPath: '/w/amber-hollow',
        kind: 'build',
        action: 'place',
        entityId: 'mcp-v3-beacon-mount',
        clientOpId: 'mcp-v3-op-1',
        payload: { pos: safePos, partKind: 'beacon-mount', material: 'alloy', yawDeg: 45 },
      };
      const placed = await handleMcp(callTool('submit_shared_edit', buildArgs), env, opts);
      expect(placed.status).toBe(200);
      const placedBody = (await placed.json()) as {
        result: {
          structuredContent: {
            ok: boolean;
            duplicate: boolean;
            seq: number;
            op: { authorId: string; authorKind: string };
          };
        };
      };
      expect(placedBody.result.structuredContent.ok).toBe(true);
      expect(placedBody.result.structuredContent.duplicate).toBe(false);
      expect(placedBody.result.structuredContent.op.authorId).toBe(session.agentId);
      expect(placedBody.result.structuredContent.op.authorKind).toBe('agent');

      // 4. Idempotent retry returns duplicate: true with same seq (does not burn quota)
      const retry = await handleMcp(callTool('submit_shared_edit', buildArgs), env, opts);
      expect(retry.status).toBe(200);
      const retryBody = (await retry.json()) as {
        result: { structuredContent: { duplicate: boolean; seq: number } };
      };
      expect(retryBody.result.structuredContent.duplicate).toBe(true);
      expect(retryBody.result.structuredContent.seq).toBe(placedBody.result.structuredContent.seq);

      // 5. Second unique op (dig carve) uses 2/2 agent quota -> 200; 3rd -> 429 rate_limited
      const digOk = await handleMcp(
        callTool('submit_shared_edit', {
          ringKey: 'amber-hollow',
          worldMode: 'shared',
          kind: 'dig',
          action: 'carve',
          entityId: 'mcp-v3-dig-1',
          clientOpId: 'mcp-v3-op-2',
          payload: { pos: safePos, radiusM: 1.5, strength: 0.7 },
        }),
        env,
        opts,
      );
      expect(digOk.status).toBe(200);

      const overQuota = await handleMcp(
        callTool('submit_shared_edit', {
          ringKey: 'amber-hollow',
          worldMode: 'shared',
          kind: 'dig',
          action: 'flatten',
          entityId: 'mcp-v3-dig-2',
          clientOpId: 'mcp-v3-op-3',
          payload: { pos: safePos, radiusM: 1.2, strength: 0.5 },
        }),
        env,
        opts,
      );
      expect(overQuota.status).toBe(429);
      const quotaErr = (await overQuota.json()) as { error: { code: number } };
      expect(quotaErr.error.code).toBe(JSONRPC_RATE_LIMITED);
    } finally {
      close();
    }
  });

  it('fires best-effort POST /internal/agent-pose on /w/ worlds and stays 100% silent on /r/ worlds', async () => {
    const { db, close } = createSqliteD1();
    try {
      const doCalls: { shardName: string; path: string; body: Record<string, unknown> }[] = [];
      let cancelledBodies = 0;
      const callbackEvents: McpAgentPresenceEvent[] = [];

      const fakeDoNs: RegionShardNamespaceLike = {
        idFromName(name: string) {
          return name;
        },
        get(id: unknown) {
          return {
            async fetch(req: Request) {
              const url = new URL(req.url);
              const body = (await req.json()) as Record<string, unknown>;
              doCalls.push({ shardName: String(id), path: url.pathname, body });
              const stream = new ReadableStream({
                start(controller) {
                  controller.enqueue(new TextEncoder().encode('{"ok":true}'));
                },
                cancel() {
                  cancelledBodies++;
                },
              });
              return new Response(stream, { status: 200 });
            },
          };
        },
      };

      const env = makeEnv(db, { REGION_SHARD_DO: fakeDoNs });
      const session = await testSession(env);
      const callTool = toolRequest.bind(null, { ...AGENT_HEADERS, ...session.agent });
      // The presence wire splits the owner at the 24-character provider limit (#5570).
      const authorId = `agent:${session.playerId.slice(0, 24)}:${session.playerId.slice(24)}-1`;
      const opts = {
        readLimiter: new RateLimiter(50, 50),
        onAgentPose: (ev: McpAgentPresenceEvent) => {
          callbackEvents.push(ev);
        },
      };

      // 1. Private /r/ world and unspecified worldMode emit ZERO presence calls
      const privRes = await handleMcp(
        callTool('observe_surroundings', {
          ringKey: 'amber-hollow',
          worldPath: '/r/amber-hollow',
          pos: { ts0: 2, s: 10, u: 20, h: 100 },
        }),
        env,
        opts,
      );
      expect(privRes.status).toBe(200);
      expect(doCalls).toHaveLength(0);
      expect(callbackEvents).toHaveLength(0);

      const defaultRes = await handleMcp(
        callTool('observe_surroundings', {
          ringKey: 'amber-hollow',
          pos: { ts0: 2, s: 10, u: 20, h: 100 },
        }),
        env,
        opts,
      );
      expect(defaultRes.status).toBe(200);
      expect(doCalls).toHaveLength(0);
      expect(callbackEvents).toHaveLength(0);

      // 2. Shared /w/ world fires POST /internal/agent-pose with exact #2557 schema
      const sharedObs = await handleMcp(
        callTool('observe_surroundings', {
          ringKey: 'amber-hollow',
          worldPath: '/w/amber-hollow',
          pos: { ts0: 2, s: 10, u: 20, h: 100 },
        }),
        env,
        opts,
      );
      expect(sharedObs.status).toBe(200);
      expect(doCalls).toHaveLength(1);
      expect(callbackEvents).toHaveLength(1);
      const amberCanonicalKey = computeRingKey(
        ringSpecFromName('amber-hollow', {}, { classAtmosphere: true }).spec,
      );
      expect(doCalls[0]?.shardName).toBe(`v1:${amberCanonicalKey}:0:0`);
      expect(doCalls[0]?.path).toBe('/internal/agent-pose');
      expect(doCalls[0]?.body).toMatchObject({
        authorId,
        form: 'explorer',
        mode: 'walk',
      });

      // 3. Shared /w/ move_to (flycycle) fires presence pose matching form: 'flycycle'
      const sharedMove = await handleMcp(
        callTool('move_to', {
          ringKey: 'amber-hollow',
          worldMode: 'shared',
          pos: { ts0: 2, s: 10, u: 20, h: 100 },
          target: { kind: 'bearing', bearingDeg: 0, distM: 15 },
          mode: 'flycycle',
          maxDurationS: 1,
        }),
        env,
        opts,
      );
      expect(sharedMove.status).toBe(200);
      expect(sharedMove.headers.get('X-Content-Type-Options')).toBe('nosniff');
      expect(doCalls).toHaveLength(2);
      expect(cancelledBodies).toBe(2);
      expect(doCalls[1]?.body).toMatchObject({
        authorId,
        form: 'flycycle',
        mode: 'flycycle',
      });

      const methodRes = await handleMcp(
        new Request('https://arcward.app/mcp', { method: 'DELETE' }),
        env,
        opts,
      );
      expect(methodRes.status).toBe(405);
      expect(methodRes.headers.get('X-Content-Type-Options')).toBe('nosniff');
      expect(methodRes.headers.get('Cache-Control')).toBe('no-store');

      // 4. Failing DO never fails the MCP tool call (best-effort non-blocking!)
      const failingEnv = makeEnv(db, {
        REGION_SHARD_DO: {
          idFromName: (n) => n,
          get: () => ({
            fetch: async () => {
              throw new Error('simulated DO network outage');
            },
          }),
        },
      });
      const resilientRes = await handleMcp(
        callTool('observe_surroundings', {
          ringKey: 'amber-hollow',
          worldMode: 'shared',
          pos: { ts0: 2, s: 10, u: 20, h: 100 },
        }),
        failingEnv,
        { readLimiter: new RateLimiter(50, 50) },
      );
      expect(resilientRes.status).toBe(200);
    } finally {
      close();
    }
  });
});

describe('Remote Headless MCP v3 live workerd + D1 E2E', () => {
  let w: TestWorker;
  beforeAll(async () => {
    w = await startTestWorker();
  });
  afterAll(async () => {
    await w?.dispose();
  });

  it('executes list_world_generators and submit_shared_edit against real local D1 in workerd', async () => {
    // 1. Live list_world_generators
    const genRes = await w.fetch('/mcp', {
      method: 'POST',
      headers: AGENT_HEADERS,
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 10,
        method: 'tools/call',
        params: { name: 'list_world_generators', arguments: {} },
      }),
    });
    expect(genRes.status).toBe(200);
    const genBody = (await genRes.json()) as {
      result: {
        structuredContent: {
          generators: { id: string }[];
          presets: { id: string; bands: number }[];
        };
      };
    };
    expect(genBody.result.structuredContent.generators.map((g) => g.id)).toContain(
      'oneill-banded-v1',
    );
    expect(
      genBody.result.structuredContent.presets.find((p) => p.id === 'island-three-banded')?.bands,
    ).toBe(6);

    // 2. Private /r/ submit_shared_edit rejected in workerd with 403
    const session = await testSession(w);
    const headers = { ...AGENT_HEADERS, ...session.agent };
    const privReject = await w.fetch('/mcp', {
      method: 'POST',
      headers,
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 11,
        method: 'tools/call',
        params: {
          name: 'submit_shared_edit',
          arguments: {
            ringKey: 'amber-hollow',
            worldPath: '/r/amber-hollow',
            kind: 'dig',
            action: 'carve',
            payload: { pos: { ts0: 6, s: 32, u: 80, h: 12 }, radiusM: 1.0, strength: 0.5 },
          },
        },
      }),
    });
    expect(privReject.status).toBe(403);

    // 3. Valid /w/ build persisted in real D1 shared_edit_ops via workerd
    const buildRes = await w.fetch('/mcp', {
      method: 'POST',
      headers,
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 12,
        method: 'tools/call',
        params: {
          name: 'submit_shared_edit',
          arguments: {
            ringKey: 'amber-hollow',
            worldPath: '/w/amber-hollow',
            kind: 'build',
            action: 'place',
            entityId: 'workerd-mcp-pillar-1',
            clientOpId: 'workerd-mcp-op-1',
            payload: {
              pos: { ts0: 6, s: 32, u: 80, h: 12 },
              partKind: 'pillar',
              material: 'stone',
              yawDeg: 0,
            },
          },
        },
      }),
    });
    expect(buildRes.status).toBe(200);
    const buildBody = (await buildRes.json()) as {
      result: {
        structuredContent: {
          ok: boolean;
          seq: number;
          op: { authorId: string; authorKind: string };
        };
      };
    };
    expect(buildBody.result.structuredContent.ok).toBe(true);
    expect(buildBody.result.structuredContent.seq).toBeGreaterThan(0);
    expect(buildBody.result.structuredContent.op.authorId).toBe(session.agentId);
    expect(buildBody.result.structuredContent.op.authorKind).toBe('agent');

    // 4. Shared observe_surroundings with unbound REGION_SHARD_DO succeeds with zero error
    const obsRes = await w.fetch('/mcp', {
      method: 'POST',
      headers,
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 13,
        method: 'tools/call',
        params: {
          name: 'observe_surroundings',
          arguments: {
            ringKey: 'amber-hollow',
            worldPath: '/w/amber-hollow',
            pos: { ts0: 6, s: 32, u: 80, h: 12 },
          },
        },
      }),
    });
    expect(obsRes.status).toBe(200);
  });
});
