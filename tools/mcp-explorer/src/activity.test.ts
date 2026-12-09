import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  type CollaborativeJoinReport,
  formatCollaborativeJoin,
  formatWorldActivity,
  type WorldActivityReport,
} from './activity.ts';
import { executeCli, parseCliArgs } from './cli.ts';

interface CapturedRpc {
  readonly method: string;
  readonly params?: Record<string, unknown>;
}

interface MockServerOptions {
  readonly emptyActivity?: boolean;
  readonly bandedHabitat?: boolean;
}

function createMockActivityFetch(
  captured: CapturedRpc[],
  opts: MockServerOptions = {},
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
        serverInfo: { name: 'arcward-headless-mcp', version: '5.0.0' },
      });
    }

    if (rpc.method === 'prompts/get') {
      const name = String(rpc.params?.name ?? '');
      const args = (rpc.params?.arguments ?? {}) as Record<string, string>;
      return ok({
        description: `Collaborative mission briefing for ${name}`,
        messages: [
          {
            role: 'user',
            content: {
              type: 'text',
              text: `Join live expedition on /w/${args.ringKey ?? 'amber-hollow'} (goal: ${args.goal ?? 'survey'}). Inspect safePos and avoid Option B windows.`,
            },
          },
        ],
      });
    }

    if (rpc.method === 'tools/call') {
      const toolName = String(rpc.params?.name ?? '');
      const args = (rpc.params?.arguments ?? {}) as Record<string, unknown>;

      if (toolName === 'list_world_activity') {
        const reqRing = typeof args.ringKey === 'string' ? args.ringKey : null;
        const reqAuthor =
          args.authorType === 'agent' || args.authorType === 'human' ? args.authorType : 'all';

        if (opts.emptyActivity) {
          return ok({
            content: [{ type: 'text', text: '{}' }],
            structuredContent: {
              scope: reqRing ? 'ring' : 'global',
              ringKey: reqRing,
              authorType: reqAuthor,
              stats: {
                totalEntries: 0,
                sharedEditsCount: 0,
                worldOpsCount: 0,
                humanEntries: 0,
                agentEntries: 0,
                uniqueAuthors: 0,
                uniqueHumans: 0,
                uniqueAgents: 0,
                activeRings: [],
              },
              collaborators: { humans: [], agents: [] },
              entries: [],
            },
          });
        }

        const allEntries = [
          {
            source: 'shared_edit',
            seq: 42,
            ringKey: reqRing ?? 'island-three-banded',
            region: { rs: 0, ru: 0 },
            kind: 'build',
            action: 'beacon-mount',
            entityId: 'edit-42',
            authorId: 'explorer:paul',
            authorType: 'human',
            createdAt: 1_765_000_200_000,
            simTimeS: 120.5,
            pos: { ts0: 0, s: 100, u: 1700, h: 12 },
            safePos: { ts0: 0, s: 100, u: 120, h: 12 },
            stripStatus: 'window',
            optionBSafe: false,
            summary: 'build beacon-mount',
          },
          {
            source: 'world_op',
            seq: 41,
            ringKey: reqRing ?? 'amber-hollow',
            region: { rs: 0, ru: 0 },
            kind: 'cairn',
            action: 'overlook',
            entityId: 'op-41',
            authorId: 'agent:claude:scout-1',
            authorType: 'agent',
            createdAt: 1_765_000_100_000,
            simTimeS: 98.0,
            pos: { ts0: 0, s: 250, u: -40, h: 35 },
            safePos: { ts0: 0, s: 250, u: -40, h: 35 },
            stripStatus: 'land',
            optionBSafe: true,
            summary: 'cairn overlook',
          },
        ];

        const filtered =
          reqAuthor === 'all' ? allEntries : allEntries.filter((e) => e.authorType === reqAuthor);
        const humanEntries = filtered.filter((e) => e.authorType === 'human').length;
        const agentEntries = filtered.filter((e) => e.authorType === 'agent').length;
        return ok({
          content: [{ type: 'text', text: '{}' }],
          structuredContent: {
            scope: reqRing ? 'ring' : 'global',
            ringKey: reqRing,
            authorType: reqAuthor,
            stats: {
              totalEntries: filtered.length,
              sharedEditsCount: filtered.filter((e) => e.source === 'shared_edit').length,
              worldOpsCount: filtered.filter((e) => e.source === 'world_op').length,
              humanEntries,
              agentEntries,
              uniqueAuthors: filtered.length,
              uniqueHumans: humanEntries,
              uniqueAgents: agentEntries,
              activeRings: [
                {
                  ringKey: reqRing ?? 'island-three-banded',
                  totalOps: 5,
                  humanOps: 3,
                  agentOps: 2,
                  lastActivityMs: 1_765_000_200_000,
                },
              ],
            },
            collaborators: {
              humans: humanEntries > 0 ? ['explorer:paul'] : [],
              agents: agentEntries > 0 ? ['agent:claude:scout-1'] : [],
            },
            entries: filtered,
          },
        });
      }

      if (toolName === 'get_habitat_profile') {
        const banded = opts.bandedHabitat !== false;
        return ok({
          content: [{ type: 'text', text: '{}' }],
          structuredContent: {
            ringKey: args.ringKey ?? 'island-three-banded',
            profile: {
              ends: banded ? 'caps' : 'rim',
              bands: banded ? 6 : 1,
              generator: banded ? 'oneill-banded-v1' : 'ring-v1',
              radiusM: banded ? 3259.5 : 15915.5,
              diameterM: banded ? 6519 : 31831,
              circumferenceM: banded ? 20480 : 100000,
              widthM: banded ? 32000 : 8000,
              surfaceGravityMS2: 9.81,
              rimSpeedMS: 178.8,
              spinPeriodS: 114.5,
              dayLengthS: 86400,
              optionBStrips: banded,
              landStrips: banded ? 3 : 1,
              windowStrips: banded ? 3 : 0,
            },
          },
        });
      }

      if (toolName === 'plan_route') {
        return ok({
          content: [{ type: 'text', text: '{}' }],
          structuredContent: {
            route: {
              totalDistanceM: 482.5,
              recommendedMode: 'walk',
              reroutedAroundWindowStrip: Boolean(args.avoidWindowStrips),
              waypoints: [{ s: 0 }, { s: 50 }, { s: 100 }],
              warnings: [],
            },
          },
        });
      }
    }

    return new Response(JSON.stringify({ jsonrpc: '2.0', id: rpc.id ?? 1, result: {} }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  }) as typeof fetch;
}

