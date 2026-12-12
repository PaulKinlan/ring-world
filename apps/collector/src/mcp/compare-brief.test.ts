import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { DatabaseSync, type SQLInputValue } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { cylinderPresets, ringSpecFromName } from '@arcward/ringspec';
import { heightAt, ringContext } from '@arcward/worldgen';
import { describe, expect, it } from 'vitest';
import type { Env } from '../env.ts';
import {
  type CompareWorldGeneratorsResult,
  classifyHabitatLabel,
  compareWorldGenerators,
  normalizeOptionBBandPairs,
} from './compare-brief.ts';
import { handleMcp } from './handler.ts';
import { aliasAuthorId } from './id-alias.ts';
import { MCP_RESOURCE_TEMPLATES } from './resources-prompts.ts';
import { MCP_TOOLS } from './tools.ts';
import { resolveRingRuntime } from './world-session.ts';

const here = dirname(fileURLToPath(import.meta.url));
const sharedWorldSql = readFileSync(
  join(here, '..', '..', 'migrations', '2026-12-09-shared-world.sql'),
  'utf8',
);
const sharedEditsSql = readFileSync(
  join(here, '..', '..', 'migrations', '2026-12-09-shared-edits.sql'),
  'utf8',
);

const AGENT_HEADERS = {
  'Content-Type': 'application/json',
  'X-Arcward-Agent-Id': 'agent:test:v6-scout',
};

function makeSqliteD1(): { db: D1Database; raw: DatabaseSync } {
  const raw = new DatabaseSync(':memory:');
  raw.exec(sharedWorldSql);
  raw.exec(sharedEditsSql);

  const makeStatement = (sql: string, params: SQLInputValue[] = []): D1PreparedStatement =>
    ({
      bind(...values: unknown[]) {
        return makeStatement(sql, values as SQLInputValue[]);
      },
      async first<T>() {
        const row = raw.prepare(sql).get(...params) as T | undefined;
        return row ?? null;
      },
      async all<T>() {
        const results = raw.prepare(sql).all(...params) as T[];
        return { results, success: true, meta: { changes: 0 } };
      },
      async run() {
        const info = raw.prepare(sql).run(...params);
        return { results: [], success: true, meta: { changes: Number(info.changes ?? 0) } };
      },
    }) as unknown as D1PreparedStatement;

  const db = {
    prepare(sql: string) {
      return makeStatement(sql);
    },
  } as unknown as D1Database;

  return { db, raw };
}

function makeEnv(db?: D1Database): Env {
  return {
    ASSETS: {} as Fetcher,
    OBS_DB: db as D1Database,
    ISOLATION_MODE: 'enforce',
    ENV: 'dev',
  };
}

function rpcReq(
  method: string,
  params?: Record<string, unknown>,
  id = 1,
  agentId = 'agent:test:v6-scout',
): Request {
  return new Request('https://arcward.app/mcp', {
    method: 'POST',
    headers: {
      ...AGENT_HEADERS,
      'X-Arcward-Agent-Id': agentId,
    },
    body: JSON.stringify({ jsonrpc: '2.0', id, method, ...(params ? { params } : {}) }),
  });
}

