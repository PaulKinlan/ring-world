import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { measureBudget } from '@arcward/perfkit';
import { describe, expect, it } from 'vitest';
import type { Env } from '../env.ts';
import { testSession } from '../identity/fixtures.ts';
import { RateLimiter } from '../lib/rate-limit.ts';
import { classifyHabitatStrip, describeHabitatGeometry, resolveHabitatBands } from './habitat.ts';
import { handleMcp, MCP_WRITE_TOOL_NAMES } from './handler.ts';
import { aliasEntityId } from './id-alias.ts';
import { classifyWorldAccess, emitAgentPresencePose } from './presence-hook.ts';
import { MCP_PROTOCOL_VERSION, parseMcpAgentIdentity } from './types.ts';

const here = dirname(fileURLToPath(import.meta.url));
const migrationSql = readFileSync(
  join(here, '..', '..', 'migrations', '2026-12-09-shared-world.sql'),
  'utf8',
);

function createSqliteD1(): { db: D1Database; close: () => void } {
  const sqlite = new DatabaseSync(':memory:');
  sqlite.exec(migrationSql);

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

function makeEnv(db: D1Database, extra: Partial<Env> = {}): Env {
  return {
    ASSETS: { fetch: async () => new Response('ok') } as unknown as Fetcher,
    OBS_DB: db,
    ISOLATION_MODE: 'enforce',
    ENV: 'dev',
    ...extra,
  };
}

function postMcp(body: unknown, headers: Record<string, string> = {}): Request {
  return new Request('https://arcward.app/mcp', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...headers,
    },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  });
}

