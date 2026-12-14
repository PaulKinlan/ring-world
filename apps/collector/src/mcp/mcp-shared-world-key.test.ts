// Regression tests for #5937 (`mcp-shared-world-key`):
// Proves that MCP tools (`place_cairn`, `place_echo_stone`, `submit_shared_edit`,
// `get_shared_world_activity`, `list_world_activity`, `list_active_shared_worlds`,
// `observe_surroundings`, D1 hydrate) and `/w/` web players resolve the exact same
// canonical `ringKey(spec)` (with default `classAtmosphere: true`) and read/write to
// the same shared world in D1 via real `workerd`.
import { cylinderPresets, ringKey, ringSpecFromName } from '@arcward/ringspec';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { testSession } from '../identity/fixtures.ts';
import { RING_SPEC_HEADER } from '../lib/ring-circumference.ts';
import { startTestWorker, type TestWorker } from '../test/worker.ts';
import { aliasEntityId } from './id-alias.ts';
import { parseMcpRingKey, resolveRingRuntime } from './world-session.ts';

function canonicalSpecHeader(spec: ReturnType<typeof ringSpecFromName>['spec']): string {
  const canonical = (v: unknown): unknown => {
    if (typeof v === 'bigint') return BigInt.asUintN(64, v).toString(16).padStart(16, '0');
    if (Array.isArray(v)) return v.map(canonical);
    if (typeof v === 'object' && v !== null) {
      const out: Record<string, unknown> = Object.create(null);
      for (const k of Object.keys(v).sort()) {
        out[k] = canonical((v as Record<string, unknown>)[k]);
      }
      return out;
    }
    return v;
  };
  const { name: _name, ...built } = spec;
  const bytes = new TextEncoder().encode(JSON.stringify(canonical(built)));
  let bin = '';
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i] as number);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

async function callMcpTool(
  w: TestWorker,
  headers: Record<string, string>,
  name: string,
  args: Record<string, unknown>,
  id = 1,
) {
  return w.fetch('/mcp', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...headers },
    body: JSON.stringify({
      jsonrpc: '2.0',
      id,
      method: 'tools/call',
      params: { name, arguments: args },
    }),
  });
}

