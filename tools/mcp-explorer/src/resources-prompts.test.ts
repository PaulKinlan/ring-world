import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { executeCli, parseCliArgs } from './cli.ts';
import { ArcwardMcpClient, McpClientError } from './client.ts';
import { buildPromptArguments } from './resources-prompts.ts';

interface CapturedRpc {
  readonly method: string;
  readonly params?: Record<string, unknown>;
  readonly headers: Record<string, string>;
}

function createMockMcpFetch(captured: CapturedRpc[]): typeof fetch {
  return (async (_input: string | URL | Request, init?: RequestInit) => {
    const rawHeaders = (init?.headers ?? {}) as Record<string, string>;
    const bodyText = typeof init?.body === 'string' ? init.body : '{}';
    const rpc = JSON.parse(bodyText) as {
      id?: number;
      method: string;
      params?: Record<string, unknown>;
    };
    captured.push({ method: rpc.method, params: rpc.params, headers: rawHeaders });

    if (rpc.method === 'notifications/initialized') {
      return new Response(null, { status: 202 });
    }

    const ok = (result: unknown) =>
      new Response(JSON.stringify({ jsonrpc: '2.0', id: rpc.id ?? 1, result }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });

    const err = (code: number, message: string, status = 200) =>
      new Response(JSON.stringify({ jsonrpc: '2.0', id: rpc.id ?? 1, error: { code, message } }), {
        status,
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
        serverInfo: { name: 'arcward-headless-mcp', version: '4.1.0' },
      });
    }

    if (rpc.method === 'resources/list') {
      return ok({
        resources: [
          {
            uri: 'arcward://generators',
            name: 'Arcward World Generators & Habitat Presets',
            description: 'Live catalog of registered world generators and curated presets.',
            mimeType: 'application/json',
          },
          {
            uri: 'arcward://guide/navigation',
            name: 'Arcward Navigation & Safety Guide',
            description: 'Wrap-safe coordinates and Option B window-strip safety guide.',
            mimeType: 'text/markdown',
          },
        ],
      });
    }

    if (rpc.method === 'resources/templates/list') {
      return ok({
        resourceTemplates: [
          {
            uriTemplate: 'arcward://world/{ringKey}/profile',
            name: "Ringworld / O'Neill Habitat Astrophysics Profile",
            description: 'Live astrophysics profile for any canonical ring key or preset.',
            mimeType: 'application/json',
          },
        ],
      });
    }

    if (rpc.method === 'resources/read') {
      const uri = typeof rpc.params?.uri === 'string' ? rpc.params.uri : '';
      if (uri === 'arcward://guide/navigation') {
        return ok({
          contents: [
            {
              uri,
              mimeType: 'text/markdown',
              text: '# Arcward Agent Navigation & Safety Guide\n\nStay on land strips with avoidWindowStrips: true.\n',
            },
          ],
        });
      }
      if (uri === 'arcward://world/island-three-banded/profile') {
        return ok({
          contents: [
            {
              uri,
              mimeType: 'application/json',
              text: JSON.stringify({
                ringKey: 'island-three-banded',
                canonicalRingKey: 'island-three-banded',
                profile: { ends: 'caps', bands: 6, radiusM: 3259.5, circumferenceM: 20480 },
              }),
            },
          ],
        });
      }
      return err(-32602, `unknown resource URI: ${uri}`);
    }

    if (rpc.method === 'prompts/list') {
      return ok({
        prompts: [
          {
            name: 'explore-ringworld',
            description: 'Structured autonomous Ringworld expedition briefing.',
            arguments: [
              { name: 'ringKey', description: 'Canonical ring key or preset.', required: true },
              { name: 'goal', description: 'Optional scouting focus.', required: false },
            ],
          },
          {
            name: 'survey-oneill-cylinder',
            description: "O'Neill cylinder interior astrophysics & terrain survey mission.",
            arguments: [
              { name: 'ringKey', description: 'Cylinder preset or ring key.', required: true },
              { name: 'bands', description: 'Optional strip count (1..12).', required: false },
            ],
          },
          {
            name: 'compare-world-biomes',
            description: 'Guided pluggable world-generator biome comparison workflow.',
            arguments: [
              {
                name: 'ends',
                description: 'Optional geometry filter (rim|caps).',
                required: false,
              },
            ],
          },
        ],
      });
    }

    if (rpc.method === 'prompts/get') {
      const name = typeof rpc.params?.name === 'string' ? rpc.params.name : '';
      const args = (rpc.params?.arguments ?? {}) as Record<string, string>;
      if (name === 'explore-ringworld') {
        return ok({
          description: `Autonomous Ringworld expedition mission for "${args.ringKey}" (goal: ${args.goal ?? 'overlook'}).`,
          messages: [
            {
              role: 'user',
              content: {
                type: 'text',
                text: `Explore "${args.ringKey}" focusing on "${args.goal ?? 'overlook'}".`,
              },
            },
          ],
        });
      }
      if (name === 'survey-oneill-cylinder') {
        const bands = args.bands ?? '6';
        return ok({
          description: `O'Neill cylinder survey for "${args.ringKey}" (bands: ${bands}).`,
          messages: [
            {
              role: 'user',
              content: {
                type: 'text',
                text: `Survey cylinder "${args.ringKey}" with bands=${bands} and avoidWindowStrips: true.`,
              },
            },
          ],
        });
      }
      if (name === 'compare-world-biomes') {
        return ok({
          description: `World biome comparison (${args.ends ?? 'all'}).`,
          messages: [
            {
              role: 'user',
              content: {
                type: 'text',
                text: `Compare generators for ends=${args.ends ?? 'all'}.`,
              },
            },
          ],
        });
      }
      return err(-32602, `unknown prompt: ${name}`);
    }

    return err(-32601, `unsupported method: ${rpc.method}`);
  }) as typeof fetch;
}