describe('Remote Headless MCP Server (POST /mcp Streamable HTTP JSON-RPC 2.0)', () => {
  it('enforces mandatory agent:<provider>:<slug> identity and rejects human/spoofed IDs', () => {
    expect(parseMcpAgentIdentity('agent:claude:scout-1')).toEqual({
      authorId: 'agent:claude:scout-1',
      provider: 'claude',
      agentSlug: 'scout-1',
    });
    expect(parseMcpAgentIdentity('guest:tavu-mirel')).toBeNull();
    expect(parseMcpAgentIdentity('agent:')).toBeNull();
    expect(parseMcpAgentIdentity('agent:bad space:1')).toBeNull();
    expect(parseMcpAgentIdentity('agent:mcp:bad\nid')).toBeNull();
    expect(parseMcpAgentIdentity(null)).toBeNull();
  });

  it('serves GET /mcp discovery, initialize, ping, notifications/initialized, and tools/list', async () => {
    const { db, close } = createSqliteD1();
    try {
      const env = makeEnv(db);

      const getRes = await handleMcp(new Request('https://arcward.app/mcp'), env);
      expect(getRes.status).toBe(200);
      expect(getRes.headers.get('cache-control')).toBe('no-store');
      expect(getRes.headers.get('mcp-protocol-version')).toBe(MCP_PROTOCOL_VERSION);
      const discovery = (await getRes.json()) as { tools: string[]; endpoint: string };
      expect(discovery.endpoint).toBe('/mcp');
      expect(discovery.tools).toHaveLength(20);

      const initRes = await handleMcp(
        postMcp({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} }),
        env,
      );
      expect(initRes.status).toBe(200);
      const initBody = (await initRes.json()) as {
        result: { protocolVersion: string; serverInfo: { name: string } };
      };
      expect(initBody.result.protocolVersion).toBe(MCP_PROTOCOL_VERSION);
      expect(initBody.result.serverInfo.name).toBe('arcward-remote-mcp');

      const notifRes = await handleMcp(
        postMcp({ jsonrpc: '2.0', method: 'notifications/initialized' }),
        env,
      );
      expect(notifRes.status).toBe(202);

      const listRes = await handleMcp(
        postMcp({ jsonrpc: '2.0', id: 2, method: 'tools/list' }),
        env,
      );
      expect(listRes.status).toBe(200);
      const listBody = (await listRes.json()) as { result: { tools: { name: string }[] } };
      // Serialized pre-registry tools/list (bc39b44ef), including all descriptions, schemas and hints.
      expect(createHash('sha256').update(JSON.stringify(listBody.result.tools)).digest('hex')).toBe(
        '050f355c41be6f8f04a2b5a6c066a8be382459509bdb698f395fbd54c862c8a2',
      );
      expect(listBody.result.tools.map((t) => t.name)).toEqual(discovery.tools);
      expect(discovery.tools).toEqual([
        'observe_surroundings',
        'sample_local_grid',
        'move_to',
        'scout_for',
        'place_cairn',
        'place_echo_stone',
        'render_topo_card',
        'list_nearby_landmarks',
        'plan_route',
        'get_shared_world_activity',
        'list_world_generators',
        'submit_shared_edit',
        'preview_world_generator',
        'get_habitat_profile',
        'list_world_activity',
        'compare_world_generators',
        'plan_scenic_circuit',
        'find_landmark_vista',
        'plan_orbital_launch',
        'list_active_shared_worlds',
      ]);

      const { agent } = await testSession(makeEnv(db, { MCP_WRITE_TOKENS: 'locked' }));
      const call = (name: string, args: unknown = [], authorized = false) =>
        handleMcp(
          postMcp(
            { jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name, arguments: args } },
            {
              'X-Arcward-Agent-Id': `agent:test:t-${name}`,
              ...(authorized && MCP_WRITE_TOOL_NAMES.has(name) ? agent : {}),
            },
          ),
          makeEnv(db, { MCP_WRITE_TOKENS: 'locked' }),
        );
      const messages: Record<string, string> = {
        preview_world_generator: 'generator must be a non-empty string',
        plan_orbital_launch: 'bands must be an integer between 1 and 12',
        list_active_shared_worlds: 'limit must be an integer between 1 and 30',
      };
      for (const name of discovery.tools) {
        const write = ['place_cairn', 'place_echo_stone', 'submit_shared_edit'].includes(name);
        const response = await call(name);
        expect(response.status, name).toBe(write ? 401 : 400);
        expect(await response.json()).toMatchObject({
          error: write
            ? { code: -32001 }
            : { code: -32602, message: 'tool arguments must be an object' },
        });
        // Reach the actual handler without simulating a world or writing to D1.
        const probe = { ringKey: '!', bands: 0, limit: 0, worldMode: 'private' };
        const body = await (await call(name, probe, true)).json();
        if (name === 'list_world_generators') {
          expect(body).toMatchObject({
            result: { structuredContent: { generators: expect.any(Array) } },
          });
        } else if (name === 'submit_shared_edit') {
          expect(body).toMatchObject({ error: { code: -32003 } });
        } else {
          expect(body, name).toMatchObject({
            error: {
              code: -32602,
              message: messages[name] ?? 'ringKey must be a valid canonical ring key',
            },
          });
        }
      }
      for (const name of ['arcward_place_cairn', 'arcward_move_to', 'constructor', '__proto__']) {
        expect(await (await call(name)).json()).toMatchObject({
          error: { code: -32602, message: `unknown tool: ${name}` },
        });
      }

      const badMethod = await handleMcp(
        new Request('https://arcward.app/mcp', { method: 'DELETE' }),
        env,
      );
      expect(badMethod.status).toBe(405);
    } finally {
      close();
    }
  });

  it('enforces MCP_API_TOKENS bearer auth and agent header, rejecting unauthorized or spoofed calls', async () => {
    const { db, close } = createSqliteD1();
    try {
      const env = makeEnv(db, { MCP_API_TOKENS: 'secret-tok-1,secret-tok-2' });

      // Missing bearer token -> 401
      const noToken = await handleMcp(
        postMcp(
          {
            jsonrpc: '2.0',
            id: 1,
            method: 'tools/call',
            params: { name: 'observe_surroundings', arguments: { ringKey: 'amber-hollow' } },
          },
          { 'X-Arcward-Agent-Id': 'agent:mcp:scout-1' },
        ),
        env,
      );
      expect(noToken.status).toBe(401);

      // Valid bearer but human author ID -> 401
      const spoofed = await handleMcp(
        postMcp(
          {
            jsonrpc: '2.0',
            id: 2,
            method: 'tools/call',
            params: { name: 'observe_surroundings', arguments: { ringKey: 'amber-hollow' } },
          },
          {
            Authorization: 'Bearer secret-tok-2',
            'X-Arcward-Agent-Id': 'guest:human-spoof',
          },
        ),
        env,
      );
      expect(spoofed.status).toBe(401);

      // Valid bearer + valid agent:* ID -> 200
      const ok = await handleMcp(
        postMcp(
          {
            jsonrpc: '2.0',
            id: 3,
            method: 'tools/call',
            params: { name: 'observe_surroundings', arguments: { ringKey: 'amber-hollow' } },
          },
          {
            Authorization: 'Bearer secret-tok-2',
            'X-Arcward-Agent-Id': 'agent:mcp:scout-1',
          },
        ),
        env,
        { readLimiter: new RateLimiter(10, 10) },
      );
      expect(ok.status).toBe(200);
    } finally {
      close();
    }
  });

  it('runs observe_surroundings, sample_local_grid, scout_for, move_to, and persists MP2 cairns & echo-stones into D1', async () => {
    const { db, close } = createSqliteD1();
    try {
      const env = makeEnv(db);
      const opts = {
        readLimiter: new RateLimiter(20, 10),
        writeLimiter: new RateLimiter(10, 10),
        now: () => 1_700_000_000_000,
      };
      const session = await testSession(env);
      const agentHeaders = { ...session.agent, 'X-Arcward-Agent-Id': 'agent:gemini:scout-42' };

      // 1. Place Signal Cairn + Resonance Echo-Stone in D1 (idempotent + strict MP2 zero-free-text).
      const cairnRes = await handleMcp(
        postMcp(
          {
            jsonrpc: '2.0',
            id: 10,
            method: 'tools/call',
            params: {
              name: 'place_cairn',
              arguments: {
                ringKey: 'amber-hollow',
                pos: { ts0: 0, s: 12, u: 4, h: 100 },
                cairnKind: 'beacon',
                phrase: {
                  direction: 'spinward',
                  subject: 'overlook',
                  distance: '200m',
                  glyph: 'arch',
                },
                entityId: 'mcp-cairn-1',
                clientOpId: 'mcp-op-c1',
                simTimeS: 100,
              },
            },
          },
          agentHeaders,
        ),
        env,
        opts,
      );
      expect(cairnRes.status).toBe(200);
      const cairnBody = (await cairnRes.json()) as {
        result: { structuredContent: { ok: boolean; duplicate: boolean; authorKind: string } };
      };
      expect(cairnBody.result.structuredContent.ok).toBe(true);
      expect(cairnBody.result.structuredContent.duplicate).toBe(false);
      expect(cairnBody.result.structuredContent.authorKind).toBe('agent');
      expect(cairnBody.result.structuredContent).toMatchObject({ authorId: session.agentId });

      // Duplicate clientOpId returns duplicate: true cleanly.
      const cairnDup = await handleMcp(
        postMcp(
          {
            jsonrpc: '2.0',
            id: 11,
            method: 'tools/call',
            params: {
              name: 'place_cairn',
              arguments: {
                ringKey: 'amber-hollow',
                pos: { ts0: 0, s: 12, u: 4, h: 100 },
                cairnKind: 'beacon',
                phrase: {
                  direction: 'spinward',
                  subject: 'overlook',
                  distance: '200m',
                  glyph: 'arch',
                },
                entityId: 'mcp-cairn-1',
                clientOpId: 'mcp-op-c1',
                simTimeS: 100,
              },
            },
          },
          agentHeaders,
        ),
        env,
        opts,
      );
      const cairnDupBody = (await cairnDup.json()) as {
        result: { structuredContent: { duplicate: boolean } };
      };
      expect(cairnDupBody.result.structuredContent.duplicate).toBe(true);

      // Free-text phrase injection must be rejected with 400.
      const badPhrase = await handleMcp(
        postMcp(
          {
            jsonrpc: '2.0',
            id: 12,
            method: 'tools/call',
            params: {
              name: 'place_cairn',
              arguments: {
                ringKey: 'amber-hollow',
                pos: { ts0: 0, s: 12, u: 4, h: 100 },
                cairnKind: 'trail',
                phrase: {
                  direction: 'free-text-injection',
                  subject: 'overlook',
                  distance: 'near',
                  glyph: 'arch',
                },
              },
            },
          },
          agentHeaders,
        ),
        env,
        opts,
      );
      expect(badPhrase.status).toBe(400);

      // Place Echo-Stone in the same region.
      const echoRes = await handleMcp(
        postMcp(
          {
            jsonrpc: '2.0',
            id: 13,
            method: 'tools/call',
            params: {
              name: 'place_echo_stone',
              arguments: {
                ringKey: 'amber-hollow',
                pos: { ts0: 0, s: 18, u: -6, h: 100 },
                timbre: 'crystal',
                cadence: 'welcome',
                phrase: {
                  direction: 'here',
                  subject: 'water',
                  distance: 'near',
                  glyph: 'wave',
                },
                entityId: 'mcp-echo-1',
                clientOpId: 'mcp-op-e1',
                simTimeS: 105,
              },
            },
          },
          agentHeaders,
        ),
        env,
        opts,
      );
      expect(echoRes.status).toBe(200);

      // 2. observe_surroundings hydrates D1 world_ops and sees BOTH the cairn and echo-stone!
      const obsRes = await handleMcp(
        postMcp(
          {
            jsonrpc: '2.0',
            id: 14,
            method: 'tools/call',
            params: {
              name: 'observe_surroundings',
              arguments: {
                ringKey: 'amber-hollow',
                pos: { ts0: 0, s: 10, u: 0, h: 100 },
                yawDeg: 0,
                radiusM: 2_000,
              },
            },
          },
          agentHeaders,
        ),
        env,
        opts,
      );
      expect(obsRes.status).toBe(200);
      const obsBody = (await obsRes.json()) as {
        result: {
          structuredContent: {
            surroundings: { radar: { id: string; kind: string }[] };
          };
        };
      };
      const radarIds = obsBody.result.structuredContent.surroundings.radar.map((r) => r.id);
      expect(radarIds).toContain(`cairn:${aliasEntityId('mcp-cairn-1')}`);
      expect(radarIds).toContain(`echo:${aliasEntityId('mcp-echo-1')}`);

      // 3. sample_local_grid returns exact 17x17 elevation + surface + walkability matrices.
      const gridRes = await handleMcp(
        postMcp(
          {
            jsonrpc: '2.0',
            id: 15,
            method: 'tools/call',
            params: {
              name: 'sample_local_grid',
              arguments: { ringKey: 'amber-hollow', size: 17, stepM: 8 },
            },
          },
          agentHeaders,
        ),
        env,
        opts,
      );
      expect(gridRes.status).toBe(200);
      const gridBody = (await gridRes.json()) as {
        result: {
          structuredContent: {
            grid: { size: number; surface: string; walkable: string; elevDeltaDm: number[] };
          };
        };
      };
      expect(gridBody.result.structuredContent.grid.size).toBe(17);
      expect(gridBody.result.structuredContent.grid.surface).toHaveLength(289);
      expect(gridBody.result.structuredContent.grid.walkable).toHaveLength(289);
      expect(gridBody.result.structuredContent.grid.elevDeltaDm).toHaveLength(289);

      // 4. scout_for returns ranked deterministic candidates.
      const scoutRes = await handleMcp(
        postMcp(
          {
            jsonrpc: '2.0',
            id: 16,
            method: 'tools/call',
            params: {
              name: 'scout_for',
              arguments: { ringKey: 'amber-hollow', goal: 'overlook', radiusM: 12_000 },
            },
          },
          agentHeaders,
        ),
        env,
        opts,
      );
      expect(scoutRes.status).toBe(200);
      const scoutBody = (await scoutRes.json()) as {
        result: { structuredContent: { goal: string; candidates: unknown[] } };
      };
      expect(scoutBody.result.structuredContent.goal).toBe('overlook');
      expect(Array.isArray(scoutBody.result.structuredContent.candidates)).toBe(true);

      // 5. move_to drives headless autopilot physics toward a nearby bearing target.
      const moveRes = await handleMcp(
        postMcp(
          {
            jsonrpc: '2.0',
            id: 17,
            method: 'tools/call',
            params: {
              name: 'move_to',
              arguments: {
                ringKey: 'amber-hollow',
                target: { kind: 'bearing', bearingDeg: 0, distM: 12 },
                maxDurationS: 6,
              },
            },
          },
          agentHeaders,
        ),
        env,
        opts,
      );
      expect(moveRes.status).toBe(200);
      const moveBody = (await moveRes.json()) as {
        result: {
          structuredContent: {
            move: { status: string; ticksRun: number; distanceRemainingM: number };
          };
        };
      };
      expect(['arrived', 'timeout', 'stuck']).toContain(
        moveBody.result.structuredContent.move.status,
      );
      expect(moveBody.result.structuredContent.move.ticksRun).toBeGreaterThan(0);
    } finally {
      close();
    }
  });

  it('renders deterministic topdown and horizon SVG topo cards well under the 5 ms real CPU budget', async () => {
    const { db, close } = createSqliteD1();
    try {
      const env = makeEnv(db);
      const opts = { readLimiter: new RateLimiter(100, 100) };
      const headers = { 'X-Arcward-Agent-Id': 'agent:mcp:topo-1' };

      const topRes = await handleMcp(
        postMcp(
          {
            jsonrpc: '2.0',
            id: 20,
            method: 'tools/call',
            params: {
              name: 'render_topo_card',
              arguments: { ringKey: 'amber-hollow', view: 'topdown', radiusM: 160 },
            },
          },
          headers,
        ),
        env,
        opts,
      );
      expect(topRes.status).toBe(200);
      const topBody = (await topRes.json()) as {
        result: { structuredContent: { view: string; mimeType: string; svg: string } };
      };
      expect(topBody.result.structuredContent.view).toBe('topdown');
      expect(topBody.result.structuredContent.mimeType).toBe('image/svg+xml');
      expect(topBody.result.structuredContent.svg).toContain('<svg ');
      expect(topBody.result.structuredContent.svg).toContain('TOPDOWN');

      const horRes = await handleMcp(
        postMcp(
          {
            jsonrpc: '2.0',
            id: 21,
            method: 'tools/call',
            params: {
              name: 'render_topo_card',
              arguments: { ringKey: 'amber-hollow', view: 'horizon', radiusM: 1200 },
            },
          },
          headers,
        ),
        env,
        opts,
      );
      expect(horRes.status).toBe(200);
      const horBody = (await horRes.json()) as {
        result: { structuredContent: { view: string; svg: string } };
      };
      expect(horBody.result.structuredContent.view).toBe('horizon');
      expect(horBody.result.structuredContent.svg).toContain('HORIZON');

      // Real budget: < 5 ms per card; test enforces AGENTS.md Rule-9 10x CI cap (50 ms).
      const { createHeadlessMcpSession } = await import('./world-session.ts');
      const { renderTopoCard } = await import('./topo-card.ts');
      const { observeSurroundings } = await import('@arcward/sim');
      const session = await createHeadlessMcpSession(
        { ringKey: 'amber-hollow', hydrateD1: false },
        env,
      );
      expect(session).not.toBeNull();
      if (session) {
        const obs = observeSurroundings(session.world, {
          ctx: session.runtime.ctx,
          ground: session.runtime.ground,
          water: null,
        });
        const timing = await measureBudget(
          () => {
            renderTopoCard(session.world, {
              view: 'horizon',
              ctx: session.runtime.ctx,
              ground: session.runtime.ground,
              pose: obs.pose,
              radar: obs.radar,
            });
          },
          { warmups: 2, rounds: 5, pauseMs: 10 },
        );
        console.log(
          `[collector-mcp] renderTopoCard(horizon): ${timing.normalisedMs.toFixed(3)} ms (raw=${timing.ms.toFixed(3)} ms, factor=${timing.runnerFactor.toFixed(2)})`,
        );
        expect(timing.normalisedMs).toBeLessThan(50);
      }
    } finally {
      close();
    }
  });

  it('enforces per-agent rate limits with JSON-RPC -32029 and HTTP 429', async () => {
    const { db, close } = createSqliteD1();
    try {
      const env = makeEnv(db);
      const readLimiter = new RateLimiter(1, 0);
      const headers = { 'X-Arcward-Agent-Id': 'agent:mcp:burst-test' };

      const r1 = await handleMcp(
        postMcp(
          {
            jsonrpc: '2.0',
            id: 1,
            method: 'tools/call',
            params: { name: 'observe_surroundings', arguments: { ringKey: 'amber-hollow' } },
          },
          headers,
        ),
        env,
        { readLimiter, now: () => 10_000 },
      );
      expect(r1.status).toBe(200);

      const r2 = await handleMcp(
        postMcp(
          {
            jsonrpc: '2.0',
            id: 2,
            method: 'tools/call',
            params: { name: 'observe_surroundings', arguments: { ringKey: 'amber-hollow' } },
          },
          headers,
        ),
        env,
        { readLimiter, now: () => 10_000 },
      );
      expect(r2.status).toBe(429);
      const errBody = (await r2.json()) as { error: { code: number } };
      expect(errBody.error.code).toBe(-32029);
    } finally {
      close();
    }
  });

  it("reports O'Neill Cylinder habitat geometry, end-cap distance, land-vs-window strips (bands=6), and SVG habitat badge", async () => {
    const { db, close } = createSqliteD1();
    try {
      const env = makeEnv(db);
      const opts = { readLimiter: new RateLimiter(30, 30) };
      const headers = { 'X-Arcward-Agent-Id': 'agent:mcp:oneill-scout' };

      // Island Three Banded (C = 20,480 m, W = 32,000 m, ends = 'caps', bands = 6 -> 3 land + 3 window strips).
      // f = 0.05 -> floor(0.05 * 6) = 0 -> 'land'; f = 0.25 -> floor(0.25 * 6) = 1 -> 'window'!
      const landRes = await handleMcp(
        postMcp(
          {
            jsonrpc: '2.0',
            id: 30,
            method: 'tools/call',
            params: {
              name: 'observe_surroundings',
              arguments: {
                ringKey: 'island-three-banded',
                pos: { ts0: 16, s: 0, u: 12_000, h: 50 }, // s = 1024 m -> f = 0.05 (land), dist to starboard end cap = 4000 m
              },
            },
          },
          headers,
        ),
        env,
        opts,
      );
      expect(landRes.status).toBe(200);
      const landBody = (await landRes.json()) as {
        result: {
          structuredContent: {
            habitat: {
              ends: string;
              bands: number;
              isCylinder: boolean;
              interiorDiameterM: number;
              nearestEndCapDistM: number;
              endCapSide: string;
              stripStatus: string;
              windowPairCount: number;
            };
          };
        };
      };
      const habLand = landBody.result.structuredContent.habitat;
      expect(habLand.ends).toBe('caps');
      expect(habLand.bands).toBe(6);
      expect(habLand.isCylinder).toBe(true);
      expect(habLand.interiorDiameterM).toBeGreaterThan(6_000);
      expect(habLand.nearestEndCapDistM).toBe(4_000);
      expect(habLand.endCapSide).toBe('starboard');
      expect(habLand.stripStatus).toBe('land');
      expect(habLand.windowPairCount).toBe(3);

      // Stand inside window strip #1 (s = 5,120 m = ts0 80 -> f = 0.25 -> floor(1.5) = 1 -> 'window')
      const winCardRes = await handleMcp(
        postMcp(
          {
            jsonrpc: '2.0',
            id: 31,
            method: 'tools/call',
            params: {
              name: 'render_topo_card',
              arguments: {
                ringKey: 'island-three-banded',
                pos: { ts0: 80, s: 0, u: -10_000, h: 50 },
                view: 'topdown',
              },
            },
          },
          headers,
        ),
        env,
        opts,
      );
      expect(winCardRes.status).toBe(200);
      const winCard = (await winCardRes.json()) as {
        result: {
          structuredContent: {
            habitat: { stripStatus: string; endCapSide: string; nearestEndCapDistM: number };
            svg: string;
          };
        };
      };
      expect(winCard.result.structuredContent.habitat.stripStatus).toBe('window');
      expect(winCard.result.structuredContent.habitat.endCapSide).toBe('port');
      expect(winCard.result.structuredContent.habitat.nearestEndCapDistM).toBe(6_000);
      expect(winCard.result.structuredContent.svg).toContain('CAPS Ø');
      expect(winCard.result.structuredContent.svg).toContain('WINDOW');
    } finally {
      close();
    }
  });

  it('runs list_nearby_landmarks, plan_route (incl. window-strip & elevation profile), and get_shared_world_activity', async () => {
    const { db, close } = createSqliteD1();
    try {
      const env = makeEnv(db);
      const opts = {
        readLimiter: new RateLimiter(30, 30),
        writeLimiter: new RateLimiter(10, 10),
        now: () => 1_700_000_000_000,
      };
      const headers = {
        ...(await testSession(env)).agent,
        'X-Arcward-Agent-Id': 'agent:mcp:navigator-1',
      };

      // 1. list_nearby_landmarks within 5 km on amber-hollow.
      const lmRes = await handleMcp(
        postMcp(
          {
            jsonrpc: '2.0',
            id: 40,
            method: 'tools/call',
            params: {
              name: 'list_nearby_landmarks',
              arguments: { ringKey: 'amber-hollow', radiusM: 5_000, maxItems: 12 },
            },
          },
          headers,
        ),
        env,
        opts,
      );
      expect(lmRes.status).toBe(200);
      const lmBody = (await lmRes.json()) as {
        result: {
          structuredContent: {
            habitat: { ends: string };
            landmarks: { id: string; distM: number; bearingDeg: number }[];
          };
        };
      };
      expect(lmBody.result.structuredContent.habitat.ends).toBe('rim');
      expect(Array.isArray(lmBody.result.structuredContent.landmarks)).toBe(true);
      for (const item of lmBody.result.structuredContent.landmarks) {
        expect(item.distM).toBeLessThanOrEqual(5_000);
      }

      // 2. plan_route across an O'Neill banded land -> window strip flags window_strip warning & recommends 'fly'!
      const routeRes = await handleMcp(
        postMcp(
          {
            jsonrpc: '2.0',
            id: 41,
            method: 'tools/call',
            params: {
              name: 'plan_route',
              arguments: {
                ringKey: 'island-three-banded',
                pos: { ts0: 45, s: 0, u: 0, h: 10 }, // s = 2,880 m (land strip #0, border at 3,413 m)
                target: { kind: 'bearing', bearingDeg: 0, distM: 2_000 }, // ends at s = 4,880 m (window strip #1!)
                steps: 8,
              },
            },
          },
          headers,
        ),
        env,
        opts,
      );
      expect(routeRes.status).toBe(200);
      const routeBody = (await routeRes.json()) as {
        result: {
          structuredContent: {
            route: {
              totalDistanceM: number;
              recommendedMode: string;
              waypoints: { index: number; stripStatus: string }[];
              warnings: { code: string }[];
            };
          };
        };
      };
      expect(routeBody.result.structuredContent.route.waypoints).toHaveLength(9);
      expect(routeBody.result.structuredContent.route.totalDistanceM).toBeCloseTo(2_000, 0);
      expect(
        routeBody.result.structuredContent.route.warnings.some((w) => w.code === 'window_strip'),
      ).toBe(true);
      expect(routeBody.result.structuredContent.route.recommendedMode).toBe('fly');

      // 3. get_shared_world_activity returns empty gracefully on unvisited ring, then reads persisted D1 ops & honors hideAgents.
      const emptyAct = await handleMcp(
        postMcp(
          {
            jsonrpc: '2.0',
            id: 42,
            method: 'tools/call',
            params: {
              name: 'get_shared_world_activity',
              arguments: { ringKey: 'untouched-quiet-ring' },
            },
          },
          headers,
        ),
        env,
        opts,
      );
      expect(emptyAct.status).toBe(200);
      const emptyActBody = (await emptyAct.json()) as {
        result: { structuredContent: { counts: { total: number }; recentOps: unknown[] } };
      };
      expect(emptyActBody.result.structuredContent.counts.total).toBe(0);

      // Place an agent cairn via MCP, then read activity both with hideAgents=false and hideAgents=true.
      const place = await handleMcp(
        postMcp(
          {
            jsonrpc: '2.0',
            id: 43,
            method: 'tools/call',
            params: {
              name: 'place_cairn',
              arguments: {
                ringKey: 'amber-hollow',
                pos: { ts0: 0, s: 20, u: 10, h: 80 },
                cairnKind: 'trail',
                phrase: { direction: 'here', subject: 'overlook', distance: 'near', glyph: 'arch' },
                entityId: 'act-cairn-1',
                clientOpId: 'act-op-1',
                simTimeS: 55,
              },
            },
          },
          headers,
        ),
        env,
        opts,
      );
      expect(place.status).toBe(200);

      const actAll = await handleMcp(
        postMcp(
          {
            jsonrpc: '2.0',
            id: 44,
            method: 'tools/call',
            params: {
              name: 'get_shared_world_activity',
              arguments: { ringKey: 'amber-hollow', hideAgents: false },
            },
          },
          headers,
        ),
        env,
        opts,
      );
      const actAllBody = (await actAll.json()) as {
        result: { structuredContent: { counts: { total: number; agents: number } } };
      };
      expect(actAllBody.result.structuredContent.counts.total).toBe(1);
      expect(actAllBody.result.structuredContent.counts.agents).toBe(1);

      const actHuman = await handleMcp(
        postMcp(
          {
            jsonrpc: '2.0',
            id: 45,
            method: 'tools/call',
            params: {
              name: 'get_shared_world_activity',
              arguments: { ringKey: 'amber-hollow', hideAgents: true },
            },
          },
          headers,
        ),
        env,
        opts,
      );
      const actHumanBody = (await actHuman.json()) as {
        result: { structuredContent: { counts: { total: number; agents: number } } };
      };
      expect(actHumanBody.result.structuredContent.counts.total).toBe(0);
      expect(actHumanBody.result.structuredContent.counts.agents).toBe(0);
    } finally {
      close();
    }
  });

  it('hardens MCP v12 Content-Type parsing, JSON-RPC id/args validation, sanitized errors, habitat Option A/B bands, and presence-hook guards', async () => {
    const { db, close } = createSqliteD1();
    try {
      const env = makeEnv(db);
      const opts = { readLimiter: new RateLimiter(30, 30) };
      const headers = { 'X-Arcward-Agent-Id': 'agent:mcp:v12-hardening' };

      // 1. Spoofed Content-Type parameter (`text/plain; foo=application/json`) must be rejected with 415.
      const spoofedCt = await handleMcp(
        new Request('https://arcward.app/mcp', {
          method: 'POST',
          headers: { 'Content-Type': 'text/plain; foo=application/json' },
          body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ping' }),
        }),
        env,
        opts,
      );
      expect(spoofedCt.status).toBe(415);

      // 2. Valid Content-Type with charset parameter succeeds.
      const validCt = await handleMcp(
        new Request('https://arcward.app/mcp', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json; charset=utf-8' },
          body: JSON.stringify({ jsonrpc: '2.0', id: 'ok-1', method: 'ping' }),
        }),
        env,
        opts,
      );
      expect(validCt.status).toBe(200);

      // 3. `notifications/initialized` without `id` returns 202 with `X-Content-Type-Options: nosniff`.
      const notifRes = await handleMcp(
        postMcp({ jsonrpc: '2.0', method: 'notifications/initialized' }),
        env,
        opts,
      );
      expect(notifRes.status).toBe(202);
      expect(notifRes.headers.get('X-Content-Type-Options')).toBe('nosniff');

      // 4. Overlong (>256) or control-char JSON-RPC string `id` is rejected with 400 (and never treated as an omitted notification id).
      const overlongId = await handleMcp(
        postMcp({ jsonrpc: '2.0', id: 'a'.repeat(257), method: 'ping' }),
        env,
        opts,
      );
      expect(overlongId.status).toBe(400);
      const ctrlId = await handleMcp(
        postMcp({ jsonrpc: '2.0', id: 'bad\r\nid', method: 'notifications/initialized' }),
        env,
        opts,
      );
      expect(ctrlId.status).toBe(400);

      // 5. Non-object/array `params.arguments` is rejected cleanly on `tools/call` and `prompts/get`.
      const arrToolArgs = await handleMcp(
        postMcp(
          {
            jsonrpc: '2.0',
            id: 50,
            method: 'tools/call',
            params: { name: 'observe_surroundings', arguments: ['not', 'an', 'object'] },
          },
          headers,
        ),
        env,
        opts,
      );
      expect(arrToolArgs.status).toBe(400);
      const arrToolBody = (await arrToolArgs.json()) as { error: { message: string } };
      expect(arrToolBody.error.message).toBe('tool arguments must be an object');

      const primPromptArgs = await handleMcp(
        postMcp({
          jsonrpc: '2.0',
          id: 51,
          method: 'prompts/get',
          params: { name: 'orient_explorer', arguments: 'bad' },
        }),
        env,
        opts,
      );
      expect(primPromptArgs.status).toBe(400);
      const primPromptBody = (await primPromptArgs.json()) as { error: { message: string } };
      expect(primPromptBody.error.message).toBe('prompt arguments must be an object');

      // 6. Unknown method & unknown tool echo strips control chars and caps length to 64 chars.
      const dirtyMethod = await handleMcp(
        postMcp({
          jsonrpc: '2.0',
          id: 52,
          method: `bad\u0007\r\n${'x'.repeat(100)}`,
        }),
        env,
        opts,
      );
      expect(dirtyMethod.status).toBe(404);
      const dirtyMethodBody = (await dirtyMethod.json()) as { error: { message: string } };
      expect(dirtyMethodBody.error.message).toBe(`method not found: bad${'x'.repeat(61)}`);

      const dirtyTool = await handleMcp(
        postMcp(
          {
            jsonrpc: '2.0',
            id: 53,
            method: 'tools/call',
            params: { name: `tool\u001b\n${'y'.repeat(100)}` },
          },
          headers,
        ),
        env,
        opts,
      );
      expect(dirtyTool.status).toBe(400);
      const dirtyToolBody = (await dirtyTool.json()) as { error: { message: string } };
      expect(dirtyToolBody.error.message).toBe(`unknown tool: tool${'y'.repeat(60)}`);

      // 7. Habitat Option A/B bands parity: explicit bands < 2 (0, 0.5, 1) stay 1 on oneill-banded-v1,
      //    omitted/NaN defaults to 6 (case-insensitive/trimmed), and large finite values cap at 12.
      expect(resolveHabitatBands({ ends: 'caps', bands: 0, generator: 'oneill-banded-v1' })).toBe(
        1,
      );
      expect(resolveHabitatBands({ ends: 'caps', bands: 0.5, generator: 'oneill-banded-v1' })).toBe(
        1,
      );
      expect(resolveHabitatBands({ ends: 'caps', bands: 1, generator: 'oneill-banded-v1' })).toBe(
        1,
      );
      expect(
        resolveHabitatBands({ ends: 'caps', bands: Number.NaN, generator: ' ONEILL-BANDED-V1 ' }),
      ).toBe(6);
      expect(resolveHabitatBands({ ends: 'caps', bands: 99, generator: 'oneill-banded-v1' })).toBe(
        12,
      );
      expect(
        classifyHabitatStrip(
          { circumferenceM: Number.NaN, ends: 'caps', bands: 6, generator: 'oneill-banded-v1' },
          { ts0: 0, s: 0, u: 0, h: 0 },
        ),
      ).toEqual({ stripStatus: 'land', stripIndex: 0, windowPairCount: 3 });
      const badGeom = describeHabitatGeometry(
        {
          id: 'bad',
          name: 'bad',
          seed: 1,
          radiusM: Number.NaN,
          widthM: Number.NaN,
          circumferenceM: Number.NaN,
          ends: 'caps',
          bands: 0,
          generator: 'oneill-banded-v1',
        } as unknown as Parameters<typeof describeHabitatGeometry>[0],
        { ts0: 0, s: 0, u: 0, h: 0 },
      );
      expect(badGeom.bands).toBe(1);
      expect(badGeom.interiorDiameterM).toBe(0);
      expect(badGeom.nearestEndCapDistM).toBe(0);

      // 8. Presence-hook own-property & finite-coordinate fail-closed guards.
      expect(classifyWorldAccess(null as unknown as Record<string, unknown>)).toBe('unspecified');
      expect(classifyWorldAccess([] as unknown as Record<string, unknown>)).toBe('unspecified');
      const inheritedArgs = Object.create({ worldMode: 'shared' }) as Record<string, unknown>;
      expect(classifyWorldAccess(inheritedArgs)).toBe('unspecified');

      let called = false;
      const badPose = await emitAgentPresencePose(
        {
          ringKey: 'amber-hollow',
          authorId: 'agent:mcp:v12-hardening',
          mode: 'walk',
          pos: { ts0: 0, s: Number.NaN, u: 0, h: 0 },
          yawRad: 0,
          pitchRad: 0,
          circumferenceM: 20_480,
        },
        env,
        () => {
          called = true;
        },
      );
      expect(badPose).toEqual({ emitted: false, shardId: '' });
      expect(called).toBe(false);

      const badCirc = await emitAgentPresencePose(
        {
          ringKey: 'amber-hollow',
          authorId: 'agent:mcp:v12-hardening',
          mode: 'walk',
          pos: { ts0: 0, s: 0, u: 0, h: 0 },
          yawRad: 0,
          pitchRad: 0,
          circumferenceM: 0,
        },
        env,
        () => {
          called = true;
        },
      );
      expect(badCirc).toEqual({ emitted: false, shardId: '' });
      expect(called).toBe(false);
    } finally {
      close();
    }
  });
});
