import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { executeCli, parseCliArgs } from './cli.ts';
import {
  formatLandmarkVista,
  formatTerrainProfile,
  type LandmarkVistaReport,
  type TerrainProfileReport,
} from './v8.ts';

interface CapturedRpc {
  readonly method: string;
  readonly params?: Record<string, unknown>;
}

function createMockV8Fetch(
  captured: CapturedRpc[],
  opts: { readonly badProfileJson?: boolean; readonly vistaCountOverride?: number } = {},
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
        serverInfo: { name: 'arcward-remote-mcp', version: '8.0.0' },
      });
    }

    if (rpc.method === 'resources/read') {
      const uri = String(rpc.params?.uri ?? '');
      if (opts.badProfileJson) {
        return ok({
          contents: [{ uri, mimeType: 'application/json', text: '{not-valid-json' }],
        });
      }
      const isBanded = uri.includes('island-three-banded');
      const payload = {
        ringKey: isBanded ? 'island-three-banded' : 'amber-hollow',
        canonicalRingKey: isBanded ? 'island-three-banded' : 'amber-hollow',
        generatorId: isBanded ? 'oneill-banded-v1' : 'ring-v1',
        generatorLabel: isBanded ? "O'Neill Banded Cylinder" : 'Classic Ringworld',
        registeredGeneratorsCount: 22,
        habitatClass: isBanded ? 'Island Three' : 'Ringworld',
        ends: isBanded ? 'caps' : 'rim',
        bands: isBanded ? 6 : 1,
        normalizedBandPairs: isBanded ? 3 : 0,
        isCylinder: isBanded,
        dimensions: {
          radiusM: isBanded ? 3_200 : 10_000,
          interiorDiameterM: isBanded ? 6_400 : 20_000,
          widthM: isBanded ? 32_000 : 8_000,
          circumferenceM: isBanded ? 20_106.2 : 62_831.9,
        },
        elevationStats: {
          minM: -32.5,
          maxM: 412.8,
          meanM: 84.2,
          reliefM: 445.3,
          oceanFractionPct: 28.3,
          landFractionPct: 71.7,
          sampleCount: 60,
        },
        highestPeak: {
          groundM: 412.8,
          pos: { ts0: 42, s: 18.5, u: -420.0, h: 412.8 },
          sM: 2_706.5,
          uM: -420.0,
          stripKind: isBanded ? 'land' : 'continuous',
        },
        optionBStrips: isBanded
          ? {
              isOptionB: true,
              stripCount: 6,
              landStrips: 3,
              windowStrips: 3,
              stripWidthM: 3_351.0,
            }
          : {
              isOptionB: false,
              stripCount: 0,
              landStrips: 0,
              windowStrips: 0,
              stripWidthM: 0,
            },
        crossSection: Array.from({ length: 12 }, (_, i) => ({
          index: i + 1,
          sFrac: Math.round(((i + 0.5) / 12) * 1_000) / 1_000,
          sM: i * 1_675.5,
          minM: -20 + i * 5,
          meanM: 40 + i * 18,
          maxM: 120 + i * 24,
          stripKind: isBanded ? (i % 2 === 0 ? 'land' : 'window') : 'continuous',
        })),
        recommendedRenderFlags: isBanded
          ? ['living-explore', 'oneill-cylinder', 'oneill-mirror-glint']
          : ['living-explore', 'arch-earthshine'],
        shareUrl: isBanded
          ? 'https://arcward.app/r/island-three-banded?ends=caps&bands=6&gen=oneill-banded-v1'
          : 'https://arcward.app/r/amber-hollow?flags=living-explore,arch-earthshine',
      };
      return ok({
        contents: [
          {
            uri,
            mimeType: 'application/json',
            text: JSON.stringify(payload),
          },
        ],
      });
    }

    if (rpc.method === 'tools/call') {
      const name = String(rpc.params?.name ?? '');
      const args = (rpc.params?.arguments ?? {}) as Record<string, unknown>;

      if (name === 'find_landmark_vista') {
        const count = opts.vistaCountOverride ?? (typeof args.count === 'number' ? args.count : 3);
        const feature = typeof args.feature === 'string' ? args.feature : 'peak';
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
            requestedFeature: feature,
            optionBSafe: true,
            registeredGeneratorsCount: 22,
            vistas: Array.from({ length: count }, (_, i) => ({
              rank: i + 1,
              label: `Vista ${i + 1}: Option B Seam Overlook${ends === 'caps' ? ` · Land Strip ${(i % 3) + 1}/3` : ''}`,
              feature,
              pos: { ts0: 10 + i * 25, s: 14.2, u: i * 120, h: 185 + i * 20 },
              lookHeadingDeg: (i * 90 + 45) % 360,
              groundM: 120 + i * 15,
              cameraAltM: 185 + i * 20,
              localReliefM: 210 - i * 12,
              stripKind: ends === 'caps' ? 'land' : 'continuous',
              shareUrl: `https://arcward.app/r/${ringKey}?ends=${ends}&vista=${i + 1}`,
            })),
            shareUrl: `https://arcward.app/r/${ringKey}?ends=${ends}&gen=${generatorId}`,
          },
        });
      }

      if (name === 'observe_surroundings') {
        return ok({
          content: [{ type: 'text', text: '{}' }],
          structuredContent: {
            habitat: { stripStatus: args.ends === 'caps' ? 'land' : 'continuous' },
            radar: [{ id: 'lm-1' }, { id: 'lm-2' }, { id: 'lm-3' }],
          },
        });
      }
    }

    return ok({});
  }) as typeof fetch;
}

