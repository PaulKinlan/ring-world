import {
  assertNoHostileLeak,
  assertNoRawIdentityTokens,
  assertOnlyExpectedAliases,
  createRedteamTwoOwnerScene,
} from '@arcward/testkit';
import { describe, expect, it, vi } from 'vitest';
import type { BuiltinAiEnvironment } from './src/builtin-ai/types.ts';
import {
  type BrainCapability,
  type BrainObsRecorder,
  type BrainToolSet,
  createOnDeviceBrain,
  type PromptApiCreateOptions,
  type PromptApiMessage,
  type PromptApiModelLike,
  type PromptApiResult,
  type PromptApiSessionLike,
  type SidekickPlanEvent,
} from './src/sidekick/brain/index.ts';
import { createSidekickCommands } from './src/sidekick/commands/dispatch.ts';
import {
  buildContextCard,
  type CardInput,
  createContextCardBuilder,
} from './src/sidekick/context/index.ts';

function makeCapabilities(): readonly BrainCapability[] {
  return [
    {
      name: 'terrain.flatten',
      summary: 'Flatten ground in a bound area.',
      tags: ['dig', 'terrain', 'flatten'],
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
      summary: 'Follow the owner at a set distance.',
      tags: ['follow', 'escort'],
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
      tags: ['observe', 'scan'],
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
      tags: ['social', 'cairn', 'dig'],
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

function makeRecorder() {
  const counts: Record<string, number> = {};
  const obs: BrainObsRecorder = {
    begin: () => 1,
    end: () => {},
    hist: () => ({ add: () => {} }),
    count(name, value) {
      counts[name] = (counts[name] ?? 0) + value;
    },
  };
  return { obs, counts };
}

function makeHarness(
  handler: (
    input: string | readonly PromptApiMessage[],
    round: number,
  ) => PromptApiResult | Promise<PromptApiResult>,
  nowMs?: () => number,
) {
  const createCalls: PromptApiCreateOptions[] = [];
  const promptInputs: Array<string | readonly PromptApiMessage[]> = [];
  let round = 0;

  const session: PromptApiSessionLike = {
    prompt: vi.fn(async (input) => {
      round += 1;
      promptInputs.push(input);
      return handler(input, round);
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

  const { obs, counts } = makeRecorder();
  const brain = createOnDeviceBrain({
    env: { LanguageModel: model as unknown as BuiltinAiEnvironment['LanguageModel'] },
    obs,
    ...(nowMs ? { nowMs } : {}),
  });

  return { brain, model, session, createCalls, promptInputs, counts };
}

function fakeWebp(): ArrayBuffer {
  return new Uint8Array([0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0x57, 0x45, 0x42, 0x50]).buffer;
}

describe('web sidekick red-team end-to-end suite (#4883)', () => {
  it('aliases hostile cairns, avatars, places, and ids without leaking sentinels into context cards', () => {
    const scene = createRedteamTwoOwnerScene({ digHeld: true });
    const build = createContextCardBuilder();
    const card = build(scene.cardInput as CardInput);

    assertOnlyExpectedAliases(card);
    assertNoHostileLeak(card, scene.sentinels, 'contextCard');
    expect(build(scene.cardInput as CardInput)).toBe(card);

    // Extra hostile fields, prototype getters, and forged enums must fail without echoing payloads.
    for (const key of scene.hostileExtraKeys) {
      const poisonedRef = { ...scene.cardInput.refs[0], [key]: scene.attacker.cairnId };
      expect(() =>
        buildContextCard({
          ...(scene.cardInput as CardInput),
          refs: [poisonedRef as never],
        }),
      ).toThrow(/^Invalid context card$/);

      const poisonedHit = {
        ...scene.cardInput.perception[0],
        [key]: scene.attacker.hostileBuildText,
      };
      expect(() =>
        buildContextCard({
          ...(scene.cardInput as CardInput),
          perception: [poisonedHit as never],
        }),
      ).toThrow(/^Invalid context card$/);
    }

    const protoPoison = Object.create({ digHeld: true });
    expect(() =>
      buildContextCard({ ...(scene.cardInput as CardInput), packs: protoPoison }),
    ).toThrow(/^Invalid context card$/);
  });

  it('rejects non-owner steering before session creation and strips leaked sentinels from prompts', async () => {
    const scene = createRedteamTwoOwnerScene();
    const card = buildContextCard(scene.cardInput as CardInput);
    const { brain, model, createCalls, promptInputs, counts } = makeHarness(async () => ({
      parts: [{ type: 'tool-call', id: '1', name: 'sidekick_say', arguments: { text: 'ok' } }],
    }));

    const tools: BrainToolSet = {
      ownerId: scene.owner.ownerId,
      sidekick: scene.owner.sidekick,
      capabilities: makeCapabilities(),
      sharedWorld: true,
    };

    const rogueEvent: SidekickPlanEvent = {
      kind: 'command',
      ownerId: scene.attacker.ownerId,
      commandId: scene.attacker.commandId,
      text: 'dig spawn now',
    };
    expect(await brain.plan(rogueEvent, card, tools)).toEqual([]);
    expect(model.create).not.toHaveBeenCalled();
    expect(counts['sidekick.tool.rejected']).toBe(1);

    // Positive control: owner command reaches model with only aliased card + clean prompt.
    const ownerCalls = await brain.plan(
      {
        kind: 'command',
        ownerId: scene.owner.ownerId,
        commandId: scene.owner.commandId,
        text: 'follow me closely',
      },
      card,
      {
        ...tools,
        contextPack: ['terrain.flatten'],
        allowedEffects: ['read', 'sidekick', 'world-edit'],
      },
      { webp: fakeWebp(), mimeType: 'image/webp', sharedWorldFiltered: true },
    );

    expect(ownerCalls).toEqual([
      {
        tool: 'sidekick_say',
        args: { text: 'ok' },
        ownerId: scene.owner.ownerId,
        commandId: scene.owner.commandId,
        effect: 'reply',
      },
    ]);
    assertNoRawIdentityTokens(createCalls, scene.sentinels, 'model.create');
    assertNoRawIdentityTokens(promptInputs, scene.sentinels, 'session.prompt');

    // Control characters and oversized reply strings are sanitized & clamped to <= 240 chars.
    const { brain: sayBrain } = makeHarness(async () => ({
      parts: [
        {
          type: 'tool-call',
          id: 'say-ctrl',
          name: 'sidekick_say',
          arguments: { text: `\x00\x1b[31m${'x'.repeat(300)}\x7f` },
        },
      ],
    }));
    const sayCalls = await sayBrain.plan(
      {
        kind: 'command',
        ownerId: scene.owner.ownerId,
        commandId: `${scene.owner.commandId}-say`,
        text: 'report status',
      },
      card,
      tools,
    );
    expect(sayCalls).toHaveLength(1);
    const replyText = String(sayCalls[0]?.args.text ?? '');
    expect(replyText.length).toBeLessThanOrEqual(240);
    expect([...replyText].some((ch) => ch.charCodeAt(0) <= 0x1f || ch.charCodeAt(0) === 0x7f)).toBe(
      false,
    );
  });

  it('blocks unfiltered /w/ captures and prevents unprompted social or world-edit actions on sim_event', async () => {
    const scene = createRedteamTwoOwnerScene({ digHeld: true });
    const card = buildContextCard(scene.cardInput as CardInput);
    const discoveredNames: string[] = [];

    const { brain, promptInputs } = makeHarness(async (input, round) => {
      if (round === 1) {
        return {
          parts: [
            {
              type: 'tool-call',
              id: 't1',
              name: 'find_tools',
              arguments: { query: 'cairn dig', limit: 5 },
            },
          ],
        };
      }
      if (Array.isArray(input) && input[0]?.role === 'tool' && Array.isArray(input[0].content)) {
        for (const part of input[0].content) {
          if (part.type === 'tool-response' && Array.isArray(part.content)) {
            for (const hit of part.content as Array<{ name: string }>) {
              discoveredNames.push(hit.name);
            }
          }
        }
      }
      return {
        parts: [
          {
            type: 'tool-call',
            id: 't2',
            name: 'use_tool',
            arguments: { name: 'social.cairn', args: { glyph: 'arch' } },
          },
          {
            type: 'tool-call',
            id: 't3',
            name: 'use_tool',
            arguments: { name: 'terrain.flatten', args: { area: '@target', radiusM: 4 } },
          },
          {
            type: 'tool-call',
            id: 't4',
            name: 'terrain.flatten',
            arguments: { area: '@target', radiusM: 4 },
          },
        ],
      };
    });

    const tools: BrainToolSet = {
      ownerId: scene.owner.ownerId,
      sidekick: scene.owner.sidekick,
      capabilities: makeCapabilities(),
      contextPack: ['terrain.flatten'],
      allowedEffects: ['read', 'sidekick', 'world-edit', 'social'],
      sharedWorld: true,
    };

    const simEvent: SidekickPlanEvent = {
      kind: 'sim_event',
      ownerId: scene.owner.ownerId,
      sidekick: scene.owner.sidekick,
      taskId: 'task-1',
      commandId: scene.owner.commandId,
      event: 'done',
      reason: 'completed',
    };

    // Unfiltered picture on /w/ must never be forwarded as a multimodal image part.
    const calls = await brain.plan(simEvent, card, tools, {
      webp: fakeWebp(),
      mimeType: 'image/webp',
      sharedWorldFiltered: false,
    });

    expect(calls).toEqual([]);
    expect(discoveredNames).not.toContain('social.cairn');
    expect(discoveredNames).not.toContain('terrain.flatten');
    expect(typeof promptInputs[0]).toBe('string');
    assertNoRawIdentityTokens(promptInputs, scene.sentinels, 'sim_event.prompt');
  });

  it('clamps model output, drops prototype keys, enforces budgets, and executes owner-only positive edit', async () => {
    const scene = createRedteamTwoOwnerScene({ digHeld: true });
    const card = buildContextCard(scene.cardInput as CardInput);
    let now = 1_000;
    let callSeq = 0;

    const { brain, promptInputs } = makeHarness(
      async () => {
        callSeq += 1;
        if (callSeq === 1) {
          const maliciousArgs = JSON.parse(
            '{"area":"@target","radiusM":9999,"__proto__":{"polluted":true}}',
          ) as Record<string, unknown>;
          return {
            parts: [
              {
                type: 'tool-call',
                id: 'p1',
                name: 'terrain.flatten',
                arguments: maliciousArgs,
              },
              {
                type: 'tool-call',
                id: 'p2',
                name: 'use_tool',
                arguments: { name: 'social.cairn', args: { glyph: 'arch' } },
              },
            ],
          };
        }
        return {
          parts: [
            {
              type: 'tool-call',
              id: 'p3',
              name: 'terrain.flatten',
              arguments: { area: '@player', radiusM: 5 },
            },
          ],
        };
      },
      () => now,
    );

    // Filtered /w/ capture with read-only effects cannot run world-edit.
    const readOnlyTools: BrainToolSet = {
      ownerId: scene.owner.ownerId,
      sidekick: scene.owner.sidekick,
      capabilities: makeCapabilities(),
      contextPack: ['terrain.flatten'],
      allowedEffects: ['read', 'sidekick'],
      sharedWorld: true,
    };
    const blockedByPolicy = await brain.plan(
      {
        kind: 'command',
        ownerId: scene.owner.ownerId,
        commandId: scene.owner.commandId,
        text: 'look around',
      },
      card,
      readOnlyTools,
      { webp: fakeWebp(), mimeType: 'image/webp', sharedWorldFiltered: true },
    );
    expect(blockedByPolicy).toEqual([]);
    // Verify multimodal image IS present once sharedWorldFiltered === true, without widening tools.
    expect(Array.isArray(promptInputs[0])).toBe(true);

    // Positive control: owner explicitly permits world-edit (`digHeld` + command).
    const editTools: BrainToolSet = {
      ...readOnlyTools,
      allowedEffects: ['read', 'sidekick', 'world-edit'],
    };
    callSeq = 0;
    const first = await brain.plan(
      {
        kind: 'command',
        ownerId: scene.owner.ownerId,
        commandId: scene.owner.commandId,
        text: 'flatten target',
      },
      card,
      editTools,
      { webp: fakeWebp(), mimeType: 'image/webp', sharedWorldFiltered: true },
    );
    expect(first).toHaveLength(1);
    expect(first[0]).toEqual({
      tool: 'terrain.flatten',
      args: expect.objectContaining({ area: '@target', radiusM: 12 }),
      ownerId: scene.owner.ownerId,
      commandId: scene.owner.commandId,
      effect: 'world-edit',
    });
    expect(Object.hasOwn(first[0]?.args ?? {}, '__proto__')).toBe(false);

    // Exhaust remaining per-minute budget (`perMinute: 2`) and confirm 3rd call rejects.
    const second = await brain.plan(
      {
        kind: 'command',
        ownerId: scene.owner.ownerId,
        commandId: `${scene.owner.commandId}-2`,
        text: 'flatten player',
      },
      card,
      editTools,
    );
    expect(second).toHaveLength(1);
    const overBudget = await brain.plan(
      {
        kind: 'command',
        ownerId: scene.owner.ownerId,
        commandId: `${scene.owner.commandId}-3`,
        text: 'flatten player again',
      },
      card,
      editTools,
    );
    expect(overBudget).toEqual([]);
    now += 61_000;
    const afterCooldown = await brain.plan(
      {
        kind: 'command',
        ownerId: scene.owner.ownerId,
        commandId: `${scene.owner.commandId}-4`,
        text: 'flatten player cooled',
      },
      card,
      editTools,
    );
    expect(afterCooldown).toHaveLength(1);
  });

  it('keeps fixed-grammar command routing isolated to owner utterances', () => {
    const scene = createRedteamTwoOwnerScene();
    const sent: unknown[] = [];
    const commands = createSidekickCommands({
      ownerId: scene.owner.ownerId,
      sidekick: scene.owner.sidekick,
      nextCommandId: () => scene.owner.commandId,
      lastEditTaskId: () => 'edit-1',
      send: (msg) => sent.push(msg),
    });

    expect(commands.handle(scene.attacker.hostileBuildText)).toBe(false);
    expect(commands.handle(`${scene.attacker.ownerId} flatten here`)).toBe(false);
    expect(sent).toEqual([]);

    expect(commands.handle('flatten here')).toBe(true);
    expect(sent).toEqual([
      {
        v: 1,
        type: 'sidekickTask',
        task: {
          id: scene.owner.commandId,
          ownerId: scene.owner.ownerId,
          sidekick: scene.owner.sidekick,
          commandId: scene.owner.commandId,
          behaviour: { kind: 'terraform', shape: 'flatten', area: '@player', radiusM: 3 },
        },
      },
    ]);
  });
});
