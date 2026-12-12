import { cylinderPresets, ringSpecFromName } from '@arcward/ringspec';
import { describe, expect, it } from 'vitest';
import type { Env } from '../env.ts';
import { handleMcp as handleMcpRequest } from './handler.ts';
import { aliasRingKey } from './id-alias.ts';
import { MCP_RESOURCE_TEMPLATES, MCP_RESOURCES } from './resources-prompts.ts';
import { MCP_TOOLS } from './tools.ts';
import {
  buildWorldTransitAndCaves,
  type ListActiveSharedWorldsResult,
  type PlanOrbitalLaunchResult,
  planOrbitalLaunch,
  validateStrictRingKey,
  type WorldTransitAndCavesResource,
} from './v9-orbital-shared-transit.ts';

const AGENT_ID = 'agent:test:v9-scout';

function rpcReq(
  method: string,
  params?: Record<string, unknown>,
  id = 1,
  agentId = AGENT_ID,
): Request {
  return new Request('https://arcward.app/mcp', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-Arcward-Agent-Id': agentId,
    },
    body: JSON.stringify({ jsonrpc: '2.0', id, method, ...(params ? { params } : {}) }),
  });
}

function makeEmptyEnv(): Env {
  return {} as Env;
}

function makeMockD1Env(rows: readonly Record<string, unknown>[]): Env {
  const db = {
    prepare(_sql: string) {
      return {
        bind(..._args: unknown[]) {
          return {
            async all() {
              return { results: rows };
            },
          };
        },
        async all() {
          return { results: rows };
        },
      };
    },
  };
  return { WORLD_DB: db } as unknown as Env;
}

