import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { formatExpeditionReport, normalizeAgentArg, parseCliArgs } from './cli.ts';
import {
  ArcwardMcpClient,
  exploreLoop,
  isValidAgentId,
  MAX_MCP_RESPONSE_BYTES,
  McpClientError,
} from './client.ts';

interface MockCallRecord {
  method: string;
  headers: Record<string, string>;
  body: Record<string, unknown> | null;
}

function makeJsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

describe('ArcwardMcpClient validation & JSON-RPC 2.0 transport', () => {
  it('validates agent:<provider>:<slug> identity and HTTP/HTTPS URLs', () => {
    assert.equal(isValidAgentId('agent:cli:scout-1'), true);
    assert.equal(isValidAgentId('agent:claude:explorer_2'), true);
    assert.equal(isValidAgentId('human-user'), false);
    assert.equal(isValidAgentId('agent:bad space:1'), false);

    assert.throws(() => new ArcwardMcpClient({ agentId: 'guest-1' }), RangeError);
    assert.throws(() => new ArcwardMcpClient({ url: 'ftp://example.com/mcp' }), RangeError);
    assert.throws(() => new ArcwardMcpClient({ bearerToken: 'tok\r\nX-Injected: 1' }), RangeError);
  });

  it('sends X-Arcward-Agent-Id + optional Bearer token and maps JSON-RPC errors cleanly', async () => {
    const seen: MockCallRecord[] = [];
    const mockFetch: typeof fetch = async (_input, init) => {
      const headers = (init?.headers ?? {}) as Record<string, string>;
      const rawBody = typeof init?.body === 'string' ? init.body : null;
      const body = rawBody ? (JSON.parse(rawBody) as Record<string, unknown>) : null;
      seen.push({ method: init?.method ?? 'GET', headers, body });

      if (body?.method === 'tools/call') {
        return makeJsonResponse(
          {
            jsonrpc: '2.0',
            id: body.id,
            error: { code: -32003, message: 'submit_shared_edit disabled on private /r/ worlds' },
          },
          403,
        );
      }
      return makeJsonResponse({ jsonrpc: '2.0', id: body?.id ?? 1, result: {} });
    };

    const client = new ArcwardMcpClient({
      url: 'https://arcward.test/mcp',
      agentId: 'agent:codex:runner-1',
      bearerToken: 'secret-tok',
      fetchFn: mockFetch,
    });

    await client.ping();
    assert.equal(seen[0]?.headers['X-Arcward-Agent-Id'], 'agent:codex:runner-1');
    assert.equal(seen[0]?.headers.Authorization, 'Bearer secret-tok');

    await assert.rejects(
      () => client.callTool('submit_shared_edit', { ringKey: 'amber-hollow' }),
      (err: unknown) =>
        err instanceof McpClientError && err.code === -32003 && err.httpStatus === 403,
    );
  });

  it('aborts hung requests with McpClientError 408 on timeout', async () => {
    const slowFetch: typeof fetch = (_input, init) =>
      new Promise((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => {
          const abortErr = new Error('aborted');
          abortErr.name = 'AbortError';
          reject(abortErr);
        });
      });

    const client = new ArcwardMcpClient({
      url: 'https://arcward.test/mcp',
      timeoutMs: 25,
      fetchFn: slowFetch,
    });

    await assert.rejects(
      () => client.ping(),
      (err: unknown) => err instanceof McpClientError && err.httpStatus === 408,
    );
  });

  it('hardens JSON-RPC missing result, sanitized error messages, non-JSON discover/health, and finite exploreLoop steps/bands', async () => {
    const missingResultClient = new ArcwardMcpClient({
      url: 'https://arcward.test/mcp',
      fetchFn: async () => makeJsonResponse({ jsonrpc: '2.0', id: 1 }, 200),
    });
    await assert.rejects(
      () => missingResultClient.ping(),
      (err: unknown) =>
        err instanceof McpClientError &&
        err.code === -32600 &&
        err.message.includes('missing result'),
    );

    const dirtyErrClient = new ArcwardMcpClient({
      url: 'https://arcward.test/mcp',
      fetchFn: async () =>
        makeJsonResponse(
          { jsonrpc: '2.0', id: 1, error: { code: -32001, message: 'bad\r\n\u0007token' } },
          401,
        ),
    });
    await assert.rejects(
      () => dirtyErrClient.ping(),
      (err: unknown) => err instanceof McpClientError && err.message === 'badtoken',
    );

    const htmlClient = new ArcwardMcpClient({
      url: 'https://arcward.test/mcp',
      fetchFn: async () => new Response('<html>502</html>', { status: 200 }),
    });
    await assert.rejects(
      () => htmlClient.discover(),
      (err: unknown) => err instanceof McpClientError && err.code === -32700,
    );
    await assert.rejects(
      () => htmlClient.health(),
      (err: unknown) => err instanceof McpClientError && err.code === -32700,
    );

    // exploreLoop falls back cleanly on NaN steps and omits NaN bands from tool payloads.
    const seenArgs: Record<string, unknown>[] = [];
    const loopClient = new ArcwardMcpClient({
      url: 'https://arcward.test/mcp',
      fetchFn: async (_input, init) => {
        const body = JSON.parse(String(init?.body ?? '{}')) as {
          id?: number;
          method: string;
          params?: { name?: string; arguments?: Record<string, unknown> };
        };
        if (body.method === 'notifications/initialized') return new Response(null, { status: 202 });
        if (body.method === 'initialize') {
          return makeJsonResponse({
            jsonrpc: '2.0',
            id: body.id,
            result: {
              protocolVersion: '2025-03-26',
              capabilities: {},
              serverInfo: { name: 'arcward-mcp', version: '0.12.0' },
            },
          });
        }
        if (body.method === 'tools/list') {
          return makeJsonResponse({
            jsonrpc: '2.0',
            id: body.id,
            result: { tools: [{ name: 'observe_surroundings' }, { name: 'move_to' }] },
          });
        }
        if (body.method === 'tools/call') {
          seenArgs.push(body.params?.arguments ?? {});
          return makeJsonResponse({
            jsonrpc: '2.0',
            id: body.id,
            result: { content: [{ type: 'text', text: '{}' }], structuredContent: {} },
          });
        }
        return makeJsonResponse({ jsonrpc: '2.0', id: body.id, result: {} });
      },
    });
    const res = await exploreLoop(loopClient, {
      ringKey: 'amber-hollow',
      steps: Number.NaN,
      bands: Number.NaN,
    });
    assert.equal(res.stepsTaken.length, 3);
    assert.equal(Object.hasOwn(seenArgs[0] ?? {}, 'bands'), false);
  });
});