describe('parseCliArgs (vista & profile)', () => {
  it('parses vista and profile flags accurately including --jump with & without explicit rank', () => {
    const vCfg = parseCliArgs(
      [
        'vista',
        '--url',
        'https://arcward.app/mcp',
        '--ring',
        'island-three-banded',
        '--generator',
        'oneill-banded-v1',
        '--feature',
        'option-b-seam',
        '--count',
        '4',
        '--ends',
        'caps',
        '--bands',
        '6',
        '--jump',
        '2',
        '--world-mode',
        'shared',
      ],
      {},
    );
    assert.equal(vCfg.command, 'vista');
    assert.equal(vCfg.ringKey, 'island-three-banded');
    assert.equal(vCfg.generator, 'oneill-banded-v1');
    assert.equal(vCfg.vistaFeature, 'option-b-seam');
    assert.equal(vCfg.vistaCount, 4);
    assert.equal(vCfg.vistaEnds, 'caps');
    assert.equal(vCfg.bands, 6);
    assert.equal(vCfg.jumpRank, 2);
    assert.equal(vCfg.worldMode, 'shared');

    const defaultJumpAtEnd = parseCliArgs(['vista', '--feature', 'ridge', '--jump'], {});
    assert.equal(defaultJumpAtEnd.jumpRank, 1);

    const defaultJumpBeforeFlag = parseCliArgs(['vista', '--jump', '--json', '--ends', 'open'], {});
    assert.equal(defaultJumpBeforeFlag.jumpRank, 1);
    assert.equal(defaultJumpBeforeFlag.jsonOutput, true);
    assert.equal(defaultJumpBeforeFlag.vistaEnds, 'open');

    const pCfg = parseCliArgs(['profile', '--ring', 'island-three-banded', '--json'], {});
    assert.equal(pCfg.command, 'profile');
    assert.equal(pCfg.ringKey, 'island-three-banded');
    assert.equal(pCfg.jsonOutput, true);
  });

  it('rejects invalid --feature, out-of-range --count, and invalid --jump', () => {
    assert.throws(() => parseCliArgs(['vista', '--feature', 'crater'], {}), /--feature must be/);
    assert.throws(() => parseCliArgs(['vista', '--count', '0'], {}), /--count must be/);
    assert.throws(() => parseCliArgs(['vista', '--count', '6'], {}), /--count must be/);
    assert.throws(() => parseCliArgs(['vista', '--jump', '0'], {}), /--jump must be/);
    assert.throws(() => parseCliArgs(['vista', '--jump', '6'], {}), /--jump must be/);
    assert.throws(
      () => parseCliArgs(['vista', '--count', '2', '--jump', '3'], {}),
      /--jump rank cannot exceed --count/,
    );
  });
});