describe('parseCliArgs (activity & join)', () => {
  it('parses activity command with global default, ring, author filter, limit, and json', () => {
    const globalCfg = parseCliArgs(['activity', '--url', 'https://arcward.app/mcp'], {});
    assert.equal(globalCfg.command, 'activity');
    assert.equal(globalCfg.explicitRing, false);
    assert.equal(globalCfg.authorType, 'all');
    assert.equal(globalCfg.limit, undefined);

    const filteredCfg = parseCliArgs(
      ['activity', '--ring', 'island-three-banded', '--author', 'human', '--limit', '12', '--json'],
      {},
    );
    assert.equal(filteredCfg.command, 'activity');
    assert.equal(filteredCfg.explicitRing, true);
    assert.equal(filteredCfg.ringKey, 'island-three-banded');
    assert.equal(filteredCfg.authorType, 'human');
    assert.equal(filteredCfg.limit, 12);
    assert.equal(filteredCfg.jsonOutput, true);
  });

  it('rejects invalid --author and out-of-range --limit', () => {
    assert.throws(() => parseCliArgs(['activity', '--author', 'bot'], {}), /--author must be/);
    assert.throws(() => parseCliArgs(['activity', '--limit', '0'], {}), /--limit must be/);
    assert.throws(() => parseCliArgs(['activity', '--limit', '51'], {}), /--limit must be/);
  });

  it('parses join command with goal and --avoid-windows', () => {
    const cfg = parseCliArgs(
      [
        'join',
        '--url',
        'https://arcward.app/mcp',
        '--ring',
        'island-three-banded',
        '--goal',
        'ridge-survey',
        '--avoid-windows',
        '--json',
      ],
      {},
    );
    assert.equal(cfg.command, 'join');
    assert.equal(cfg.explicitRing, true);
    assert.equal(cfg.ringKey, 'island-three-banded');
    assert.equal(cfg.goal, 'ridge-survey');
    assert.equal(cfg.avoidWindowStrips, true);
    assert.equal(cfg.jsonOutput, true);
  });
});