describe('Remote MCP v9 — plan_orbital_launch (19th), list_active_shared_worlds (20th) & transit-and-caves (7th resource)', () => {
  it('exposes 20 tools and 7 resources/templates (2 static + 5 templates) with strict ring-key validation', () => {
    expect(MCP_TOOLS).toHaveLength(20);
    expect(MCP_TOOLS.map((t) => t.name)).toContain('plan_orbital_launch');
    expect(MCP_TOOLS.map((t) => t.name)).toContain('list_active_shared_worlds');

    expect(MCP_RESOURCES).toHaveLength(2);
    expect(MCP_RESOURCE_TEMPLATES).toHaveLength(5);
    expect(MCP_RESOURCE_TEMPLATES.map((t) => t.uriTemplate)).toContain(
      'arcward://world/{ringKey}/transit-and-caves',
    );

    expect(validateStrictRingKey('amber-hollow')).toBe('amber-hollow');
    expect(validateStrictRingKey('../escape')).toBeNull();
    expect(validateStrictRingKey('ring..bad')).toBeNull();
    expect(validateStrictRingKey('ring:colon')).toBeNull();
  });

  it('executes 19th tool plan_orbital_launch for Open Ring and O’Neill Option B (odd 3 & even 6 bands)', async () => {
    const env = makeEmptyEnv();

    // 1. Open Ring launch with targetRingKey
    const openRes = await handleMcpRequest(
      rpcReq('tools/call', {
        name: 'plan_orbital_launch',
        arguments: {
          ringKey: 'amber-hollow',
          targetRingKey: 'island-three-banded',
        },
      }),
      env,
    );
    expect(openRes.status).toBe(200);
    const openRpc = (await openRes.json()) as {
      result: { structuredContent: PlanOrbitalLaunchResult };
    };
    const open = openRpc.result.structuredContent;
    expect(open.ringKey).toBe('amber-hollow');
    expect(open.habitatClass).toBe('Open Ring');
    expect(open.isCylinder).toBe(false);
    expect(open.optionBSafe).toBe(true);
    expect(open.registeredGeneratorsCount).toBeGreaterThanOrEqual(22);
    expect(open.port.dockingType).toBe('rim-wall-gantry');
    expect(open.allPortsCount).toBeGreaterThanOrEqual(4);
    expect(open.launchAzimuthDeg).toBe(0);
    expect(open.solarMirrors.mirrorCount).toBe(0);
    expect(open.buildersJumpGate.targetRingKey).toBe('island-three-banded');
    const openUrl = new URL(open.shareUrl);
    expect(openUrl.searchParams.get('flags')).toBe(
      'system-space,builders-gate,rim-launch-plumes,orbital-relays',
    );
    expect(openUrl.searchParams.get('target')).toBe('island-three-banded');

    // 2. O'Neill Option B cylinder with odd `bands: 3` & even `bands: 6` -> 3L+3W Land-Strip safe & <= 0.85 * R
    const bandedRadius = ringSpecFromName('island-three-banded', cylinderPresets.islandThreeBanded)
      .spec.radiusM;
    for (const bands of [3, 6] as const) {
      const cylRes = await handleMcpRequest(
        rpcReq('tools/call', {
          name: 'plan_orbital_launch',
          arguments: {
            ringKey: 'island-three-banded',
            ends: 'caps',
            bands,
          },
        }),
        env,
      );
      expect(cylRes.status).toBe(200);
      const cylRpc = (await cylRes.json()) as {
        result: { structuredContent: PlanOrbitalLaunchResult };
      };
      const cyl = cylRpc.result.structuredContent;
      expect(cyl.isCylinder).toBe(true);
      expect(cyl.normalizedBandPairs).toBe(3);
      expect(cyl.optionBSafe).toBe(true);
      expect(cyl.port.dockingType).toBe('axial-endcap-hub');
      expect(cyl.port.stripKind).not.toBe('window');
      expect(cyl.port.pos.h).toBeLessThanOrEqual(bandedRadius * 0.85 + 0.5);
      expect(cyl.port.dockPos.h).toBeLessThanOrEqual(bandedRadius * 0.85 + 0.5);
      expect(cyl.solarMirrors.mirrorCount).toBe(3);
      expect(cyl.solarMirrors.mirrorTiltDeg).toBe(45);
      expect(cyl.solarMirrors.mirrorDeploy).toBe(1);
      expect(cyl.shareUrl).toContain('ends=caps');
    }
  });

  it('executes 20th tool list_active_shared_worlds with curated fallback and live D1 strict ring-key filtering', async () => {
    // 1. Empty D1 -> curated fallback with canonical /w/ URLs
    const fbRes = await handleMcpRequest(
      rpcReq('tools/call', {
        name: 'list_active_shared_worlds',
        arguments: { limit: 4 },
      }),
      makeEmptyEnv(),
    );
    expect(fbRes.status).toBe(200);
    const fbRpc = (await fbRes.json()) as {
      result: { structuredContent: ListActiveSharedWorldsResult };
    };
    const fb = fbRpc.result.structuredContent;
    expect(fb.source).toBe('curated-fallback');
    expect(fb.totalWorlds).toBe(4);
    expect(fb.registeredGeneratorsCount).toBeGreaterThanOrEqual(22);
    expect(fb.worlds[0]?.joinUrl).toBe(
      'https://arcward.app/w/amber-hollow?flags=shared-edits,live-presence',
    );

    // 2. Empty D1 with includeCuratedFallback: false -> empty list
    const emptyRes = await handleMcpRequest(
      rpcReq('tools/call', {
        name: 'list_active_shared_worlds',
        arguments: { includeCuratedFallback: false },
      }),
      makeEmptyEnv(),
    );
    const emptyRpc = (await emptyRes.json()) as {
      result: { structuredContent: ListActiveSharedWorldsResult };
    };
    expect(emptyRpc.result.structuredContent.worlds).toHaveLength(0);

    // 3. Live D1 with mixed valid + invalid (`..` and `:`) ring keys -> strictly filters bad keys out!
    const liveEnv = makeMockD1Env([
      {
        seq: 10,
        ring_key: 'verdant-halo',
        rs: 1,
        ru: 0,
        kind: 'cairn',
        action: 'place',
        entity_id: 'c1',
        author_id: 'guest:paul',
        author_kind: 'human',
        sim_time_s: 120,
        created_at: 1_765_000_000_000,
        payload_json: JSON.stringify({ pos: { ts0: 2, s: 10, u: 0, h: 40 } }),
      },
      {
        seq: 11,
        ring_key: '../evil-ring',
        rs: 0,
        ru: 0,
        kind: 'cairn',
        action: 'place',
        entity_id: 'c2',
        author_id: 'guest:bad',
        author_kind: 'human',
        sim_time_s: 121,
        created_at: 1_765_000_001_000,
        payload_json: '{}',
      },
      {
        seq: 12,
        ring_key: 'bad:colon',
        rs: 0,
        ru: 0,
        kind: 'cairn',
        action: 'place',
        entity_id: 'c3',
        author_id: 'guest:bad2',
        author_kind: 'human',
        sim_time_s: 122,
        created_at: 1_765_000_002_000,
        payload_json: '{}',
      },
    ]);

    const liveRes = await handleMcpRequest(
      rpcReq('tools/call', {
        name: 'list_active_shared_worlds',
        arguments: { limit: 10 },
      }),
      liveEnv,
    );
    expect(liveRes.status).toBe(200);
    const liveRpc = (await liveRes.json()) as {
      result: { structuredContent: ListActiveSharedWorldsResult };
    };
    const live = liveRpc.result.structuredContent;
    expect(live.source).toBe('live-d1');
    expect(live.worlds).toHaveLength(1);
    expect(live.worlds[0]?.ringKey).toBe(aliasRingKey('verdant-halo'));
    expect(live.worlds[0]?.ringKey).not.toBe('verdant-halo');
    expect(live.worlds[0]?.joinUrl).toBeNull();
    expect(live.worlds[0]?.totalOps).toBeGreaterThanOrEqual(1);
  });

  it('reads 7th resource arcward://world/{ringKey}/transit-and-caves with Option B safety', async () => {
    const env = makeEmptyEnv();

    for (const key of ['amber-hollow', 'island-three-banded'] as const) {
      const res = await handleMcpRequest(
        rpcReq('resources/read', { uri: `arcward://world/${key}/transit-and-caves` }),
        env,
      );
      expect(res.status).toBe(200);
      const rpc = (await res.json()) as {
        result: { contents: Array<{ uri: string; mimeType: string; text: string }> };
      };
      const item = rpc.result.contents[0];
      expect(item?.uri).toBe(`arcward://world/${key}/transit-and-caves`);
      expect(item?.mimeType).toBe('application/json');
      const data = JSON.parse(item?.text ?? '{}') as WorldTransitAndCavesResource;
      expect(data.ringKey).toBe(key);
      expect(data.registeredGeneratorsCount).toBeGreaterThanOrEqual(22);
      expect(data.optionBSafe).toBe(true);
      expect(data.transitSummary.rowCount).toBeGreaterThan(0);
      for (const hub of data.transitSummary.hubs) {
        expect(hub.stripKind).not.toBe('window');
      }
      for (const ent of data.caveSummary.entrances) {
        expect(ent.stripKind).not.toBe('window');
      }
      const shareUrl = new URL(data.shareUrl);
      expect(shareUrl.searchParams.get('flags')).toBe(
        'transit,underground-caves,caves-lighting,starwell-beams',
      );
      if (key === 'island-three-banded') {
        expect(data.normalizedBandPairs).toBe(3);
      }
    }
  });

  it('preserves non-Island-Three cylinder geometry and cylinder= share URLs in plan_orbital_launch and transit-and-caves (#5370)', () => {
    const presetCases = [
      {
        ringKey: 'closed-cylinder',
        expectedCylinder: 'closed-cylinder',
        expectedClass: 'Island Three',
        expectedMinAbsU: 15_000,
        expectedBandsParam: null,
      },
      {
        ringKey: 'island-three',
        expectedCylinder: 'closed-cylinder',
        expectedClass: 'Island Three',
        expectedMinAbsU: 15_000,
        expectedBandsParam: null,
      },
      {
        ringKey: 'banded-cylinder',
        expectedCylinder: 'banded-cylinder',
        expectedClass: 'Island Three',
        expectedMinAbsU: 15_000,
        expectedBandsParam: '6',
      },
      {
        ringKey: 'island-three-banded',
        expectedCylinder: 'banded-cylinder',
        expectedClass: 'Island Three',
        expectedMinAbsU: 15_000,
        expectedBandsParam: '6',
      },
      {
        ringKey: 'deep-cylinder',
        expectedCylinder: 'deep-cylinder',
        expectedClass: 'Deep Cylinder',
        expectedMinAbsU: 24_000,
        expectedBandsParam: null,
      },
      {
        ringKey: 'rama',
        expectedCylinder: 'deep-cylinder',
        expectedClass: 'Deep Cylinder',
        expectedMinAbsU: 24_000,
        expectedBandsParam: null,
      },
      {
        ringKey: 'topopolis',
        expectedCylinder: 'topopolis',
        expectedClass: 'Deep Cylinder',
        expectedMinAbsU: 240_000,
        expectedBandsParam: null,
      },
      {
        ringKey: 'heavens-river',
        expectedCylinder: 'topopolis',
        expectedClass: 'Deep Cylinder',
        expectedMinAbsU: 240_000,
        expectedBandsParam: null,
      },
    ] as const;

    for (const c of presetCases) {
      const launch = planOrbitalLaunch({ ringKey: c.ringKey });
      expect(launch.ok, c.ringKey).toBe(true);
      if (launch.ok) {
        expect(launch.result.habitatClass, c.ringKey).toBe(c.expectedClass);
        expect(Math.abs(launch.result.port.pos.u), c.ringKey).toBeGreaterThanOrEqual(
          c.expectedMinAbsU,
        );
        const launchUrl = new URL(launch.result.shareUrl);
        expect(launchUrl.searchParams.get('ends'), c.ringKey).toBe('caps');
        expect(launchUrl.searchParams.get('cylinder'), c.ringKey).toBe(c.expectedCylinder);
        expect(launchUrl.searchParams.get('bands'), c.ringKey).toBe(c.expectedBandsParam);
      }

      const transit = buildWorldTransitAndCaves(c.ringKey);
      expect(transit, c.ringKey).not.toBeNull();
      if (transit) {
        expect(transit.habitatClass, c.ringKey).toBe(c.expectedClass);
        const transitUrl = new URL(transit.shareUrl);
        expect(transitUrl.searchParams.get('ends'), c.ringKey).toBe('caps');
        expect(transitUrl.searchParams.get('cylinder'), c.ringKey).toBe(c.expectedCylinder);
        expect(transitUrl.searchParams.get('bands'), c.ringKey).toBe(c.expectedBandsParam);
      }
    }

    // Overriding bands on rama / topopolis must preserve their cylinder radius & length (never shrink to Island Three).
    for (const bands of [3, 6] as const) {
      const ramaBanded = planOrbitalLaunch({ ringKey: 'rama', ends: 'caps', bands });
      expect(ramaBanded.ok).toBe(true);
      if (ramaBanded.ok) {
        expect(ramaBanded.result.habitatClass).toBe('Deep Cylinder');
        expect(ramaBanded.result.normalizedBandPairs).toBe(3);
        expect(Math.abs(ramaBanded.result.port.pos.u)).toBeGreaterThanOrEqual(24_000);
        const url = new URL(ramaBanded.result.shareUrl);
        expect(url.searchParams.get('cylinder')).toBe('deep-cylinder');
        expect(url.searchParams.get('bands')).toBe('6');
      }
    }

    const topoBanded = planOrbitalLaunch({ ringKey: 'topopolis', ends: 'caps', bands: 6 });
    expect(topoBanded.ok).toBe(true);
    if (topoBanded.ok) {
      expect(topoBanded.result.habitatClass).toBe('Deep Cylinder');
      expect(Math.abs(topoBanded.result.port.pos.u)).toBeGreaterThanOrEqual(240_000);
      const url = new URL(topoBanded.result.shareUrl);
      expect(url.searchParams.get('cylinder')).toBe('topopolis');
      expect(url.searchParams.get('gen')).toBe('topopolis-v1');
      expect(url.searchParams.get('bands')).toBe('6');
    }
  });

  it('rejects invalid plan_orbital_launch, list_active_shared_worlds, and transit-and-caves inputs (-32602)', async () => {
    const env = makeEmptyEnv();
    const badCalls = [
      rpcReq('tools/call', {
        name: 'plan_orbital_launch',
        arguments: { ringKey: '../evil' },
      }),
      rpcReq('tools/call', {
        name: 'plan_orbital_launch',
        arguments: { ringKey: 'amber-hollow', targetRingKey: 'bad:colon' },
      }),
      rpcReq('tools/call', {
        name: 'plan_orbital_launch',
        arguments: { ringKey: 'amber-hollow', bands: 15 },
      }),
      rpcReq('tools/call', {
        name: 'list_active_shared_worlds',
        arguments: { limit: 0 },
      }),
      rpcReq('tools/call', {
        name: 'list_active_shared_worlds',
        arguments: { limit: 31 },
      }),
      rpcReq('resources/read', { uri: 'arcward://world/..%2Fevil/transit-and-caves' }),
      rpcReq('resources/read', { uri: 'arcward://world/bad%3Akey/transit-and-caves' }),
    ];

    for (let idx = 0; idx < badCalls.length; idx++) {
      const req = badCalls[idx] as Request;
      const cloned = new Request(req, {
        headers: {
          'Content-Type': 'application/json',
          'X-Arcward-Agent-Id': `agent:test:v9-bad-${idx}`,
        },
      });
      const res = await handleMcpRequest(cloned, env);
      const body = (await res.json()) as { error?: { code: number } };
      expect(body.error?.code).toBe(-32602);
    }
  });
});
