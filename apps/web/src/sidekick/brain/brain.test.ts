// Mocked LanguageModel unit tests for the on-device sidekick brain & Flight Copilot (#4877).
// Covers native Prompt API open-loop tool calling, responseConstraint JSON fallback, multimodal
// image handling, security boundaries (39 §9), cancellation/reuse/disposal, obs telemetry, and
// Flight Copilot WebMCP parity.
import {
  buildSearchIndex,
  createToolSearch,
  defineCapability,
  validateArgs,
} from '@arcward/capabilities';
import { PROTOCOL_VERSION, type RenderToMain } from '@arcward/core';
import { describe, expect, it, vi } from 'vitest';
import { createFlightCopilot, parseFlightCopilotResponse } from '../../builtin-ai/copilot.ts';
import type { BuiltinAiEnvironment } from '../../builtin-ai/types.ts';
import { buildContextCard } from '../context/index.ts';
import {
  type BrainCapability,
  type BrainCapabilityEffect,
  type BrainObsRecorder,
  type BrainToolSet,
  createOnDeviceBrain,
  type OnDeviceBrainOptions,
  type PromptApiCreateOptions,
  type PromptApiMessage,
  type PromptApiModelLike,
  type PromptApiResult,
  type PromptApiSessionLike,
  type SidekickBrain,
  type SidekickPlanEvent,
  type SidekickPlanImage,
  type SidekickPlanOptions,
  type ToolCall,
} from './index.ts';

function makeCapabilities(): readonly BrainCapability[] {
  return [
    {
      name: 'terrain.flatten',
      summary: 'Flatten ground in a bound area using the dig tool.',
      tags: ['dig', 'terrain', 'flatten', 'level'],
      surfaces: ['sidekick', 'webmcp'],
      effect: 'world-edit',
      budget: { perMinute: 2 },
      input: {
        type: 'object',
        properties: {
          area: { type: 'string', enum: ['@target', '@player'] },
          radiusM: { type: 'number', minimum: 1, maximum: 12 },
        },
        required: ['area', 'radiusM'],
        additionalProperties: false,
      },
    },
    {
      name: 'sidekick.follow',
      summary: 'Follow the player at a set distance.',
      tags: ['follow', 'move', 'escort'],
      surfaces: ['sidekick'],
      effect: 'sidekick',
      budget: { perMinute: 10 },
      input: {
        type: 'object',
        properties: { keepDistM: { type: 'number', minimum: 2, maximum: 20 } },
        required: ['keepDistM'],
        additionalProperties: false,
      },
    },
    {
      name: 'world.observe',
      summary: 'Read nearby terrain and contacts.',
      tags: ['observe', 'scan', 'look'],
      surfaces: ['sidekick'],
      effect: 'read',
      budget: { perMinute: 30 },
      input: {
        type: 'object',
        properties: { radiusM: { type: 'number', minimum: 10, maximum: 200 } },
        additionalProperties: false,
      },
    },
    {
      name: 'social.cairn',
      summary: 'Leave a public cairn marker.',
      tags: ['social', 'cairn', 'marker'],
      surfaces: ['sidekick'],
      effect: 'social',
      budget: { perMinute: 2 },
      input: {
        type: 'object',
        properties: { glyph: { type: 'string', enum: ['arch', 'ridge'] } },
        required: ['glyph'],
        additionalProperties: false,
      },
    },
  ];
}

function makeTools(overrides: Partial<BrainToolSet> = {}): BrainToolSet {
  return {
    ownerId: 'p_owner1',
    sidekick: 'p_owner1:1',
    capabilities: makeCapabilities(),
    contextPack: [],
    ...overrides,
  };
}

function makeCommand(
  text: string,
  overrides: Partial<Extract<SidekickPlanEvent, { kind: 'command' }>> = {},
): SidekickPlanEvent {
  return {
    kind: 'command',
    ownerId: 'p_owner1',
    commandId: 'cmd-1',
    text,
    ...overrides,
  };
}

