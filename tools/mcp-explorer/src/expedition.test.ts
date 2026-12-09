import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { executeCli, normalizeAgentArg, parseCliArgs } from './cli.ts';
import { ArcwardMcpClient } from './client.ts';
import {
  compareWorldGenerators,
  formatExpeditionJournal,
  formatGeneratorComparison,
  runAutonomousExpedition,
} from './expedition.ts';

interface RecordedRpc {
  readonly method: string;
  readonly toolName?: string;
  readonly toolArgs?: Record<string, unknown>;
  readonly agentHeader?: string;
}

interface MockServerOptions {
  readonly rejectSharedEdit?: string;
  readonly omitSampleGrid?: boolean;
  readonly omitSharedEdit?: boolean;
}

function makeJsonResponse(payload: unknown, status = 200): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

function createMockMcpFetch(opts: MockServerOptions = {}): {
  readonly url: string;
  readonly calls: RecordedRpc[];
  readonly fetchFn: typeof fetch;
} {
  const calls: RecordedRpc[] = [];
  let moveStep = 0;

  const fetchFn: typeof fetch = async (_input, init) => {
    const headers = (init?.headers ?? {}) as Record<string, string>;
    const agentHeader = headers['X-Arcward-Agent-Id'];
    const raw = typeof init?.body === 'string' ? init.body : '';
    const body = raw
      ? (JSON.parse(raw) as {
          id?: number;
          method: string;
          params?: { name?: string; arguments?: Record<string, unknown> };
        })
      : { method: 'GET' };

    if (body.method === 'notifications/initialized') {
      return new Response(null, { status: 202 });
    }

    if (body.method === 'initialize') {
      calls.push({ method: 'initialize', agentHeader });
      return makeJsonResponse({
        jsonrpc: '2.0',
        id: body.id,
        result: {
          protocolVersion: '2025-03-26',
          capabilities: { tools: { listChanged: false } },
          serverInfo: { name: 'arcward-remote-mcp', version: '0.3.0' },
        },
      });
    }

    if (body.method === 'tools/list') {
      calls.push({ method: 'tools/list', agentHeader });
      const toolList = [
        'observe_surroundings',
        'list_nearby_landmarks',
        'plan_route',
        'move_to',
        'render_topo_card',
        'list_world_generators',
        'place_cairn',
        ...(opts.omitSampleGrid ? [] : ['sample_local_grid']),
        ...(opts.omitSharedEdit ? [] : ['submit_shared_edit']),
      ];
      return makeJsonResponse({
        jsonrpc: '2.0',
        id: body.id,
        result: {
          tools: toolList.map((name) => ({ name, description: name, inputSchema: {} })),
        },
      });
    }

    if (body.method === 'tools/call') {
      const name = body.params?.name ?? '';
      const args = body.params?.arguments ?? {};
      calls.push({ method: 'tools/call', toolName: name, toolArgs: args, agentHeader });

      if (name === 'list_world_generators') {
        return makeJsonResponse({
          jsonrpc: '2.0',
          id: body.id,
          result: {
            content: [{ type: 'text', text: '{}' }],
            structuredContent: {
              generators: [
                {
                  id: 'ring-v1',
                  label: 'Classic Ringworld',
                  summary: 'Open orbital continents and sheer rim walls.',
                  supportsEnds: ['rim'],
                },
                {
                  id: 'oneill-v1',
                  label: "O'Neill Cylinder",
                  summary: 'Continuous 360-degree interior valley with end-caps.',
                  supportsEnds: ['caps'],
                },
                {
                  id: 'oneill-banded-v1',
                  label: "O'Neill Banded 3+3",
                  summary: 'Alternating land valleys and 3 glazed window bands.',
                  supportsEnds: ['caps'],
                },
              ],
              presets: [
                {
                  id: 'amber-hollow',
                  label: 'Classic Open Ringworld',
                  description: 'Open orbital Ringworld.',
                  generator: 'ring-v1',
                  ends: 'rim',
                  bands: 1,
                  radiusM: 41_721,
                  interiorDiameterM: 83_442,
                  widthM: 8_192,
                  circumferenceM: 262_144,
                  gravityG: 1.0,
                  rimSpeedMps: 639.7,
                  rotationPeriodS: 409.8,
                },
                {
                  id: 'island-three-banded',
                  label: "O'Neill Island Three (Banded 3+3 Windows)",
                  description: 'Classic O’Neill Island Three with 3+3 window bands.',
                  generator: 'oneill-banded-v1',
                  ends: 'caps',
                  bands: 6,
                  radiusM: 3_259.5,
                  interiorDiameterM: 6_519,
                  widthM: 32_000,
                  circumferenceM: 20_480,
                  gravityG: 1.0,
                  rimSpeedMps: 178.8,
                  rotationPeriodS: 114.5,
                },
              ],
            },
          },
        });
      }

      if (name === 'observe_surroundings') {
        return makeJsonResponse({
          jsonrpc: '2.0',
          id: body.id,
          result: {
            content: [{ type: 'text', text: '{}' }],
            structuredContent: {
              habitat: {
                ends: 'caps',
                bands: 6,
                generator: 'oneill-banded-v1',
                stripStatus: 'land',
              },
              surroundings: {
                pose: { pos: { ts0: 10, s: 10, u: 0, h: 12 } },
                env: { daylight: 0.9, gravityG: 1.0 },
              },
            },
          },
        });
      }

      if (name === 'list_nearby_landmarks') {
        return makeJsonResponse({
          jsonrpc: '2.0',
          id: body.id,
          result: {
            content: [{ type: 'text', text: '{}' }],
            structuredContent: {
              landmarks: [
                {
                  id: 'lm-overlook-1',
                  category: 'overlook',
                  subkind: 'solarium-ridge',
                  pos: { ts0: 11, s: 36, u: 0, h: 42 },
                  distM: 90,
                  bearingDeg: 0,
                  relBearingDeg: 0,
                  elevM: 42,
                  elevDeltaM: 30,
                  stripStatus: 'land',
                },
              ],
            },
          },
        });
      }

      if (name === 'plan_route') {
        return makeJsonResponse({
          jsonrpc: '2.0',
          id: body.id,
          result: {
            content: [{ type: 'text', text: '{}' }],
            structuredContent: {
              route: {
                totalDistanceM: 90,
                recommendedMode: 'walk',
                warnings: [],
              },
            },
          },
        });
      }

      if (name === 'move_to') {
        moveStep += 1;
        const heights = [28, 42, 35];
        const nextH = heights[moveStep - 1] ?? 35;
        const nextPos =
          moveStep === 1 ? { ts0: 10, s: 55, u: 0, h: nextH } : { ts0: 11, s: 36, u: 0, h: nextH };
        return makeJsonResponse({
          jsonrpc: '2.0',
          id: body.id,
          result: {
            content: [{ type: 'text', text: '{}' }],
            structuredContent: {
              move: {
                status: 'arrived',
                elapsedSimS: 5.5,
                distanceRemainingM: 0.2,
                finalPos: nextPos,
              },
            },
          },
        });
      }

      if (name === 'sample_local_grid') {
        // Real `AgentLocalGrid` wire format (`originHeightM`, `elevDeltaDm`, compact `surface` codes).
        const elevDeltaDm = Array.from({ length: 49 }, (_, idx) => (idx % 7) * 50);
        const surface = Array.from({ length: 49 }, (_, idx) =>
          idx < 7 ? 'W' : idx >= 42 ? 'I' : idx % 2 === 0 ? 'G' : 'R',
        ).join('');
        const walkable = Array.from({ length: 49 }, (_, idx) => (idx < 7 ? '0' : '1')).join('');
        return makeJsonResponse({
          jsonrpc: '2.0',
          id: body.id,
          result: {
            content: [{ type: 'text', text: '{}' }],
            structuredContent: {
              grid: {
                version: 1,
                size: 7,
                stepM: 12,
                originPos: { ts0: 10, s: 55, u: 0, h: 28 },
                yawDeg: 0,
                originHeightM: 10,
                elevDeltaDm,
                surface,
                walkable,
                overlays: [],
              },
            },
          },
        });
      }

      if (name === 'render_topo_card') {
        const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="240" height="160"></svg>';
        return makeJsonResponse({
          jsonrpc: '2.0',
          id: body.id,
          result: {
            content: [{ type: 'text', text: svg }],
            structuredContent: { svg },
          },
        });
      }

      if (name === 'submit_shared_edit') {
        if (opts.rejectSharedEdit) {
          return makeJsonResponse(
            {
              jsonrpc: '2.0',
              id: body.id,
              error: { code: -32003, message: opts.rejectSharedEdit },
            },
            403,
          );
        }
        return makeJsonResponse({
          jsonrpc: '2.0',
          id: body.id,
          result: {
            content: [{ type: 'text', text: '{}' }],
            structuredContent: {
              op: { seq: 17, entityId: String(args.entityId ?? 'beacon-1') },
            },
          },
        });
      }
    }

    return makeJsonResponse({ jsonrpc: '2.0', id: body.id ?? 1, result: {} });
  };

  return { url: 'https://arcward.test/mcp', calls, fetchFn };
}

