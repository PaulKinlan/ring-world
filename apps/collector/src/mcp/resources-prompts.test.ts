import { describe, expect, it } from 'vitest';
import type { Env } from '../env.ts';
import { handleMcp } from './handler.ts';
import { MCP_PROMPTS, MCP_RESOURCE_TEMPLATES, MCP_RESOURCES } from './resources-prompts.ts';

function makeEnv(extra: Partial<Env> = {}): Env {
  return {
    ASSETS: { fetch: async () => new Response('not found', { status: 404 }) } as unknown as Fetcher,
    OBS_DB: {} as unknown as D1Database,
    ISOLATION_MODE: 'report-only',
    ENV: 'dev',
    ...extra,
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

describe('Remote MCP Server native resources/* and prompts/* protocol support', () => {
  it('advertises resources and prompts capabilities in initialize and GET /mcp discovery', async () => {
    const env = makeEnv();

    const initRes = await handleMcp(rpcReq('initialize', {}), env);
    expect(initRes.status).toBe(200);
    const initBody = (await initRes.json()) as {
      result: { capabilities: Record<string, { listChanged: boolean }> };
    };
    expect(initBody.result.capabilities).toEqual({
      tools: { listChanged: false },
      resources: { listChanged: false },
      prompts: { listChanged: false },
    });

    const getRes = await handleMcp(new Request('https://arcward.app/mcp', { method: 'GET' }), env);
    expect(getRes.status).toBe(200);
    const getBody = (await getRes.json()) as {
      resources: string[];
      resourceTemplates: string[];
      prompts: string[];
    };
    expect(getBody.resources).toEqual(MCP_RESOURCES.map((r) => r.uri));
    expect(getBody.resourceTemplates).toEqual(MCP_RESOURCE_TEMPLATES.map((t) => t.uriTemplate));
    expect(getBody.prompts).toEqual(MCP_PROMPTS.map((p) => p.name));
  });

  it('lists and reads static resources (arcward://generators, arcward://guide/navigation) and world profile template', async () => {
    const env = makeEnv();

    const listRes = await handleMcp(rpcReq('resources/list'), env);
    expect(listRes.status).toBe(200);
    const listBody = (await listRes.json()) as {
      result: { resources: { uri: string; mimeType: string }[] };
    };
    expect(listBody.result.resources.map((r) => r.uri)).toEqual([
      'arcward://generators',
      'arcward://guide/navigation',
    ]);

    const tplRes = await handleMcp(rpcReq('resources/templates/list'), env);
    expect(tplRes.status).toBe(200);
    const tplBody = (await tplRes.json()) as {
      result: { resourceTemplates: { uriTemplate: string }[] };
    };
    expect(tplBody.result.resourceTemplates.map((t) => t.uriTemplate)).toEqual([
      'arcward://world/{ringKey}/profile',
      'arcward://world/{ringKey}/activity',
      'arcward://world/{ringKey}/expedition-brief',
      'arcward://world/{ringKey}/terrain-profile',
      'arcward://world/{ringKey}/transit-and-caves',
    ]);

    // 1. Read arcward://generators
    const genRes = await handleMcp(rpcReq('resources/read', { uri: 'arcward://generators' }), env);
    expect(genRes.status).toBe(200);
    const genBody = (await genRes.json()) as {
      result: { contents: { uri: string; mimeType: string; text: string }[] };
    };
    expect(genBody.result.contents[0]?.mimeType).toBe('application/json');
    const catalog = JSON.parse(genBody.result.contents[0]?.text ?? '{}') as {
      generators: { id: string }[];
      presets: { id: string }[];
    };
    expect(catalog.generators.some((g) => g.id === 'ring-v1')).toBe(true);
    expect(catalog.generators.some((g) => g.id === 'oneill-banded-v1')).toBe(true);
    expect(catalog.presets.some((p) => p.id === 'island-three-banded')).toBe(true);

    // 2. Read arcward://guide/navigation
    const guideRes = await handleMcp(
      rpcReq('resources/read', { uri: 'arcward://guide/navigation' }),
      env,
    );
    expect(guideRes.status).toBe(200);
    const guideBody = (await guideRes.json()) as {
      result: { contents: { mimeType: string; text: string }[] };
    };
    expect(guideBody.result.contents[0]?.mimeType).toBe('text/markdown');
    expect(guideBody.result.contents[0]?.text).toContain('avoidWindowStrips: true');
    expect(guideBody.result.contents[0]?.text).toContain('beacon-mount');

    // 3. Read templated arcward://world/{ringKey}/profile
    const profRes = await handleMcp(
      rpcReq('resources/read', { uri: 'arcward://world/island-three-banded/profile' }),
      env,
    );
    expect(profRes.status).toBe(200);
    const profBody = (await profRes.json()) as {
      result: { contents: { uri: string; mimeType: string; text: string }[] };
    };
    expect(profBody.result.contents[0]?.uri).toBe('arcward://world/island-three-banded/profile');
    const parsedProf = JSON.parse(profBody.result.contents[0]?.text ?? '{}') as {
      ringKey: string;
      profile: { isCylinder: boolean; bands: number; optionBStrips: { stripCount: number } };
    };
    expect(parsedProf.ringKey).toBe('island-three-banded');
    expect(parsedProf.profile.isCylinder).toBe(true);
    expect(parsedProf.profile.bands).toBe(6);
    expect(parsedProf.profile.optionBStrips.stripCount).toBe(6);

    // 4. Reject unknown URI and invalid ringKey cleanly with -32602
    const badUriRes = await handleMcp(
      rpcReq('resources/read', { uri: 'arcward://does-not-exist' }),
      env,
    );
    expect(badUriRes.status).toBe(400);
    const badUriBody = (await badUriRes.json()) as { error: { code: number } };
    expect(badUriBody.error.code).toBe(-32602);

    const badKeyRes = await handleMcp(
      rpcReq('resources/read', { uri: 'arcward://world/..%2Fbad%20key/profile' }),
      env,
    );
    expect(badKeyRes.status).toBe(400);
    const badKeyBody = (await badKeyRes.json()) as { error: { code: number } };
    expect(badKeyBody.error.code).toBe(-32602);
  });

  it('lists and resolves explore-ringworld, survey-oneill-cylinder, and compare-world-biomes prompts', async () => {
    const env = makeEnv();

    const listRes = await handleMcp(rpcReq('prompts/list'), env);
    expect(listRes.status).toBe(200);
    const listBody = (await listRes.json()) as {
      result: { prompts: { name: string }[] };
    };
    expect(listBody.result.prompts.map((p) => p.name)).toEqual([
      'explore-ringworld',
      'survey-oneill-cylinder',
      'compare-world-biomes',
      'join-live-expedition',
      'plan_multi_agent_expedition',
    ]);

    // 1. explore-ringworld
    const p1Res = await handleMcp(
      rpcReq('prompts/get', {
        name: 'explore-ringworld',
        arguments: { ringKey: 'amber-hollow', goal: 'waterfall' },
      }),
      env,
    );
    expect(p1Res.status).toBe(200);
    const p1 = (await p1Res.json()) as {
      result: { description: string; messages: { role: string; content: { text: string } }[] };
    };
    expect(p1.result.messages[0]?.role).toBe('user');
    expect(p1.result.messages[0]?.content.text).toContain('amber-hollow');
    expect(p1.result.messages[0]?.content.text).toContain('waterfall');

    // 2. survey-oneill-cylinder
    const p2Res = await handleMcp(
      rpcReq('prompts/get', {
        name: 'survey-oneill-cylinder',
        arguments: { ringKey: 'island-three-banded', bands: '6' },
      }),
      env,
    );
    expect(p2Res.status).toBe(200);
    const p2 = (await p2Res.json()) as {
      result: { messages: { content: { text: string } }[] };
    };
    expect(p2.result.messages[0]?.content.text).toContain('avoidWindowStrips: true');
    expect(p2.result.messages[0]?.content.text).toContain('get_habitat_profile');

    // 3. compare-world-biomes
    const p3Res = await handleMcp(
      rpcReq('prompts/get', {
        name: 'compare-world-biomes',
        arguments: { ends: 'caps' },
      }),
      env,
    );
    expect(p3Res.status).toBe(200);
    const p3 = (await p3Res.json()) as {
      result: { messages: { content: { text: string } }[] };
    };
    expect(p3.result.messages[0]?.content.text).toContain('preview_world_generator');
    expect(p3.result.messages[0]?.content.text).toContain('ends: "caps"');

    // 4. Reject unknown prompt, missing ringKey, and bad ends with -32602
    const badPrompt = await handleMcp(rpcReq('prompts/get', { name: 'unknown-prompt' }), env);
    expect(badPrompt.status).toBe(400);
    expect(((await badPrompt.json()) as { error: { code: number } }).error.code).toBe(-32602);

    const missingKey = await handleMcp(
      rpcReq('prompts/get', { name: 'explore-ringworld', arguments: {} }),
      env,
    );
    expect(missingKey.status).toBe(400);

    const badEnds = await handleMcp(
      rpcReq('prompts/get', { name: 'compare-world-biomes', arguments: { ends: 'torus' } }),
      env,
    );
    expect(badEnds.status).toBe(400);

    // 5. Enforces bearer auth on resources/read & prompts/get when MCP_API_TOKENS is configured
    const lockedEnv = makeEnv({ MCP_API_TOKENS: 'top-secret-token' });
    const unauthRead = await handleMcp(
      rpcReq('resources/read', { uri: 'arcward://generators' }),
      lockedEnv,
    );
    expect(unauthRead.status).toBe(401);
    const authRead = await handleMcp(
      rpcReq(
        'resources/read',
        { uri: 'arcward://generators' },
        { Authorization: 'Bearer top-secret-token' },
      ),
      lockedEnv,
    );
    expect(authRead.status).toBe(200);
  });
});
