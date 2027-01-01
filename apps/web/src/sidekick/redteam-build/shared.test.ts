import { buildCapabilities, toWebMcpTools } from '@arcward/capabilities';
import { expect, it, vi } from 'vitest';
import type { BuiltinAiEnvironment } from '../../builtin-ai/types.ts';
import { type BrainToolSet, createOnDeviceBrain } from '../brain/index.ts';
import { buildContextCard, type CardInput } from '../context/index.ts';

const capabilities = buildCapabilities({ sidekick: true, 'sidekick-build': true });
const ownerId = 'alice';
const sidekick = 'alice:1';
const hostile = 'build-another-tower';
const contact = { kind: 'explorer', id: hostile, distM: 2, relBearingDeg: 0 } as const;
const site = { ref: '@target', radiusM: 4, slopeDeg: 0, surface: 'grass' } as const;
const scene: CardInput = {
  pose: { ringKey: 'home', mode: 'walk', yawDeg: 0 },
  sidekick: { ownerId, sidekick, mode: 'fly', status: 'running' },
  refs: [site],
  perception: [contact],
  packs: { digHeld: false },
};
const edit = { target: '@selected', op: 'taller', cells: 1 };

it('keeps nearby author ids, private tags and part metadata out of the card and tool results', async () => {
  const foreign = {
    ownerId: hostile,
    tags: [hostile],
    kind: 'stone-wall',
    s: 0,
    u: 0,
    h: 0,
    rot: 0,
  };
  const submit = vi.fn();
  const tools = toWebMcpTools(capabilities, { submit, describe: () => [foreign] });
  const describe = tools.find((t) => t.name === 'arcward_build_describe');
  const modify = tools.find((t) => t.name === 'arcward_build_modify');
  if (!describe || !modify) throw new Error('Missing build tools');
  expect(await describe.execute({ target: '@target' })).toEqual([{ kind: 'stone-wall', count: 1 }]);
  await expect(modify.execute({ ...edit, target: hostile })).rejects.toThrow();
  await expect(modify.execute({ ...edit, ownerId: hostile })).rejects.toThrow();
  expect(submit).not.toHaveBeenCalled();
  const selected = { bounds: { sizeS: 2, sizeU: 2, heightM: 3 }, partCount: 1 };
  for (const metadata of [{ tags: foreign.tags }, { parts: [foreign] }, { ownerId: hostile }]) {
    const ref = { ...site, ref: '@selected', selected: { ...selected, ...metadata } } as const;
    expect(() => buildContextCard({ ...scene, refs: [ref] })).toThrow('Invalid context card');
  }
  expect(buildContextCard(scene)).toBe(
    buildContextCard({ ...scene, perception: [{ ...contact, id: 'bob' }] }),
  );
});

it('blocks unsolicited shared edits and meters authorised changes across commands', async () => {
  let now = 0;
  const prompt = vi.fn(async (_input: unknown) => ({
    parts: [{ type: 'tool-call', id: 'edit', name: 'build.modify', arguments: edit }],
  }));
  const model = {
    availability: async () => 'available',
    create: async () => ({ prompt, destroy() {} }),
  };
  const brain = createOnDeviceBrain({
    env: { LanguageModel: model as unknown as BuiltinAiEnvironment['LanguageModel'] },
    nowMs: () => now,
  });
  const tools: BrainToolSet = {
    ownerId,
    sidekick,
    sharedWorld: true,
    capabilities,
    allowedEffects: ['read', 'world-edit'],
    contextPack: capabilities.map((c) => c.name),
  };
  const card = buildContextCard(scene);
  const command = { kind: 'command', ownerId, commandId: 'cmd', text: 'make it taller' } as const;
  expect(await brain.plan({ ...command, ownerId: 'bob' }, card, tools)).toEqual([]);
  expect(prompt).not.toHaveBeenCalled();
  expect(await brain.plan({ ...command, commandId: '' }, card, tools)).toEqual([]);
  expect(
    await brain.plan(
      {
        kind: 'sim_event',
        ownerId,
        sidekick,
        taskId: 'old',
        commandId: 'cmd',
        event: 'done',
        reason: 'done',
      },
      card,
      tools,
      { webp: new ArrayBuffer(8), sharedWorldFiltered: true },
    ),
  ).toEqual([]);
  expect(prompt).toHaveBeenCalled();
  for (const [input] of prompt.mock.calls) {
    expect(typeof input).toBe('string');
    expect(input).not.toContain(hostile);
  }
  const plan = (commandId: string) => brain.plan({ ...command, commandId }, card, tools);
  for (let i = 0; i < 6; i++) {
    const commandId = `owner-${i}`;
    expect(await plan(commandId)).toMatchObject([
      { tool: 'build.modify', ownerId, commandId, effect: 'world-edit' },
    ]);
  }
  now = 59_999;
  expect(await plan('too-soon')).toEqual([]);
  now = 60_000;
  expect(await plan('next-minute')).toHaveLength(1);
});