describe('Remote MCP v6 — compare_world_generators (16th tool) & expedition-brief (3rd resource template)', () => {
  it('registers 16 tools and 3 resource templates including compare_world_generators and expedition-brief', async () => {
    expect(MCP_TOOLS.length).toBeGreaterThanOrEqual(16);
    expect(MCP_TOOLS.map((t) => t.name)).toContain('compare_world_generators');
    expect(MCP_RESOURCE_TEMPLATES.length).toBeGreaterThanOrEqual(3);
    expect(MCP_RESOURCE_TEMPLATES.map((t) => t.uriTemplate)).toContain(
      'arcward://world/{ringKey}/expedition-brief',
    );

    const tplRes = await handleMcp(rpcReq('resources/templates/list'), makeEnv());
    expect(tplRes.status).toBe(200);
    const tplBody = (await tplRes.json()) as {
      result: { resourceTemplates: { uriTemplate: string; mimeType: string }[] };
    };
    const briefTpl = tplBody.result.resourceTemplates.find(
      (t) => t.uriTemplate === 'arcward://world/{ringKey}/expedition-brief',
    );
    expect(briefTpl?.mimeType).toBe('text/markdown');
  });

  it('compares multiple generators side-by-side with elevation stats, land/water fractions, and Option B safePos', async () => {
    const res = await handleMcp(
      rpcReq('tools/call', {
        name: 'compare_world_generators',
        arguments: {
          generators: [
            'ring-v1',
            'alpine-fjord-v1',
            'mesa-buttes-v1',
            'basalt-columns-v1',
            'oneill-banded-v1',
          ],
          ringKey: 'island-three-banded',
          ends: 'caps',
          bands: 6,
        },
      }),
      makeEnv(),
    );
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      result: { structuredContent: CompareWorldGeneratorsResult };
    };
    const sc = body.result.structuredContent;
    expect(sc.ringKey).toBe('island-three-banded');
    expect(sc.requestedEnds).toBe('caps');
    expect(sc.requestedBands).toBe(6);
    expect(sc.count).toBe(5);
    expect(sc.comparisons).toHaveLength(5);

    for (const item of sc.comparisons) {
      expect(item.ends).toBe('caps');
      expect(item.bands).toBe(6);
      expect(item.sampleCount).toBe(64);
      expect(item.maxH).toBeGreaterThanOrEqual(item.minH);
      expect(item.reliefM).toBeCloseTo(item.maxH - item.minH, 1);
      expect(item.landFraction + item.waterFraction).toBeCloseTo(1, 2);
      expect(item.optionBSafe).toBe(true);
      expect(item.stripStatus).not.toBe('window');
      expect(item.launchUrl).toContain('https://arcward.app/r/island-three-banded');
      expect(item.launchUrl).toContain('bands=6');
      expect(item.launchUrl).toContain('cylinder=banded-cylinder');
    }

    // Default showcase when `generators` is omitted
    const defaultOutcome = compareWorldGenerators({ ends: 'rim' });
    expect(defaultOutcome.ok).toBe(true);
    if (defaultOutcome.ok) {
      expect(defaultOutcome.result.count).toBe(4);
      expect(defaultOutcome.result.comparisons.every((c) => c.ends === 'rim')).toBe(true);
    }
  });

  it('preserves requested cylinder geometry and launch cylinder= across rama and all cylinder presets (#5324)', async () => {
    const ramaRuntime = resolveRingRuntime('rama');
    expect(ramaRuntime).not.toBeNull();
    expect(ramaRuntime?.spec.radiusM).toBeGreaterThan(7_800);
    expect(ramaRuntime?.spec.widthM).toBe(50_000);
    expect(ramaRuntime?.spec.circumferenceM).toBe(49_152);

    const res = await handleMcp(
      rpcReq(
        'tools/call',
        {
          name: 'compare_world_generators',
          arguments: {
            ringKey: 'rama',
            generators: ['oneill-habitat-v1', 'oneill-banded-v1'],
            ends: 'caps',
          },
        },
        1,
        'agent:test:v6-cylinder-presets',
      ),
      makeEnv(),
    );
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      result: { structuredContent: CompareWorldGeneratorsResult };
    };
    const sc = body.result.structuredContent;
    expect(sc.ringKey).toBe('rama');
    expect(sc.comparisons).toHaveLength(2);

    const [unbanded, banded] = sc.comparisons;
    expect(unbanded).toBeDefined();
    expect(banded).toBeDefined();
    if (!unbanded || !banded) return;

    // Launch URLs must target deep-cylinder (never cylinder=island-three or banded-cylinder).
    for (const item of [unbanded, banded]) {
      const url = new URL(item.launchUrl);
      expect(url.pathname).toBe('/r/rama');
      expect(url.searchParams.get('ends')).toBe('caps');
      expect(url.searchParams.get('cylinder')).toBe('deep-cylinder');
      expect(url.searchParams.get('cylinder')).not.toBe('island-three');
      expect(url.searchParams.get('cylinder')).not.toBe('island-three-banded');
    }
    expect(banded.launchUrl).toContain('bands=6');

    // Elevation samples must match Rama's 49,152 m × 50,000 m spec rather than Island Three.
    const ramaExpectedSpec = ringSpecFromName('rama', {
      ...cylinderPresets.rama,
      ends: 'caps',
      bands: 1,
      generator: 'oneill-habitat-v1',
    }).spec;
    const islandThreeWrongSpec = ringSpecFromName('rama', {
      ...cylinderPresets.islandThree,
      ends: 'caps',
      bands: 1,
      generator: 'oneill-habitat-v1',
    }).spec;
    const ramaCtx = ringContext(ramaExpectedSpec);
    const hOnRama =
      Math.round(
        Math.max(
          0,
          heightAt(ramaCtx, unbanded.safePos.ts0, unbanded.safePos.s, unbanded.safePos.u),
        ) * 10,
      ) / 10;
    expect(unbanded.safePos.h).toBeCloseTo(hOnRama + 2, 1);
    expect(ramaExpectedSpec.circumferenceM).not.toBe(islandThreeWrongSpec.circumferenceM);

    // Every canonical & legacy cylinder preset resolves cleanly with matching launchUrl cylinder=.
    const presetCases: readonly {
      readonly ringKey: string;
      readonly generator: string;
      readonly expectedCylinder: string;
      readonly expectedMinWidthM: number;
    }[] = [
      {
        ringKey: 'closed-cylinder',
        generator: 'oneill-habitat-v1',
        expectedCylinder: 'closed-cylinder',
        expectedMinWidthM: 32_000,
      },
      {
        ringKey: 'island-three',
        generator: 'oneill-habitat-v1',
        expectedCylinder: 'closed-cylinder',
        expectedMinWidthM: 32_000,
      },
      {
        ringKey: 'banded-cylinder',
        generator: 'oneill-banded-v1',
        expectedCylinder: 'banded-cylinder',
        expectedMinWidthM: 32_000,
      },
      {
        ringKey: 'island-three-banded',
        generator: 'oneill-banded-v1',
        expectedCylinder: 'banded-cylinder',
        expectedMinWidthM: 32_000,
      },
      {
        ringKey: 'deep-cylinder',
        generator: 'oneill-habitat-v1',
        expectedCylinder: 'deep-cylinder',
        expectedMinWidthM: 50_000,
      },
      {
        ringKey: 'rama',
        generator: 'oneill-habitat-v1',
        expectedCylinder: 'deep-cylinder',
        expectedMinWidthM: 50_000,
      },
      {
        ringKey: 'topopolis',
        generator: 'topopolis-v1',
        expectedCylinder: 'topopolis',
        expectedMinWidthM: 500_000,
      },
      {
        ringKey: 'heavens-river',
        generator: 'topopolis-v1',
        expectedCylinder: 'topopolis',
        expectedMinWidthM: 500_000,
      },
    ];
    for (const c of presetCases) {
      const rt = resolveRingRuntime(c.ringKey);
      expect(rt?.spec.ends, c.ringKey).toBe('caps');
      expect(rt?.spec.widthM, c.ringKey).toBeGreaterThanOrEqual(c.expectedMinWidthM);
      const outcome = compareWorldGenerators({
        ringKey: c.ringKey,
        generators: [c.generator],
      });
      expect(outcome.ok, c.ringKey).toBe(true);
      if (outcome.ok) {
        const url = new URL(outcome.result.comparisons[0]?.launchUrl ?? '');
        expect(url.searchParams.get('cylinder'), c.ringKey).toBe(c.expectedCylinder);
      }
    }
  });

  it('rejects invalid compare_world_generators inputs cleanly (-32602)', async () => {
    const unknownRes = await handleMcp(
      rpcReq('tools/call', {
        name: 'compare_world_generators',
        arguments: { generators: ['not-a-real-generator'] },
      }),
      makeEnv(),
    );
    const unknownBody = (await unknownRes.json()) as { error?: { code: number; message: string } };
    expect(unknownBody.error?.code).toBe(-32602);
    expect(unknownBody.error?.message).toContain('unknown world generator');

    const tooManyRes = await handleMcp(
      rpcReq('tools/call', {
        name: 'compare_world_generators',
        arguments: {
          generators: [
            'ring-v1',
            'alpine-fjord-v1',
            'desert-dunes-v1',
            'coral-atoll-v1',
            'mesa-buttes-v1',
            'basalt-columns-v1',
            'karst-towers-v1',
          ],
        },
      }),
      makeEnv(),
    );
    const tooManyBody = (await tooManyRes.json()) as { error?: { code: number } };
    expect(tooManyBody.error?.code).toBe(-32602);

    const badEndsRes = await handleMcp(
      rpcReq('tools/call', {
        name: 'compare_world_generators',
        arguments: { generators: ['oneill-banded-v1'], ends: 'rim' },
      }),
      makeEnv(),
    );
    const badEndsBody = (await badEndsRes.json()) as { error?: { code: number; message: string } };
    expect(badEndsBody.error?.code).toBe(-32602);
    expect(badEndsBody.error?.message).toContain('does not support ends="rim"');
  });

  it('normalizes even (6) & odd (3) Option B bands and classifies Open Ring / Island Three / Deep Cylinder', () => {
    const banded6 = ringSpecFromName('island-three-banded', {
      ...cylinderPresets.islandThree,
      ends: 'caps',
      bands: 6,
    }).spec;
    const banded3 = { ...banded6, bands: 3 };
    const openRing = ringSpecFromName('amber-hollow').spec;
    const rama = ringSpecFromName('rama', cylinderPresets.rama).spec;

    expect(normalizeOptionBBandPairs(banded6)).toBe(3);
    expect(normalizeOptionBBandPairs(banded3)).toBe(3);
    expect(normalizeOptionBBandPairs(openRing)).toBe(0);

    expect(classifyHabitatLabel(openRing)).toBe('Open Ring');
    expect(classifyHabitatLabel(banded6)).toBe('Island Three');
    expect(classifyHabitatLabel(rama)).toBe('Deep Cylinder');
  });

  it('synthesizes 1-page Markdown expedition-brief for open rings (absent D1) and banded cylinders (live D1)', async () => {
    // 1. Open Ring with absent D1 fallback
    const openRes = await handleMcp(
      rpcReq('resources/read', { uri: 'arcward://world/amber-hollow/expedition-brief' }),
      makeEnv(undefined),
    );
    expect(openRes.status).toBe(200);
    const openBody = (await openRes.json()) as {
      result: { contents: { uri: string; mimeType: string; text: string }[] };
    };
    const openItem = openBody.result.contents[0];
    expect(openItem?.uri).toBe('arcward://world/amber-hollow/expedition-brief');
    expect(openItem?.mimeType).toBe('text/markdown');
    expect(openItem?.text).toContain('# Arcward Expedition Brief — `amber-hollow`');
    expect(openItem?.text).toContain('Open Ring');
    expect(openItem?.text).toContain('stripStatus: "continuous"');
    expect(openItem?.text).toContain('`0` recent shared-world ops recorded');
    expect(openItem?.text).toContain('observe_surroundings(');
    expect(openItem?.text).toContain('plan_route(');

    // 2. Banded O'Neill Cylinder with live D1 shared-world activity
    const { db, raw } = makeSqliteD1();
    raw
      .prepare(
        `INSERT INTO shared_edit_ops
           (ring_key, chunk_x, chunk_y, chunk_z, rs, ru, kind, action, entity_id, client_op_id, author_id, author_kind, sim_time_s, created_at, hidden, payload_json)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        'island-three-banded',
        0,
        0,
        0,
        0,
        0,
        'build',
        'place',
        'e1',
        'ed-1',
        'agent:claude:scout-1',
        'agent',
        30,
        1_765_000_000_000,
        0,
        JSON.stringify({ partId: 'beacon-mount', pos: { ts0: 2, s: 10, u: 0, h: 12 } }),
      );

    const cylRes = await handleMcp(
      rpcReq('resources/read', { uri: 'arcward://world/island-three-banded/expedition-brief' }),
      makeEnv(db),
    );
    expect(cylRes.status).toBe(200);
    const cylBody = (await cylRes.json()) as {
      result: { contents: { uri: string; mimeType: string; text: string }[] };
    };
    const cylMd = cylBody.result.contents[0]?.text ?? '';
    expect(cylMd).toContain('Island Three');
    expect(cylMd).toContain('`3` Land Strips + `3` Glass Solarium Window Strips');
    expect(cylMd).toContain('Land Strip 1/3');
    expect(cylMd).toContain('Land Strip 2/3');
    expect(cylMd).toContain('Land Strip 3/3');
    expect(cylMd).toContain('avoidWindowStrips: true');
    expect(cylMd).toContain('`1` recent ops');
    expect(cylMd).not.toContain('agent:claude:scout-1');
    expect(cylMd).toContain(aliasAuthorId('agent:claude:scout-1', 'agent'));

    // 2b. Emitted plan_route(...) JSON strictly matches plan_route inputSchema (canonical `pos`, zero `startPos`, #3061)
    const planRouteSchema = MCP_TOOLS.find((t) => t.name === 'plan_route')?.inputSchema as {
      properties: Record<string, unknown>;
      required: string[];
    };
    expect(planRouteSchema).toBeDefined();
    const allowedKeys = new Set(Object.keys(planRouteSchema.properties));
    for (const md of [openItem?.text ?? '', cylMd]) {
      expect(md).not.toContain('"startPos"');
      const m = md.match(/plan_route\((\{[^\n`]+\})\)/);
      expect(m?.[1]).toBeTruthy();
      const parsed = JSON.parse(m?.[1] ?? '{}') as Record<string, unknown>;
      for (const reqKey of planRouteSchema.required) {
        expect(parsed).toHaveProperty(reqKey);
      }
      expect(parsed).toHaveProperty('pos');
      for (const key of Object.keys(parsed)) {
        expect(allowedKeys.has(key)).toBe(true);
      }
      // Execute the emitted parameters directly against handleMcp to prove live schema + runtime acceptance.
      const callRes = await handleMcp(
        rpcReq('tools/call', { name: 'plan_route', arguments: parsed }),
        makeEnv(db),
      );
      expect(callRes.status).toBe(200);
      const callBody = (await callRes.json()) as {
        error?: unknown;
        result?: { isError?: boolean };
      };
      expect(callBody.error).toBeUndefined();
      expect(callBody.result?.isError).not.toBe(true);
    }

    // 3. Invalid ringKey rejected cleanly
    const badRes = await handleMcp(
      rpcReq('resources/read', { uri: 'arcward://world/..%2Fevil/expedition-brief' }),
      makeEnv(undefined),
    );
    const badBody = (await badRes.json()) as { error?: { code: number } };
    expect(badBody.error?.code).toBe(-32602);
  });
});
