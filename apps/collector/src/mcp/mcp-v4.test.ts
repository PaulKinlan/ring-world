import { listWorldGenerators } from '@arcward/worldgen';
import { describe, expect, it } from 'vitest';
import type { Env } from '../env.ts';
import { RateLimiter } from '../lib/rate-limit.ts';
import { handleMcp } from './handler.ts';
import type { PlannedRoute } from './navigation.ts';
import type { HabitatPhysicsProfile, PreviewWorldGeneratorResult } from './profile.ts';
import { MCP_TOOLS } from './tools.ts';

function makeEnv(): Env {
  return {
    ASSETS: { fetch: async () => new Response('not found', { status: 404 }) } as unknown as Fetcher,
    OBS_DB: {} as unknown as D1Database,
    ISOLATION_MODE: 'report-only',
    ENV: 'dev',
  };
}

function callTool(name: string, args: Record<string, unknown>, id = 1): Request {
  return new Request('https://arcward.app/mcp', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-Arcward-Agent-Id': 'agent:test:mcp-v4',
    },
    body: JSON.stringify({
      jsonrpc: '2.0',
      id,
      method: 'tools/call',
      params: { name, arguments: args },
    }),
  });
}

describe('Remote Headless MCP v4 tools', () => {
  it('exposes all 14 MCP tools including preview_world_generator and get_habitat_profile', () => {
    expect(MCP_TOOLS).toHaveLength(14);
    const names = MCP_TOOLS.map((t) => t.name);
    expect(names).toContain('preview_world_generator');
    expect(names).toContain('get_habitat_profile');
  });

  it('previews any registered world generator with deterministic terrain stats and launchUrl', async () => {
    const env = makeEnv();
    const limiter = new RateLimiter(100, 100);

    for (const gen of listWorldGenerators()) {
      const res = await handleMcp(
        callTool('preview_world_generator', { generator: gen.id, seed: 'v4-preview-ring' }),
        env,
        { readLimiter: limiter },
      );
      expect(res.status).toBe(200);
      const body = (await res.json()) as {
        result: { structuredContent: PreviewWorldGeneratorResult };
      };
      const p = body.result.structuredContent;
      expect(p.generator.id).toBe(gen.id);
      expect(p.terrainPreview.sampleCount).toBe(64);
      expect(p.terrainPreview.minElevationM).toBeLessThanOrEqual(p.terrainPreview.meanElevationM);
      expect(p.terrainPreview.meanElevationM).toBeLessThanOrEqual(p.terrainPreview.maxElevationM);
      expect(p.terrainPreview.oceanFraction).toBeGreaterThanOrEqual(0);
      expect(p.terrainPreview.oceanFraction).toBeLessThanOrEqual(1);
      expect(p.launchUrl).toContain('https://arcward.app/r/v4-preview-ring?');
      expect(p.launchUrl).toContain('living-explore');
      if (p.ends === 'caps') {
        expect(p.launchUrl).toContain('oneill-cylinder');
        expect(p.launchUrl).toContain('ends=caps');
      }
    }

    // Option B banded cylinder preview emits bands=6 and supportsBanded=true.
    const bandedRes = await handleMcp(
      callTool('preview_world_generator', {
        generator: 'oneill-banded-v1',
        seed: 'island-three-demo',
        ends: 'caps',
        bands: 6,
      }),
      env,
      { readLimiter: limiter },
    );
    expect(bandedRes.status).toBe(200);
    const bandedBody = (await bandedRes.json()) as {
      result: { structuredContent: PreviewWorldGeneratorResult };
    };
    expect(bandedBody.result.structuredContent.generator.supportsBanded).toBe(true);
    expect(bandedBody.result.structuredContent.bands).toBe(6);
    expect(bandedBody.result.structuredContent.launchUrl).toContain('bands=6');
    expect(bandedBody.result.structuredContent.launchUrl).toContain('gen=oneill-banded-v1');

    // Unknown generator and incompatible ends fail cleanly with JSON-RPC -32602.
    const unknownRes = await handleMcp(
      callTool('preview_world_generator', { generator: 'nonexistent-gen-v9' }),
      env,
      { readLimiter: limiter },
    );
    expect(unknownRes.status).toBe(400);
    const unknownBody = (await unknownRes.json()) as { error: { code: number; message: string } };
    expect(unknownBody.error.code).toBe(-32602);
    expect(unknownBody.error.message).toContain('unknown world generator');

    const badEndsRes = await handleMcp(
      callTool('preview_world_generator', { generator: 'oneill-banded-v1', ends: 'rim' }),
      env,
      { readLimiter: limiter },
    );
    expect(badEndsRes.status).toBe(400);
    const badEndsBody = (await badEndsRes.json()) as { error: { code: number; message: string } };
    expect(badEndsBody.error.code).toBe(-32602);
    expect(badEndsBody.error.message).toContain('does not support ends="rim"');
  });

  it('computes get_habitat_profile physics accurately for open rings and Option B O’Neill cylinders', async () => {
    const env = makeEnv();
    const limiter = new RateLimiter(100, 100);

    // 1. Classic open Ringworld
    const openRes = await handleMcp(
      callTool('get_habitat_profile', { ringKey: 'amber-hollow' }),
      env,
      { readLimiter: limiter },
    );
    expect(openRes.status).toBe(200);
    const openBody = (await openRes.json()) as {
      result: { structuredContent: { profile: HabitatPhysicsProfile } };
    };
    const openProfile = openBody.result.structuredContent.profile;
    expect(openProfile.isCylinder).toBe(false);
    expect(openProfile.optionBStrips).toBeNull();
    expect(openProfile.gravityProfile).toHaveLength(4);
    expect(openProfile.gravityProfile[0]?.altitudeM).toBe(0);
    expect(openProfile.gravityProfile[3]?.effectiveWeightPct).toBeCloseTo(10, 0);
    expect(openProfile.coriolis.omegaRadPerS).toBeGreaterThan(0);

    // 2. Banded O'Neill Island Three (3+3 strips)
    const cylRes = await handleMcp(
      callTool('get_habitat_profile', {
        ringKey: 'island-three-banded',
        pos: { ts0: 2, s: 0, u: 0, h: 0 },
      }),
      env,
      { readLimiter: limiter },
    );
    expect(cylRes.status).toBe(200);
    const cylBody = (await cylRes.json()) as {
      result: { structuredContent: { profile: HabitatPhysicsProfile } };
    };
    const cylProfile = cylBody.result.structuredContent.profile;
    expect(cylProfile.isCylinder).toBe(true);
    expect(cylProfile.ends).toBe('caps');
    expect(cylProfile.bands).toBe(6);
    expect(cylProfile.spinPeriodS).toBeGreaterThan(60);
    expect(cylProfile.spinPeriodS).toBeLessThan(200);
    expect(cylProfile.gravityProfile[0]?.effectiveWeightPct).toBe(100);
    // At h = 1500 m inside R ≈ 3260 m, g(h) drops significantly (~54%).
    expect(cylProfile.gravityProfile[2]?.altitudeM).toBe(1_500);
    expect(cylProfile.gravityProfile[2]?.effectiveWeightPct).toBeLessThan(65);
    expect(cylProfile.gravityProfile[3]?.effectiveWeightPct).toBeCloseTo(10, 0);
    expect(cylProfile.optionBStrips).toMatchObject({
      stripCount: 6,
      landStripCount: 3,
      windowStripCount: 3,
      stripArcDeg: 60,
      mirrorAngleDeg: 45,
      currentStripStatus: 'land',
    });
    expect(cylProfile.optionBStrips?.stripWidthM).toBeCloseTo(cylProfile.circumferenceM / 6, 0);
  });

  it('detours plan_route waypoints off Option B window strips when avoidWindowStrips=true', async () => {
    const env = makeEnv();
    const limiter = new RateLimiter(100, 100);
    // Start near the edge of Land Strip 0 on island-three-banded (C = 20,480 m, strip width = 3,413.3 m)
    // and walk +s into Window Strip 1 (absS = 3,300 -> 4,500 m).
    const startPos = { ts0: 51, s: 36, u: 0, h: 10 }; // 51*64 + 36 = 3,300 m (Land Strip 0)

    const rawRes = await handleMcp(
      callTool('plan_route', {
        ringKey: 'island-three-banded',
        pos: startPos,
        target: { kind: 'bearing', bearingDeg: 0, distM: 1_200 },
        steps: 8,
      }),
      env,
      { readLimiter: limiter },
    );
    expect(rawRes.status).toBe(200);
    const rawBody = (await rawRes.json()) as {
      result: { structuredContent: { route: PlannedRoute } };
    };
    const rawRoute = rawBody.result.structuredContent.route;
    expect(rawRoute.reroutedAroundWindowStrip).toBe(false);
    expect(rawRoute.warnings.some((w) => w.code === 'window_strip')).toBe(true);
    expect(rawRoute.recommendedMode).toBe('fly');

    const detourRes = await handleMcp(
      callTool('plan_route', {
        ringKey: 'island-three-banded',
        pos: startPos,
        target: { kind: 'bearing', bearingDeg: 0, distM: 1_200 },
        steps: 8,
        avoidWindowStrips: true,
      }),
      env,
      { readLimiter: limiter },
    );
    expect(detourRes.status).toBe(200);
    const detourBody = (await detourRes.json()) as {
      result: { structuredContent: { route: PlannedRoute } };
    };
    const detourRoute = detourBody.result.structuredContent.route;
    expect(detourRoute.reroutedAroundWindowStrip).toBe(true);
    expect(detourRoute.detouredWaypointCount).toBeGreaterThan(0);
    expect(detourRoute.warnings.some((w) => w.code === 'window_strip')).toBe(false);
    for (const wp of detourRoute.waypoints) {
      expect(wp.stripStatus).toBe('land');
    }
  });
});
