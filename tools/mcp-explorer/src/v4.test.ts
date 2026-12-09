import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { executeCli, parseCliArgs } from './cli.ts';
import { ArcwardMcpClient } from './client.ts';
import { runAutonomousExpedition } from './expedition.ts';
import {
  fetchGeneratorPreview,
  fetchHabitatProfile,
  formatGeneratorPreview,
  formatHabitatProfile,
} from './v4.ts';

function makeJsonResponse(payload: unknown, status = 200): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

function createV4MockFetch() {
  const calls: { toolName: string; args: Record<string, unknown> }[] = [];
  const fetchFn: typeof fetch = async (_input, init) => {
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
      return makeJsonResponse({
        jsonrpc: '2.0',
        id: body.id,
        result: {
          protocolVersion: '2025-03-26',
          capabilities: { tools: { listChanged: false } },
          serverInfo: { name: 'arcward-remote-mcp', version: '0.4.0' },
        },
      });
    }
    if (body.method === 'tools/list') {
      return makeJsonResponse({
        jsonrpc: '2.0',
        id: body.id,
        result: {
          tools: [
            'observe_surroundings',
            'plan_route',
            'move_to',
            'get_habitat_profile',
            'preview_world_generator',
          ].map((name) => ({ name, description: name, inputSchema: {} })),
        },
      });
    }
    if (body.method === 'tools/call') {
      const name = body.params?.name ?? '';
      const args = body.params?.arguments ?? {};
      calls.push({ toolName: name, args });

      if (name === 'get_habitat_profile') {
        return makeJsonResponse({
          jsonrpc: '2.0',
          id: body.id,
          result: {
            content: [{ type: 'text', text: '{}' }],
            structuredContent: {
              ringKey: args.ringKey,
              canonicalRingKey: args.ringKey,
              profile: {
                name: 'island-three-banded',
                ringClass: 'small',
                condition: 'pristine',
                ends: 'caps',
                bands: 6,
                generator: 'oneill-banded-v1',
                isCylinder: true,
                radiusM: 3259.5,
                interiorDiameterM: 6519,
                widthM: 32000,
                circumferenceM: 20480,
                rimWallHeightM: 0,
                surfaceGravityG: 1,
                surfaceGravityMps2: 9.807,
                rimSpeedMps: 178.8,
                spinPeriodS: 114.5,
                dayLengthS: 86400,
                lightKind: 'artificial',
                atmosphereDensity: 1,
                atmosphereHaze: 0.25,
                gravityProfile: [
                  { altitudeM: 0, gravityG: 1, gravityMps2: 9.807, effectiveWeightPct: 100 },
                  { altitudeM: 500, gravityG: 0.847, gravityMps2: 8.302, effectiveWeightPct: 84.7 },
                  { altitudeM: 1500, gravityG: 0.54, gravityMps2: 5.294, effectiveWeightPct: 54 },
                  { altitudeM: 2933.5, gravityG: 0.1, gravityMps2: 0.981, effectiveWeightPct: 10 },
                ],
                coriolis: {
                  omegaRadPerS: 0.05485,
                  at10MpsMps2: 1.097,
                  at100MpsMps2: 10.97,
                  at10MpsG: 0.11186,
                  at100MpsG: 1.1186,
                },
                optionBStrips: {
                  stripCount: 6,
                  landStripCount: 3,
                  windowStripCount: 3,
                  stripWidthM: 3413.3,
                  stripArcDeg: 60,
                  currentStripStatus: 'land',
                  currentStripIndex: 0,
                  mirrorAngleDeg: 45,
                },
              },
            },
          },
        });
      }

      if (name === 'preview_world_generator') {
        return makeJsonResponse({
          jsonrpc: '2.0',
          id: body.id,
          result: {
            content: [{ type: 'text', text: '{}' }],
            structuredContent: {
              generator: {
                id: String(args.generator ?? 'oneill-banded-v1'),
                label: "O'Neill Banded 3+3",
                summary: '3 land valleys + 3 glazed window strips.',
                supportsEnds: ['caps'],
                supportsBanded: true,
              },
              ringKey: String(args.seed ?? 'island-three'),
              ends: String(args.ends ?? 'caps'),
              bands: Number(args.bands ?? 6),
              spec: {
                radiusM: 3259.5,
                interiorDiameterM: 6519,
                widthM: 32000,
                circumferenceM: 20480,
                gravityG: 1,
              },
              terrainPreview: {
                sampleCount: 64,
                minElevationM: -45.2,
                maxElevationM: 280.4,
                meanElevationM: 62.1,
                oceanFraction: 0.25,
              },
              launchUrl:
                'https://arcward.app/r/island-three-demo?ends=caps&bands=6&gen=oneill-banded-v1&flags=living-explore%2Coneill-cylinder',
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
              surroundings: { pose: { pos: { ts0: 51, s: 36, u: 0, h: 10 } } },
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
                reroutedAroundWindowStrip: Boolean(args.avoidWindowStrips),
                detouredWaypointCount: args.avoidWindowStrips ? 3 : 0,
                warnings: [],
              },
            },
          },
        });
      }

      if (name === 'move_to') {
        return makeJsonResponse({
          jsonrpc: '2.0',
          id: body.id,
          result: {
            content: [{ type: 'text', text: '{}' }],
            structuredContent: {
              move: {
                status: 'arrived',
                elapsedSimS: 4.5,
                distanceRemainingM: 0,
                finalPos: { ts0: 52, s: 10, u: 0, h: 12 },
              },
            },
          },
        });
      }
    }

    return makeJsonResponse({ jsonrpc: '2.0', id: body.id ?? 1, result: {} });
  };
  return { url: 'https://arcward.test/mcp', calls, fetchFn };
}

