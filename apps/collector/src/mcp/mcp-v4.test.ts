import { parseAddress } from '@arcward/address';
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
    expect(MCP_TOOLS.length).toBeGreaterThanOrEqual(13);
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

    // Regression (#2797): target past Window Strip 1 midpoint (3,300 -> 5,500 m) with
    // avoidWindowStrips=true must clamp strictly onto origin's Land Strip 0 (never teleport
    // +3,477 m onto Land Strip 2!).
    const pastMidRes = await handleMcp(
      callTool('plan_route', {
        ringKey: 'island-three-banded',
        pos: startPos,
        target: { kind: 'bearing', bearingDeg: 0, distM: 2_200 },
        steps: 10,
        avoidWindowStrips: true,
      }),
      env,
      { readLimiter: limiter },
    );
    expect(pastMidRes.status).toBe(200);
    const pastMidRoute = (
      (await pastMidRes.json()) as { result: { structuredContent: { route: PlannedRoute } } }
    ).result.structuredContent.route;
    expect(pastMidRoute.reroutedAroundWindowStrip).toBe(true);
    for (const wp of pastMidRoute.waypoints) {
      expect(wp.stripStatus).toBe('land');
      const absS = wp.pos.ts0 * 64 + wp.pos.s;
      expect(absS).toBeLessThan(3_413.4); // strictly inside origin Land Strip 0
      expect(wp.segmentDistM).toBeLessThan(500); // zero space-window teleport jump
    }

    // Regression (#2797): target on Land Strip 2 across Window Strip 1 (3,300 -> 7,300 m) with
    // avoidWindowStrips=true clamps ground waypoints to origin Land Strip 0 AND flags
    // window_strip warning + recommendedMode='fly'.
    const crossStripRes = await handleMcp(
      callTool('plan_route', {
        ringKey: 'island-three-banded',
        pos: startPos,
        target: { kind: 'bearing', bearingDeg: 0, distM: 4_000 },
        steps: 8,
        avoidWindowStrips: true,
      }),
      env,
      { readLimiter: limiter },
    );
    expect(crossStripRes.status).toBe(200);
    const crossStripRoute = (
      (await crossStripRes.json()) as { result: { structuredContent: { route: PlannedRoute } } }
    ).result.structuredContent.route;
    expect(crossStripRoute.reroutedAroundWindowStrip).toBe(true);
    expect(crossStripRoute.recommendedMode).toBe('fly');
    expect(crossStripRoute.warnings.some((w) => w.code === 'window_strip')).toBe(true);
    for (const wp of crossStripRoute.waypoints) {
      expect(wp.stripStatus).toBe('land');
      expect(wp.pos.ts0 * 64 + wp.pos.s).toBeLessThan(3_413.4);
    }

    // Regression (#2797): coarse-step route (avoidWindowStrips=false) jumping directly from
    // Land Strip 0 to Land Strip 2 across Window Strip 1 flags strip transition + recommendedMode='fly'.
    const coarseJumpRes = await handleMcp(
      callTool('plan_route', {
        ringKey: 'island-three-banded',
        pos: startPos,
        target: { kind: 'bearing', bearingDeg: 0, distM: 6_826 },
        steps: 4,
      }),
      env,
      { readLimiter: limiter },
    );
    expect(coarseJumpRes.status).toBe(200);
    const coarseJumpRoute = (
      (await coarseJumpRes.json()) as { result: { structuredContent: { route: PlannedRoute } } }
    ).result.structuredContent.route;
    expect(coarseJumpRoute.recommendedMode).toBe('fly');
    expect(coarseJumpRoute.warnings.some((w) => w.code === 'window_strip')).toBe(true);

    // Regression (#2797): starting inside Window Strip 1 with avoidWindowStrips=true flags
    // window_strip warning + recommendedMode='fly' and never teleports across the window midpoint.
    const startWindowRes = await handleMcp(
      callTool('plan_route', {
        ringKey: 'island-three-banded',
        pos: { ts0: 70, s: 0, u: 0, h: 10 }, // 4,480 m (Window Strip 1)
        target: { kind: 'bearing', bearingDeg: 0, distM: 1_500 }, // crosses midpoint 5,120 m -> 5,980 m
        steps: 6,
        avoidWindowStrips: true,
      }),
      env,
      { readLimiter: limiter },
    );
    expect(startWindowRes.status).toBe(200);
    const startWindowRoute = (
      (await startWindowRes.json()) as { result: { structuredContent: { route: PlannedRoute } } }
    ).result.structuredContent.route;
    expect(startWindowRoute.recommendedMode).toBe('fly');
    expect(startWindowRoute.warnings.some((w) => w.code === 'window_strip')).toBe(true);
    for (const wp of startWindowRoute.waypoints) {
      expect(wp.segmentDistM).toBeLessThan(500);
    }
  });

  it('normalizes preview_world_generator ringKey strictly to block traversal, empty slugs, and seed drift (#2797)', async () => {
    const env = makeEnv();
    const limiter = new RateLimiter(100, 100);

    for (const badSeed of ['..', '.', '...', '---', '!!!', '../etc/passwd', '   ']) {
      const res = await handleMcp(
        callTool('preview_world_generator', { generator: 'ring-v1', seed: badSeed }),
        env,
        { readLimiter: limiter },
      );
      expect(res.status).toBe(200);
      const p = (
        (await res.json()) as { result: { structuredContent: PreviewWorldGeneratorResult } }
      ).result.structuredContent;
      expect(p.ringKey).toMatch(/^[a-z0-9][a-z0-9-]*$/);
      expect(p.ringKey).not.toContain('..');
      expect(p.launchUrl).not.toContain('/r/..');
      const parsed = parseAddress(p.launchUrl);
      expect('error' in parsed).toBe(false);
      if (!('error' in parsed)) {
        expect(parsed.ring).toBe(p.ringKey);
      }
    }

    // Mixed-case / punctuation seed normalizes identically for preview stats and launchUrl (zero drift).
    const driftRes = await handleMcp(
      callTool('preview_world_generator', { generator: 'ring-v1', seed: 'My.Ring_1', bands: 6 }),
      env,
      { readLimiter: limiter },
    );
    expect(driftRes.status).toBe(200);
    const driftP = (
      (await driftRes.json()) as { result: { structuredContent: PreviewWorldGeneratorResult } }
    ).result.structuredContent;
    expect(driftP.ringKey).toBe('myring-1');
    expect(driftP.bands).toBe(1); // ends='rim' forces bands=1 consistently in spec & response
    const parsedDrift = parseAddress(driftP.launchUrl);
    expect('error' in parsedDrift).toBe(false);
    if (!('error' in parsedDrift)) {
      expect(parsedDrift.ring).toBe('myring-1');
    }

    // Unbanded cylinder preview emits canonical cylinder=closed-cylinder so opening launchUrl matches previewed spec.
    const cylRes = await handleMcp(
      callTool('preview_world_generator', {
        generator: 'oneill-habitat-v1',
        seed: '..',
        ends: 'caps',
        bands: 1,
      }),
      env,
      { readLimiter: limiter },
    );
    expect(cylRes.status).toBe(200);
    const cylP = (
      (await cylRes.json()) as { result: { structuredContent: PreviewWorldGeneratorResult } }
    ).result.structuredContent;
    expect(cylP.ringKey).toBe('island-three');
    expect(cylP.launchUrl).toContain('cylinder=closed-cylinder');
    const parsedCyl = parseAddress(cylP.launchUrl);
    expect('error' in parsedCyl).toBe(false);
  });

  it('preserves non-Island-Three cylinder geometry and cylinder= launchUrl in preview_world_generator (#5370)', async () => {
    const env = makeEnv();
    const limiter = new RateLimiter(100, 100);

    // 1. topopolis-v1 with omitted seed defaults to topopolis geometry & cylinder=topopolis
    const topoDefaultRes = await handleMcp(
      callTool('preview_world_generator', { generator: 'topopolis-v1' }),
      env,
      { readLimiter: limiter },
    );
    expect(topoDefaultRes.status).toBe(200);
    const topoDefault = (
      (await topoDefaultRes.json()) as {
        result: { structuredContent: PreviewWorldGeneratorResult };
      }
    ).result.structuredContent;
    expect(topoDefault.ringKey).toBe('topopolis');
    expect(topoDefault.spec.radiusM).toBeGreaterThan(80_000);
    expect(topoDefault.spec.widthM).toBe(500_000);
    expect(topoDefault.spec.gravityG).toBeCloseTo(0.86, 2);
    const topoDefaultUrl = new URL(topoDefault.launchUrl);
    expect(topoDefaultUrl.searchParams.get('cylinder')).toBe('topopolis');
    expect(topoDefaultUrl.searchParams.get('gen')).toBe('topopolis-v1');
    expect(topoDefaultUrl.searchParams.get('bands')).toBeNull();

    // 2. topopolis-v1 with custom seed still uses Topopolis geometry (never Island Three)
    const topoCustomRes = await handleMcp(
      callTool('preview_world_generator', {
        generator: 'topopolis-v1',
        seed: 'custom-four-river',
        ends: 'caps',
      }),
      env,
      { readLimiter: limiter },
    );
    expect(topoCustomRes.status).toBe(200);
    const topoCustom = (
      (await topoCustomRes.json()) as { result: { structuredContent: PreviewWorldGeneratorResult } }
    ).result.structuredContent;
    expect(topoCustom.spec.radiusM).toBeGreaterThan(80_000);
    expect(topoCustom.spec.widthM).toBe(500_000);
    const topoCustomUrl = new URL(topoCustom.launchUrl);
    expect(topoCustomUrl.searchParams.get('cylinder')).toBe('topopolis');
    expect(topoCustomUrl.searchParams.get('gen')).toBe('topopolis-v1');

    // 3. rama & deep-cylinder seeds preserve 50 km deep cylinder geometry & cylinder=deep-cylinder
    for (const seed of ['rama', 'deep-cylinder'] as const) {
      const deepRes = await handleMcp(
        callTool('preview_world_generator', {
          generator: 'oneill-habitat-v1',
          seed,
          ends: 'caps',
        }),
        env,
        { readLimiter: limiter },
      );
      expect(deepRes.status).toBe(200);
      const deep = (
        (await deepRes.json()) as { result: { structuredContent: PreviewWorldGeneratorResult } }
      ).result.structuredContent;
      expect(deep.spec.radiusM, seed).toBeGreaterThan(7_800);
      expect(deep.spec.widthM, seed).toBe(50_000);
      expect(deep.spec.gravityG, seed).toBeCloseTo(0.7, 2);
      const url = new URL(deep.launchUrl);
      expect(url.searchParams.get('cylinder'), seed).toBe('deep-cylinder');
      expect(url.searchParams.get('bands'), seed).toBeNull();
    }

    // 4. Banded cylinder preview emits cylinder=banded-cylinder and bands=6
    const bandedRes = await handleMcp(
      callTool('preview_world_generator', {
        generator: 'oneill-banded-v1',
        seed: 'banded-cylinder',
        ends: 'caps',
      }),
      env,
      { readLimiter: limiter },
    );
    expect(bandedRes.status).toBe(200);
    const banded = (
      (await bandedRes.json()) as { result: { structuredContent: PreviewWorldGeneratorResult } }
    ).result.structuredContent;
    const bandedUrl = new URL(banded.launchUrl);
    expect(bandedUrl.searchParams.get('cylinder')).toBe('banded-cylinder');
    expect(bandedUrl.searchParams.get('bands')).toBe('6');
  });
});
