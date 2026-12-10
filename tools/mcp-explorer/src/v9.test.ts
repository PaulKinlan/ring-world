import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { executeCli, parseCliArgs } from './cli.ts';
import {
  type ActiveSharedWorldsReport,
  formatActiveSharedWorlds,
  formatOrbitalLaunch,
  formatTransitAndCaves,
  type OrbitalLaunchReport,
  type TransitAndCavesReport,
} from './v9.ts';

interface CapturedRpc {
  readonly method: string;
  readonly params?: Record<string, unknown>;
}

function createMockV9Fetch(
  captured: CapturedRpc[],
  opts: { readonly badTransitJson?: boolean } = {},
): typeof fetch {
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
        serverInfo: { name: 'arcward-remote-mcp', version: '9.0.0' },
      });
    }

    if (rpc.method === 'resources/read') {
      const uri = String(rpc.params?.uri ?? '');
      if (opts.badTransitJson) {
        return ok({ contents: [{ uri, mimeType: 'application/json', text: '{broken' }] });
      }
      const isBanded = uri.includes('island-three-banded');
      const payload = {
        ringKey: isBanded ? 'island-three-banded' : 'amber-hollow',
        canonicalRingKey: isBanded ? 'island-three-banded' : 'amber-hollow',
        generatorId: isBanded ? 'oneill-banded-v1' : 'ring-v1',
        registeredGeneratorsCount: 24,
        habitatClass: isBanded ? 'Island Three' : 'Ringworld',
        ends: isBanded ? 'caps' : 'rim',
        bands: isBanded ? 6 : 1,
        normalizedBandPairs: isBanded ? 3 : 0,
        optionBSafe: true,
        transitSummary: {
          rowCount: 3,
          hasRimLines: !isBanded,
          cellsS: 16,
          hubCount: 2,
          hubs: [
            {
              id: 'st:0:0',
              kind: 'surface-hub',
              accessibleFromSurface: true,
              lineIds: [1, 10],
              pos: { ts0: 4, s: 12, u: 0, h: 48 },
              safeApproachPos: { ts0: 4, s: 12, u: 0, h: 48 },
              stripKind: isBanded ? 'land' : 'continuous',
            },
            {
              id: 'st:1:0',
              kind: 'rim-terminal',
              accessibleFromSurface: true,
              lineIds: [2],
              pos: { ts0: 28, s: 5, u: 1200, h: 64 },
              safeApproachPos: { ts0: 28, s: 5, u: 1200, h: 64 },
              stripKind: isBanded ? 'land' : 'continuous',
            },
          ],
        },
        caveSummary: {
          totalDiscovered: 2,
          starwellCount: 1,
          entrances: [
            {
              id: 701,
              kind: 'starwell',
              theme: 'undercroft',
              pos: { ts0: 12, s: 22, u: -180, h: 35 },
              radiusM: 28,
              depthM: 140,
              stripKind: isBanded ? 'land' : 'continuous',
            },
            {
              id: 702,
              kind: 'sinkhole',
              theme: 'root-hall',
              pos: { ts0: 18, s: 9, u: 240, h: 52 },
              radiusM: 14,
              depthM: 65,
              stripKind: isBanded ? 'land' : 'continuous',
            },
          ],
        },
        shareUrl: `https://arcward.app/r/${isBanded ? 'island-three-banded' : 'amber-hollow'}?flags=transit,underground-caves,caves-lighting,starwell-beams`,
      };
      return ok({
        contents: [{ uri, mimeType: 'application/json', text: JSON.stringify(payload) }],
      });
    }

    if (rpc.method === 'tools/call') {
      const name = String(rpc.params?.name ?? '');
      const args = (rpc.params?.arguments ?? {}) as Record<string, unknown>;

      if (name === 'plan_orbital_launch') {
        const ringKey = typeof args.ringKey === 'string' ? args.ringKey : 'amber-hollow';
        const ends = args.ends === 'caps' ? 'caps' : 'rim';
        const bands = typeof args.bands === 'number' ? args.bands : ends === 'caps' ? 6 : 1;
        const targetRingKey = typeof args.targetRingKey === 'string' ? args.targetRingKey : null;
        return ok({
          content: [{ type: 'text', text: '{}' }],
          structuredContent: {
            ringKey,
            canonicalRingKey: ringKey,
            habitatClass: ends === 'caps' ? 'Island Three' : 'Ringworld',
            generatorId: ends === 'caps' ? 'oneill-banded-v1' : 'ring-v1',
            ends,
            bands,
            normalizedBandPairs: ends === 'caps' && bands >= 2 ? 3 : 0,
            isCylinder: ends === 'caps',
            optionBSafe: true,
            registeredGeneratorsCount: 24,
            port: {
              id: 'port-0',
              name: ends === 'caps' ? 'Helios Axial Dock' : 'Northgate Gantry',
              index: 0,
              rimSide: 'north',
              dockingType: ends === 'caps' ? 'axial-endcap-hub' : 'rim-wall-gantry',
              hasBuildersGate: true,
              pos: { ts0: 0, s: 20, u: 16000, h: ends === 'caps' ? 2400 : 82000 },
              dockPos: { ts0: 0, s: 20, u: 15800, h: ends === 'caps' ? 2400 : 80000 },
              sNorm: 0.25,
              spinSpeedMps: 185.5,
              conditionFactor: 1,
              distanceFromProbeM: 4200,
              stripKind: ends === 'caps' ? 'land' : 'continuous',
            },
            allPortsCount: 6,
            launchAzimuthDeg: ends === 'caps' ? 90 : 0,
            solarMirrors: {
              mirrorCount: ends === 'caps' && bands >= 2 ? 3 : 0,
              mirrorTiltDeg: ends === 'caps' && bands >= 2 ? 45 : 0,
              mirrorDeploy: ends === 'caps' && bands >= 2 ? 1 : 0,
            },
            buildersJumpGate: {
              bearingDeg: 90,
              elevationDeg: 0,
              targetRingKey,
              availableAtNearestPort: true,
            },
            shareUrl: `https://arcward.app/r/${ringKey}?flags=system-space,builders-gate,rim-launch-plumes,orbital-relays`,
          },
        });
      }

      if (name === 'list_active_shared_worlds') {
        const allowFb = args.includeCuratedFallback !== false;
        const worlds = allowFb
          ? [
              {
                ringKey: 'amber-hollow',
                joinUrl: 'https://arcward.app/w/amber-hollow?flags=shared-edits,live-presence',
                source: 'live-d1',
                habitatClass: 'Ringworld',
                ends: 'rim',
                bands: 1,
                normalizedBandPairs: 0,
                optionBSafe: true,
                totalOps: 7,
                humanOps: 4,
                agentOps: 3,
                lastActivityMs: 1_765_000_000_000,
                recentSummary: 'Placed alloy beacon on rim crest',
              },
              {
                ringKey: 'island-three-banded',
                joinUrl:
                  'https://arcward.app/w/island-three-banded?flags=shared-edits,live-presence',
                source: 'live-d1',
                habitatClass: 'Island Three',
                ends: 'caps',
                bands: 6,
                normalizedBandPairs: 3,
                optionBSafe: true,
                totalOps: 3,
                humanOps: 1,
                agentOps: 2,
                lastActivityMs: 1_765_000_001_000,
                recentSummary: 'Surveyed Land Strip 1/3 seam',
              },
            ]
          : [];
        return ok({
          content: [{ type: 'text', text: '{}' }],
          structuredContent: {
            source: 'live-d1',
            totalWorlds: worlds.length,
            registeredGeneratorsCount: 24,
            worlds,
          },
        });
      }
    }

    return ok({});
  }) as typeof fetch;
}