describe('MCP Explorer v4 parity (habitat-profile, preview-generator, --avoid-windows)', () => {
  it('runs habitat-profile CLI and formats g(h), Coriolis, spin period, and Option B strips', async () => {
    const mock = createV4MockFetch();
    const client = new ArcwardMcpClient({ url: mock.url, fetchFn: mock.fetchFn });
    const report = await fetchHabitatProfile(client, {
      ringKey: 'island-three-banded',
      ends: 'caps',
      bands: 6,
    });

    assert.equal(report.profile.isCylinder, true);
    assert.equal(report.profile.gravityProfile.length, 4);
    assert.equal(report.profile.optionBStrips?.stripArcDeg, 60);

    const text = formatHabitatProfile(report, false);
    assert.match(text, /O'Neill Cylinder/);
    assert.match(text, /T_spin=114\.5s/);
    assert.match(text, /3 land \+ 3 glass windows/);
    assert.match(text, /Centrifugal Gravity Profile g\(h\)/);

    const json = JSON.parse(formatHabitatProfile(report, true)) as {
      profile: { spinPeriodS: number };
    };
    assert.equal(json.profile.spinPeriodS, 114.5);

    const cliOut = await executeCli(
      parseCliArgs(
        [
          'habitat-profile',
          '--url',
          mock.url,
          '--ring',
          'island-three-banded',
          '--ends',
          'caps',
          '--bands',
          '6',
        ],
        {},
      ),
      mock.fetchFn,
    );
    assert.match(cliOut.output, /Arcward Habitat Astrophysics Profile/);
  });

  it('runs preview-generator CLI and formats elevation stats + launch URL', async () => {
    const mock = createV4MockFetch();
    const client = new ArcwardMcpClient({ url: mock.url, fetchFn: mock.fetchFn });
    const preview = await fetchGeneratorPreview(client, {
      generator: 'oneill-banded-v1',
      seed: 'island-three-demo',
      ends: 'caps',
      bands: 6,
    });

    assert.equal(preview.generator.supportsBanded, true);
    assert.equal(preview.terrainPreview.sampleCount, 64);
    assert.match(preview.launchUrl, /gen=oneill-banded-v1/);

    const text = formatGeneratorPreview(preview, false);
    assert.match(text, /ocean=25\.0%/);
    assert.match(text, /Launch URL: https:\/\/arcward\.app\/r\/island-three-demo/);

    const cliOut = await executeCli(
      parseCliArgs(
        [
          'preview-generator',
          '--url',
          mock.url,
          '--generator',
          'oneill-banded-v1',
          '--seed',
          'island-three-demo',
          '--ends',
          'caps',
          '--bands',
          '6',
        ],
        {},
      ),
      mock.fetchFn,
    );
    assert.match(cliOut.output, /Arcward World Generator Preview — oneill-banded-v1/);

    assert.throws(() => parseCliArgs(['preview-generator', '--url', mock.url], {}), RangeError);
  });

  it('forwards explore --avoid-windows as avoidWindowStrips: true to plan_route', async () => {
    const mock = createV4MockFetch();
    const cfg = parseCliArgs(
      [
        'explore',
        '--url',
        mock.url,
        '--ring',
        'island-three-banded',
        '--steps',
        '1',
        '--avoid-windows',
      ],
      {},
    );
    assert.equal(cfg.avoidWindowStrips, true);

    const res = await executeCli(cfg, mock.fetchFn);
    const routeCall = mock.calls.find((c) => c.toolName === 'plan_route');
    assert.equal(routeCall?.args.avoidWindowStrips, true);
    assert.match(res.output, /detoured=3 window waypoints/);

    const client = new ArcwardMcpClient({ url: mock.url, fetchFn: mock.fetchFn });
    const direct = await runAutonomousExpedition(client, {
      ringKey: 'island-three-banded',
      steps: 1,
      avoidWindowStrips: true,
    });
    assert.equal(direct.plannedRoute?.reroutedAroundWindowStrip, true);
  });
});