describe('executeCli (vista & profile)', () => {
  it('invokes find_landmark_vista, supports --jump via observe_surroundings, and formats text & JSON', async () => {
    const captured: CapturedRpc[] = [];
    const cfg = parseCliArgs(
      [
        'vista',
        '--url',
        'https://arcward.app/mcp',
        '--ring',
        'island-three-banded',
        '--generator',
        'oneill-banded-v1',
        '--feature',
        'option-b-seam',
        '--count',
        '3',
        '--ends',
        'caps',
        '--bands',
        '6',
        '--jump',
        '2',
        '--world-mode',
        'shared',
      ],
      {},
    );
    const res = await executeCli(cfg, createMockV8Fetch(captured));

    const vistaCall = captured.find(
      (c) => c.method === 'tools/call' && c.params?.name === 'find_landmark_vista',
    );
    assert.deepEqual(vistaCall?.params?.arguments, {
      ringKey: 'island-three-banded',
      generatorId: 'oneill-banded-v1',
      feature: 'option-b-seam',
      count: 3,
      ends: 'caps',
      bands: 6,
    });

    const obsCall = captured.find(
      (c) => c.method === 'tools/call' && c.params?.name === 'observe_surroundings',
    );
    assert.ok(obsCall, 'expected observe_surroundings call when --jump is passed');
    assert.deepEqual(obsCall?.params?.arguments, {
      ringKey: 'island-three-banded',
      ends: 'caps',
      bands: 6,
      generator: 'oneill-banded-v1',
      pos: { ts0: 35, s: 14.2, u: 120, h: 205 },
      yawDeg: 135,
      worldMode: 'shared',
    });

    assert.match(res.output, /Arcward Scenic Landmark Vistas — island-three-banded/);
    assert.match(res.output, /3L\+3W/);
    assert.match(res.output, /\[LAND\]/);
    assert.match(res.output, /Jumped to Vista #2/);
    assert.match(res.output, /nearby=3/);
    assert.match(res.output, /Share URL: https:\/\/arcward\.app\/r\/island-three-banded/);

    const jsonRes = await executeCli(
      parseCliArgs(['vista', '--url', 'https://arcward.app/mcp', '--json'], {}),
      createMockV8Fetch([]),
    );
    const parsed = JSON.parse(jsonRes.output) as LandmarkVistaReport;
    assert.equal(parsed.vistas.length, 3);
    assert.ok(parsed.registeredGeneratorsCount >= 20);
    assert.equal(parsed.optionBSafe, true);
    assert.equal(parsed.jump, null);
    assert.match(formatLandmarkVista(parsed, false), /Share URL:/);

    await assert.rejects(
      () =>
        executeCli(
          parseCliArgs(['vista', '--jump', '3'], {}),
          createMockV8Fetch([], { vistaCountOverride: 2 }),
        ),
      /--jump rank 3 is out of range/,
    );
  });

  it('reads arcward://world/{ringKey}/terrain-profile and formats compact elevation & Option B digest', async () => {
    const captured: CapturedRpc[] = [];
    const cfg = parseCliArgs(
      ['profile', '--url', 'https://arcward.app/mcp', '--ring', 'island-three-banded'],
      {},
    );
    const res = await executeCli(cfg, createMockV8Fetch(captured));

    const readCall = captured.find((c) => c.method === 'resources/read');
    assert.equal(readCall?.params?.uri, 'arcward://world/island-three-banded/terrain-profile');

    assert.match(res.output, /Arcward Terrain Profile — island-three-banded/);
    assert.match(res.output, /3L\+3W/);
    assert.match(res.output, /Option B Strips: 6 total \(3 Land \+ 3 Glass Window/);
    assert.match(res.output, /Highest Land Peak: 412\.8 m/);
    assert.match(res.output, /#12/);
    assert.match(res.output, /Recommended Render Flags: living-explore, oneill-cylinder/);

    const jsonRes = await executeCli(
      parseCliArgs(
        ['profile', '--url', 'https://arcward.app/mcp', '--ring', 'amber-hollow', '--json'],
        {},
      ),
      createMockV8Fetch([]),
    );
    const parsed = JSON.parse(jsonRes.output) as TerrainProfileReport;
    assert.equal(parsed.ringKey, 'amber-hollow');
    assert.ok(parsed.registeredGeneratorsCount >= 20);
    assert.equal(parsed.crossSection.length, 12);
    assert.equal(parsed.optionBStrips.isOptionB, false);
    assert.match(formatTerrainProfile(parsed, false), /continuous terrain/);

    await assert.rejects(
      () =>
        executeCli(
          parseCliArgs(['profile', '--ring', 'amber-hollow'], {}),
          createMockV8Fetch([], { badProfileJson: true }),
        ),
      /not valid JSON/,
    );
  });
});
