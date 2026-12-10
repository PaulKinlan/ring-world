import { listWorldGenerators } from '@arcward/worldgen';
import { describe, expect, it } from 'vitest';
import type { Env } from '../env.ts';
import { handleMcp } from './handler.ts';
import { MCP_RESOURCE_TEMPLATES, MCP_RESOURCES } from './resources-prompts.ts';
import { MCP_TOOLS } from './tools.ts';
import {
  buildWorldTerrainProfile,
  type FindLandmarkVistaResult,
  findLandmarkVista,
  type WorldTerrainProfile,
} from './vista-profile.ts';

function makeEnv(extra: Partial<Env> = {}): Env {
  return {
    ASSETS: { fetch: async () => new Response('not found', { status: 404 }) } as unknown as Fetcher,
    OBS_DB: {} as unknown as D1Database,
    ISOLATION_MODE: 'report-only',
    ENV: 'dev',
    ...extra,
  };
}

let reqSeq = 0;

function rpcReq(method: string, params?: Record<string, unknown>): Request {
  reqSeq += 1;
  return new Request('https://arcward.app/mcp', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-Arcward-Agent-Id': `agent:test:v8-vista-${reqSeq}`,
    },
    body: JSON.stringify({
      jsonrpc: '2.0',
      id: reqSeq,
      method,
      ...(params !== undefined ? { params } : {}),
    }),
  });
}

