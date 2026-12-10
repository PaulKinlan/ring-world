import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { executeCli, parseCliArgs } from './cli.ts';
import { ArcwardMcpClient } from './client.ts';
import { runAutonomousExpedition } from './expedition.ts';
import {
  resolveCliOptionBBands,
  resolveCliOptionBPairCount,
  shouldAutoAvoidOptionBWindows,
} from './option-b.ts';
import {
  buildSignedCliSharedWorldUrl,
  CLI_CURATED_WASM_GENERATORS,
  extractSafeCliCoordinateTail,
  fetchHostedHealthReport,
  formatHostedHealthReport,
  hasCuratedCliGenerator,
  parseHostedHealthPayload,
  resolveCliGeneratorInfo,
} from './v11.ts';

describe('MCP Explorer CLI v11 parity (26/26 WASM generators, Option B auto-avoid, signed /w/ coords & /health)', () => {
  it('covers all 26/26 curated WASM generators with prototype-safe lookup and deterministic 27+ fallback', () => {
    const ids = Object.keys(CLI_CURATED_WASM_GENERATORS);
    assert.equal(ids.length, 26);
    assert.equal(hasCuratedCliGenerator('bioluminescent-fjords-v1'), true);
    assert.equal(hasCuratedCliGenerator('redwood-calderas-v1'), true);
    assert.equal(hasCuratedCliGenerator('oneill-banded-v1'), true);
    assert.equal(hasCuratedCliGenerator('toString'), false);
    assert.equal(hasCuratedCliGenerator('__proto__'), false);

    for (const id of ids) {
      const info = resolveCliGeneratorInfo(id);
      assert.equal(info.curated, true);
      assert.equal(info.wasmAccelerated, true);
    }

    const custom = resolveCliGeneratorInfo('custom-world-27-v1');
    assert.deepEqual(custom, {
      id: 'custom-world-27-v1',
      archetype: 'custom-worldgen',
      wasmAccelerated: false,
      curated: false,
    });
  });

  it('auto-enables Option B --avoid-windows for defaulted oneill-banded-v1 during explore while respecting explicit bands: 1', async () => {
    assert.equal(resolveCliOptionBBands({ ends: 'caps', generator: ' ONeill-Banded-V1 ' }), 6);
    assert.equal(resolveCliOptionBPairCount({ ends: 'caps', generator: 'oneill-banded-v1' }), 3);
    assert.equal(
      shouldAutoAvoidOptionBWindows({ ends: 'caps', generator: 'oneill-banded-v1' }),
      true,
    );
    assert.equal(
      shouldAutoAvoidOptionBWindows({ ends: 'caps', bands: 1, generator: 'oneill-banded-v1' }),
      false,
    );

    const routeCalls: Array<Record<string, unknown>> = [];
    const mockFetch: typeof fetch = async (_input, init) => {
      const req = JSON.parse(String(init?.body ?? '{}')) as {
        id?: number;
        method?: string;
        params?: { name?: string; arguments?: Record<string, unknown> };
      };
      if (req.method === 'initialize') {
        return new Response(
          JSON.stringify({
            jsonrpc: '2.0',
            id: req.id,
            result: {
              protocolVersion: '2025-03-26',
              capabilities: {},
              serverInfo: { name: 'arcward-mcp', version: '0.11.0' },
            },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (req.method === 'notifications/initialized') {
        return new Response(null, { status: 202 });
      }
      if (req.method === 'tools/list') {
        return new Response(
          JSON.stringify({
            jsonrpc: '2.0',
            id: req.id,
            result: {
              tools: [
                { name: 'observe_surroundings', description: '', inputSchema: {} },
                { name: 'plan_route', description: '', inputSchema: {} },
              ],
            },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (req.method === 'tools/call' && req.params?.name === 'plan_route') {
        routeCalls.push(req.params.arguments ?? {});
        return new Response(
          JSON.stringify({
            jsonrpc: '2.0',
            id: req.id,
            result: {
              content: [{ type: 'text', text: '{}' }],
              structuredContent: { route: { totalDistanceM: 90, waypoints: [] } },
            },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      return new Response(
        JSON.stringify({
          jsonrpc: '2.0',
          id: req.id,
          result: {
            content: [{ type: 'text', text: '{}' }],
            structuredContent: {
              pos: { ts0: 0, s: 100, u: 0, h: 12 },
              habitat: { ends: 'caps', bands: 6, stripStatus: 'land' },
            },
          },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    };

    const client = new ArcwardMcpClient({
      url: 'https://arcward.app/mcp',
      fetchFn: mockFetch,
    });
    await runAutonomousExpedition(client, {
      ringKey: 'island-three',
      steps: 1,
      ends: 'caps',
      generator: 'oneill-banded-v1',
    });
    assert.equal(routeCalls.length, 1);
    assert.equal(routeCalls[0]?.avoidWindowStrips, true);
  });

  it('preserves canonical signed-coordinate /w/<ring>/<sector>/<x>,<y> paths while blocking traversal and -- injection', () => {
    assert.equal(
      extractSafeCliCoordinateTail('/r/delvor-furraszen/ba-bil/-2.5,1'),
      '/ba-bil/-2.5,1',
    );
    assert.equal(
      extractSafeCliCoordinateTail('/w/kulnon-berosrus/ba-bil/-127.501,-11.763'),
      '/ba-bil/-127.501,-11.763',
    );
    assert.equal(extractSafeCliCoordinateTail('/r/amber-hollow/../admin'), '');
    assert.equal(extractSafeCliCoordinateTail('/r/amber-hollow/--flag-inject'), '');

    assert.equal(
      buildSignedCliSharedWorldUrl({
        origin: 'https://arcward.app',
        ringKey: 'delvor-furraszen',
        pathname: '/r/delvor-furraszen/ba-bil/-2.5,1',
        search: '?gen=bioluminescent-fjords-v1',
      }),
      'https://arcward.app/w/delvor-furraszen/ba-bil/-2.5,1?gen=bioluminescent-fjords-v1',
    );
    assert.equal(buildSignedCliSharedWorldUrl({ ringKey: '../evil' }), null);
    assert.equal(buildSignedCliSharedWorldUrl({ ringKey: null as unknown as string }), null);
    // Strip control chars and query->hash injection in search/hash.
    assert.equal(
      buildSignedCliSharedWorldUrl({
        origin: 'https://arcward.app',
        ringKey: 'delvor-furraszen',
        search: '?gen=ring-v1\r\n#injected',
        hash: '#bad\u001b[31m',
      }),
      'https://arcward.app/w/delvor-furraszen?gen=ring-v1',
    );
  });

  it('parses hosted GET /health strictly and executes the `health` CLI subcommand in text and JSON modes', async () => {
    const commit = 'ecdebb60b86525779050b9d293c031ca3094b61f';
    assert.equal(parseHostedHealthPayload({ ok: 'nope' }), null);
    assert.equal(
      parseHostedHealthPayload({ ok: true, status: 'ok', commitUrl: 'javascript:alert(1)' })
        ?.commitUrl,
      null,
    );

    const mockFetch: typeof fetch = async (input) => {
      const url = String(input);
      if (url.endsWith('/health')) {
        return new Response(
          JSON.stringify({
            ok: true,
            status: 'ok',
            env: 'prod',
            isolation: 'prod',
            commit,
            shortCommit: 'ecdebb60',
            commitUrl: `https://github.com/PaulKinlan/ring-world/commit/${commit}`,
            branch: 'main',
            builtAt: '2026-12-10T05:15:00Z',
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      return new Response(
        JSON.stringify({
          name: 'arcward-mcp',
          version: '0.11.0',
          protocolVersion: '2025-03-26',
          transport: 'streamable-http',
          endpoint: '/mcp',
          healthEndpoint: '/health',
          worldgen: {
            registeredGeneratorsCount: 26,
            curatedProfileCount: 26,
            allRegisteredCurated: true,
            wasmAcceleratedCount: 26,
          },
          tools: Array.from({ length: 20 }, (_, i) => `tool_${i}`),
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    };

    const cfg = parseCliArgs(['health', '--url', 'https://arcward.app/mcp']);
    assert.equal(cfg.command, 'health');
    const textRes = await executeCli(cfg, mockFetch);
    assert.match(textRes.output, /Status:\s+ok \(ok=true\) · env=prod · isolation=prod/);
    assert.match(textRes.output, /Build:\s+ecdebb60 \(main\)/);
    assert.match(textRes.output, /26 generators \(26 WASM, curated=26\)/);

    const jsonCfg = parseCliArgs(['health', '--url', 'https://arcward.app/mcp', '--json']);
    const jsonRes = await executeCli(jsonCfg, mockFetch);
    const parsed = JSON.parse(jsonRes.output) as {
      health: { shortCommit: string };
      curatedGeneratorCount: number;
    };
    assert.equal(parsed.health.shortCommit, 'ecdebb60');
    assert.equal(parsed.curatedGeneratorCount, 26);

    // Offline / unavailable health degrades gracefully without throwing.
    const offlineClient = new ArcwardMcpClient({
      url: 'https://arcward.app/mcp',
      fetchFn: async () => {
        throw new Error('offline');
      },
    });
    const offlineReport = await fetchHostedHealthReport(offlineClient);
    assert.equal(offlineReport.health, null);
    assert.match(formatHostedHealthReport(offlineReport), /Status:\s+unavailable/);

    // Own-property & control-char hardening on parseHostedHealthPayload and formatHostedHealthReport.
    const inheritedHealth = Object.create({ ok: true, status: 'ok', env: 'prod' });
    assert.equal(parseHostedHealthPayload(inheritedHealth), null);
    const dirtyHealth = parseHostedHealthPayload({
      ok: true,
      status: 'ok',
      env: 'prod\u001b[31m\r\n',
      branch: 'main\u0007\n',
      isolation: 'strict\u0000',
    });
    assert.equal(dirtyHealth?.env, 'prod[31m');
    assert.equal(dirtyHealth?.branch, 'main');
    assert.equal(dirtyHealth?.isolation, 'strict');

    const malformedDiscOut = formatHostedHealthReport({
      endpoint: 'https://arcward.app/mcp',
      healthUrl: 'https://arcward.app/health',
      health: dirtyHealth,
      discovery: {
        name: 'arcward\r\n\u0007',
        version: '0.12.0\n',
        protocolVersion: '2025-03-26',
        transport: 'streamable-http',
        endpoint: '/mcp',
        tools: null as unknown as readonly string[],
      },
      curatedGeneratorCount: 26,
    });
    assert.match(malformedDiscOut, /MCP Server: arcward v0\.12\.0 · protocol 2025-03-26 · 0 tools/);
  });
});
