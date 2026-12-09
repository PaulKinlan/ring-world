import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { executeCli, parseCliArgs } from './cli.ts';
import {
  type ExpeditionBriefReport,
  formatExpeditionBrief,
  formatLiveGeneratorComparison,
  type LiveGeneratorComparisonReport,
  parseGeneratorsCsv,
} from './v6.ts';

interface CapturedRpc {
  readonly method: string;
  readonly params?: Record<string, unknown>;
}

function createMockV6Fetch(captured: CapturedRpc[]): typeof fetch {
  return (async (_input: string | URL | Request, init?: RequestInit) => {
    const bodyText = typeof init?.body === 'string' ? init.body : '{}';
    const rpc = JSON.parse(bodyText) as {
      id?: number;
      method: string;
      params?: Record<string, unknown>;
    };
    captured.push({ method: rpc.method, params: rpc.params });

    if (rpc.method === 'notifications/initialized') {
      return new Response(null, { status: 202 });
    }

    const ok = (result: unknown) =>
      new Response(JSON.stringify({ jsonrpc: '2.0', id: rpc.id ?? 1, result }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });

    if (rpc.method === 'initialize') {
      return ok({
        protocolVersion: '2025-03-26',
        capabilities: {
          tools: { listChanged: false },
          resources: { subscribe: false, listChanged: false },
          prompts: { listChanged: false },
        },
        serverInfo: { name: 'arcward-remote-mcp', version: '6.0.0' },
      });
    }

    if (rpc.method === 'resources/read') {
      const uri = String(rpc.params?.uri ?? '');
      return ok({
        contents: [
          {
            uri,
            mimeType: 'text/markdown',
            text: `# Arcward Expedition Brief — \`island-three-banded\`\n\n- **Habitat Class:** Island Three (3L+3W)\n- **Land Strip 1/3:** \`{ "ts0": 26, "s": 42.7, "u": 0, "h": 14.2 }\`\n`,
          },
        ],
      });
    }

    if (rpc.method === 'tools/call' && rpc.params?.name === 'compare_world_generators') {
      const args = (rpc.params.arguments ?? {}) as Record<string, unknown>;
      const reqGens = Array.isArray(args.generators)
        ? (args.generators as string[])
        : ['oneill-banded-v1', 'alpine-fjord-v1'];
      const ends = typeof args.ends === 'string' ? args.ends : 'caps';
      const bands = typeof args.bands === 'number' ? args.bands : 6;
      const ringKey = typeof args.ringKey === 'string' ? args.ringKey : 'island-three-banded';

      return ok({
        content: [{ type: 'text', text: '{}' }],
        structuredContent: {
          ringKey,
          requestedEnds: typeof args.ends === 'string' ? args.ends : null,
          requestedBands: typeof args.bands === 'number' ? args.bands : null,
          count: reqGens.length,
          comparisons: reqGens.map((id, idx) => ({
            id,
            label: id,
            summary: `Summary for ${id}`,
            ends,
            bands,
            supportsEnds: ['rim', 'caps'],
            sampleCount: 64,
            minH: -120 + idx * 10,
            maxH: 940 + idx * 50,
            meanH: 120,
            reliefM: 1060 + idx * 40,
            landFraction: 0.72,
            waterFraction: 0.28,
            safePos: { ts0: 12 + idx, s: 18.5, u: 0, h: 42.0 },
            stripStatus: ends === 'caps' ? 'land' : 'continuous',
            optionBSafe: true,
            launchUrl: `https://arcward.app/r/${ringKey}?gen=${id}`,
          })),
        },
      });
    }

    return ok({});
  }) as typeof fetch;
}

