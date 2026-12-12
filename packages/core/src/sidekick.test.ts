import { describe, expect, expectTypeOf, it } from 'vitest';
import {
  isMessage,
  type MainToRender,
  type MainToSim,
  type RenderToMain,
  type SidekickBehaviour,
  type SidekickId,
  type SidekickRef,
  type SidekickTask,
  type SimToMain,
} from './index.ts';

const toSim = [
  'sidekickSpawn',
  'sidekickTask',
  'sidekickRecall',
  'sidekickUndo',
  'resolveRefs',
  'sidekickSnapshotRequest',
  'sidekickRestore',
] as const satisfies readonly MainToSim['type'][];
const fromSim = [
  'sidekickState',
  'sidekickEvent',
  'refsResolved',
  'sidekickSnapshot',
] as const satisfies readonly SimToMain['type'][];
const toRender = 'captureForSidekick' satisfies MainToRender['type'];
const fromRender = 'sidekickCapture' satisfies RenderToMain['type'];

describe('sidekick worker contract', () => {
  it('recognises all 13 envelopes only at v1 (not payload validation)', () => {
    expect(isMessage({ type: 'sidekickUnknown', v: 1 })).toBe(false);
    for (const type of [...toSim, ...fromSim, toRender, fromRender]) {
      expect(isMessage({ type, v: 1 }), type).toBe(true);
      expect(isMessage({ type, v: 2 }), type).toBe(false);
      expect(isMessage({ type }), type).toBe(false);
    }
  });

  it('keeps channel direction and snapshot round trips typed', () => {
    type Restore = Extract<MainToSim, { type: 'sidekickRestore' }>;
    type Snapshot = Extract<SimToMain, { type: 'sidekickSnapshot' }>;
    expectTypeOf<Restore['v']>().toEqualTypeOf<1>();
    expectTypeOf<Restore['snapshot']>().toEqualTypeOf<Snapshot['snapshot']>();
    expectTypeOf<
      Extract<MainToSim, { type: typeof fromRender | (typeof fromSim)[number] }>
    >().toBeNever();
    expectTypeOf<
      Extract<SimToMain, { type: typeof toRender | (typeof toSim)[number] }>
    >().toBeNever();
    expectTypeOf<Extract<MainToRender, { type: typeof fromRender }>>().toBeNever();
    expectTypeOf<Extract<RenderToMain, { type: typeof toRender }>>().toBeNever();
  });

  it('narrows a task by message and behaviour; identity and command are required', () => {
    const task: SidekickTask = {
      id: 't',
      ownerId: 'owner',
      sidekick: 'owner:1',
      commandId: 'c',
      behaviour: { kind: 'terraform', area: '@target', radiusM: 6, shape: 'flatten' },
    };
    const area = (message: MainToSim): SidekickRef | undefined => {
      if (message.type !== 'sidekickTask') return;
      const { behaviour } = message.task;
      if (behaviour.kind === 'terraform') return behaviour.area;
    };
    expect(area({ v: 1, type: 'sidekickTask', task })).toBe('@target');
    expectTypeOf<SidekickTask['sidekick']>().toEqualTypeOf<SidekickId>();
    expectTypeOf<Omit<SidekickTask, 'ownerId'>>().not.toMatchTypeOf<SidekickTask>();
    expectTypeOf<Omit<SidekickTask, 'commandId'>>().not.toMatchTypeOf<SidekickTask>();
    expectTypeOf<SidekickBehaviour['kind']>().toEqualTypeOf<
      'follow' | 'go_to' | 'terraform' | 'dig_down' | 'survey' | 'wait' | 'return'
    >();
    expectTypeOf<'free text'>().not.toMatchTypeOf<SidekickRef>();
  });

  it('transfers WebP bytes without using the postcard RGBA channel', () => {
    const request = {
      v: 1,
      type: toRender,
      id: 3,
      maxDim: 512,
      hideAuthoredBy: 'others',
    } satisfies MainToRender;
    const webp = new Uint8Array([1, 2, 3]).buffer;
    const result = { v: 1, type: fromRender, id: request.id, webp } satisfies RenderToMain;
    const copy = structuredClone(result, { transfer: [webp] });
    expect(webp.byteLength).toBe(0);
    expect(new Uint8Array(copy.webp)).toEqual(new Uint8Array([1, 2, 3]));
  });
});