describe('MCP Explorer autonomous expedition & generator comparison', () => {
  it('runs autonomous explore loop with terrain scan, ASCII topo map, landmark tracking, beacon, and md/json/text formats', async () => {
    const mock = createMockMcpFetch();
    const client = new ArcwardMcpClient({
      url: mock.url,
      agentId: 'agent:cli:scout-1',
      fetchFn: mock.fetchFn,
    });
    const journal = await runAutonomousExpedition(client, {
      ringKey: 'island-three-banded',
      steps: 2,
      leaveBeacon: true,
      renderCard: true,
    });

    assert.equal(journal.ringKey, 'island-three-banded');
    assert.equal(journal.worldMode, 'shared');
    assert.equal(journal.steps.length, 2);
    assert.deepEqual(journal.elevationProfile, {
      startM: 12,
      endM: 42,
      minM: 12,
      maxM: 42,
      totalClimbM: 30,
      totalDescentM: 0,
      samplesM: [12, 28, 42],
    });
    assert.deepEqual(journal.biomesVisited, ['grass', 'rock', 'snow', 'water']);
    assert.equal(journal.landmarksDiscovered[0]?.name, 'solarium-ridge');
    assert.equal(journal.landmarksDiscovered[0]?.distanceM, 90);
    assert.equal(journal.landmarksDiscovered[0]?.elevationM, 42);
    assert.deepEqual(journal.landmarksReached, ['solarium-ridge']);
    assert.equal(journal.steps[0]?.surface, 'grass');
    assert.ok(journal.asciiTopoMap?.includes('ASCII Topo (7x7'));
    assert.ok(journal.asciiTopoMap?.includes('h=10.0..40.0m'));
    assert.ok(journal.asciiTopoMap?.includes('A'));
    assert.ok(journal.asciiTopoMap?.includes('~'));
    assert.equal(journal.beacon.placed, true);
    assert.equal(journal.beacon.toolUsed, 'submit_shared_edit');
    assert.equal(journal.beacon.seq, 17);

    const editCall = mock.calls.find((c) => c.toolName === 'submit_shared_edit');
    assert.equal(editCall?.toolArgs?.worldPath, '/w/island-three-banded');
    assert.equal(editCall?.agentHeader, 'agent:cli:scout-1');

    const md = formatExpeditionJournal(journal, 'md');
    assert.match(md, /# Arcward Expedition Journal — `\/w\/island-three-banded`/);
    assert.match(md, /solarium-ridge/);
    assert.match(md, /## Local Topographic Map/);
    assert.match(md, /submit_shared_edit/);

    const text = formatExpeditionJournal(journal, 'text');
    assert.match(text, /Biomes visited: grass, rock, snow, water/);
    assert.match(text, /Beacon: placed via submit_shared_edit/);

    const parsedJson = JSON.parse(formatExpeditionJournal(journal, 'json')) as {
      ringKey: string;
      beacon: { placed: boolean };
    };
    assert.equal(parsedJson.ringKey, 'island-three-banded');
    assert.equal(parsedJson.beacon.placed, true);
  });

  it('handles beacon errors and private worlds gracefully without aborting the expedition', async () => {
    const mock = createMockMcpFetch({ rejectSharedEdit: 'protected spawn zone' });
    const client = new ArcwardMcpClient({
      url: mock.url,
      agentId: 'agent:cli:scout-2',
      fetchFn: mock.fetchFn,
    });
    const sharedFail = await runAutonomousExpedition(client, {
      ringKey: 'amber-hollow',
      steps: 1,
      worldMode: 'shared',
      leaveBeacon: true,
    });
    assert.equal(sharedFail.beacon.requested, true);
    assert.equal(sharedFail.beacon.placed, false);
    assert.match(sharedFail.beacon.reason ?? '', /protected spawn zone/);

    const privateSkip = await runAutonomousExpedition(client, {
      ringKey: 'amber-hollow',
      steps: 1,
      worldMode: 'private',
      leaveBeacon: true,
    });
    assert.equal(privateSkip.beacon.placed, false);
    assert.match(privateSkip.beacon.reason ?? '', /shared world mode/);
  });

  it('runs compare-generators end-to-end and formats comparison table + JSON via executeCli', async () => {
    const mock = createMockMcpFetch();
    const client = new ArcwardMcpClient({
      url: mock.url,
      agentId: 'agent:cli:inspector',
      fetchFn: mock.fetchFn,
    });
    const report = await compareWorldGenerators(client);

    assert.equal(report.generators.length, 3);
    assert.equal(report.generators[0]?.supportsRing, true);
    assert.equal(report.generators[0]?.supportsOneill, false);
    assert.equal(report.generators[2]?.supportsOneill, true);
    assert.equal(report.generators[2]?.supportsBanded, true);
    assert.equal(report.presets.length, 2);

    const table = formatGeneratorComparison(report, false);
    assert.match(table, /ring-v1/);
    assert.match(table, /oneill-banded-v1/);
    assert.match(table, /island-three-banded/);

    const jsonText = formatGeneratorComparison(report, true);
    const parsed = JSON.parse(jsonText) as { generators: unknown[]; presets: unknown[] };
    assert.equal(parsed.generators.length, 3);
    assert.equal(parsed.presets.length, 2);

    const cliRes = await executeCli(
      parseCliArgs(['compare-generators', '--url', mock.url], {}),
      mock.fetchFn,
    );
    assert.match(cliRes.output, /Arcward World Generators/);
    assert.match(cliRes.output, /oneill-banded-v1/);

    const exploreCliRes = await executeCli(
      parseCliArgs(
        [
          'explore',
          '--url',
          mock.url,
          '--ring',
          'island-three-banded',
          '--agent',
          'scout-1',
          '--steps',
          '1',
          '--format',
          'md',
        ],
        {},
      ),
      mock.fetchFn,
    );
    assert.match(exploreCliRes.output, /# Arcward Expedition Journal/);
  });

  it('parses explore and compare-generators subcommands, short agent slugs, and validates flags', () => {
    assert.equal(normalizeAgentArg('scout-1'), 'agent:cli:scout-1');
    assert.equal(normalizeAgentArg('agent:claude:alpha'), 'agent:claude:alpha');
    assert.throws(() => normalizeAgentArg('bad agent name'), RangeError);

    const exploreCfg = parseCliArgs(
      [
        'explore',
        '--url',
        'http://127.0.0.1:8787/mcp',
        '--ring',
        'island-three-banded',
        '--agent',
        'scout-1',
        '--steps',
        '4',
        '--leave-beacon',
        '--format',
        'md',
        '--generator',
        'oneill-banded-v1',
        '--ends',
        'caps',
        '--bands',
        '6',
      ],
      {},
    );
    assert.equal(exploreCfg.command, 'explore');
    assert.equal(exploreCfg.agentId, 'agent:cli:scout-1');
    assert.equal(exploreCfg.leaveBeacon, true);
    assert.equal(exploreCfg.worldMode, 'shared');
    assert.equal(exploreCfg.format, 'md');
    assert.equal(exploreCfg.generator, 'oneill-banded-v1');
    assert.equal(exploreCfg.ends, 'caps');
    assert.equal(exploreCfg.bands, 6);

    const cmpCfg = parseCliArgs(
      ['compare-generators', '--url', 'https://arcward.app/mcp', '--json'],
      {},
    );
    assert.equal(cmpCfg.command, 'compare-generators');
    assert.equal(cmpCfg.jsonOutput, true);

    assert.throws(() => parseCliArgs(['explore', '--format', 'xml'], {}), RangeError);
    assert.throws(() => parseCliArgs(['explore', '--ends', 'torus'], {}), RangeError);
    assert.throws(() => parseCliArgs(['explore', '--bands', '99'], {}), RangeError);
  });
});
