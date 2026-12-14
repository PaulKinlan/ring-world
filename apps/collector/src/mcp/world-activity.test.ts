import { lineageKeys } from '@arcward/worldgen';
import { describe, expect, it } from 'vitest';
import type { Env } from '../env.ts';
import {
  buildSignedSharedWorldJoinUrl,
  buildWorldGeneratorCatalog,
  CURATED_MCP_GENERATOR_PROFILES,
  extractSafeSharedWorldCoordinateTail,
  hasCuratedMcpGeneratorProfile,
  resolveMcpGeneratorProfile,
} from './catalog.ts';
import { normalizeOptionBBandPairs } from './compare-brief.ts';
import {
  classifyHabitatStrip,
  describeHabitatGeometry,
  resolveHabitatBands,
  resolveOptionBPairCount,
} from './habitat.ts';
import { handleMcp } from './handler.ts';
import { aliasAuthorId, aliasEntityId, MCP_UNTRUSTED_ID_NOTICE } from './id-alias.ts';
import { buildHabitatProfile } from './profile.ts';
import { recommendRenderFlagsForSpec } from './vista-profile.ts';
import { classifyWorldActivityMilestone, resolveOptionBSafePos } from './world-activity.ts';
import { resolveRingRuntime } from './world-session.ts';

interface MockActivityRow {
  readonly seq: number;
  readonly ring_key: string;
  readonly rs: number;
  readonly ru: number;
  readonly kind: string;
  readonly action: string;
  readonly entity_id: string;
  readonly author_id: string;
  readonly author_kind: 'human' | 'agent';
  readonly sim_time_s: number;
  readonly created_at: number;
  readonly payload_json: string;
}

function makeMockActivityDb(opts: {
  readonly sharedEdits?: readonly MockActivityRow[];
  readonly worldOps?: readonly MockActivityRow[];
  readonly throwMissingTable?: boolean;
}): D1Database {
  const sharedEdits = opts.sharedEdits ?? [];
  const worldOps = opts.worldOps ?? [];
  const prepare = (sql: string) => {
    const runWithBinds = (binds: unknown[]) => ({
      all: async <T>() => {
        if (opts.throwMissingTable) {
          throw new Error('D1_ERROR: no such table: shared_edit_ops');
        }
        const isEdit = sql.includes('FROM shared_edit_ops');
        let rows = [...(isEdit ? sharedEdits : worldOps)];
        let idx = 0;
        if (sql.includes('ring_key IN (')) {
          const rkA = String(binds[idx++]);
          const rkB = String(binds[idx++]);
          rows = rows.filter((r) => r.ring_key === rkA || r.ring_key === rkB);
        } else if (sql.includes('ring_key = ?')) {
          const rk = String(binds[idx++]);
          rows = rows.filter((r) => r.ring_key === rk);
        }
        if (sql.includes('author_kind = ?')) {
          const ak = String(binds[idx++]);
          rows = rows.filter((r) => r.author_kind === ak);
        }
        const limit = typeof binds[idx] === 'number' ? (binds[idx] as number) : rows.length;
        rows.sort((a, b) => b.created_at - a.created_at || b.seq - a.seq);
        return {
          results: rows.slice(0, limit) as unknown as T[],
          success: true,
          meta: {},
        };
      },
    });
    return {
      bind: (...binds: unknown[]) => runWithBinds(binds),
      all: <T>() => runWithBinds([]).all<T>(),
    };
  };
  return { prepare } as unknown as D1Database;
}

function makeEnv(db?: D1Database): Env {
  return {
    ASSETS: { fetch: async () => new Response('not found', { status: 404 }) } as unknown as Fetcher,
    OBS_DB: (db ?? ({} as unknown as D1Database)) as D1Database,
    ...(db ? { WORLD_DB: db } : {}),
    ISOLATION_MODE: 'report-only',
    ENV: 'dev',
  };
}