describe('parseCliArgs (launch, worlds & transit-caves)', () => {
  it('parses launch, worlds, and transit-caves flags accurately', () => {
    const lCfg = parseCliArgs(
      [
        'launch',
        '--url',
        'https://arcward.app/mcp',
        '--ring',
        'island-three-banded',
        '--ends',
        'caps',
        '--bands',
        '6',
        '--target',
        'amber-hollow',
      ],
      {},
    );
    assert.equal(lCfg.command, 'launch');
    assert.equal(lCfg.ringKey, 'island-three-banded');
    assert.equal(lCfg.launchEnds, 'caps');
    assert.equal(lCfg.bands, 6);
    assert.equal(lCfg.targetRingKey, 'amber-hollow');

    const wCfg = parseCliArgs(['worlds', '--limit', '12', '--no-fallback', '--json'], {});
    assert.equal(wCfg.command, 'worlds');
    assert.equal(wCfg.limit, 12);
    assert.equal(wCfg.includeCuratedFallback, false);
    assert.equal(wCfg.jsonOutput, true);

    const tcCfg = parseCliArgs(['transit-caves', '--ring', 'amber-hollow'], {});
    assert.equal(tcCfg.command, 'transit-caves');
    assert.equal(tcCfg.ringKey, 'amber-hollow');
  });

  it('rejects traversal/colon ring keys and out-of-range worlds --limit', () => {
    assert.throws(() => parseCliArgs(['launch', '--ring', '../evil'], {}), /canonical ring key/);
    assert.throws(
      () => parseCliArgs(['launch', '--ring', 'amber-hollow', '--target', 'bad:colon'], {}),
      /canonical ring key/,
    );
    assert.throws(
      () => parseCliArgs(['transit-caves', '--ring', 'bad..ring'], {}),
      /canonical ring key/,
    );
    assert.throws(() => parseCliArgs(['worlds', '--limit', '31'], {}), /--limit for worlds/);
  });
});