describe('tools/mcp-explorer — native MCP 2025-03-26 resources/* & prompts/*', () => {
  it('supports typed listResources, listResourceTemplates, readResource, listPrompts, and getPrompt on ArcwardMcpClient', async () => {
    const captured: CapturedRpc[] = [];
    const client = new ArcwardMcpClient({
      url: 'https://arcward.app/mcp',
      agentId: 'agent:cli:test-rp',
      bearerToken: 'secret-tok',
      fetchFn: createMockMcpFetch(captured),
    });

    const resources = await client.listResources();
    assert.equal(resources.length, 2);
    assert.equal(resources[0]?.uri, 'arcward://generators');

    const templates = await client.listResourceTemplates();
    assert.equal(templates.length, 1);
    assert.equal(templates[0]?.uriTemplate, 'arcward://world/{ringKey}/profile');

    const contents = await client.readResource('arcward://guide/navigation');
    assert.equal(contents.length, 1);
    assert.equal(contents[0]?.mimeType, 'text/markdown');
    assert.match(contents[0]?.text ?? '', /avoidWindowStrips/);

    const prompts = await client.listPrompts();
    assert.deepEqual(
      prompts.map((p) => p.name),
      ['explore-ringworld', 'survey-oneill-cylinder', 'compare-world-biomes'],
    );

    const briefing = await client.getPrompt('survey-oneill-cylinder', {
      ringKey: 'island-three-banded',
      bands: '6',
    });
    assert.match(briefing.description, /island-three-banded/);
    assert.equal(briefing.messages[0]?.role, 'user');
    assert.match(briefing.messages[0]?.content.text ?? '', /avoidWindowStrips/);

    // Verify headers & exact JSON-RPC error propagation.
    assert.equal(captured[0]?.headers['X-Arcward-Agent-Id'], 'agent:cli:test-rp');
    assert.equal(captured[0]?.headers.Authorization, 'Bearer secret-tok');
    await assert.rejects(
      () => client.readResource('arcward://unknown'),
      (err: unknown) => err instanceof McpClientError && err.code === -32602,
    );
  });

  it('parses CLI arguments cleanly for resources and prompts commands', () => {
    const resList = parseCliArgs(['resources', '--url', 'https://arcward.app/mcp']);
    assert.equal(resList.command, 'resources');
    assert.equal(resList.readUri, undefined);
    assert.equal(resList.jsonOutput, false);

    const resRead = parseCliArgs([
      'resources',
      '--url',
      'https://arcward.app/mcp',
      '--read',
      'arcward://world/island-three-banded/profile',
      '--json',
    ]);
    assert.equal(resRead.command, 'resources');
    assert.equal(resRead.readUri, 'arcward://world/island-three-banded/profile');
    assert.equal(resRead.jsonOutput, true);

    const promptGet = parseCliArgs([
      'prompts',
      '--url',
      'https://arcward.app/mcp',
      '--get',
      'explore-ringworld',
      '--ring',
      'velvet-ridge',
      '--goal',
      'waterfall',
    ]);
    assert.equal(promptGet.command, 'prompts');
    assert.equal(promptGet.promptName, 'explore-ringworld');
    assert.equal(promptGet.ringKey, 'velvet-ridge');
    assert.equal(promptGet.explicitRing, true);
    assert.equal(promptGet.goal, 'waterfall');

    // compare-world-biomes omits ringKey unless explicitly passed.
    assert.deepEqual(buildPromptArguments({ name: 'compare-world-biomes', ends: 'caps' }), {
      ends: 'caps',
    });
    assert.deepEqual(
      buildPromptArguments({ name: 'survey-oneill-cylinder', bands: 6 }, 'island-three-banded'),
      { ringKey: 'island-three-banded', bands: '6' },
    );

    assert.throws(() => parseCliArgs(['resources', '--read']), /missing value for --read/);
    assert.throws(() => parseCliArgs(['prompts', '--get']), /missing value for --get/);
  });

  it('executes resources (catalog + read) and prompts (catalog + get) in text and JSON formats', async () => {
    const captured: CapturedRpc[] = [];
    const fetchFn = createMockMcpFetch(captured);

    // 1. resources catalog (text)
    const resList = await executeCli(
      parseCliArgs(['resources', '--url', 'https://arcward.app/mcp']),
      fetchFn,
    );
    assert.match(resList.output, /Static Resources \(2\)/);
    assert.match(resList.output, /arcward:\/\/generators/);
    assert.match(resList.output, /arcward:\/\/world\/\{ringKey\}\/profile/);

    // 2. resources --read JSON resource (text pretty-print + --json)
    const resReadText = await executeCli(
      parseCliArgs([
        'resources',
        '--url',
        'https://arcward.app/mcp',
        '--read',
        'arcward://world/island-three-banded/profile',
      ]),
      fetchFn,
    );
    assert.match(
      resReadText.output,
      /Arcward MCP Resource — arcward:\/\/world\/island-three-banded\/profile/,
    );
    assert.match(resReadText.output, /"circumferenceM": 20480/);

    const resReadJson = await executeCli(
      parseCliArgs([
        'resources',
        '--url',
        'https://arcward.app/mcp',
        '--read',
        'arcward://guide/navigation',
        '--json',
      ]),
      fetchFn,
    );
    const parsedRead = JSON.parse(resReadJson.output) as {
      uri: string;
      contents: Array<{ mimeType: string; text: string }>;
    };
    assert.equal(parsedRead.uri, 'arcward://guide/navigation');
    assert.equal(parsedRead.contents[0]?.mimeType, 'text/markdown');

    // 3. prompts catalog (text)
    const promptsList = await executeCli(
      parseCliArgs(['prompts', '--url', 'https://arcward.app/mcp']),
      fetchFn,
    );
    assert.match(promptsList.output, /Prompts \(3\)/);
    assert.match(promptsList.output, /explore-ringworld \(<ringKey> \[goal\]\)/);
    assert.match(promptsList.output, /survey-oneill-cylinder \(<ringKey> \[bands\]\)/);
    assert.match(promptsList.output, /compare-world-biomes \(\[ends\]\)/);

    // 4. prompts --get explore-ringworld (text)
    const promptExplore = await executeCli(
      parseCliArgs([
        'prompts',
        '--url',
        'https://arcward.app/mcp',
        '--get',
        'explore-ringworld',
        '--ring',
        'amber-hollow',
        '--goal',
        'overlook',
      ]),
      fetchFn,
    );
    assert.match(promptExplore.output, /Arcward MCP Prompt — explore-ringworld/);
    assert.match(promptExplore.output, /\[user\]/);
    assert.match(promptExplore.output, /Explore "amber-hollow" focusing on "overlook"/);

    // 5. prompts --get survey-oneill-cylinder (--json)
    const promptCylinder = await executeCli(
      parseCliArgs([
        'prompts',
        '--url',
        'https://arcward.app/mcp',
        '--get',
        'survey-oneill-cylinder',
        '--ring',
        'island-three-banded',
        '--bands',
        '6',
        '--json',
      ]),
      fetchFn,
    );
    const parsedCylinder = JSON.parse(promptCylinder.output) as {
      name: string;
      arguments: Record<string, string>;
      prompt: { messages: Array<{ content: { text: string } }> };
    };
    assert.equal(parsedCylinder.name, 'survey-oneill-cylinder');
    assert.deepEqual(parsedCylinder.arguments, { ringKey: 'island-three-banded', bands: '6' });
    assert.match(parsedCylinder.prompt.messages[0]?.content.text ?? '', /bands=6/);

    // 6. prompts --get compare-world-biomes --ends caps (verifies ringKey is NOT injected!)
    const promptBiomes = await executeCli(
      parseCliArgs([
        'prompts',
        '--url',
        'https://arcward.app/mcp',
        '--get',
        'compare-world-biomes',
        '--ends',
        'caps',
        '--json',
      ]),
      fetchFn,
    );
    const parsedBiomes = JSON.parse(promptBiomes.output) as {
      arguments: Record<string, string>;
    };
    assert.deepEqual(parsedBiomes.arguments, { ends: 'caps' });
  });
});