describe('MCP shared-world canonical ringKey parity (#5937)', () => {
  it('derives the exact same canonical ringKey as /w/ web players and accepts canonical keys as input', () => {
    const delvorWebSpec = ringSpecFromName('delvor-furraszen', {}, { classAtmosphere: true }).spec;
    const delvorWebKey = ringKey(delvorWebSpec);
    expect(delvorWebKey).toBe('1-dev:06f9910c7bde3b8a:aeacd557f559f2a0');

    // Name input -> matches web canonical key (with classAtmosphere on)
    const fromName = resolveRingRuntime('delvor-furraszen');
    expect(fromName?.canonicalRingKey).toBe(delvorWebKey);
    expect(fromName?.spec.circumferenceM).toBe(delvorWebSpec.circumferenceM);

    // Canonical key input -> recovers exact spec & circumferenceM
    const fromCanonical = resolveRingRuntime(delvorWebKey);
    expect(fromCanonical?.canonicalRingKey).toBe(delvorWebKey);
    expect(fromCanonical?.spec.circumferenceM).toBe(delvorWebSpec.circumferenceM);
    expect(fromCanonical?.spec.seed).toBe(delvorWebSpec.seed);

    // Curated cylinder preset canonical key input -> recovers cylinder ends/bands/generator
    const bandedSpec = ringSpecFromName('island-three-banded', cylinderPresets.islandThreeBanded, {
      classAtmosphere: true,
    }).spec;
    const bandedKey = ringKey(bandedSpec);
    expect(resolveRingRuntime('island-three-banded')?.canonicalRingKey).toBe(bandedKey);
    const bandedFromCanonical = resolveRingRuntime(bandedKey);
    expect(bandedFromCanonical?.canonicalRingKey).toBe(bandedKey);
    expect(bandedFromCanonical?.spec.ends).toBe('caps');
    expect(bandedFromCanonical?.spec.bands).toBe(6);
    expect(bandedFromCanonical?.spec.generator).toBe('oneill-banded-v1');
    expect(bandedFromCanonical?.spec.circumferenceM).toBe(bandedSpec.circumferenceM);

    // Backwards-compat: explicit canonical key without classAtmosphere still resolves exact spec
    const noAtmoSpec = ringSpecFromName('delvor-furraszen').spec;
    const noAtmoKey = ringKey(noAtmoSpec);
    expect(noAtmoKey).not.toBe(delvorWebKey);
    const fromNoAtmoCanonical = resolveRingRuntime(noAtmoKey);
    expect(fromNoAtmoCanonical?.canonicalRingKey).toBe(noAtmoKey);
    expect(fromNoAtmoCanonical?.spec.circumferenceM).toBe(noAtmoSpec.circumferenceM);

    for (const runtime of [fromName, fromCanonical, bandedFromCanonical, fromNoAtmoCanonical]) {
      if (!runtime) throw new Error('expected a resolved runtime');
      expect(ringKey(runtime.spec)).toBe(runtime.canonicalRingKey);
    }
    expect(resolveRingRuntime('1-dev:06f9910c7bde3b8a:deadbeef12345678')).toBeNull();

    // Malformed colon strings and path traversals are rejected
    expect(parseMcpRingKey('bad:colon')).toBeNull();
    expect(parseMcpRingKey('1-dev:nothex:nothex')).toBeNull();
    expect(parseMcpRingKey('../evil')).toBeNull();
    expect(resolveRingRuntime('bad:colon')).toBeNull();
  });

  describe('real workerd + D1 MCP <-> /_/w/ shared-world interoperability', () => {
    let w: TestWorker;
    beforeAll(async () => {
      w = await startTestWorker();
    });
    afterAll(async () => {
      await w?.dispose();
    });

    it('refuses placement when a custom radius cannot be recovered from the key', async () => {
      const spec = ringSpecFromName(
        'custom-radius',
        { radiusM: 42000 },
        { classAtmosphere: true },
      ).spec;
      const key = ringKey(spec);
      expect(resolveRingRuntime(key)).toBeNull();
      const session = await testSession(w);
      const res = await callMcpTool(
        w,
        { ...session.agent, 'X-Arcward-Agent-Id': 'agent:gemini:shared-key-ops' },
        'place_cairn',
        {
          ringKey: key,
          pos: { ts0: 2, s: 12, u: 4, h: 100 },
          cairnKind: 'beacon',
          phrase: { direction: 'spinward', subject: 'overlook', distance: '200m', glyph: 'arch' },
          entityId: 'unresolved-cairn',
          clientOpId: 'unresolved-op',
          simTimeS: 100,
        },
      );
      expect(await res.json()).toMatchObject({
        error: { code: -32602, message: expect.stringContaining('ringKey') },
      });
      expect(w.query('SELECT seq FROM world_ops WHERE ring_key = ?', key)).toEqual([]);
    });

    it('shares cairns and echo stones between MCP (by name or canonical key) and web /_/w/ routes on delvor-furraszen', async () => {
      const delvorWebSpec = ringSpecFromName(
        'delvor-furraszen',
        {},
        { classAtmosphere: true },
      ).spec;
      const webKey = ringKey(delvorWebSpec);
      const encodedWebKey = encodeURIComponent(webKey);
      const session = await testSession(w);
      const agentHeaders = {
        ...session.agent,
        'X-Arcward-Agent-Id': 'agent:gemini:shared-key-ops',
      };
      const humanHeaders = {
        ...session.human,
        'Content-Type': 'application/json',
      };

      // 1. MCP place_cairn for 'delvor-furraszen' stores under webKey and is returned by GET /_/w/<webKey>/region/0/0
      const mcpCairnRes = await callMcpTool(
        w,
        agentHeaders,
        'place_cairn',
        {
          ringKey: 'delvor-furraszen',
          pos: { ts0: 2, s: 12, u: 4, h: 100 },
          cairnKind: 'beacon',
          phrase: {
            direction: 'spinward',
            subject: 'overlook',
            distance: '200m',
            glyph: 'arch',
          },
          entityId: 'mcp-delvor-cairn-1',
          clientOpId: 'mcp-delvor-cairn-op-1',
          simTimeS: 100,
        },
        1,
      );
      expect(mcpCairnRes.status).toBe(200);
      const mcpCairnBody = (await mcpCairnRes.json()) as {
        result: { structuredContent: { ok: boolean; ringKey: string } };
      };
      expect(mcpCairnBody.result.structuredContent.ok).toBe(true);
      expect(mcpCairnBody.result.structuredContent.ringKey).toBe(webKey);

      const webRegionBeforeHuman = await w.fetch(`/_/w/${encodedWebKey}/region/0/0`);
      expect(webRegionBeforeHuman.status).toBe(200);
      const webRegionBody1 = (await webRegionBeforeHuman.json()) as {
        ringKey: string;
        ops: Array<{ entityId: string; kind: string; authorKind: string }>;
      };
      expect(webRegionBody1.ringKey).toBe(webKey);
      expect(webRegionBody1.ops.some((op) => op.entityId === 'mcp-delvor-cairn-1')).toBe(true);

      // 2. Human player places a cairn via POST /_/w/<webKey>/ops -> MCP observe_surroundings & get_shared_world_activity see it!
      const humanCairnRes = await w.fetch(`/_/w/${encodedWebKey}/ops`, {
        method: 'POST',
        headers: humanHeaders,
        body: JSON.stringify({
          rs: 0,
          ru: 0,
          kind: 'cairn',
          action: 'place',
          entityId: 'human-delvor-cairn-1',
          clientOpId: 'human-delvor-cairn-op-1',
          authorId: session.playerId,
          authorKind: 'human',
          simTimeS: 105,
          payload: {
            cairnKind: 'trail',
            pos: { ts0: 2, s: 20, u: 6, h: 100 },
            phrase: {
              direction: 'here',
              subject: 'water',
              distance: 'near',
              glyph: 'wave',
            },
          },
        }),
      });
      expect(humanCairnRes.status).toBe(201);

      for (const lookupKey of ['delvor-furraszen', webKey] as const) {
        const obsRes = await callMcpTool(
          w,
          agentHeaders,
          'observe_surroundings',
          {
            ringKey: lookupKey,
            pos: { ts0: 2, s: 15, u: 5, h: 100 },
            radiusM: 2_000,
          },
          2,
        );
        expect(obsRes.status).toBe(200);
        const obsBody = (await obsRes.json()) as {
          result: {
            structuredContent: {
              canonicalRingKey: string;
              surroundings: { radar: Array<{ id: string }> };
            };
          };
        };
        expect(obsBody.result.structuredContent.canonicalRingKey).toBe(webKey);
        const radarIds = obsBody.result.structuredContent.surroundings.radar.map((r) => r.id);
        expect(radarIds).toContain(`cairn:${aliasEntityId('mcp-delvor-cairn-1')}`);
        expect(radarIds).toContain(`cairn:${aliasEntityId('human-delvor-cairn-1')}`);

        const actRes = await callMcpTool(
          w,
          agentHeaders,
          'get_shared_world_activity',
          { ringKey: lookupKey, pos: { ts0: 2, s: 15, u: 5, h: 100 } },
          3,
        );
        expect(actRes.status).toBe(200);
        const actBody = (await actRes.json()) as {
          result: {
            structuredContent: {
              canonicalRingKey: string;
              counts: { total: number; humans: number; agents: number };
            };
          };
        };
        expect(actBody.result.structuredContent.canonicalRingKey).toBe(webKey);
        expect(actBody.result.structuredContent.counts.humans).toBe(1);
        expect(actBody.result.structuredContent.counts.agents).toBe(1);
      }

      // 3. MCP place_echo_stone accepting canonical webKey directly -> returned by GET /_/w/<webKey>/region/0/0
      const mcpEchoRes = await callMcpTool(
        w,
        agentHeaders,
        'place_echo_stone',
        {
          ringKey: webKey,
          pos: { ts0: 2, s: 24, u: 8, h: 100 },
          timbre: 'crystal',
          cadence: 'welcome',
          phrase: {
            direction: 'here',
            subject: 'shelter',
            distance: 'near',
            glyph: 'gate',
          },
          entityId: 'mcp-delvor-echo-1',
          clientOpId: 'mcp-delvor-echo-op-1',
          simTimeS: 110,
        },
        4,
      );
      expect(mcpEchoRes.status).toBe(200);
      const mcpEchoBody = (await mcpEchoRes.json()) as {
        result: { structuredContent: { ok: boolean; ringKey: string } };
      };
      expect(mcpEchoBody.result.structuredContent.ok).toBe(true);
      expect(mcpEchoBody.result.structuredContent.ringKey).toBe(webKey);

      const webRegionAfterEcho = await w.fetch(`/_/w/${encodedWebKey}/region/0/0`);
      expect(webRegionAfterEcho.status).toBe(200);
      const webRegionBody2 = (await webRegionAfterEcho.json()) as {
        ops: Array<{ entityId: string; kind: string }>;
      };
      expect(webRegionBody2.ops.some((op) => op.entityId === 'mcp-delvor-echo-1')).toBe(true);
    });

    it('shares edits and activity between MCP (by name or canonical key) and web /_/w/ edits routes on delvor-furraszen', async () => {
      const delvorWebSpec = ringSpecFromName(
        'delvor-furraszen',
        {},
        { classAtmosphere: true },
      ).spec;
      const webKey = ringKey(delvorWebSpec);
      const encodedWebKey = encodeURIComponent(webKey);
      const session = await testSession(w);
      const agentHeaders = {
        ...session.agent,
        'X-Arcward-Agent-Id': 'agent:gemini:shared-key-edits',
      };
      const humanHeaders = {
        ...session.human,
        'Content-Type': 'application/json',
      };

      // 1. MCP submit_shared_edit by ring name & by canonical key -> stored under webKey
      const mcpEditByName = await callMcpTool(
        w,
        agentHeaders,
        'submit_shared_edit',
        {
          ringKey: 'delvor-furraszen',
          worldPath: '/w/delvor-furraszen',
          kind: 'build',
          action: 'place',
          entityId: 'mcp-delvor-build-1',
          clientOpId: 'mcp-delvor-build-op-1',
          payload: {
            pos: { ts0: 6, s: 32, u: 80, h: 12 },
            partKind: 'beacon-mount',
            material: 'alloy',
            yawDeg: 45,
          },
        },
        5,
      );
      expect(mcpEditByName.status).toBe(200);
      const mcpEditBody = (await mcpEditByName.json()) as {
        result: { structuredContent: { ok: boolean; ringKey: string } };
      };
      expect(mcpEditBody.result.structuredContent.ok).toBe(true);
      expect(mcpEditBody.result.structuredContent.ringKey).toBe(webKey);

      const mcpEditByKey = await callMcpTool(
        w,
        agentHeaders,
        'submit_shared_edit',
        {
          ringKey: webKey,
          worldPath: `/w/${webKey}`,
          kind: 'build',
          action: 'place',
          entityId: 'mcp-delvor-build-2',
          clientOpId: 'mcp-delvor-build-op-2',
          payload: {
            pos: { ts0: 6, s: 36, u: 82, h: 12 },
            partKind: 'pillar',
            material: 'stone',
            yawDeg: 0,
          },
        },
        6,
      );
      expect(mcpEditByKey.status).toBe(200);
      const mcpEditKeyBody = (await mcpEditByKey.json()) as {
        result: { structuredContent: { ok: boolean; ringKey: string } };
      };
      expect(mcpEditKeyBody.result.structuredContent.ringKey).toBe(webKey);

      const webEditsGet = await w.fetch(`/_/w/${encodedWebKey}/edits/region/0/0`);
      expect(webEditsGet.status).toBe(200);
      const webEditsBody = (await webEditsGet.json()) as {
        ops: Array<{ entityId: string; ringKey: string }>;
      };
      expect(webEditsBody.ops.some((op) => op.entityId === 'mcp-delvor-build-1')).toBe(true);
      expect(webEditsBody.ops.some((op) => op.entityId === 'mcp-delvor-build-2')).toBe(true);

      // 2. Web player submits a shared edit with x-arcward-ring-spec (#5901) -> MCP list_world_activity sees it!
      const humanEditRes = await w.fetch(`/_/w/${encodedWebKey}/edits`, {
        method: 'POST',
        headers: {
          ...humanHeaders,
          [RING_SPEC_HEADER]: canonicalSpecHeader(delvorWebSpec),
        },
        body: JSON.stringify({
          kind: 'dig',
          action: 'carve',
          entityId: 'human-delvor-dig-1',
          clientOpId: 'human-delvor-dig-op-1',
          simTimeS: 120,
          payload: {
            pos: { ts0: 6, s: 40, u: 84, h: 12 },
            radiusM: 1.2,
            strength: 0.6,
          },
        }),
      });
      expect(humanEditRes.status).toBe(201);

      for (const lookupKey of ['delvor-furraszen', webKey] as const) {
        const listActRes = await callMcpTool(
          w,
          agentHeaders,
          'list_world_activity',
          { ringKey: lookupKey, limit: 20 },
          7,
        );
        expect(listActRes.status).toBe(200);
        const listActBody = (await listActRes.json()) as {
          result: {
            structuredContent: {
              stats: {
                sharedEditsCount: number;
                humanEntries: number;
                agentEntries: number;
              };
            };
          };
        };
        expect(listActBody.result.structuredContent.stats.sharedEditsCount).toBeGreaterThanOrEqual(
          3,
        );
        expect(listActBody.result.structuredContent.stats.humanEntries).toBeGreaterThanOrEqual(1);
        expect(listActBody.result.structuredContent.stats.agentEntries).toBeGreaterThanOrEqual(2);
      }

      // 3. list_active_shared_worlds sees canonical live D1 rings instead of filtering them out
      const activeWorldsRes = await callMcpTool(
        w,
        agentHeaders,
        'list_active_shared_worlds',
        { limit: 10, includeCuratedFallback: false },
        8,
      );
      expect(activeWorldsRes.status).toBe(200);
      const activeWorldsBody = (await activeWorldsRes.json()) as {
        result: { structuredContent: { source: string; totalWorlds: number } };
      };
      expect(activeWorldsBody.result.structuredContent.source).toBe('live-d1');
      expect(activeWorldsBody.result.structuredContent.totalWorlds).toBeGreaterThanOrEqual(1);

      // 4. Invalid colon ringKey fails cleanly with JSON-RPC -32602 (HTTP 400)
      const badKeyRes = await callMcpTool(
        w,
        agentHeaders,
        'place_cairn',
        {
          ringKey: 'bad:colon',
          pos: { ts0: 2, s: 12, u: 4, h: 100 },
          cairnKind: 'trail',
          phrase: { direction: 'here', subject: 'water', distance: 'near', glyph: 'wave' },
        },
        9,
      );
      expect(badKeyRes.status).toBe(400);
      const badKeyBody = (await badKeyRes.json()) as { error: { code: number } };
      expect(badKeyBody.error.code).toBe(-32602);
    });
  });
});