describe('parseCliArgs (brief & compare-live)', () => {
  it('parses brief and compare-live flags including --generators CSV', () => {
    const briefCfg = parseCliArgs(
      ['brief', '--url', 'https://arcward.app/mcp', '--ring', 'island-three-banded', '--json'],
      {},
    );
    assert.equal(briefCfg.command, 'brief');
    assert.equal(briefCfg.ringKey, 'island-three-banded');
    assert.equal(briefCfg.jsonOutput, true);

    const cmpCfg = parseCliArgs(
      [
        'compare-live',
        '--url',
        'https://arcward.app/mcp',
        '--generators',
        'oneill-banded-v1, alpine-fjord-v1, mesa-buttes-v1',
        '--ring',
        'island-three-banded',
        '--ends',
        'caps',
        '--bands',
        '6',
      ],
      {},
    );
    assert.equal(cmpCfg.command, 'compare-live');
    assert.deepEqual(cmpCfg.generators, ['oneill-banded-v1', 'alpine-fjord-v1', 'mesa-buttes-v1']);
    assert.equal(cmpCfg.explicitRing, true);
    assert.equal(cmpCfg.ends, 'caps');
    assert.equal(cmpCfg.bands, 6);
  });

  it('rejects empty or >6 --generators CSV values', () => {
    assert.throws(() => parseGeneratorsCsv(' , '), /between 1 and 6/);
    assert.throws(() => parseGeneratorsCsv('a,b,c,d,e,f,g'), /between 1 and 6/);
  });
});

describe('executeCli (brief & compare-live)', () => {
  it('fetches arcward://world/{ring}/expedition-brief in Markdown and JSON modes', async () => {
    const captured: CapturedRpc[] = [];
    const cfg = parseCliArgs(
      ['brief', '--url', 'https://arcward.app/mcp', '--ring', 'island-three-banded'],
      {},
    );
    const res = await executeCli(cfg, createMockV6Fetch(captured));

    const readCall = captured.find((c) => c.method === 'resources/read');
    assert.equal(readCall?.params?.uri, 'arcward://world/island-three-banded/expedition-brief');
    assert.match(res.output, /# Arcward Expedition Brief — `island-three-banded`/);
    assert.match(res.output, /Land Strip 1\/3/);

    const jsonRes = await executeCli(
      parseCliArgs(
        ['brief', '--url', 'https://arcward.app/mcp', '--ring', 'island-three-banded', '--json'],
        {},
      ),
      createMockV6Fetch([]),
    );
    const parsed = JSON.parse(jsonRes.output) as ExpeditionBriefReport;
    assert.equal(parsed.ringKey, 'island-three-banded');
    assert.equal(parsed.mimeType, 'text/markdown');
    assert.match(formatExpeditionBrief(parsed, false), /Island Three/);
  });

  it('invokes compare_world_generators in ONE round-trip and formats table + JSON', async () => {
    const captured: CapturedRpc[] = [];
    const cfg = parseCliArgs(
      [
        'compare-live',
        '--url',
        'https://arcward.app/mcp',
        '--generators',
        'oneill-banded-v1,alpine-fjord-v1,mesa-buttes-v1',
        '--ring',
        'island-three-banded',
        '--ends',
        'caps',
        '--bands',
        '6',
      ],
      {},
    );
    const res = await executeCli(cfg, createMockV6Fetch(captured));

    const toolCalls = captured.filter((c) => c.method === 'tools/call');
    assert.equal(toolCalls.length, 1, 'should execute compare_world_generators in ONE round-trip');
    assert.equal(toolCalls[0]?.params?.name, 'compare_world_generators');
    assert.deepEqual(toolCalls[0]?.params?.arguments, {
      generators: ['oneill-banded-v1', 'alpine-fjord-v1', 'mesa-buttes-v1'],
      ringKey: 'island-three-banded',
      ends: 'caps',
      bands: 6,
    });

    assert.match(
      res.output,
      /Arcward Live Generator Comparison — ring=island-three-banded \(3 biomes\)/,
    );
    assert.match(res.output, /oneill-banded-v1/);
    assert.match(res.output, /caps\/6b/);
    assert.match(res.output, /1060m/);
    assert.match(res.output, /72%/);
    assert.match(res.output, /\[land\]/);
    assert.match(res.output, /Launch URLs:/);

    const jsonRes = await executeCli(
      parseCliArgs(['compare-live', '--url', 'https://arcward.app/mcp', '--json'], {}),
      createMockV6Fetch([]),
    );
    const parsed = JSON.parse(jsonRes.output) as LiveGeneratorComparisonReport;
    assert.equal(parsed.count, 2);
    assert.equal(parsed.comparisons[0]?.optionBSafe, true);
    assert.match(formatLiveGeneratorComparison(parsed, false), /Launch URLs:/);
  });
});
