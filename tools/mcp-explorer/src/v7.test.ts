import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { executeCli, parseCliArgs } from './cli.ts';
import {
  formatPartyExpedition,
  formatScenicCircuit,
  type PartyExpeditionReport,
  type ScenicCircuitReport,
} from './v7.ts';

interface CapturedRpc {
  readonly method: string;
  readonly params?: Record<string, unknown>;
}

function createMockV7Fetch(captured: CapturedRpc[]): typeof fetch {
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
        serverInfo: { name: 'arcward-remote-mcp', version: '7.0.0' },
      });
    }

    if (rpc.method === 'prompts/get' && rpc.params?.name === 'plan_multi_agent_expedition') {
      const args = (rpc.params.arguments ?? {}) as Record<string, string>;
      return ok({
        description: `Multi-agent expedition coordinator (${args.partySize ?? '2'} explorers)`,
        messages: [
          {
            role: 'user',
            content: {
              type: 'text',
              text: `Coordinate party of ${args.partySize ?? '2'} on ${args.ringKey ?? 'amber-hollow'} (goal: ${args.goal ?? 'survey'}) via plan_scenic_circuit.`,
            },
          },
        ],
      });
    }

    if (rpc.method === 'tools/call') {
      const name = String(rpc.params?.name ?? '');
      const args = (rpc.params?.arguments ?? {}) as Record<string, unknown>;

      if (name === 'plan_scenic_circuit') {
        const stops = typeof args.stops === 'number' ? args.stops : 4;
        const mode = typeof args.mode === 'string' ? args.mode : 'fly';
        const ends = args.ends === 'caps' ? 'caps' : 'rim';
        const bands = typeof args.bands === 'number' ? args.bands : ends === 'caps' ? 6 : 1;
        const ringKey = typeof args.ringKey === 'string' ? args.ringKey : 'island-three-banded';
        const generatorId =
          typeof args.generatorId === 'string' ? args.generatorId : 'oneill-banded-v1';

        return ok({
          content: [{ type: 'text', text: '{}' }],
          structuredContent: {
            ringKey,
            habitatClass: ends === 'caps' ? 'Island Three' : 'Ringworld',
            generatorId,
            generatorLabel: generatorId,
            ends,
            bands,
            normalizedBandPairs: ends === 'caps' && bands >= 2 ? 3 : 0,
            mode,
            loop: args.loop !== false,
            optionBSafe: true,
            totalDistanceM: 18_400,
            estimatedDurationS: 484.2,
            waypoints: Array.from({ length: stops }, (_, i) => ({
              index: i + 1,
              label: `Stop ${i + 1}: Highland Overlook${ends === 'caps' ? ` · Land Strip ${(i % 3) + 1}/3` : ''}`,
              feature: 'highland-overlook',
              pos: { ts0: i * 10, s: 12, u: i * 50, h: 220 },
              sM: i * 4_000,
              wM: i * 50,
              groundM: 40 + i * 15,
              targetAltM: 220 + i * 15,
              legDistanceM: i === 0 ? 0 : 4_600,
              stripKind: ends === 'caps' ? 'land' : 'continuous',
            })),
            shareUrl: `https://arcward.app/r/${ringKey}?gen=${generatorId}`,
          },
        });
      }

      if (name === 'list_world_activity') {
        const reqRing = typeof args.ringKey === 'string' ? args.ringKey : null;
        return ok({
          content: [{ type: 'text', text: '{}' }],
          structuredContent: {
            scope: reqRing ? 'ring' : 'global',
            ringKey: reqRing,
            authorType: 'all',
            stats: {
              totalEntries: 2,
              sharedEditsCount: 1,
              worldOpsCount: 1,
              humanEntries: 1,
              agentEntries: 1,
              uniqueAuthors: 2,
              uniqueHumans: 1,
              uniqueAgents: 1,
              activeRings: [
                {
                  ringKey: reqRing ?? 'island-three-banded',
                  totalOps: 2,
                  humanOps: 1,
                  agentOps: 1,
                  lastActivityMs: 1_765_000_000_000,
                },
              ],
            },
            collaborators: {
              humans: ['explorer:paul'],
              agents: ['agent:claude:scout-1'],
            },
            entries: [],
          },
        });
      }
    }

    return ok({});
  }) as typeof fetch;
}

