import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { formatWorldActivity, type WorldActivityReport } from './activity.ts';
import { executeCli, parseCliArgs } from './cli.ts';
import {
  formatCliOptionBStripLabel,
  resolveCliOptionBBands,
  resolveCliOptionBPairCount,
} from './option-b.ts';

function jsonRpcOk(id: unknown, result: unknown): Response {
  return new Response(JSON.stringify({ jsonrpc: '2.0', id, result }), {
    status: 200,
    headers: { 'Content-Type': 'application/json' },
  });
}

describe('MCP Explorer CLI v10 — Option B 3L+3W normalization, 26-generator catalog & M3-M6 activity', () => {
  it('normalizes defaulted oneill-banded-v1, even bands: 6, and odd bands: 3 to 3L+3W while preserving Option A & open rings', () => {
    // Defaulted oneill-banded-v1 (omitted bands) -> 6 strips / 3 pairs
    assert.equal(resolveCliOptionBBands({ ends: 'caps', generator: 'oneill-banded-v1' }), 6);
    assert.equal(resolveCliOptionBPairCount({ ends: 'caps', generator: 'oneill-banded-v1' }), 3);
    assert.equal(
      formatCliOptionBStripLabel({ ends: 'caps', generator: 'oneill-banded-v1' }),
      'Option B (3L+3W)',
    );

    // Explicit even 6 & odd 3 -> 3 pairs
    assert.equal(resolveCliOptionBPairCount({ ends: 'caps', bands: 6 }), 3);
    assert.equal(resolveCliOptionBPairCount({ ends: 'caps', bands: 3 }), 3);
    assert.equal(formatCliOptionBStripLabel({ ends: 'caps', bands: 3 }), 'Option B (3L+3W)');

    // Explicit Option A (bands: 1) & open ring -> 0 pairs
    assert.equal(
      resolveCliOptionBBands({ ends: 'caps', bands: 1, generator: 'oneill-banded-v1' }),
      1,
    );
    assert.equal(
      resolveCliOptionBPairCount({ ends: 'caps', bands: 1, generator: 'oneill-banded-v1' }),
      0,
    );
    assert.equal(
      formatCliOptionBStripLabel({ ends: 'caps', bands: 1, generator: 'oneill-banded-v1' }),
      'Cylinder (continuous)',
    );
    assert.equal(
      resolveCliOptionBBands({ ends: 'rim', bands: 6, generator: 'oneill-banded-v1' }),
      1,
    );
    assert.equal(
      formatCliOptionBStripLabel({ ends: 'rim', generator: 'ring-v1' }),
      'Open Ring (continuous)',
    );

    // Explicit Option A bands < 2 (0, 0.5) stay continuous even on oneill-banded-v1,
    // NaN/omitted defaults to 6, large finite bands cap at 12, and nullish spec fails safe.
    assert.equal(
      resolveCliOptionBBands({ ends: 'caps', bands: 0, generator: 'oneill-banded-v1' }),
      1,
    );
    assert.equal(
      resolveCliOptionBBands({ ends: 'caps', bands: 0.5, generator: 'oneill-banded-v1' }),
      1,
    );
    assert.equal(
      resolveCliOptionBPairCount({ ends: 'caps', bands: 0, generator: 'oneill-banded-v1' }),
      0,
    );
    assert.equal(
      resolveCliOptionBBands({ ends: 'caps', bands: Number.NaN, generator: 'oneill-banded-v1' }),
      6,
    );
    assert.equal(
      resolveCliOptionBBands({ ends: 'caps', bands: 999, generator: 'oneill-banded-v1' }),
      12,
    );
    assert.equal(resolveCliOptionBBands(null as unknown as { ends?: string }), 1);
    assert.equal(resolveCliOptionBPairCount(null as unknown as { ends?: string }), 0);
    assert.equal(
      formatCliOptionBStripLabel(null as unknown as { ends?: string }),
      'Open Ring (continuous)',
    );
    // Prototype-inherited fields and arrays must not spoof Option B cylinder specs.
    const protoSpec = Object.create({
      ends: 'caps',
      bands: 6,
      generator: 'oneill-banded-v1',
    }) as { ends?: string; bands?: number; generator?: string };
    assert.equal(resolveCliOptionBBands(protoSpec), 1);
    assert.equal(resolveCliOptionBPairCount(protoSpec), 0);
    assert.equal(formatCliOptionBStripLabel(protoSpec), 'Open Ring (continuous)');
    assert.equal(resolveCliOptionBBands([] as unknown as { ends?: string }), 1);
  });

  it('formats Remote MCP v10 activity habitat summary and M3-M6 milestoneBreakdown cleanly', async () => {
    const mockFetch: typeof fetch = async (_input, init) => {
      const req = JSON.parse(String(init?.body ?? '{}')) as {
        id: number;
        method: string;
        params?: { name?: string };
      };
      if (req.method === 'initialize') {
        return jsonRpcOk(req.id, {
          protocolVersion: '2025-03-26',
          serverInfo: { name: 'arcward-remote-mcp', version: '0.10.0' },
          capabilities: { tools: {} },
        });
      }
      if (req.method === 'tools/call' && req.params?.name === 'list_world_activity') {
        return jsonRpcOk(req.id, {
          structuredContent: {
            scope: 'ring',
            ringKey: 'island-three-banded',
            authorType: 'all',
            habitat: {
              ends: 'caps',
              generator: 'oneill-banded-v1',
              isCylinder: true,
            },
            stats: {
              totalEntries: 5,
              sharedEditsCount: 3,
              worldOpsCount: 2,
              humanEntries: 3,
              agentEntries: 2,
              uniqueAuthors: 2,
              uniqueHumans: 1,
              uniqueAgents: 1,
              activeRings: [
                {
                  ringKey: 'island-three-banded',
                  totalOps: 5,
                  humanOps: 3,
                  agentOps: 2,
                  lastActivityMs: 1_760_000_050_000,
                },
              ],
              milestoneBreakdown: {
                m3World: 1,
                m4Multiplayer: 2,
                m5Survival: 1,
                m6Orbital: 1,
                other: 0,
              },
            },
            collaborators: { humans: ['human:paul'], agents: ['agent:claude:scout-1'] },
            entries: [],
          },
        });
      }
      return jsonRpcOk(req.id, {});
    };

    const cfg = parseCliArgs(
      ['activity', '--url', 'https://arcward.app/mcp', '--ring', 'island-three-banded', '--json'],
      {},
    );
    const jsonRes = await executeCli(cfg, mockFetch);
    const parsed = JSON.parse(jsonRes.output) as WorldActivityReport;
    assert.deepEqual(parsed.habitat, {
      ends: 'caps',
      bands: 6,
      generator: 'oneill-banded-v1',
      isCylinder: true,
      optionBPairCount: 3,
      stripLabel: 'Option B (3L+3W)',
    });
    assert.deepEqual(parsed.stats.milestoneBreakdown, {
      m3World: 1,
      m4Multiplayer: 2,
      m5Survival: 1,
      m6Orbital: 1,
      other: 0,
    });

    const text = formatWorldActivity(parsed, false);
    assert.match(
      text,
      /Habitat: Option B \(3L\+3W\) · generator=oneill-banded-v1 · ends=caps \(bands=6\)/,
    );
    assert.match(text, /Milestones: M3=1 · M4=2 · M5=1 · M6=1/);
  });

  it('auto-enables avoidWindowStrips during join for defaulted oneill-banded-v1 & odd bands: 3 while respecting explicit bands: 1', async () => {
    const runJoinCase = async (profilePayload: Record<string, unknown>) => {
      let capturedAvoidWindowStrips: unknown;
      const mockFetch: typeof fetch = async (_input, init) => {
        const req = JSON.parse(String(init?.body ?? '{}')) as {
          id: number;
          method: string;
          params?: { name?: string; arguments?: Record<string, unknown> };
        };
        if (req.method === 'initialize') {
          return jsonRpcOk(req.id, {
            protocolVersion: '2025-03-26',
            serverInfo: { name: 'arcward-remote-mcp', version: '0.10.0' },
            capabilities: { tools: {}, prompts: {} },
          });
        }
        if (req.method === 'prompts/get') {
          return jsonRpcOk(req.id, { description: 'brief', messages: [] });
        }
        if (req.method === 'tools/call' && req.params?.name === 'list_world_activity') {
          return jsonRpcOk(req.id, {
            structuredContent: {
              scope: 'ring',
              ringKey: 'island-three-banded',
              authorType: 'all',
              stats: { totalEntries: 0, activeRings: [] },
              collaborators: { humans: [], agents: [] },
              entries: [],
            },
          });
        }
        if (req.method === 'tools/call' && req.params?.name === 'get_habitat_profile') {
          return jsonRpcOk(req.id, {
            structuredContent: {
              ringKey: 'island-three-banded',
              profile: profilePayload,
            },
          });
        }
        if (req.method === 'tools/call' && req.params?.name === 'plan_route') {
          capturedAvoidWindowStrips = req.params.arguments?.avoidWindowStrips;
          return jsonRpcOk(req.id, {
            structuredContent: {
              route: {
                totalDistanceM: 400,
                recommendedMode: 'walk',
                reroutedAroundWindowStrip: false,
                waypoints: [],
                warnings: [],
              },
            },
          });
        }
        return jsonRpcOk(req.id, {});
      };

      const cfg = parseCliArgs(
        ['join', '--url', 'https://arcward.app/mcp', '--ring', 'island-three-banded'],
        {},
      );
      await executeCli(cfg, mockFetch);
      return capturedAvoidWindowStrips;
    };

    // Defaulted oneill-banded-v1 (omitted bands) -> avoidWindowStrips = true
    assert.equal(
      await runJoinCase({ ends: 'caps', generator: 'oneill-banded-v1', radiusM: 3200 }),
      true,
    );
    // Odd bands: 3 -> avoidWindowStrips = true
    assert.equal(
      await runJoinCase({ ends: 'caps', bands: 3, generator: 'oneill-banded-v1', radiusM: 3200 }),
      true,
    );
    // Explicit Option A (bands: 1) -> avoidWindowStrips = false
    assert.equal(
      await runJoinCase({ ends: 'caps', bands: 1, generator: 'oneill-banded-v1', radiusM: 3200 }),
      false,
    );
  });

  it('displays 26+ generator catalog with supportsCaps & defaultBands parity in compare-generators', async () => {
    const generators = Array.from({ length: 26 }, (_, idx) => {
      if (idx === 0) {
        return {
          id: 'ring-v1',
          label: 'Classic Ring',
          summary: 'Open ringworld.',
          supportsEnds: ['rim'],
          supportsCaps: false,
          defaultBands: 1,
        };
      }
      if (idx === 1) {
        return {
          id: 'oneill-banded-v1',
          label: "O'Neill Banded",
          summary: '3 land + 3 glass window bands.',
          supportsEnds: ['caps'],
          supportsCaps: true,
          defaultBands: 6,
        };
      }
      return {
        id: `biome-gen-${idx}-v1`,
        label: `Biome ${idx}`,
        summary: `Procedural biome ${idx}.`,
        supportsEnds: ['rim', 'caps'],
        supportsCaps: true,
        defaultBands: 1,
      };
    });

    const mockFetch: typeof fetch = async (_input, init) => {
      const req = JSON.parse(String(init?.body ?? '{}')) as {
        id: number;
        method: string;
        params?: { name?: string };
      };
      if (req.method === 'initialize') {
        return jsonRpcOk(req.id, {
          protocolVersion: '2025-03-26',
          serverInfo: { name: 'arcward-remote-mcp', version: '0.10.0' },
          capabilities: { tools: {} },
        });
      }
      if (req.method === 'tools/call' && req.params?.name === 'list_world_generators') {
        return jsonRpcOk(req.id, {
          structuredContent: { generators, presets: [] },
        });
      }
      return jsonRpcOk(req.id, {});
    };

    const textRes = await executeCli(
      parseCliArgs(['compare-generators', '--url', 'https://arcward.app/mcp'], {}),
      mockFetch,
    );
    assert.match(textRes.output, /Arcward World Generators \(26\)/);
    assert.match(textRes.output, /defB/);
    assert.match(textRes.output, /oneill-banded-v1\s+no\s+yes\s+yes\s+6/);

    const jsonRes = await executeCli(
      parseCliArgs(['compare-generators', '--url', 'https://arcward.app/mcp', '--json'], {}),
      mockFetch,
    );
    const parsed = JSON.parse(jsonRes.output) as {
      generators: Array<{ id: string; supportsCaps: boolean; defaultBands: number }>;
    };
    assert.equal(parsed.generators.length, 26);
    assert.equal(parsed.generators[1]?.supportsCaps, true);
    assert.equal(parsed.generators[1]?.defaultBands, 6);
  });
});