describe('Remote MCP v8 — find_landmark_vista (18th tool), terrain-profile (6th resource) & 20-generator parity', () => {
  it('exposes 18 tools, 6 resources/templates (2 static + 4 templates), and all 20+ built-in generators (incl. badlands-hoodoos-v1 & glacial-lagoons-v1)', () => {
    expect(MCP_TOOLS.length).toBeGreaterThanOrEqual(18);
    expect(MCP_TOOLS.map((t) => t.name)).toContain('find_landmark_vista');
    expect(MCP_RESOURCES).toHaveLength(2);
    expect(MCP_RESOURCE_TEMPLATES.length).toBeGreaterThanOrEqual(4);
    expect(MCP_RESOURCE_TEMPLATES.map((t) => t.uriTemplate)).toContain(
      'arcward://world/{ringKey}/terrain-profile',
    );

    const ids = listWorldGenerators().map((g) => g.id);
    expect(ids.length).toBeGreaterThanOrEqual(20);
    expect(ids).toContain('badlands-hoodoos-v1');
    expect(ids).toContain('glacial-lagoons-v1');
    expect(ids).toContain('salt-flats-v1');
    expect(ids).toContain('cloud-forest-v1');
  });

  it('finds deterministic scenic vistas across open rings, badlands-hoodoos-v1, and glacial-lagoons-v1 via MCP tools/call', async () => {
    const env = makeEnv();

    // Open ring peak vistas
    const res1 = await handleMcp(
      rpcReq('tools/call', {
        name: 'find_landmark_vista',
        arguments: { ringKey: 'amber-hollow', feature: 'peak', count: 3 },
      }),
      env,
    );
    expect(res1.status).toBe(200);
    const body1 = (await res1.json()) as {
      result: { structuredContent: FindLandmarkVistaResult };
    };
    const openVistas = body1.result.structuredContent;
    expect(openVistas.ringKey).toBe('amber-hollow');
    expect(openVistas.habitatClass).toBe('Open Ring');
    expect(openVistas.optionBSafe).toBe(true);
    expect(openVistas.registeredGeneratorsCount).toBeGreaterThanOrEqual(20);
    expect(openVistas.vistas).toHaveLength(3);
    for (const v of openVistas.vistas) {
      expect(v.feature).toBe('peak');
      expect(v.lookHeadingDeg).toBeGreaterThanOrEqual(0);
      expect(v.lookHeadingDeg).toBeLessThan(360);
      expect(v.cameraAltM).toBeGreaterThan(v.groundM);
      expect(v.shareUrl).toContain('https://arcward.app/r/amber-hollow');
    }

    // Determinism check
    const res1b = await handleMcp(
      rpcReq('tools/call', {
        name: 'find_landmark_vista',
        arguments: { ringKey: 'amber-hollow', feature: 'peak', count: 3 },
      }),
      env,
    );
    const body1b = (await res1b.json()) as {
      result: { structuredContent: FindLandmarkVistaResult };
    };
    expect(body1b.result.structuredContent).toEqual(openVistas);

    // badlands-hoodoos-v1 ridge vistas & glacial-lagoons-v1 shoreline vistas
    const hoodoos = findLandmarkVista({
      ringKey: 'red-hoodoos',
      generatorId: 'badlands-hoodoos-v1',
      feature: 'ridge',
      count: 4,
    });
    expect(hoodoos.ok).toBe(true);
    if (hoodoos.ok) {
      expect(hoodoos.result.generatorId).toBe('badlands-hoodoos-v1');
      expect(hoodoos.result.vistas).toHaveLength(4);
      expect(hoodoos.result.shareUrl).toContain('gen=badlands-hoodoos-v1');
      expect(hoodoos.result.shareUrl).toContain('canyon-swifts');
    }

    const lagoons = findLandmarkVista({
      ringKey: 'ice-lagoon',
      generatorId: 'glacial-lagoons-v1',
      feature: 'shoreline',
      count: 2,
    });
    expect(lagoons.ok).toBe(true);
    if (lagoons.ok) {
      expect(lagoons.result.generatorId).toBe('glacial-lagoons-v1');
      expect(lagoons.result.vistas).toHaveLength(2);
      expect(lagoons.result.shareUrl).toContain('glacier-calving');
    }
  });

  it('keeps O’Neill Option B vistas strictly on Land Strips (normalizing even 6 & odd 3 bands -> 3L+3W) and clamps cameraAltM <= 0.85 R', async () => {
    const env = makeEnv();
    for (const bands of [6, 3]) {
      const res = await handleMcp(
        rpcReq('tools/call', {
          name: 'find_landmark_vista',
          arguments: {
            ringKey: 'island-three-banded',
            generatorId: 'oneill-banded-v1',
            feature: 'option-b-seam',
            ends: 'caps',
            bands,
            count: 5,
          },
        }),
        env,
      );
      expect(res.status).toBe(200);
      const body = (await res.json()) as {
        result: { structuredContent: FindLandmarkVistaResult };
      };
      const out = body.result.structuredContent;
      expect(out.habitatClass).toBe('Island Three');
      expect(out.normalizedBandPairs).toBe(3);
      expect(out.optionBSafe).toBe(true);
      expect(out.vistas).toHaveLength(5);
      for (const v of out.vistas) {
        expect(v.stripKind).toBe('land');
        expect(v.cameraAltM).toBeLessThanOrEqual(3_260 * 0.85 + 1);
        expect(v.label).toContain('Option B Land-Strip Seam Overlook');
        expect(v.shareUrl).toContain('oneill-mirror-glint');
      }
    }
  });

  it('reads 6th resource arcward://world/{ringKey}/terrain-profile cleanly for Open Ring & Option B Cylinder', async () => {
    const env = makeEnv();

    const openRes = await handleMcp(
      rpcReq('resources/read', { uri: 'arcward://world/amber-hollow/terrain-profile' }),
      env,
    );
    expect(openRes.status).toBe(200);
    const openBody = (await openRes.json()) as {
      result: { contents: { uri: string; mimeType: string; text: string }[] };
    };
    expect(openBody.result.contents[0]?.uri).toBe('arcward://world/amber-hollow/terrain-profile');
    expect(openBody.result.contents[0]?.mimeType).toBe('application/json');
    const openProf = JSON.parse(openBody.result.contents[0]?.text ?? '{}') as WorldTerrainProfile;
    expect(openProf.habitatClass).toBe('Open Ring');
    expect(openProf.registeredGeneratorsCount).toBeGreaterThanOrEqual(20);
    expect(openProf.crossSection).toHaveLength(12);
    expect(openProf.elevationStats.sampleCount).toBe(60);
    expect(openProf.elevationStats.maxM).toBeGreaterThanOrEqual(openProf.elevationStats.minM);
    expect(openProf.recommendedRenderFlags).toContain('living-explore');
    expect(openProf.recommendedRenderFlags).toContain('arch-earthshine');

    const cylRes = await handleMcp(
      rpcReq('resources/read', { uri: 'arcward://world/island-three-banded/terrain-profile' }),
      env,
    );
    expect(cylRes.status).toBe(200);
    const cylBody = (await cylRes.json()) as {
      result: { contents: { text: string }[] };
    };
    const cylProf = JSON.parse(cylBody.result.contents[0]?.text ?? '{}') as WorldTerrainProfile;
    expect(cylProf.habitatClass).toBe('Island Three');
    expect(cylProf.isCylinder).toBe(true);
    expect(cylProf.optionBStrips).toMatchObject({
      isOptionB: true,
      stripCount: 6,
      landStrips: 3,
      windowStrips: 3,
    });
    expect(cylProf.highestPeak.stripKind).toBe('land');
    expect(cylProf.recommendedRenderFlags).toContain('oneill-cylinder');
    expect(cylProf.recommendedRenderFlags).toContain('oneill-mirror-glint');

    // Direct helper check
    expect(buildWorldTerrainProfile('island-three')?.habitatClass).toBe('Island Three');
  });

  it('rejects invalid find_landmark_vista and terrain-profile inputs cleanly (-32602)', async () => {
    const env = makeEnv();
    const invalidCalls: Record<string, unknown>[] = [
      { count: 0 },
      { count: 6 },
      { feature: 'volcano' },
      { ends: 'torus' },
      { bands: 13 },
      { generatorId: 'does-not-exist-v99' },
      { ringKey: '../evil' },
    ];
    for (const args of invalidCalls) {
      const res = await handleMcp(
        rpcReq('tools/call', { name: 'find_landmark_vista', arguments: args }),
        env,
      );
      expect(res.status).toBe(400);
      const body = (await res.json()) as { error: { code: number } };
      expect(body.error.code).toBe(-32602);
    }

    const badRes = await handleMcp(
      rpcReq('resources/read', { uri: 'arcward://world/..%2Fevil/terrain-profile' }),
      env,
    );
    expect(badRes.status).toBe(400);
    expect(((await badRes.json()) as { error: { code: number } }).error.code).toBe(-32602);
  });
});
