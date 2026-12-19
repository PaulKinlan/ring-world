import { describe, expect, expectTypeOf, it } from 'vitest';
import {
  isMessage,
  isSidekickRenderWork,
  MAX_RENDER_SIDEKICKS,
  type MainToRender,
  type MainToSim,
  PROTOCOL_VERSION,
  type RenderToMain,
  SIDEKICK_RENDER_WORKS,
  type SidekickBehaviour,
  type SidekickId,
  type SidekickRef,
  type SidekickRenderState,
  type SidekickRenderUpdate,
  type SidekickRenderWork,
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
const toRender = [
  'captureForSidekick',
  'setSidekickState',
] as const satisfies readonly MainToRender['type'][];
const fromRender = 'sidekickCapture' satisfies RenderToMain['type'];

describe('sidekick worker contract', () => {
  it('recognises all 14 envelopes only at v1 (not payload validation)', () => {
    expect(isMessage({ type: 'sidekickUnknown', v: 1 })).toBe(false);
    for (const type of [...toSim, ...fromSim, ...toRender, fromRender]) {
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
      Extract<SimToMain, { type: (typeof toRender)[number] | (typeof toSim)[number] }>
    >().toBeNever();
    expectTypeOf<Extract<MainToRender, { type: typeof fromRender }>>().toBeNever();
    expectTypeOf<Extract<RenderToMain, { type: (typeof toRender)[number] }>>().toBeNever();
    expectTypeOf<Extract<MainToSim, { type: 'setSidekickState' }>>().toBeNever();
    expectTypeOf<Extract<SimToMain, { type: 'setSidekickState' }>>().toBeNever();
    expectTypeOf<Extract<RenderToMain, { type: 'setSidekickState' }>>().toBeNever();
  });

  it('binds @selected with numeric dimensions and part count, not an instance handle', () => {
    type Request = Extract<MainToSim, { type: 'resolveRefs' }>['refs'][number];
    type Reply = Extract<SimToMain, { type: 'refsResolved' }>['refs'][number];
    type Selected = NonNullable<Reply['selected']>;
    expectTypeOf<'@selected'>().toMatchTypeOf<Reply['ref']>();
    expectTypeOf<'@selected'>().toMatchTypeOf<Request>();
    expectTypeOf<'@selected:42'>().not.toMatchTypeOf<Request>();
    expectTypeOf<Selected>().toEqualTypeOf<{
      bounds: { sizeS: number; sizeU: number; heightM: number };
      partCount: number;
    }>();
    expectTypeOf<'instanceId'>().not.toMatchTypeOf<keyof Reply>();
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

  it('projects a bounded render-only drone state without prompts or task queues (#5765)', () => {
    expect(MAX_RENDER_SIDEKICKS).toBeGreaterThan(0);
    for (const work of SIDEKICK_RENDER_WORKS) {
      expect(isSidekickRenderWork(work), work).toBe(true);
    }
    expect(isSidekickRenderWork('terraform')).toBe(false);
    expect(isSidekickRenderWork(null)).toBe(false);

    const summarize = (msg: Extract<MainToRender, { type: 'setSidekickState' }>): string => {
      if (msg.state === null) {
        return msg.sidekick ? `clear:${msg.sidekick}` : 'clear:all';
      }
      const { state } = msg;
      return `${state.sidekick}:${state.mode}:${state.work}`;
    };
    const routeMainToRender = (msg: MainToRender): string => {
      if (msg.type !== 'setSidekickState') return `ignored:${msg.type}`;
      return summarize(msg);
    };

    const setMsg: MainToRender = {
      v: PROTOCOL_VERSION,
      type: 'setSidekickState',
      state: {
        sidekick: 'owner:1',
        pose: { pos: { ts0: 0, s: 120, u: -4, h: 18 }, look: { yaw: 0.4, pitch: -0.1 } },
        mode: 'fly',
        work: 'dig',
        status: 'running',
        workPos: { ts0: 0, s: 123, u: -4, h: 12 },
        reducedMotion: false,
      },
    };
    const clearOne: MainToRender = {
      v: PROTOCOL_VERSION,
      type: 'setSidekickState',
      state: null,
      sidekick: 'owner:1',
    };
    const clearAll: MainToRender = {
      v: PROTOCOL_VERSION,
      type: 'setSidekickState',
      state: null,
    };

    expect(isMessage(setMsg)).toBe(true);
    expect(isMessage(clearOne)).toBe(true);
    expect(isMessage(clearAll)).toBe(true);
    expect(routeMainToRender(setMsg)).toBe('owner:1:fly:dig');
    expect(routeMainToRender(clearOne)).toBe('clear:owner:1');
    expect(routeMainToRender(clearAll)).toBe('clear:all');

    expectTypeOf<SidekickRenderWork>().toEqualTypeOf<'idle' | 'travel' | 'dig' | 'survey'>();
    expectTypeOf<
      Extract<keyof SidekickRenderState, 'ownerId' | 'queue' | 'commandId' | 'prompt' | 'areaEdits'>
    >().toBeNever();
    expectTypeOf<{
      readonly sidekick: SidekickId;
      readonly state: SidekickRenderState;
    }>().not.toMatchTypeOf<SidekickRenderUpdate>();
  });

  it('transfers WebP bytes without using the postcard RGBA channel', () => {
    const request = {
      v: 1,
      type: 'captureForSidekick',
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