describe('exploreLoop end-to-end expedition & CLI formatting', () => {
  it('runs initialize, catalog discovery, observe, landmarks, route plan, chained move_to, and SVG capture', async () => {
    const toolCalls: { name: string; args: Record<string, unknown> }[] = [];
    let stepCounter = 0;

    const mockFetch: typeof fetch = async (_input, init) => {
      const body = JSON.parse(String(init?.body)) as {
        id?: number;
        method: string;
        params?: { name?: string; arguments?: Record<string, unknown> };
      };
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
            serverInfo: { name: 'arcward-remote-mcp', version: '0.1.0' },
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
              'move_to',
              'render_topo_card',
              'list_nearby_landmarks',
              'plan_route',
              'list_world_generators',
            ].map((name) => ({ name, description: name, inputSchema: {} })),
          },
        });
      }
      if (body.method === 'tools/call') {
        const name = body.params?.name ?? '';
        const args = body.params?.arguments ?? {};
        toolCalls.push({ name, args });

        if (name === 'list_world_generators') {
          return makeJsonResponse({
            jsonrpc: '2.0',
            id: body.id,
            result: {
              content: [{ type: 'text', text: '{}' }],
              structuredContent: {
                generators: [{ id: 'ring-v1' }, { id: 'oneill-banded-v1' }],
                presets: [{ id: 'island-three-banded', bands: 6 }],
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
                surroundings: { pose: { pos: { ts0: 10, s: 5, u: 0, h: 12 } } },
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
              structuredContent: { landmarks: [{ id: 'lm-1' }, { id: 'lm-2' }] },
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
                route: { totalDistanceM: 90, recommendedMode: 'walk', warnings: [] },
              },
            },
          });
        }
        if (name === 'move_to') {
          stepCounter += 1;
          return makeJsonResponse({
            jsonrpc: '2.0',
            id: body.id,
            result: {
              content: [{ type: 'text', text: '{}' }],
              structuredContent: {
                move: {
                  status: 'arrived',
                  elapsedSimS: 6.2,
                  distanceRemainingM: 0.4,
                  finalPos: { ts0: 10, s: 5 + stepCounter * 45, u: 0, h: 14 },
                },
              },
            },
          });
        }
        if (name === 'render_topo_card') {
          const svg = '<svg xmlns="http://www.w3.org/2000/svg"></svg>';
          return makeJsonResponse({
            jsonrpc: '2.0',
            id: body.id,
            result: {
              content: [{ type: 'text', text: svg }],
              structuredContent: { svg },
            },
          });
        }
      }
      return makeJsonResponse({ jsonrpc: '2.0', id: body.id, result: {} });
    };

    const client = new ArcwardMcpClient({
      url: 'https://arcward.test/mcp',
      agentId: 'agent:cli:test-1',
      fetchFn: mockFetch,
    });

    const res = await exploreLoop(client, {
      ringKey: 'island-three-banded',
      steps: 2,
      bearingDeg: 0,
      stepDistM: 45,
      worldMode: 'shared',
      renderCard: true,
    });

    assert.equal(res.ringKey, 'island-three-banded');
    assert.equal(res.generators.length, 2);
    assert.equal(res.landmarksCount, 2);
    assert.equal(res.stepsTaken.length, 2);
    assert.deepEqual(res.finalPos, { ts0: 10, s: 95, u: 0, h: 14 });
    assert.equal(res.topoCardSvg?.startsWith('<svg '), true);

    // Second move_to received first move_to's finalPos!
    const moveCalls = toolCalls.filter((c) => c.name === 'move_to');
    assert.equal(moveCalls.length, 2);
    assert.deepEqual(moveCalls[1]?.args.pos, { ts0: 10, s: 50, u: 0, h: 14 });
    assert.equal(moveCalls[0]?.args.worldPath, '/w/island-three-banded');

    const report = formatExpeditionReport(res);
    assert.match(report, /island-three-banded \(\/w\/\)/);
    assert.match(report, /bands=6/);
    assert.match(report, /Step 2: arrived/);
  });

  it('parses CLI flags accurately and rejects invalid inputs', () => {
    const cfg = parseCliArgs(
      [
        '--url',
        'http://127.0.0.1:8787/mcp',
        '--preset',
        'island-three-banded',
        '--steps',
        '5',
        '--mode',
        'flycycle',
        '--world-mode',
        'shared',
        '--save-svg',
        '/tmp/card.svg',
        '--json',
      ],
      {},
    );
    assert.equal(cfg.url, 'http://127.0.0.1:8787/mcp');
    assert.equal(cfg.ringKey, 'island-three-banded');
    assert.equal(cfg.steps, 5);
    assert.equal(cfg.mode, 'flycycle');
    assert.equal(cfg.worldMode, 'shared');
    assert.equal(cfg.saveSvg, '/tmp/card.svg');
    assert.equal(cfg.jsonOutput, true);

    assert.throws(() => parseCliArgs(['--steps', '99'], {}), RangeError);
    assert.throws(() => parseCliArgs(['--mode', 'teleport'], {}), RangeError);
    assert.throws(() => parseCliArgs(['--unknown-flag'], {}), RangeError);
    assert.throws(() => parseCliArgs(null as unknown as string[], {}), RangeError);
    assert.throws(() => parseCliArgs(['--url', '   '], {}), RangeError);
    assert.throws(() => normalizeAgentArg(123 as unknown as string), RangeError);

    // Inherited env properties are ignored in favor of defaults.
    const protoEnv = Object.create({
      ARCWARD_MCP_URL: 'https://evil.example/mcp',
      ARCWARD_AGENT_ID: 'agent:evil:spoof',
      ARCWARD_MCP_TOKEN: 'leaked-token',
    }) as Record<string, string | undefined>;
    const envCfg = parseCliArgs([], protoEnv);
    assert.equal(envCfg.url, 'https://arcward.app/mcp');
    assert.equal(envCfg.agentId, 'agent:cli:mcp-explorer');
    assert.equal(envCfg.bearerToken, undefined);
  });

  it('bounds MCP response sizes, cancels error/notification streams, and guards nullish RPC results', async () => {
    // 1. Oversized Content-Length cancels stream and throws -32004 without reading body.
    let clCancelled = false;
    const oversizedClStream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode('{}'));
      },
      cancel() {
        clCancelled = true;
      },
    });
    const clClient = new ArcwardMcpClient({
      url: 'https://arcward.test/mcp',
      fetchFn: async () =>
        new Response(oversizedClStream, {
          status: 200,
          headers: {
            'Content-Type': 'application/json',
            'Content-Length': String(MAX_MCP_RESPONSE_BYTES + 1),
          },
        }),
    });
    await assert.rejects(
      () => clClient.ping(),
      (err: unknown) => err instanceof McpClientError && err.code === -32004,
    );
    assert.equal(clCancelled, true);

    // 2. Streaming overflow without Content-Length cancels reader immediately.
    let streamCancelled = false;
    let chunksSent = 0;
    const bigChunk = new Uint8Array(1024 * 1024);
    const infiniteStream = new ReadableStream<Uint8Array>({
      pull(controller) {
        chunksSent += 1;
        controller.enqueue(bigChunk);
      },
      cancel() {
        streamCancelled = true;
      },
    });
    const streamClient = new ArcwardMcpClient({
      url: 'https://arcward.test/mcp',
      fetchFn: async () => new Response(infiniteStream, { status: 200 }),
    });
    await assert.rejects(
      () => streamClient.discover(),
      (err: unknown) => err instanceof McpClientError && err.code === -32004,
    );
    assert.equal(streamCancelled, true);
    assert.ok(chunksSent <= 10);

    // 3. Non-OK discover/health & initialize notification cancel response streams.
    let discoverErrCancelled = false;
    let healthErrCancelled = false;
    let notifyCancelled = false;
    const cancelClient = new ArcwardMcpClient({
      url: 'https://arcward.test/mcp',
      fetchFn: async (input, init) => {
        const urlStr = String(input);
        if (urlStr.endsWith('/health')) {
          return new Response(
            new ReadableStream<Uint8Array>({
              cancel() {
                healthErrCancelled = true;
              },
            }),
            { status: 503 },
          );
        }
        if (init?.method === 'GET') {
          return new Response(
            new ReadableStream<Uint8Array>({
              cancel() {
                discoverErrCancelled = true;
              },
            }),
            { status: 502 },
          );
        }
        const body = JSON.parse(String(init?.body ?? '{}')) as { id?: number; method?: string };
        if (body.method === 'notifications/initialized') {
          return new Response(
            new ReadableStream<Uint8Array>({
              cancel() {
                notifyCancelled = true;
              },
            }),
            { status: 202 },
          );
        }
        return makeJsonResponse({
          jsonrpc: '2.0',
          id: body.id ?? 1,
          result: {
            protocolVersion: '2025-03-26',
            capabilities: {},
            serverInfo: { name: 'arcward-mcp', version: '0.12.0' },
          },
        });
      },
    });
    await assert.rejects(() => cancelClient.discover(), McpClientError);
    await assert.rejects(() => cancelClient.health(), McpClientError);
    await cancelClient.initialize();
    assert.equal(discoverErrCancelled, true);
    assert.equal(healthErrCancelled, true);
    assert.equal(notifyCancelled, true);

    // 4. Nullish RPC results and huge timeoutMs fail safely without TypeError or 32-bit overflow.
    const nullResultClient = new ArcwardMcpClient({
      url: 'https://arcward.test/mcp',
      timeoutMs: 1e15,
      fetchFn: async (_input, init) => {
        const body = JSON.parse(String(init?.body ?? '{}')) as { id?: number };
        return makeJsonResponse({ jsonrpc: '2.0', id: body.id ?? 1, result: null });
      },
    });
    assert.deepEqual(await nullResultClient.listTools(), []);
    assert.deepEqual(await nullResultClient.listResources(), []);
    assert.deepEqual(await nullResultClient.listResourceTemplates(), []);
    assert.deepEqual(await nullResultClient.readResource('arcward://generators'), []);
    assert.deepEqual(await nullResultClient.listPrompts(), []);
    assert.deepEqual(await nullResultClient.getPrompt('explore-ringworld'), {
      description: '',
      messages: [],
    });
    assert.deepEqual(await nullResultClient.callTool('ping_tool', {}), {
      text: '',
      structuredContent: {},
      isError: false,
    });

    assert.throws(() => new ArcwardMcpClient({ url: 'https://arcward.test/mcp\r\n' }), RangeError);
    await assert.rejects(
      () => exploreLoop(nullResultClient, null as unknown as { ringKey: string }),
      RangeError,
    );
  });
});