describe('executeCli (launch, worlds & transit-caves)', () => {
  it('invokes plan_orbital_launch and formats text & JSON', async () => {
    const captured: CapturedRpc[] = [];
    const cfg = parseCliArgs(
      [
        'launch',
        '--url',
        'https://arcward.app/mcp',
        '--ring',
        'island-three-banded',
        '--ends',
        'caps',
        '--bands',
        '6',
        '--target',
        'amber-hollow',
      ],
      {},
    );
    const res = await executeCli(cfg, createMockV9Fetch(captured));
    const call = captured.find(
      (c) => c.method === 'tools/call' && c.params?.name === 'plan_orbital_launch',
    );
    assert.deepEqual(call?.params?.arguments, {
      ringKey: 'island-three-banded',
      ends: 'caps',
      bands: 6,
      targetRingKey: 'amber-hollow',
    });
    assert.match(res.output, /Arcward M6 Orbital Launch Plan — island-three-banded/);
    assert.match(res.output, /3L\+3W/);
    assert.match(res.output, /Helios Axial Dock/);
    assert.match(res.output, /Solar Mirrors: 3/);
    assert.match(res.output, /target=amber-hollow/);

    const jsonRes = await executeCli(
      parseCliArgs(['launch', '--ring', 'amber-hollow', '--json'], {}),
      createMockV9Fetch([]),
    );
    const parsed = JSON.parse(jsonRes.output) as OrbitalLaunchReport;
    assert.ok(parsed.registeredGeneratorsCount >= 22);
    assert.equal(parsed.optionBSafe, true);
    assert.match(formatOrbitalLaunch(parsed, false), /Share URL:/);
  });

  it('invokes list_active_shared_worlds and formats /w/ table & JSON', async () => {
    const captured: CapturedRpc[] = [];
    const res = await executeCli(
      parseCliArgs(['worlds', '--url', 'https://arcward.app/mcp', '--limit', '10'], {}),
      createMockV9Fetch(captured),
    );
    const call = captured.find(
      (c) => c.method === 'tools/call' && c.params?.name === 'list_active_shared_worlds',
    );
    assert.deepEqual(call?.params?.arguments, {
      limit: 10,
      includeCuratedFallback: true,
    });
    assert.match(res.output, /Arcward Active Shared Worlds \(\/w\/\)/);
    assert.match(
      res.output,
      /https:\/\/arcward\.app\/w\/amber-hollow\?flags=shared-edits,live-presence/,
    );
    assert.match(res.output, /island-three-banded/);

    const emptyRes = await executeCli(
      parseCliArgs(['worlds', '--no-fallback', '--json'], {}),
      createMockV9Fetch([]),
    );
    const parsed = JSON.parse(emptyRes.output) as ActiveSharedWorldsReport;
    assert.equal(parsed.worlds.length, 0);
    assert.match(formatActiveSharedWorlds(parsed, false), /No active shared worlds found/);
  });

  it('reads arcward://world/{ringKey}/transit-and-caves and formats hubs, caves & JSON', async () => {
    const captured: CapturedRpc[] = [];
    const res = await executeCli(
      parseCliArgs(
        ['transit-caves', '--url', 'https://arcward.app/mcp', '--ring', 'island-three-banded'],
        {},
      ),
      createMockV9Fetch(captured),
    );
    const readCall = captured.find((c) => c.method === 'resources/read');
    assert.equal(readCall?.params?.uri, 'arcward://world/island-three-banded/transit-and-caves');
    assert.match(res.output, /Arcward Transit & Caves Digest — island-three-banded/);
    assert.match(res.output, /3L\+3W/);
    assert.match(res.output, /Hub st:0:0/);
    assert.match(res.output, /Cave #701 \(starwell\/undercroft\)/);

    const jsonRes = await executeCli(
      parseCliArgs(['transit-caves', '--ring', 'amber-hollow', '--json'], {}),
      createMockV9Fetch([]),
    );
    const parsed = JSON.parse(jsonRes.output) as TransitAndCavesReport;
    assert.ok(parsed.registeredGeneratorsCount >= 22);
    assert.equal(parsed.optionBSafe, true);
    assert.equal(parsed.transitSummary.hubs.length, 2);
    assert.equal(parsed.caveSummary.entrances.length, 2);
    assert.match(formatTransitAndCaves(parsed, false), /Share URL:/);

    await assert.rejects(
      () =>
        executeCli(
          parseCliArgs(['transit-caves', '--ring', 'amber-hollow'], {}),
          createMockV9Fetch([], { badTransitJson: true }),
        ),
      /not valid JSON/,
    );
  });
});