describe('executeCli (activity)', () => {
  it('queries global activity without ringKey and formats Human vs AI Agent summary + safePos', async () => {
    const captured: CapturedRpc[] = [];
    const cfg = parseCliArgs(['activity', '--url', 'https://arcward.app/mcp'], {});
    const res = await executeCli(cfg, createMockActivityFetch(captured));

    const toolCall = captured.find(
      (c) => c.method === 'tools/call' && c.params?.name === 'list_world_activity',
    );
    assert.ok(toolCall, 'should invoke list_world_activity');
    const args = (toolCall.params?.arguments ?? {}) as Record<string, unknown>;
    assert.equal('ringKey' in args, false, 'global query omits ringKey');
    assert.equal(args.authorType, 'all');

    assert.match(res.output, /All Shared Worlds \(filter: all\)/);
    assert.match(res.output, /1 human, 1 AI agent/);
    assert.match(res.output, /explorer:paul/);
    assert.match(res.output, /agent:claude:scout-1/);
    assert.match(res.output, /\[WINDOW->SAFE\]/);
    assert.match(res.output, /safePos\(ts0=0 s=100\.0m u=120\.0m h=12\.0m\)/);
  });

  it('passes ringKey, author filter, and limit and emits structured JSON with --json', async () => {
    const captured: CapturedRpc[] = [];
    const cfg = parseCliArgs(
      [
        'activity',
        '--url',
        'https://arcward.app/mcp',
        '--ring',
        'island-three-banded',
        '--author',
        'human',
        '--limit',
        '5',
        '--json',
      ],
      {},
    );
    const res = await executeCli(cfg, createMockActivityFetch(captured));

    const toolCall = captured.find(
      (c) => c.method === 'tools/call' && c.params?.name === 'list_world_activity',
    );
    const args = (toolCall?.params?.arguments ?? {}) as Record<string, unknown>;
    assert.equal(args.ringKey, 'island-three-banded');
    assert.equal(args.authorType, 'human');
    assert.equal(args.limit, 5);

    const parsed = JSON.parse(res.output) as WorldActivityReport;
    assert.equal(parsed.scope, 'ring');
    assert.equal(parsed.ringKey, 'island-three-banded');
    assert.equal(parsed.authorType, 'human');
    assert.equal(parsed.entries.length, 1);
    assert.equal(parsed.entries[0]?.authorType, 'human');
    assert.equal(parsed.entries[0]?.safePos.u, 120);
  });

  it('renders clean empty state when no shared-world activity exists', async () => {
    const captured: CapturedRpc[] = [];
    const cfg = parseCliArgs(['activity', '--url', 'https://arcward.app/mcp'], {});
    const res = await executeCli(cfg, createMockActivityFetch(captured, { emptyActivity: true }));
    assert.match(res.output, /\(no recent shared-world activity found\)/);
    assert.equal(
      formatWorldActivity(
        JSON.parse(
          (
            await executeCli(
              parseCliArgs(['activity', '--json'], {}),
              createMockActivityFetch([], { emptyActivity: true }),
            )
          ).output,
        ) as WorldActivityReport,
        false,
      ).includes('(no recent shared-world activity found)'),
      true,
    );
  });
});

describe('executeCli (join)', () => {
  it('auto-discovers busiest ring, enables Option B avoidWindowStrips, and plans route to safePos', async () => {
    const captured: CapturedRpc[] = [];
    const cfg = parseCliArgs(['join', '--url', 'https://arcward.app/mcp', '--goal', 'survey'], {});
    const res = await executeCli(cfg, createMockActivityFetch(captured, { bandedHabitat: true }));

    const promptCall = captured.find((c) => c.method === 'prompts/get');
    assert.equal(promptCall?.params?.name, 'join-live-expedition');
    assert.deepEqual(promptCall?.params?.arguments, {
      ringKey: 'island-three-banded',
      goal: 'survey',
    });

    const routeCall = captured.find(
      (c) => c.method === 'tools/call' && c.params?.name === 'plan_route',
    );
    assert.ok(routeCall, 'should invoke plan_route');
    const routeArgs = (routeCall.params?.arguments ?? {}) as Record<string, unknown>;
    assert.equal(routeArgs.ringKey, 'island-three-banded');
    assert.equal(routeArgs.avoidWindowStrips, true, 'auto-enables avoidWindowStrips on Option B');
    assert.deepEqual(routeArgs.target, {
      kind: 'pos',
      pos: { ts0: 0, s: 100, u: 120, h: 12 },
    });

    assert.match(res.output, /Collaborative Expedition Plan — \/w\/island-three-banded/);
    assert.match(res.output, /snapped off Option B glass window strip/);
    assert.match(
      res.output,
      /Planned Route: 482\.5 m · mode=walk .* avoidWindowStrips=true \(rerouted\)/,
    );
    assert.match(res.output, /Mission Briefing \(join-live-expedition\):/);
    assert.match(res.output, /--world-mode shared --avoid-windows/);
  });

  it('falls back gracefully on quiet worlds and outputs valid JSON with --json', async () => {
    const captured: CapturedRpc[] = [];
    const cfg = parseCliArgs(
      ['join', '--url', 'https://arcward.app/mcp', '--avoid-windows', '--json'],
      {},
    );
    const res = await executeCli(
      cfg,
      createMockActivityFetch(captured, { emptyActivity: true, bandedHabitat: false }),
    );

    const parsed = JSON.parse(res.output) as CollaborativeJoinReport;
    assert.equal(parsed.ringKey, 'amber-hollow');
    assert.equal(parsed.targetEntry, null);
    assert.equal(parsed.avoidWindowStrips, true);
    assert.equal(parsed.plannedRoute?.totalDistanceM, 482.5);

    const routeCall = captured.find(
      (c) => c.method === 'tools/call' && c.params?.name === 'plan_route',
    );
    const routeArgs = (routeCall?.params?.arguments ?? {}) as Record<string, unknown>;
    assert.deepEqual(routeArgs.target, { kind: 'bearing', bearingDeg: 0, distM: 400 });

    const text = formatCollaborativeJoin(parsed, false);
    assert.match(text, /quiet world — scouting outward bearing 0°/);
  });
});