describe('parseCliArgs (circuit & party)', () => {
  it('parses circuit and party flags accurately', () => {
    const cCfg = parseCliArgs(
      [
        'circuit',
        '--url',
        'https://arcward.app/mcp',
        '--ring',
        'island-three-banded',
        '--generator',
        'oneill-banded-v1',
        '--stops',
        '6',
        '--mode',
        'soar',
        '--no-loop',
        '--ends',
        'caps',
        '--bands',
        '6',
      ],
      {},
    );
    assert.equal(cCfg.command, 'circuit');
    assert.equal(cCfg.ringKey, 'island-three-banded');
    assert.equal(cCfg.generator, 'oneill-banded-v1');
    assert.equal(cCfg.stops, 6);
    assert.equal(cCfg.circuitMode, 'soar');
    assert.equal(cCfg.loop, false);
    assert.equal(cCfg.circuitEnds, 'caps');
    assert.equal(cCfg.bands, 6);

    const openCircuit = parseCliArgs(['circuit', '--ends', 'open', '--loop'], {});
    assert.equal(openCircuit.circuitEnds, 'open');
    assert.equal(openCircuit.loop, true);

    const pCfg = parseCliArgs(
      ['party', '--ring', 'amber-hollow', '--party-size', '4', '--goal', 'aerial-survey', '--json'],
      {},
    );
    assert.equal(pCfg.command, 'party');
    assert.equal(pCfg.partySize, 4);
    assert.equal(pCfg.goal, 'aerial-survey');
    assert.equal(pCfg.jsonOutput, true);
  });

  it('rejects out-of-range --stops, --party-size, and invalid circuit --mode', () => {
    assert.throws(() => parseCliArgs(['circuit', '--stops', '2'], {}), /--stops must be/);
    assert.throws(() => parseCliArgs(['circuit', '--stops', '7'], {}), /--stops must be/);
    assert.throws(() => parseCliArgs(['circuit', '--mode', 'ship'], {}), /--mode for circuit/);
    assert.throws(() => parseCliArgs(['party', '--party-size', '0'], {}), /--party-size must be/);
    assert.throws(() => parseCliArgs(['party', '--party-size', '9'], {}), /--party-size must be/);
  });
});

describe('executeCli (circuit & party)', () => {
  it('invokes plan_scenic_circuit and formats waypoint table & JSON', async () => {
    const captured: CapturedRpc[] = [];
    const cfg = parseCliArgs(
      [
        'circuit',
        '--url',
        'https://arcward.app/mcp',
        '--ring',
        'island-three-banded',
        '--generator',
        'oneill-banded-v1',
        '--stops',
        '5',
        '--mode',
        'soar',
        '--ends',
        'caps',
        '--bands',
        '6',
      ],
      {},
    );
    const res = await executeCli(cfg, createMockV7Fetch(captured));

    const toolCall = captured.find(
      (c) => c.method === 'tools/call' && c.params?.name === 'plan_scenic_circuit',
    );
    assert.deepEqual(toolCall?.params?.arguments, {
      ringKey: 'island-three-banded',
      generatorId: 'oneill-banded-v1',
      stops: 5,
      mode: 'soar',
      loop: true,
      ends: 'caps',
      bands: 6,
    });

    assert.match(res.output, /Arcward Scenic Expedition Circuit — island-three-banded/);
    assert.match(res.output, /3L\+3W/);
    assert.match(res.output, /18\.40 km/);
    assert.match(res.output, /\[LAND\]/);
    assert.match(res.output, /Share URL: https:\/\/arcward\.app\/r\/island-three-banded/);

    const jsonRes = await executeCli(
      parseCliArgs(['circuit', '--url', 'https://arcward.app/mcp', '--json'], {}),
      createMockV7Fetch([]),
    );
    const parsed = JSON.parse(jsonRes.output) as ScenicCircuitReport;
    assert.equal(parsed.waypoints.length, 4);
    assert.equal(parsed.optionBSafe, true);
    assert.match(formatScenicCircuit(parsed, false), /Share URL:/);
  });

  it('bootstraps multi-agent party via list_world_activity + plan_multi_agent_expedition', async () => {
    const captured: CapturedRpc[] = [];
    const cfg = parseCliArgs(
      ['party', '--url', 'https://arcward.app/mcp', '--party-size', '4', '--goal', 'aerial-survey'],
      {},
    );
    const res = await executeCli(cfg, createMockV7Fetch(captured));

    const promptCall = captured.find((c) => c.method === 'prompts/get');
    assert.equal(promptCall?.params?.name, 'plan_multi_agent_expedition');
    assert.deepEqual(promptCall?.params?.arguments, {
      ringKey: 'island-three-banded',
      partySize: '4',
      goal: 'aerial-survey',
    });

    assert.match(res.output, /Arcward Multi-Agent Party Expedition — \/w\/island-three-banded/);
    assert.match(res.output, /explorer:paul/);
    assert.match(res.output, /agent:claude:scout-1/);
    assert.match(res.output, /Party Briefing \(plan_multi_agent_expedition\):/);
    assert.match(res.output, /cli\.ts circuit --url/);

    const jsonRes = await executeCli(
      parseCliArgs(
        ['party', '--url', 'https://arcward.app/mcp', '--ring', 'amber-hollow', '--json'],
        {},
      ),
      createMockV7Fetch([]),
    );
    const parsed = JSON.parse(jsonRes.output) as PartyExpeditionReport;
    assert.equal(parsed.ringKey, 'amber-hollow');
    assert.equal(parsed.partySize, 2);
    assert.match(formatPartyExpedition(parsed, false), /Party Briefing/);
  });
});