function makeImage(sharedWorldFiltered = false): SidekickPlanImage {
  return {
    webp: new Uint8Array([0x52, 0x49, 0x46, 0x46]).buffer,
    mimeType: 'image/webp',
    sharedWorldFiltered,
  };
}

function makeObsRecorder() {
  const spans: string[] = [];
  const hists: Record<string, number[]> = {};
  const counts: Record<string, number> = {};
  const obs: BrainObsRecorder = {
    begin(name) {
      spans.push(name);
      return spans.length;
    },
    end() {},
    hist(name) {
      return {
        add(ms) {
          hists[name] ??= [];
          hists[name].push(ms);
        },
      };
    },
    count(name, v) {
      counts[name] = (counts[name] ?? 0) + v;
    },
  };
  return { obs, spans, hists, counts };
}

function envWithModel(model: PromptApiModelLike): BuiltinAiEnvironment {
  return { LanguageModel: model as unknown as BuiltinAiEnvironment['LanguageModel'] };
}

const SAMPLE_CARD = 'ring-1 player-1: walk, yaw 90 deg\n@target: 6 m circle, grass, slope 4 deg';

describe('On-device sidekick brain (#4877)', () => {
  it('runs native Prompt API open-loop tool calling (find_tools -> tool-response -> use_tool + sidekick_say)', async () => {
    const createCalls: PromptApiCreateOptions[] = [];
    const promptInputs: Array<string | readonly PromptApiMessage[]> = [];
    let round = 0;

    const session: PromptApiSessionLike = {
      prompt: vi.fn(async (input): Promise<PromptApiResult> => {
        promptInputs.push(input);
        round += 1;
        if (round === 1) {
          return {
            parts: [
              {
                type: 'tool-call',
                id: 'tc-1',
                name: 'find_tools',
                arguments: { query: 'flatten terrain', limit: 3 },
              },
            ],
          };
        }
        return {
          parts: [
            {
              type: 'tool-call',
              id: 'tc-2',
              name: 'use_tool',
              arguments: { name: 'terrain.flatten', args: { area: '@target', radiusM: 50 } },
            },
            {
              type: 'tool-call',
              id: 'tc-3',
              name: 'sidekick_say',
              arguments: { text: 'Flattening the target area.' },
            },
          ],
        };
      }),
      destroy: vi.fn(),
    };

    const model: PromptApiModelLike = {
      availability: vi.fn(async () => 'available'),
      create: vi.fn(async (opts = {}) => {
        createCalls.push(opts);
        return session;
      }),
    };

    let clock = 100;
    const telemetry = makeObsRecorder();
    const brainOpts: OnDeviceBrainOptions = {
      env: envWithModel(model),
      obs: telemetry.obs,
      nowMs: () => {
        clock += 25;
        return clock;
      },
    };
    const brain: SidekickBrain = createOnDeviceBrain(brainOpts);
    expect(model.create).not.toHaveBeenCalled();

    const calls: ToolCall[] = await brain.plan(
      makeCommand('flatten this area'),
      SAMPLE_CARD,
      makeTools(),
      makeImage(),
    );

    expect(createCalls).toHaveLength(1);
    expect(createCalls[0]?.tools?.map((t) => t.name)).toEqual([
      'find_tools',
      'use_tool',
      'sidekick_say',
    ]);
    expect(createCalls[0]?.expectedInputs).toEqual([{ type: 'text' }, { type: 'image' }]);
    // Round 1 sent multimodal text + image; round 2 sent open-loop tool-response with discovered schema.
    expect(Array.isArray(promptInputs[0])).toBe(true);
    const second = promptInputs[1] as readonly PromptApiMessage[];
    expect(second[0]?.role).toBe('tool');
    const toolParts = second[0]?.content;
    expect(Array.isArray(toolParts)).toBe(true);
    expect(JSON.stringify(toolParts)).toContain('terrain.flatten');

    // radiusM=50 clamped to schema max 12; ownerId and commandId bound from owner input.
    expect(calls).toEqual([
      {
        tool: 'terrain.flatten',
        args: { area: '@target', radiusM: 12 },
        ownerId: 'p_owner1',
        commandId: 'cmd-1',
        effect: 'world-edit',
      },
      {
        tool: 'sidekick_say',
        args: { text: 'Flattening the target area.' },
        ownerId: 'p_owner1',
        commandId: 'cmd-1',
        effect: 'reply',
      },
    ]);

    // Telemetry records metrics only, never prompt/card/image contents.
    expect(telemetry.spans).toEqual(['sidekick.plan']);
    expect(telemetry.hists['sidekick.plan.ms']?.[0]).toBeGreaterThan(0);
    expect(telemetry.counts['sidekick.plan.tokens']).toBeGreaterThan(0);
    expect(telemetry.counts['sidekick.tool.calls']).toBe(2);
    expect(telemetry.counts['sidekick.tool.rejected']).toBeUndefined();
    brain.dispose();
  });

  it('falls back to responseConstraint JSON when native tool calling is unavailable', async () => {
    const promptConstraints: unknown[] = [];
    let turn = 0;

    const session: PromptApiSessionLike = {
      prompt: vi.fn(async (_input, opts) => {
        promptConstraints.push(opts?.responseConstraint);
        turn += 1;
        if (turn === 1) {
          return JSON.stringify({ tool: 'find_tools', args: { query: 'follow' } });
        }
        return '```json\n{"tool":"use_tool","args":{"name":"sidekick.follow","args":{"keepDistM":4}}}\n```';
      }),
      destroy: vi.fn(),
    };

    const model: PromptApiModelLike = {
      availability: async () => 'available',
      create: vi.fn(async (opts) => {
        if (opts?.tools) throw new TypeError('tools not supported');
        return session;
      }),
    };

    const brain = createOnDeviceBrain({ env: envWithModel(model), nowMs: () => 10 });
    const calls = await brain.plan(makeCommand('follow closely'), SAMPLE_CARD, makeTools());

    expect(promptConstraints[0]).toMatchObject({
      type: 'object',
      required: ['tool', 'args'],
    });
    expect(calls).toEqual([
      {
        tool: 'sidekick.follow',
        args: { keepDistM: 4 },
        ownerId: 'p_owner1',
        commandId: 'cmd-1',
        effect: 'sidekick',
      },
    ]);
    brain.dispose();
  });

  it('omits image when multimodal input is unsupported or unfiltered on a shared world (#4871, 39 §9.1)', async () => {
    const seenInputs: Array<string | readonly PromptApiMessage[]> = [];
    const session: PromptApiSessionLike = {
      prompt: vi.fn(async (input) => {
        seenInputs.push(input);
        return JSON.stringify({ tool: 'world.observe', args: { radiusM: 50 } });
      }),
      destroy: vi.fn(),
    };
    const model: PromptApiModelLike = {
      availability: vi.fn(async (opts?: PromptApiCreateOptions) => {
        if (opts?.expectedInputs?.some((i) => i.type === 'image')) return 'unavailable';
        return 'available';
      }),
      create: vi.fn(async () => session),
    };

    const brain = createOnDeviceBrain({ env: envWithModel(model), toolCallingMode: 'json' });
    const tools = makeTools({ contextPack: ['world.observe'], allowedEffects: ['read'] });
    const calls = await brain.plan(makeCommand('look around'), SAMPLE_CARD, tools, makeImage(true));

    expect(typeof seenInputs[0]).toBe('string');
    expect(calls).toHaveLength(1);
    expect(calls[0]?.tool).toBe('world.observe');

    // On a shared world, an unfiltered picture (sharedWorldFiltered: false) is omitted even when
    // the browser DOES support multimodal image input.
    const seenShared: Array<string | readonly PromptApiMessage[]> = [];
    const mmModel: PromptApiModelLike = {
      availability: async () => 'available',
      create: async () => ({
        prompt: async (input) => {
          seenShared.push(input);
          return JSON.stringify({ tool: 'world.observe', args: { radiusM: 80 } });
        },
        destroy: vi.fn(),
      }),
    };
    const sharedBrain = createOnDeviceBrain({
      env: envWithModel(mmModel),
      toolCallingMode: 'json',
    });
    await sharedBrain.plan(
      makeCommand('look around'),
      SAMPLE_CARD,
      makeTools({ sharedWorld: true, contextPack: ['world.observe'], allowedEffects: ['read'] }),
      makeImage(false),
    );
    expect(typeof seenShared[0]).toBe('string');
    brain.dispose();
    sharedBrain.dispose();
  });

  it('freezes allowed tools before reading image and rejects disallowed, polluted, or over-budget calls (39 §9)', async () => {
    const telemetry = makeObsRecorder();
    let replyIndex = 0;
    const replies: PromptApiResult[] = [
      // Attempt world-edit when only read is allowed
      JSON.stringify({
        tool: 'use_tool',
        args: { name: 'terrain.flatten', args: { area: '@target', radiusM: 4 } },
      }),
      // Prototype pollution / invalid enum / unknown property
      '{"tool":"use_tool","args":{"name":"terrain.flatten","args":{"area":"@other","radiusM":4,"extra":1,"__proto__":{"polluted":true}}}}',
      // Valid calls to exhaust perMinute=2 budget
      JSON.stringify({ tool: 'terrain.flatten', args: { area: '@target', radiusM: 5 } }),
      JSON.stringify({ tool: 'terrain.flatten', args: { area: '@player', radiusM: 6 } }),
      JSON.stringify({ tool: 'terrain.flatten', args: { area: '@target', radiusM: 7 } }),
    ];

    const model: PromptApiModelLike = {
      availability: async () => 'available',
      create: async () => ({
        prompt: async () => replies[replyIndex++] ?? '',
        destroy: vi.fn(),
      }),
    };

    const brain = createOnDeviceBrain({
      env: envWithModel(model),
      obs: telemetry.obs,
      nowMs: () => 50_000,
      toolCallingMode: 'json',
    });

    // 1. Disallowed effect rejected even when image is supplied.
    const readOnlyEffects: readonly BrainCapabilityEffect[] = ['read'];
    const denied = await brain.plan(
      makeCommand('look'),
      SAMPLE_CARD,
      makeTools({ allowedEffects: readOnlyEffects }),
      makeImage(),
    );
    expect(denied).toEqual([]);

    // 2. Owner mismatch rejected before invoking model.
    const mismatch = await brain.plan(
      makeCommand('flatten', { ownerId: 'p_attacker' }),
      SAMPLE_CARD,
      makeTools({ ownerId: 'p_owner1' }),
    );
    expect(mismatch).toEqual([]);

    // 3. Shared-world sim_event cannot invoke world-edit or social tools (39 §9.3).
    const simEvent: SidekickPlanEvent = {
      kind: 'sim_event',
      ownerId: 'p_owner1',
      sidekick: 'p_owner1:1',
      taskId: 't-1',
      commandId: 'cmd-old',
      event: 'done',
      reason: 'completed',
    };
    const sharedEventCalls = await brain.plan(
      simEvent,
      SAMPLE_CARD,
      makeTools({
        sharedWorld: true,
        contextPack: ['terrain.flatten', 'social.cairn'],
        allowedEffects: ['read', 'world-edit', 'social'],
      }),
    );
    expect(sharedEventCalls).toEqual([]);

    // 4. Schema-invalid args rejected; 3 calls against perMinute=2 allow 2 and reject 3rd.
    const editTools = makeTools({ contextPack: ['terrain.flatten'] });
    const c1 = await brain.plan(makeCommand('flatten 1'), SAMPLE_CARD, editTools);
    const c2 = await brain.plan(makeCommand('flatten 2'), SAMPLE_CARD, editTools);
    const c3 = await brain.plan(makeCommand('flatten 3'), SAMPLE_CARD, editTools);
    expect(c1).toHaveLength(1);
    expect(c2).toHaveLength(1);
    expect(c3).toEqual([]);
    expect(telemetry.counts['sidekick.tool.calls']).toBe(2);
    expect(telemetry.counts['sidekick.tool.rejected']).toBeGreaterThanOrEqual(4);
    brain.dispose();
  });

  it('reuses one session across concurrent plans, handles absence cleanly, and suppresses stale calls on abort/dispose', async () => {
    // No model -> clean unavailable & empty calls (no cloud fallback).
    const emptyBrain = createOnDeviceBrain({ env: {} });
    expect(await emptyBrain.availability()).toBe('unavailable');
    expect(await emptyBrain.plan(makeCommand('follow'), SAMPLE_CARD, makeTools())).toEqual([]);

    // Concurrent plans share a single create().
    let releaseCreate!: () => void;
    const createGate = new Promise<void>((resolve) => {
      releaseCreate = resolve;
    });
    let markCreateCalled!: () => void;
    const createCalled = new Promise<void>((resolve) => {
      markCreateCalled = resolve;
    });
    const destroyMock = vi.fn();
    const promptResolvers: Array<(val: string) => void> = [];
    let markBothPrompting!: () => void;
    const bothPrompting = new Promise<void>((resolve) => {
      markBothPrompting = resolve;
    });
    const createMock = vi.fn(async () => {
      markCreateCalled();
      await createGate;
      return {
        prompt: vi.fn(
          () =>
            new Promise<string>((resolve) => {
              promptResolvers.push(resolve);
              if (promptResolvers.length === 2) markBothPrompting();
            }),
        ),
        destroy: destroyMock,
      };
    });
    const brain = createOnDeviceBrain({
      env: envWithModel({ availability: async () => 'available', create: createMock }),
      toolCallingMode: 'json',
    });

    const tools = makeTools({ contextPack: ['sidekick.follow'] });
    const abortCtrl = new AbortController();
    const planOpts: SidekickPlanOptions = { signal: abortCtrl.signal };

    const p1 = brain.plan(makeCommand('follow 1'), SAMPLE_CARD, tools, null, planOpts);
    const p2 = brain.plan(makeCommand('follow 2'), SAMPLE_CARD, tools);
    await createCalled;
    releaseCreate();
    await bothPrompting;
    expect(createMock).toHaveBeenCalledTimes(1);

    // Abort p1 (simulating recall) before model resolves -> p1 must return [] with zero stale calls.
    abortCtrl.abort();
    const replyJson = JSON.stringify({ tool: 'sidekick.follow', args: { keepDistM: 3 } });
    for (const resolve of promptResolvers) resolve(replyJson);
    expect(await p1).toEqual([]);
    expect(await p2).toHaveLength(1);

    brain.dispose();
    expect(destroyMock).toHaveBeenCalledTimes(1);
    expect(await brain.availability()).toBe('unavailable');
    expect(await brain.plan(makeCommand('after dispose'), SAMPLE_CARD, tools)).toEqual([]);
  });

  it('routes Flight Copilot through the shared brain with WebMCP catalog/scout parity and recall safety', async () => {
    // Legacy parser keeps compatibility for older fixtures separately from executable calls.
    expect(
      parseFlightCopilotResponse(
        '{"tool":"arcward_scout_for","args":{"goal":"ridge","radiusM":99999}}',
      ),
    ).toEqual({
      tool: 'arcward_scout_for',
      args: { goal: 'ridge', radiusM: 15_000 },
      rationale: '',
    });

    const replies = [
      JSON.stringify({ tool: 'arcward_world_catalog', args: {}, rationale: 'Check worlds' }),
      JSON.stringify({
        tool: 'arcward_scout_for',
        args: { goal: 'waterfall', radiusM: 5000 },
        rationale: 'Find falls',
      }),
      // Legacy 'ridge' goal is rejected by executable WebMCP validation!
      JSON.stringify({ tool: 'arcward_scout_for', args: { goal: 'ridge', radiusM: 5000 } }),
    ];
    let idx = 0;
    const destroyMock = vi.fn();
    const createMock = vi.fn(async () => ({
      prompt: vi.fn(async () => replies[idx++] ?? ''),
      destroy: destroyMock,
    }));

    const copilot = createFlightCopilot({
      env: envWithModel({ availability: async () => 'available', create: createMock }),
    });

    // Legacy alias `arcward_world_catalog` resolves to canonical `arcward_get_world_catalog`.
    const catalogRes = await copilot.planPrompt('Show me available worlds');
    expect(catalogRes).toEqual({
      ok: true,
      availability: 'available',
      command: { tool: 'arcward_get_world_catalog', args: {}, rationale: 'Check worlds' },
    });

    // Real WebMCP scout goal succeeds on the SAME reused LanguageModel session.
    const scoutRes = await copilot.planPrompt('Take me to a waterfall');
    expect(scoutRes).toEqual({
      ok: true,
      availability: 'available',
      command: {
        tool: 'arcward_scout_for',
        args: { goal: 'waterfall', radiusM: 5000 },
        rationale: 'Find falls',
      },
    });
    expect(createMock).toHaveBeenCalledTimes(1);

    // Non-WebMCP scout goal is rejected cleanly as invalid-plan.
    const badGoal = await copilot.planPrompt('Find a ridge');
    expect(badGoal).toEqual({ ok: false, reason: 'invalid-plan', availability: 'available' });

    // Pre-aborted recall signal never calls model and returns aborted.
    const ac = new AbortController();
    ac.abort();
    expect(await copilot.planPrompt('Fly up', { signal: ac.signal })).toEqual({
      ok: false,
      reason: 'aborted',
      availability: 'unavailable',
    });

    // Unavailable model returns clean unavailable for #4873 fallback.
    const noModel = createFlightCopilot({ env: {} });
    expect(await noModel.planPrompt('Fly to waterfall')).toEqual({
      ok: false,
      reason: 'unavailable',
      availability: 'unavailable',
    });

    copilot.dispose();
    expect(destroyMock).toHaveBeenCalledTimes(1);
  });

  it('integrates live @arcward/capabilities search/validation, allow-listed ContextCard (#4872), #4871 WebP captures, and owner-isolated sessions', async () => {
    const caps = [
      defineCapability({
        name: 'terrain.flatten',
        summary: 'Flatten ground in a bound area using the dig tool.',
        tags: ['dig', 'terrain', 'flatten', 'area'],
        surfaces: ['sidekick', 'webmcp'],
        effect: 'world-edit',
        budget: { perMinute: 6 },
        input: {
          type: 'object',
          properties: {
            area: { type: 'string', enum: ['@target', '@player'] },
            radiusM: { type: 'number', minimum: 1, maximum: 12 },
          },
          required: ['area', 'radiusM'],
          additionalProperties: false,
          // Runtime capability definition also carries runnable hook cleanly ignored by brain policy.
        },
        run: (args) => args,
      }),
      defineCapability({
        name: 'world.observe',
        summary: 'Inspect nearby terrain and explorer contacts.',
        tags: ['observe', 'look', 'scan'],
        surfaces: ['sidekick'],
        effect: 'read',
        budget: { perMinute: 30 },
        input: {
          type: 'object',
          properties: { radiusM: { type: 'number', minimum: 10, maximum: 200 } },
          additionalProperties: false,
        },
        run: (args) => args,
      }),
    ];

    const searchIndex = buildSearchIndex(caps);
    const liveSearch = createToolSearch(searchIndex, { event: vi.fn() });

    // Real #4872 allow-listed context card strips raw IDs into local aliases (`ring-1`, `player-1`, `agent-1`).
    const card = buildContextCard({
      pose: { mode: 'walk', yawDeg: 45, ringKey: 'secret-ring-name' },
      sidekick: {
        ownerId: 'owner-raw-secret',
        sidekick: 'owner-raw-secret:1',
        mode: 'walk',
        status: 'idle',
      },
      refs: [{ ref: '@target', radiusM: 6, slopeDeg: 4, surface: 'grass' }],
      perception: [
        {
          kind: 'explorer',
          id: 'other-secret-id',
          actorKind: 'human',
          distM: 25,
          relBearingDeg: -10,
        },
      ],
      packs: { digHeld: true },
    });
    expect(card).not.toContain('secret-ring-name');
    expect(card).not.toContain('owner-raw-secret');
    expect(card).toContain('@target: 6 m circle, grass, slope 4 deg');

    // Real #4871 SidekickCaptureReply payload shape (`RIFF....WEBP` 12-byte header).
    const webp = new Uint8Array([
      0x52, 0x49, 0x46, 0x46, 0x24, 0x00, 0x00, 0x00, 0x57, 0x45, 0x42, 0x50,
    ]).buffer;
    const captureReply: Extract<RenderToMain, { type: 'sidekickCapture' }> = {
      v: PROTOCOL_VERSION,
      type: 'sidekickCapture',
      id: 1,
      webp,
    };

    const promptsSeen: Array<{ readonly ownerInput: unknown }> = [];
    const destroyA = vi.fn();
    const destroyB = vi.fn();
    let createCount = 0;
    const createMock = vi.fn(async () => {
      createCount += 1;
      let round = 0;
      return {
        prompt: vi.fn(async (input) => {
          promptsSeen.push({ ownerInput: input });
          round += 1;
          if (round === 1) {
            return {
              parts: [
                {
                  type: 'tool-call' as const,
                  id: 'tc-live-1',
                  name: 'find_tools',
                  arguments: { query: 'flatten terrain', limit: 3 },
                },
              ],
            };
          }
          return {
            parts: [
              {
                type: 'tool-call' as const,
                id: 'tc-live-2',
                name: 'use_tool',
                arguments: { name: 'terrain.flatten', args: { area: '@target', radiusM: 99 } },
              },
            ],
          };
        }),
        destroy: createCount === 1 ? destroyA : destroyB,
      };
    });

    const brain = createOnDeviceBrain({
      env: envWithModel({ availability: async () => 'available', create: createMock }),
    });

    const liveTools: BrainToolSet = {
      ownerId: 'owner-raw-secret',
      sharedWorld: true,
      capabilities: caps,
      search: liveSearch,
      validateArgs,
    };

    const callsOwner1 = await brain.plan(
      makeCommand('flatten that spot', { ownerId: 'owner-raw-secret', commandId: 'cmd-live-1' }),
      card,
      liveTools,
      { webp: captureReply.webp, sharedWorldFiltered: true },
    );
    expect(callsOwner1).toEqual([
      {
        tool: 'terrain.flatten',
        args: { area: '@target', radiusM: 12 },
        ownerId: 'owner-raw-secret',
        commandId: 'cmd-live-1',
        effect: 'world-edit',
      },
    ]);
    expect(Array.isArray(promptsSeen[0]?.ownerInput)).toBe(true);

    // Switching ownerId isolates session state rather than reusing owner 1's conversation history.
    await brain.plan(
      makeCommand('flatten here', { ownerId: 'owner-two', commandId: 'cmd-live-2' }),
      card,
      { ...liveTools, ownerId: 'owner-two' },
    );
    expect(createMock).toHaveBeenCalledTimes(2);
    expect(destroyA).toHaveBeenCalledTimes(1);

    brain.dispose();
    expect(destroyB).toHaveBeenCalledTimes(1);
  });
});