function rpcReq(
  method: string,
  params?: Record<string, unknown>,
  headers: Record<string, string> = {},
): Request {
  return new Request('https://arcward.app/mcp', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-Arcward-Agent-Id': 'agent:claude:activity-scout',
      ...headers,
    },
    body: JSON.stringify({
      jsonrpc: '2.0',
      id: 1,
      method,
      ...(params !== undefined ? { params } : {}),
    }),
  });
}

describe('Remote MCP v5 — list_world_activity tool, activity resource & join-live-expedition prompt', () => {
  it('merges shared_edit_ops and world_ops, classifies human vs agent collaborators, filters cleanly, and computes Option B safePos', async () => {
    // On `island-three-banded` (C = 20,480 m, 6 strips -> 3,413.33 m/strip):
    // strip 0 (land): 0..3413 m, strip 1 (window): 3413..6826 m.
    // ts0 = 80 -> absS = 80 * 64 = 5,120 m (squarely inside glass Window Strip 1!).
    const windowPos = { ts0: 80, s: 12, u: 120, h: 18 };
    const bandedSpec = resolveRingRuntime('island-three-banded')?.spec;
    expect(bandedSpec).toBeDefined();
    if (!bandedSpec) return;
    expect(classifyHabitatStrip(bandedSpec, windowPos).stripStatus).toBe('window');

    const db = makeMockActivityDb({
      sharedEdits: [
        {
          seq: 11,
          ring_key: 'island-three-banded',
          rs: 2,
          ru: 0,
          kind: 'build',
          action: 'place',
          entity_id: 'beacon-1',
          author_id: 'agent:claude:scout-1',
          author_kind: 'agent',
          sim_time_s: 120,
          created_at: 2_000_000,
          payload_json: JSON.stringify({
            partKind: 'beacon-mount',
            material: 'alloy',
            pos: windowPos,
          }),
        },
        {
          seq: 9,
          ring_key: 'amber-hollow',
          rs: 0,
          ru: 0,
          kind: 'dig',
          action: 'carve',
          entity_id: 'dig-1',
          author_id: 'human:paul',
          author_kind: 'human',
          sim_time_s: 90,
          created_at: 1_500_000,
          payload_json: JSON.stringify({
            radiusM: 1.5,
            pos: { ts0: 4, s: 10, u: 50, h: 14 },
          }),
        },
      ],
      worldOps: [
        {
          seq: 5,
          ring_key: 'island-three-banded',
          rs: 0,
          ru: 0,
          kind: 'cairn',
          action: 'place',
          entity_id: 'cairn-1',
          author_id: 'human:explorer-7',
          author_kind: 'human',
          sim_time_s: 110,
          created_at: 1_800_000,
          payload_json: JSON.stringify({
            cairnKind: 'vista',
            phrase: 'clear-horizon',
            pos: { ts0: 10, s: 5, u: 40, h: 25 },
          }),
        },
      ],
    });
    const env = makeEnv(db);

    // 1. Global query (no ringKey) returns merged newest-first entries across all worlds.
    const globalRes = await handleMcp(
      rpcReq('tools/call', { name: 'list_world_activity', arguments: { limit: 10 } }),
      env,
    );
    expect(globalRes.status).toBe(200);
    const globalBody = (await globalRes.json()) as {
      result: {
        structuredContent: {
          scope: string;
          ringKey: string | null;
          stats: {
            totalEntries: number;
            sharedEditsCount: number;
            worldOpsCount: number;
            humanEntries: number;
            agentEntries: number;
            uniqueHumans: number;
            uniqueAgents: number;
            activeRings: Array<{ ringKey: string; totalOps: number }>;
          };
          collaborators: { humans: string[]; agents: string[] };
          entries: Array<{
            source: string;
            ringKey: string;
            authorType: string;
            stripStatus: string;
            optionBSafe: boolean;
            pos: { ts0: number; s: number; u: number; h: number };
            safePos: { ts0: number; s: number; u: number; h: number };
            summary: string;
          }>;
        };
      };
    };
    const sc = globalBody.result.structuredContent;
    expect(sc.scope).toBe('global');
    expect(sc.ringKey).toBeNull();
    expect(sc.stats.totalEntries).toBe(3);
    expect(sc.stats.sharedEditsCount).toBe(2);
    expect(sc.stats.worldOpsCount).toBe(1);
    expect(sc.stats.humanEntries).toBe(2);
    expect(sc.stats.agentEntries).toBe(1);
    expect(sc.collaborators.agents).toEqual([aliasAuthorId('agent:claude:scout-1', 'agent')]);
    expect(sc.collaborators.humans).toEqual([
      aliasAuthorId('human:explorer-7', 'human'),
      aliasAuthorId('human:paul', 'human'),
    ]);
    expect(sc.stats.activeRings[0]?.ringKey).toBe('island-three-banded');

    // First entry is on Option B window strip -> optionBSafe=false and safePos snapped onto a Land Strip!
    const top = sc.entries[0];
    expect(top?.stripStatus).toBe('window');
    expect(top?.optionBSafe).toBe(false);
    expect(top?.summary).toBe('place alloy beacon-mount');
    expect(classifyHabitatStrip(bandedSpec, top?.safePos ?? windowPos).stripStatus).toBe('land');

    // Second entry is on Land Strip 0 -> optionBSafe=true and safePos preserved.
    expect(sc.entries[1]?.stripStatus).toBe('land');
    expect(sc.entries[1]?.optionBSafe).toBe(true);

    // 2. Filtered by ringKey + authorType: 'agent'
    const agentRes = await handleMcp(
      rpcReq('tools/call', {
        name: 'list_world_activity',
        arguments: { ringKey: 'island-three-banded', authorType: 'agent', limit: 5 },
      }),
      env,
    );
    expect(agentRes.status).toBe(200);
    const agentBody = (await agentRes.json()) as {
      result: {
        structuredContent: {
          scope: string;
          ringKey: string;
          authorType: string;
          entries: Array<{ authorType: string; ringKey: string }>;
        };
      };
    };
    expect(agentBody.result.structuredContent.scope).toBe('ring');
    expect(agentBody.result.structuredContent.ringKey).toBe('island-three-banded');
    expect(agentBody.result.structuredContent.entries).toHaveLength(1);
    expect(agentBody.result.structuredContent.entries[0]?.authorType).toBe('agent');

    // 3. MCP 2025-03-26 resource template `arcward://world/{ringKey}/activity`
    const readRes = await handleMcp(
      rpcReq('resources/read', { uri: 'arcward://world/island-three-banded/activity' }),
      env,
    );
    expect(readRes.status).toBe(200);
    const readBody = (await readRes.json()) as {
      result: { contents: Array<{ uri: string; mimeType: string; text: string }> };
    };
    expect(readBody.result.contents[0]?.uri).toBe('arcward://world/island-three-banded/activity');
    expect(readBody.result.contents[0]?.mimeType).toBe('application/json');
    const parsedActivity = JSON.parse(readBody.result.contents[0]?.text ?? '{}') as {
      scope: string;
      ringKey: string;
      stats: { totalEntries: number };
      collaborators: { humans: string[]; agents: string[] };
    };
    expect(parsedActivity.scope).toBe('ring');
    expect(parsedActivity.ringKey).toBe('island-three-banded');
    expect(parsedActivity.stats.totalEntries).toBe(2);
    expect(parsedActivity.collaborators.agents).toEqual([
      aliasAuthorId('agent:claude:scout-1', 'agent'),
    ]);
    expect(parsedActivity.collaborators.humans).toEqual([
      aliasAuthorId('human:explorer-7', 'human'),
    ]);
    // Raw client-chosen IDs must never appear in activity responses, and entityId is aliased too.
    expect(readBody.result.contents[0]?.text).not.toContain('agent:claude:scout-1');
    expect(readBody.result.contents[0]?.text).not.toContain('human:explorer-7');
    expect(readBody.result.contents[0]?.text).toContain(aliasEntityId('beacon-1'));
    expect(MCP_UNTRUSTED_ID_NOTICE.length).toBeGreaterThan(20);
  });

  it('falls back cleanly when D1 is absent or tables are missing, and validates invalid parameters', async () => {
    const emptyEnv = makeEnv();
    const resEmpty = await handleMcp(
      rpcReq('tools/call', { name: 'list_world_activity', arguments: { ringKey: 'amber-hollow' } }),
      emptyEnv,
    );
    expect(resEmpty.status).toBe(200);
    const emptyBody = (await resEmpty.json()) as {
      result: { structuredContent: { stats: { totalEntries: number }; entries: unknown[] } };
    };
    expect(emptyBody.result.structuredContent.stats.totalEntries).toBe(0);
    expect(emptyBody.result.structuredContent.entries).toEqual([]);

    const missingTableEnv = makeEnv(makeMockActivityDb({ throwMissingTable: true }));
    const resMissing = await handleMcp(
      rpcReq('tools/call', { name: 'list_world_activity', arguments: {} }),
      missingTableEnv,
    );
    expect(resMissing.status).toBe(200);
    const missingBody = (await resMissing.json()) as {
      result: { structuredContent: { entries: unknown[] } };
    };
    expect(missingBody.result.structuredContent.entries).toEqual([]);

    // Invalid params -> -32602 (HTTP 400).
    const badAuthor = await handleMcp(
      rpcReq('tools/call', {
        name: 'list_world_activity',
        arguments: { authorType: 'bot' },
      }),
      emptyEnv,
    );
    expect(badAuthor.status).toBe(400);

    const badLimit = await handleMcp(
      rpcReq('tools/call', {
        name: 'list_world_activity',
        arguments: { limit: 500 },
      }),
      emptyEnv,
    );
    expect(badLimit.status).toBe(400);

    // Direct helper check on Option B snapping.
    const bandedSpec = resolveRingRuntime('island-three-banded')?.spec;
    expect(bandedSpec).toBeDefined();
    if (!bandedSpec) return;
    const snapped = resolveOptionBSafePos(bandedSpec, { ts0: 80, s: 0, u: 50, h: 12 });
    expect(snapped.optionBSafe).toBe(false);
    expect(classifyHabitatStrip(bandedSpec, snapped.safePos).stripStatus).toBe('land');
  });

  it('resolves 4th MCP prompt join-live-expedition with or without optional ringKey & goal', async () => {
    const env = makeEnv();

    // With explicit ringKey & goal
    const pWithRing = await handleMcp(
      rpcReq('prompts/get', {
        name: 'join-live-expedition',
        arguments: { ringKey: 'island-three-banded', goal: 'scout-beacon' },
      }),
      env,
    );
    expect(pWithRing.status).toBe(200);
    const body1 = (await pWithRing.json()) as {
      result: { description: string; messages: Array<{ role: string; content: { text: string } }> };
    };
    expect(body1.result.description).toContain('island-three-banded');
    expect(body1.result.messages[0]?.role).toBe('user');
    const txt1 = body1.result.messages[0]?.content.text ?? '';
    expect(txt1).toContain('list_world_activity');
    expect(txt1).toContain('arcward://world/island-three-banded/activity');
    expect(txt1).toContain('get_habitat_profile');
    expect(txt1).toContain('avoidWindowStrips: true');
    expect(txt1).toContain('scout-beacon');

    // Without arguments (global discovery first)
    const pGlobal = await handleMcp(
      rpcReq('prompts/get', { name: 'join-live-expedition', arguments: {} }),
      env,
    );
    expect(pGlobal.status).toBe(200);
    const body2 = (await pGlobal.json()) as {
      result: { messages: Array<{ content: { text: string } }> };
    };
    expect(body2.result.messages[0]?.content.text).toContain(
      'Call `list_world_activity` with no `ringKey`',
    );

    // Rejects invalid ringKey cleanly with -32602
    const badRing = await handleMcp(
      rpcReq('prompts/get', {
        name: 'join-live-expedition',
        arguments: { ringKey: '../bad/key' },
      }),
      env,
    );
    expect(badRing.status).toBe(400);
  });

  it('v10 normalizes defaulted oneill-banded-v1, odd bands: 3, and even bands: 6 to 3L+3W while preserving Option A & open rings', () => {
    const islandThree = resolveRingRuntime('island-three')?.spec;
    const openRing = resolveRingRuntime('amber-hollow')?.spec;
    expect(islandThree).toBeDefined();
    expect(openRing).toBeDefined();
    if (!islandThree || !openRing) return;

    const defaultedBanded = {
      ...islandThree,
      ends: 'caps' as const,
      bands: undefined,
      generator: 'oneill-banded-v1' as const,
    };
    const oddBanded3 = {
      ...islandThree,
      ends: 'caps' as const,
      bands: 3,
      generator: 'oneill-banded-v1' as const,
    };
    const explicitContinuous = {
      ...islandThree,
      ends: 'caps' as const,
      bands: 1,
      generator: 'oneill-banded-v1' as const,
    };

    expect(resolveHabitatBands(defaultedBanded)).toBe(6);
    expect(resolveOptionBPairCount(defaultedBanded)).toBe(3);
    expect(normalizeOptionBBandPairs(defaultedBanded)).toBe(3);

    expect(resolveHabitatBands(oddBanded3)).toBe(3);
    expect(resolveOptionBPairCount(oddBanded3)).toBe(3);
    expect(normalizeOptionBBandPairs(oddBanded3)).toBe(3);

    expect(resolveHabitatBands(explicitContinuous)).toBe(1);
    expect(resolveOptionBPairCount(explicitContinuous)).toBe(0);
    expect(normalizeOptionBBandPairs(explicitContinuous)).toBe(0);

    expect(resolveHabitatBands(openRing)).toBe(1);
    expect(resolveOptionBPairCount(openRing)).toBe(0);

    // Strip classification, geometry, profile, and Option B snapping all agree for defaulted oneill-banded-v1.
    const windowPos = { ts0: 80, s: 0, u: 0, h: 0 };
    expect(classifyHabitatStrip(defaultedBanded, windowPos).stripStatus).toBe('window');
    expect(classifyHabitatStrip(defaultedBanded, windowPos).windowPairCount).toBe(3);
    expect(classifyHabitatStrip(oddBanded3, windowPos).stripStatus).toBe('window');
    expect(classifyHabitatStrip(explicitContinuous, windowPos).stripStatus).toBe('continuous');

    const geom = describeHabitatGeometry(defaultedBanded, windowPos);
    expect(geom.bands).toBe(6);
    expect(geom.windowPairCount).toBe(3);
    expect(geom.stripStatus).toBe('window');

    const profile = buildHabitatProfile(defaultedBanded, windowPos);
    expect(profile.bands).toBe(6);
    expect(profile.optionBStrips?.stripCount).toBe(6);
    expect(profile.optionBStrips?.landStripCount).toBe(3);
    expect(profile.optionBStrips?.windowStripCount).toBe(3);
    expect(profile.optionBStrips?.mirrorAngleDeg).toBe(45);

    const snapped = resolveOptionBSafePos(defaultedBanded, windowPos);
    expect(snapped.optionBSafe).toBe(false);
    expect(classifyHabitatStrip(defaultedBanded, snapped.safePos).stripStatus).toBe('land');
  });

  it('v10 exposes >= 24 generators with supportsCaps/defaultBands parity and additive M3-M6 milestoneBreakdown & ring habitat summary', async () => {
    const catalog = buildWorldGeneratorCatalog();
    expect(catalog.generators.length).toBeGreaterThanOrEqual(24);
    const bandedGen = catalog.generators.find((g) => g.id === 'oneill-banded-v1');
    const ringGen = catalog.generators.find((g) => g.id === 'ring-v1');
    expect(bandedGen?.supportsCaps).toBe(true);
    expect(bandedGen?.defaultBands).toBe(6);
    expect(ringGen?.defaultBands).toBe(1);

    // Milestone classifier covers M3-M6 buckets cleanly.
    expect(classifyWorldActivityMilestone('shared_edit', 'sculpt', 'carve', 'terrain-1')).toBe(
      'm3World',
    );
    expect(classifyWorldActivityMilestone('shared_edit', 'build', 'place', 'b-1')).toBe(
      'm4Multiplayer',
    );
    expect(
      classifyWorldActivityMilestone('shared_edit', 'build', 'place', 'shelter-hearth-1'),
    ).toBe('m5Survival');
    expect(classifyWorldActivityMilestone('world_op', 'orbital', 'launch', 'gate-relay-1')).toBe(
      'm6Orbital',
    );

    const env = makeEnv(
      makeMockActivityDb({
        sharedEdits: [
          {
            seq: 10,
            ring_key: 'island-three-banded',
            rs: 0,
            ru: 0,
            kind: 'sculpt',
            action: 'raise',
            entity_id: 'ridge-1',
            author_id: 'human:paul',
            author_kind: 'human',
            sim_time_s: 10,
            created_at: 1_760_000_010_000,
            payload_json: JSON.stringify({ pos: { ts0: 5, s: 0, u: 0, h: 0 } }),
          },
          {
            seq: 11,
            ring_key: 'island-three-banded',
            rs: 0,
            ru: 0,
            kind: 'build',
            action: 'place',
            entity_id: 'shelter-camp-1',
            author_id: 'agent:claude:scout-1',
            author_kind: 'agent',
            sim_time_s: 20,
            created_at: 1_760_000_020_000,
            payload_json: JSON.stringify({ pos: { ts0: 5, s: 0, u: 0, h: 0 } }),
          },
        ],
        worldOps: [
          {
            seq: 20,
            ring_key: 'island-three-banded',
            rs: 0,
            ru: 0,
            kind: 'cairn',
            action: 'add',
            entity_id: 'cairn-1',
            author_id: 'human:paul',
            author_kind: 'human',
            sim_time_s: 30,
            created_at: 1_760_000_030_000,
            payload_json: JSON.stringify({ pos: { ts0: 5, s: 0, u: 0, h: 0 } }),
          },
          {
            seq: 21,
            ring_key: 'island-three-banded',
            rs: 0,
            ru: 0,
            kind: 'orbital',
            action: 'launch',
            entity_id: 'rim-gate-1',
            author_id: 'agent:claude:scout-1',
            author_kind: 'agent',
            sim_time_s: 40,
            created_at: 1_760_000_040_000,
            payload_json: JSON.stringify({ pos: { ts0: 5, s: 0, u: 0, h: 0 } }),
          },
        ],
      }),
    );

    const v10Headers = { 'X-Arcward-Agent-Id': 'agent:claude:activity-v10' };
    const ringRes = await handleMcp(
      rpcReq(
        'tools/call',
        {
          name: 'list_world_activity',
          arguments: { ringKey: 'island-three-banded' },
        },
        v10Headers,
      ),
      env,
    );
    expect(ringRes.status).toBe(200);
    const ringBody = (await ringRes.json()) as {
      result: {
        structuredContent: {
          habitat: {
            ends: string;
            bands: number;
            generator: string;
            isCylinder: boolean;
            optionBPairCount: number;
            stripLabel: string;
          } | null;
          stats: {
            milestoneBreakdown: {
              m3World: number;
              m4Multiplayer: number;
              m5Survival: number;
              m6Orbital: number;
              other: number;
            };
          };
        };
      };
    };
    const sc = ringBody.result.structuredContent;
    expect(sc.habitat).toEqual({
      ends: 'caps',
      bands: 6,
      generator: 'oneill-banded-v1',
      isCylinder: true,
      optionBPairCount: 3,
      stripLabel: 'Option B (3L+3W)',
    });
    expect(sc.stats.milestoneBreakdown).toEqual({
      m3World: 1,
      m4Multiplayer: 1,
      m5Survival: 1,
      m6Orbital: 1,
      other: 0,
    });

    // Global scope sets habitat: null and preserves exact 20 tools / 7 resources / 5 prompts without stale "22+".
    const globalRes = await handleMcp(
      rpcReq('tools/call', { name: 'list_world_activity', arguments: {} }, v10Headers),
      env,
    );
    const globalBody = (await globalRes.json()) as {
      result: { structuredContent: { habitat: unknown } };
    };
    expect(globalBody.result.structuredContent.habitat).toBeNull();

    const toolsListRes = await handleMcp(rpcReq('tools/list', undefined, v10Headers), env);
    const toolsListBody = (await toolsListRes.json()) as {
      result: { tools: Array<{ name: string; description: string }> };
    };
    expect(toolsListBody.result.tools).toHaveLength(20);
    expect(toolsListBody.result.tools.some((t) => t.description.includes('20+'))).toBe(false);

    const templatesRes = await handleMcp(
      rpcReq('resources/templates/list', undefined, v10Headers),
      env,
    );
    const templatesBody = (await templatesRes.json()) as {
      result: { resourceTemplates: Array<{ uriTemplate: string; description: string }> };
    };
    expect(templatesBody.result.resourceTemplates).toHaveLength(5);
    expect(templatesBody.result.resourceTemplates.some((t) => t.description.includes('22+'))).toBe(
      false,
    );
  });

  it('v11 covers 26/26 curated WASM generators + 27+ fallback, hosted /health build metadata on GET /mcp & initialize, and signed /w/<ring>/<sector>/<x>,<y> join URLs', async () => {
    // 1. 100% (26/26) curated WASM coverage + prototype-safe Object.hasOwn + 27+ fallback.
    const catalog = buildWorldGeneratorCatalog();
    expect(catalog.generators.length).toBeGreaterThanOrEqual(26);
    expect(lineageKeys(CURATED_MCP_GENERATOR_PROFILES).length).toBe(27);
    for (const entry of catalog.generators) {
      expect(hasCuratedMcpGeneratorProfile(entry.id)).toBe(true);
      expect(entry.curated).toBe(true);
      expect(entry.wasmAccelerated).toBe(true);
      expect(entry.recommendedRenderFlags.length).toBeGreaterThanOrEqual(2);
    }
    expect(hasCuratedMcpGeneratorProfile('bioluminescent-fjords-v1')).toBe(true);
    expect(hasCuratedMcpGeneratorProfile('redwood-calderas-v1')).toBe(true);
    expect(hasCuratedMcpGeneratorProfile('toString')).toBe(false);
    expect(hasCuratedMcpGeneratorProfile('__proto__')).toBe(false);

    const custom27 = resolveMcpGeneratorProfile('custom-ring-27-v1');
    expect(custom27.curated).toBe(false);
    expect(custom27.wasmAccelerated).toBe(false);
    expect(custom27.archetype).toBe('custom-worldgen');
    expect(custom27.recommendedRenderFlags).toEqual(['living-explore']);

    // Curated render flags cover newest 26/26 generators cleanly.
    expect(recommendRenderFlagsForSpec('bioluminescent-fjords-v1', 'rim', 0)).toContain(
      'kelp-forest',
    );
    expect(recommendRenderFlagsForSpec('redwood-calderas-v1', 'rim', 0)).toContain('canopy-mist');

    // 2. Signed-coordinate `/w/<ring>/<sector>/<x>,<y>` preservation (incl. negative x & x,y) + traversal/`--` rejection.
    expect(extractSafeSharedWorldCoordinateTail('/r/delvor-furraszen/ba-bil/-2.5,1')).toBe(
      '/ba-bil/-2.5,1',
    );
    expect(extractSafeSharedWorldCoordinateTail('/w/kulnon-berosrus/ba-bil/-127.501,-11.763')).toBe(
      '/ba-bil/-127.501,-11.763',
    );
    expect(extractSafeSharedWorldCoordinateTail('/r/amber-hollow/../admin')).toBe('');
    expect(extractSafeSharedWorldCoordinateTail('/r/amber-hollow/--flag-inject')).toBe('');
    expect(
      buildSignedSharedWorldJoinUrl({
        origin: 'https://arcward.app',
        ringKey: 'delvor-furraszen',
        pathname: '/r/delvor-furraszen/ba-bil/-2.5,1',
        search: '?gen=bioluminescent-fjords-v1&flags=live-presence,shared-edits',
      }),
    ).toBe(
      'https://arcward.app/w/delvor-furraszen/ba-bil/-2.5,1?gen=bioluminescent-fjords-v1&flags=live-presence,shared-edits',
    );
    expect(buildSignedSharedWorldJoinUrl({ ringKey: '../evil' })).toBeNull();

    // 3. Hosted build/commit metadata (matching #3699 GET /health) exposed on GET /mcp and initialize.
    const commit = 'ecdebb60b86525779050b9d293c031ca3094b61f';
    const env = {
      ...makeEnv(makeMockActivityDb({ sharedEdits: [], worldOps: [] })),
      BUILD_COMMIT_SHA: commit,
      BUILD_BRANCH: 'main',
      BUILD_BUILT_AT: '2026-12-10T05:15:00Z',
    } as Env;

    const getRes = await handleMcp(new Request('https://arcward.app/mcp', { method: 'GET' }), env);
    expect(getRes.status).toBe(200);
    const getBody = (await getRes.json()) as {
      healthEndpoint: string;
      build: {
        commit: string | null;
        shortCommit: string | null;
        commitUrl: string | null;
        branch: string | null;
        builtAt: string | null;
      };
      worldgen: {
        registeredGeneratorsCount: number;
        curatedProfileCount: number;
        allRegisteredCurated: boolean;
        wasmAcceleratedCount: number;
      };
    };
    expect(getBody.healthEndpoint).toBe('/health');
    expect(getBody.build).toEqual({
      commit,
      shortCommit: 'ecdebb60',
      commitUrl: `https://github.com/PaulKinlan/ring-world/commit/${commit}`,
      branch: 'main',
      builtAt: '2026-12-10T05:15:00Z',
    });
    expect(getBody.worldgen.registeredGeneratorsCount).toBeGreaterThanOrEqual(26);
    expect(getBody.worldgen.curatedProfileCount).toBe(27);
    expect(getBody.worldgen.allRegisteredCurated).toBe(true);
    expect(getBody.worldgen.wasmAcceleratedCount).toBeGreaterThanOrEqual(26);

    const initRes = await handleMcp(
      rpcReq('initialize', { clientInfo: { name: 'test-client', version: '1.0' } }),
      env,
    );
    expect(initRes.status).toBe(200);
    const initBody = (await initRes.json()) as {
      result: {
        serverInfo: {
          name: string;
          version: string;
          build: { shortCommit: string | null; commitUrl: string | null };
        };
      };
    };
    expect(initBody.result.serverInfo.build.shortCommit).toBe('ecdebb60');
    expect(initBody.result.serverInfo.build.commitUrl).toBe(
      `https://github.com/PaulKinlan/ring-world/commit/${commit}`,
    );
  });
});
