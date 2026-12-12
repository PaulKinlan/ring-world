import { describe, expect, it } from 'vitest';
import type { Env } from '../env.ts';
import { handleMcp } from './handler.ts';
import { MCP_PROMPTS } from './resources-prompts.ts';
import { type PlanScenicCircuitResult, planScenicCircuit } from './scenic-circuit.ts';
import { MCP_TOOLS } from './tools.ts';

const AGENT_HEADERS = {
  'Content-Type': 'application/json',
  'X-Arcward-Agent-Id': 'agent:test:v7-planner',
};

function makeEnv(): Env {
  return {
    ASSETS: {} as Fetcher,
    OBS_DB: undefined as unknown as D1Database,
    ISOLATION_MODE: 'enforce',
    ENV: 'dev',
  };
}

let rpcSeq = 0;
function rpcReq(method: string, params?: Record<string, unknown>, id = 1): Request {
  rpcSeq += 1;
  return new Request('https://arcward.app/mcp', {
    method: 'POST',
    headers: {
      ...AGENT_HEADERS,
      'X-Arcward-Agent-Id': `agent:test:v7-planner-${rpcSeq}`,
    },
    body: JSON.stringify({ jsonrpc: '2.0', id, method, ...(params ? { params } : {}) }),
  });
}

describe('Remote MCP v7 — plan_scenic_circuit (17th tool), plan_multi_agent_expedition (5th prompt) & 18-generator parity', () => {
  it('exposes 17 tools, 5 prompts, and all 18+ built-in world generators (incl. salt-flats-v1 & cloud-forest-v1)', async () => {
    expect(MCP_TOOLS.length).toBeGreaterThanOrEqual(17);
    expect(MCP_TOOLS.map((t) => t.name)).toContain('plan_scenic_circuit');
    expect(MCP_PROMPTS).toHaveLength(5);
    expect(MCP_PROMPTS.map((p) => p.name)).toContain('plan_multi_agent_expedition');

    const genRes = await handleMcp(
      rpcReq('tools/call', { name: 'list_world_generators', arguments: {} }),
      makeEnv(),
    );
    expect(genRes.status).toBe(200);
    const genBody = (await genRes.json()) as {
      result: { structuredContent: { generators: { id: string }[] } };
    };
    const ids = genBody.result.structuredContent.generators.map((g) => g.id);
    expect(ids.length).toBeGreaterThanOrEqual(18);
    expect(ids).toContain('salt-flats-v1');
    expect(ids).toContain('cloud-forest-v1');
    expect(ids).toContain('mesa-buttes-v1');
    expect(ids).toContain('basalt-columns-v1');
    expect(ids).toContain('karst-towers-v1');
    expect(ids).toContain('braided-delta-v1');
    expect(ids).toContain('oneill-banded-v1');
  });

  it('plans deterministic open-ring scenic circuits on salt-flats-v1 & cloud-forest-v1 (loop vs non-loop)', async () => {
    const loopRes = await handleMcp(
      rpcReq('tools/call', {
        name: 'plan_scenic_circuit',
        arguments: {
          ringKey: 'amber-hollow',
          generatorId: 'cloud-forest-v1',
          stops: 5,
          mode: 'soar',
          loop: true,
          ends: 'open',
        },
      }),
      makeEnv(),
    );
    expect(loopRes.status).toBe(200);
    const loopBody = (await loopRes.json()) as {
      result: { structuredContent: PlanScenicCircuitResult };
    };
    const loopCircuit = loopBody.result.structuredContent;
    expect(loopCircuit.ringKey).toBe('amber-hollow');
    expect(loopCircuit.habitatClass).toBe('Open Ring');
    expect(loopCircuit.generatorId).toBe('cloud-forest-v1');
    expect(loopCircuit.ends).toBe('rim');
    expect(loopCircuit.mode).toBe('soar');
    expect(loopCircuit.loop).toBe(true);
    expect(loopCircuit.optionBSafe).toBe(true);
    expect(loopCircuit.waypoints).toHaveLength(5);
    expect(loopCircuit.totalDistanceM).toBeGreaterThan(0);
    expect(loopCircuit.estimatedDurationS).toBeGreaterThan(0);
    expect(loopCircuit.shareUrl).toContain('gen=cloud-forest-v1');

    // Non-loop circuit has strictly shorter totalDistanceM than closed loop
    const openOutcome = planScenicCircuit({
      ringKey: 'amber-hollow',
      generatorId: 'cloud-forest-v1',
      stops: 5,
      mode: 'soar',
      loop: false,
      ends: 'open',
    });
    expect(openOutcome.ok).toBe(true);
    if (openOutcome.ok) {
      expect(openOutcome.circuit.totalDistanceM).toBeLessThan(loopCircuit.totalDistanceM);
      // Determinism check: waypoints match byte-for-byte
      expect(openOutcome.circuit.waypoints).toEqual(loopCircuit.waypoints);
    }

    // Salt flats circuit
    const saltOutcome = planScenicCircuit({
      ringKey: 'amber-hollow',
      generatorId: 'salt-flats-v1',
      stops: 4,
      mode: 'fly',
      ends: 'open',
    });
    expect(saltOutcome.ok).toBe(true);
    if (saltOutcome.ok) {
      expect(saltOutcome.circuit.generatorId).toBe('salt-flats-v1');
      expect(saltOutcome.circuit.waypoints).toHaveLength(4);
    }
  });

  it('guarantees Option B land-strip targeting on even (6) & odd (3) banded O’Neill cylinders across fly and walk modes', async () => {
    for (const bands of [6, 3]) {
      for (const mode of ['fly', 'walk'] as const) {
        const res = await handleMcp(
          rpcReq('tools/call', {
            name: 'plan_scenic_circuit',
            arguments: {
              ringKey: 'island-three-banded',
              generatorId: 'oneill-banded-v1',
              stops: 6,
              mode,
              loop: true,
              ends: 'caps',
              bands,
            },
          }),
          makeEnv(),
        );
        expect(res.status).toBe(200);
        const body = (await res.json()) as {
          result: { structuredContent: PlanScenicCircuitResult };
        };
        const c = body.result.structuredContent;
        expect(c.habitatClass).toBe('Island Three');
        expect(c.ends).toBe('caps');
        expect(c.normalizedBandPairs).toBe(3);
        expect(c.optionBSafe).toBe(true);
        expect(c.waypoints).toHaveLength(6);
        for (const wp of c.waypoints) {
          expect(wp.stripKind).toBe('land');
          expect(wp.targetAltM).toBeLessThanOrEqual(3_259.5 * 0.85 + 1);
          expect(wp.label).toContain('Land Strip');
        }
        expect(c.shareUrl).toContain('ends=caps');
      }
    }
  });

  it('preserves requested cylinder geometry and shareUrl cylinder= across rama and all cylinder presets (#5324)', async () => {
    const ramaRes = await handleMcp(
      rpcReq('tools/call', {
        name: 'plan_scenic_circuit',
        arguments: { ringKey: 'rama', stops: 4, mode: 'fly', loop: true },
      }),
      makeEnv(),
    );
    expect(ramaRes.status).toBe(200);
    const ramaBody = (await ramaRes.json()) as {
      result: { structuredContent: PlanScenicCircuitResult };
    };
    const ramaCircuit = ramaBody.result.structuredContent;
    expect(ramaCircuit.ringKey).toBe('rama');
    expect(ramaCircuit.habitatClass).toBe('Deep Cylinder');
    expect(ramaCircuit.ends).toBe('caps');
    expect(ramaCircuit.bands).toBe(1);
    expect(ramaCircuit.waypoints).toHaveLength(4);
    // Rama C = 49,152 m (vs Island Three 20,480 m) -> stops span past 20,480 m and circuit > 40 km.
    expect(Math.max(...ramaCircuit.waypoints.map((w) => w.sM))).toBeGreaterThan(25_000);
    expect(ramaCircuit.totalDistanceM).toBeGreaterThan(40_000);

    const ramaUrl = new URL(ramaCircuit.shareUrl);
    expect(ramaUrl.pathname).toBe('/r/rama');
    expect(ramaUrl.searchParams.get('ends')).toBe('caps');
    expect(ramaUrl.searchParams.get('cylinder')).toBe('deep-cylinder');
    expect(ramaUrl.searchParams.get('cylinder')).not.toBe('island-three');

    const presetCases: readonly {
      readonly ringKey: string;
      readonly expectedClass: PlanScenicCircuitResult['habitatClass'];
      readonly expectedCylinder: string;
      readonly expectedPairs: number;
    }[] = [
      {
        ringKey: 'closed-cylinder',
        expectedClass: 'Island Three',
        expectedCylinder: 'closed-cylinder',
        expectedPairs: 0,
      },
      {
        ringKey: 'island-three',
        expectedClass: 'Island Three',
        expectedCylinder: 'closed-cylinder',
        expectedPairs: 0,
      },
      {
        ringKey: 'banded-cylinder',
        expectedClass: 'Island Three',
        expectedCylinder: 'banded-cylinder',
        expectedPairs: 3,
      },
      {
        ringKey: 'island-three-banded',
        expectedClass: 'Island Three',
        expectedCylinder: 'banded-cylinder',
        expectedPairs: 3,
      },
      {
        ringKey: 'deep-cylinder',
        expectedClass: 'Deep Cylinder',
        expectedCylinder: 'deep-cylinder',
        expectedPairs: 0,
      },
      {
        ringKey: 'rama',
        expectedClass: 'Deep Cylinder',
        expectedCylinder: 'deep-cylinder',
        expectedPairs: 0,
      },
      {
        ringKey: 'topopolis',
        expectedClass: 'Deep Cylinder',
        expectedCylinder: 'topopolis',
        expectedPairs: 0,
      },
      {
        ringKey: 'heavens-river',
        expectedClass: 'Deep Cylinder',
        expectedCylinder: 'topopolis',
        expectedPairs: 0,
      },
    ];
    for (const c of presetCases) {
      const outcome = planScenicCircuit({ ringKey: c.ringKey });
      expect(outcome.ok, c.ringKey).toBe(true);
      if (outcome.ok) {
        expect(outcome.circuit.habitatClass, c.ringKey).toBe(c.expectedClass);
        expect(outcome.circuit.ends, c.ringKey).toBe('caps');
        expect(outcome.circuit.normalizedBandPairs, c.ringKey).toBe(c.expectedPairs);
        const shareUrl = new URL(outcome.circuit.shareUrl);
        expect(shareUrl.searchParams.get('cylinder'), c.ringKey).toBe(c.expectedCylinder);
      }
    }
  });

  it('rejects invalid plan_scenic_circuit inputs cleanly (-32602)', async () => {
    const cases = [
      { generatorId: 'does-not-exist' },
      { stops: 2 },
      { stops: 7 },
      { mode: 'teleport' },
      { ends: 'sphere' },
      { generatorId: 'oneill-banded-v1', ends: 'open' },
      { loop: 'yes' },
      { bands: 0 },
    ];
    for (const args of cases) {
      const res = await handleMcp(
        rpcReq('tools/call', { name: 'plan_scenic_circuit', arguments: args }),
        makeEnv(),
      );
      const body = (await res.json()) as { error?: { code: number } };
      expect(body.error?.code).toBe(-32602);
    }
  });

  it('resolves 5th MCP prompt plan_multi_agent_expedition with explicit or default arguments', async () => {
    const explicitRes = await handleMcp(
      rpcReq('prompts/get', {
        name: 'plan_multi_agent_expedition',
        arguments: {
          ringKey: 'island-three-banded',
          partySize: '4',
          goal: 'aerial-survey',
        },
      }),
      makeEnv(),
    );
    expect(explicitRes.status).toBe(200);
    const explicitBody = (await explicitRes.json()) as {
      result: { description: string; messages: { content: { text: string } }[] };
    };
    const txt = explicitBody.result.messages[0]?.content.text ?? '';
    expect(explicitBody.result.description).toContain('4 explorers');
    expect(txt).toContain('list_world_activity');
    expect(txt).toContain('plan_scenic_circuit');
    expect(txt).toContain('island-three-banded');
    expect(txt).toContain('aerial-survey');
    expect(txt).toContain('/w/island-three-banded');

    const defaultRes = await handleMcp(
      rpcReq('prompts/get', { name: 'plan_multi_agent_expedition', arguments: {} }),
      makeEnv(),
    );
    expect(defaultRes.status).toBe(200);
    const defaultBody = (await defaultRes.json()) as {
      result: { messages: { content: { text: string } }[] };
    };
    expect(defaultBody.result.messages[0]?.content.text).toContain('plan_scenic_circuit');

    const badPartyRes = await handleMcp(
      rpcReq('prompts/get', {
        name: 'plan_multi_agent_expedition',
        arguments: { partySize: '99' },
      }),
      makeEnv(),
    );
    const badPartyBody = (await badPartyRes.json()) as { error?: { code: number } };
    expect(badPartyBody.error?.code).toBe(-32602);
  });
});
