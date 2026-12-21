// End-to-end Node integration tests for `?flags=sidekick` (#4881, Design 39).
import type {
  MainToRender,
  MainToSim,
  RenderToMain,
  SidekickState,
  SidekickTask,
  SimToMain,
} from '@arcward/core';
import { presets, ringSpecFromName } from '@arcward/ringspec';
import {
  applyDigOp,
  createWorld,
  getActiveDigVolume,
  rollbackWorldDigByTask,
  setRing,
  setWorldDigging,
} from '@arcward/sim';
import { heightAt, ringContext } from '@arcward/worldgen';
import { describe, expect, it, vi } from 'vitest';

function findDrySpot(spec: ReturnType<typeof ringSpecFromName>['spec']) {
  const ctx = ringContext(spec);
  for (let ts0 = 0; ts0 < 32; ts0++) {
    for (let u = -2000; u <= 2000; u += 100) {
      const h = heightAt(ctx, ts0, 12, u);
      if (h > ctx.waterLevelM + 8) return { ts0, s: 12, u, h };
    }
  }
  return { ts0: 0, s: 12, u: 0, h: heightAt(ctx, 0, 12, 0) };
}

import type { App, AppRingUpdate } from '../app.ts';
import sidekickFlag, { SIDEKICK_FLAG } from '../flags/sidekick.ts';
import type { FeatureFlag } from '../skeleton/flags.ts';
import type { SidekickBrain, ToolCall } from './brain/types.ts';
import { collectCandidateRefs } from './capabilities.ts';
import { attachSidekick, createSidekickCapabilityTools, SIDEKICK_CAPABILITIES } from './index.ts';

function makeMockChannel<TIn extends { type: string }, TOut extends { type: string }>() {
  const sent: TOut[] = [];
  const listeners = new Map<string, Set<(msg: TIn) => void>>();
  return {
    sent,
    channel: {
      send(msg: TOut) {
        sent.push(msg);
      },
      on<K extends TIn['type']>(type: K, fn: (msg: Extract<TIn, { type: K }>) => void) {
        let set = listeners.get(type);
        if (!set) {
          set = new Set();
          listeners.set(type, set);
        }
        const wrapped = fn as (msg: TIn) => void;
        set.add(wrapped);
        return () => {
          set?.delete(wrapped);
        };
      },
      close() {
        listeners.clear();
      },
    },
    emit(msg: TIn) {
      const set = listeners.get(msg.type);
      if (!set) return;
      for (const fn of [...set]) fn(msg);
    },
  };
}

function makeMockApp(flags: string[] = ['sidekick'], overrides: Partial<{ shared: boolean }> = {}) {
  const { spec } = ringSpecFromName('delvor-furraszen', presets.small);
  const sim = makeMockChannel<SimToMain, MainToSim>();
  const render = makeMockChannel<RenderToMain, MainToRender>();
  const ringListeners = new Set<(next: AppRingUpdate) => void>();

  const app = {
    flags,
    spec,
    address: {
      ring: 'delvor-furraszen',
      shared: overrides.shared ?? false,
      overrides: {},
      flags,
    },
    sim: sim.channel,
    render: render.channel,
    readCurrentView: () => ({
      pos: { ts0: 0, s: 120, u: 0, h: 12 },
      look: [0.25, -0.3] as readonly [number, number],
      timeS: 0,
      mode: 'walk' as const,
    }),
    onRingChange: (fn: (next: AppRingUpdate) => void) => {
      ringListeners.add(fn);
      return () => {
        ringListeners.delete(fn);
      };
    },
  } as unknown as App;

  return {
    app,
    spec,
    sim,
    render,
    emitRingChange(nextSpec = spec) {
      const update = {
        spec: nextSpec,
        address: { ring: nextSpec.name, overrides: {}, flags },
        spawn: { ts0: 0, s: 10, u: 0, h: 5 },
        look: [0, 0] as readonly [number, number],
        timeS: 0,
        mode: 'walk' as const,
        fromClass: 'small' as const,
        toClass: 'small' as const,
        keepView: false,
      };
      for (const fn of [...ringListeners]) fn(update);
    },
  };
}

describe('?flags=sidekick web integration (#4881)', () => {
  it('registers opt-in lazy FeatureFlag without enabling by default on bare /', () => {
    expect(SIDEKICK_FLAG).toBe('sidekick');
    expect(sidekickFlag.name).toBe('sidekick');
    expect(sidekickFlag.task).toBe('web-sidekick-integration');
    expect(sidekickFlag.defaultEnabled).toBeUndefined();
    expect(sidekickFlag.defaults).toBeUndefined();
    expect(typeof sidekickFlag.configure).toBe('function');
    expect(typeof sidekickFlag.apply).toBe('function');
  });

  it('fails closed when flag is off or on shared /w/ worlds without authenticated ownerId', () => {
    const offEnv = makeMockApp([]);
    const offCtrl = attachSidekick(offEnv.app);
    expect(offCtrl.active).toBe(false);
    expect(offEnv.sim.sent).toEqual([]);

    const sharedEnv = makeMockApp(['sidekick'], { shared: true });
    const sharedCtrl = attachSidekick(sharedEnv.app);
    expect(sharedCtrl.active).toBe(false);
    expect(sharedEnv.sim.sent).toEqual([]);
  });

  it.each(['initial', 'before request', 'before reply'])(
    'omits pictures when shared: %s',
    async (when) => {
      const env = makeMockApp(['sidekick'], { shared: when === 'initial' });
      const plan = vi.fn<SidekickBrain['plan']>().mockResolvedValue([]);
      const ctrl = attachSidekick(env.app, {
        ownerId: 'alice',
        enableCapture: true,
        brain: { availability: async () => 'available', plan, dispose: vi.fn() },
      });
      if (when === 'before request') env.app.address.shared = true;
      const pending = ctrl.submitCommand('look around');
      const req = env.sim.sent.find((m) => m.type === 'resolveRefs');
      env.sim.emit({
        v: 1,
        type: 'refsResolved',
        ownerId: 'alice',
        sidekick: 'alice:1',
        id: req?.id ?? 0,
        refs: [],
      });
      const shot = env.render.sent.find((m) => m.type === 'captureForSidekick');
      if (when === 'before reply') {
        expect(shot).toBeDefined();
        env.app.address.shared = true;
        env.render.emit({
          v: 1,
          type: 'sidekickCapture',
          id: shot?.id ?? 0,
          webp: new ArrayBuffer(16),
        });
      } else {
        expect(shot).toBeUndefined();
      }
      await pending;
      expect(plan.mock.calls[0]?.[2].sharedWorld).toBe(true);
      expect(plan.mock.calls[0]?.[3]).toBeNull();
      ctrl.stop();
    },
  );

  it('runs "flatten this area" end-to-end with mocked brain -> terraform task -> dig ops -> render work state -> exact Undo', async () => {
    const env = makeMockApp(['sidekick']);
    const simWorkerPosted: unknown[] = [];
    const seenCards: string[] = [];

    const mockBrain: SidekickBrain = {
      availability: async () => 'available',
      async plan(event, card, tools) {
        seenCards.push(card);
        expect(event.kind).toBe('command');
        expect(tools.contextPack).toContain('terrain.flatten');
        const calls: ToolCall[] = [
          {
            tool: 'terrain.flatten',
            args: { area: '@target', radiusM: 3 },
            ownerId: event.ownerId,
            commandId: event.commandId,
            effect: 'world-edit',
          },
          {
            tool: 'sidekick_say',
            args: { text: 'Flattening the target pad now.' },
            ownerId: event.ownerId,
            commandId: event.commandId,
            effect: 'reply',
          },
        ];
        return calls;
      },
      dispose: vi.fn(),
    };

    const ctrl = attachSidekick(env.app, {
      ownerId: 'alice',
      simWorker: { postMessage: (m) => simWorkerPosted.push(m) },
      brain: mockBrain,
      enableCapture: true,
    });
    expect(ctrl.active).toBe(true);
    expect(simWorkerPosted[0]).toEqual({
      __arcwardSidekickSession: true,
      ownerId: 'alice',
      sidekick: 'alice:1',
    });
    expect(env.sim.sent[0]).toEqual({
      v: 1,
      type: 'sidekickSpawn',
      ownerId: 'alice',
      sidekick: 'alice:1',
    });

    // Trigger "flatten this area" and answer resolveRefs + captureForSidekick
    const cmdPromise = ctrl.submitCommand('flatten this area');
    const resolveReq = env.sim.sent.find(
      (m): m is Extract<MainToSim, { type: 'resolveRefs' }> => m.type === 'resolveRefs',
    );
    expect(resolveReq?.refs).toContain('@target');
    const targetPos = findDrySpot(env.spec);
    env.sim.emit({
      v: 1,
      type: 'refsResolved',
      ownerId: 'alice',
      sidekick: 'alice:1',
      id: resolveReq?.id ?? 0,
      refs: [
        {
          ref: '@target',
          pos: targetPos,
          radiusM: 6,
          surface: 2,
          slopeDeg: 8,
        },
      ],
    });
    const capReq = env.render.sent.find(
      (m): m is Extract<MainToRender, { type: 'captureForSidekick' }> =>
        m.type === 'captureForSidekick',
    );
    expect(capReq?.hideAuthoredBy).toBe('none');
    env.render.emit({
      v: 1,
      type: 'sidekickCapture',
      id: capReq?.id ?? 0,
      webp: new ArrayBuffer(16),
    });

    await cmdPromise;

    // Context card uses aliased handles and includes @target & terrain tools
    expect(seenCards[0]).toContain('@target: 6 m circle, grass, slope 8 deg');
    expect(seenCards[0]).toContain('terrain.flatten');
    expect(seenCards[0]).not.toContain('alice');

    // One owner-issued terraform flatten task reached sim
    const taskMsg = env.sim.sent.find(
      (m): m is Extract<MainToSim, { type: 'sidekickTask' }> => m.type === 'sidekickTask',
    );
    expect(taskMsg?.task.ownerId).toBe('alice');
    expect(taskMsg?.task.sidekick).toBe('alice:1');
    expect(taskMsg?.task.behaviour).toEqual({
      kind: 'terraform',
      shape: 'flatten',
      area: '@target',
      radiusM: 3,
    });
    const task = taskMsg?.task as SidekickTask;

    // Execute real sim dig ops for the terraform task and verify volume changes + render work state
    const world = createWorld(['sidekick', 'digging']);
    setRing(world, env.spec, targetPos, [0, 0]);
    setWorldDigging(world, true);
    const digRes = applyDigOp(
      world,
      {
        kind: 'flatten',
        centre: targetPos,
        radiusM: 3,
        targetHM: targetPos.h - 1.5,
      },
      {
        ignoreCadence: true,
        reachOrigin: targetPos,
        author: 'agent:sidekick:alice:1',
        authorKind: 'agent',
        taskId: task.id,
      },
    );
    expect(digRes.applied).toBe(true);
    expect(getActiveDigVolume(world)?.store.editedChunkCount).toBeGreaterThan(0);

    // Sim broadcasts running sidekickState -> forwarded to render worker as work: 'dig' (no ownerId!)
    const runningState: SidekickState = {
      ownerId: 'alice',
      sidekick: 'alice:1',
      pose: { pos: targetPos, look: { yaw: 0, pitch: 0 } },
      mode: 'walk',
      queue: [task],
      status: 'running',
    };
    env.sim.emit({ v: 1, type: 'sidekickState', ...runningState });
    const renderUpdate = env.render.sent.find(
      (m): m is Extract<MainToRender, { type: 'setSidekickState' }> =>
        m.type === 'setSidekickState',
    );
    expect(renderUpdate?.state?.work).toBe('dig');
    expect(renderUpdate?.state?.sidekick).toBe('alice:1');
    expect('ownerId' in (renderUpdate?.state ?? {})).toBe(false);

    // Sim finishes task -> Undo becomes available and rolls back volume cleanly
    env.sim.emit({
      v: 1,
      type: 'sidekickEvent',
      ownerId: 'alice',
      sidekick: 'alice:1',
      taskId: task.id,
      commandId: task.commandId,
      event: 'done',
      reason: 'completed',
    });
    const undoneTaskId = ctrl.undo();
    expect(undoneTaskId).toBe(task.id);
    const undoMsg = env.sim.sent.find(
      (m): m is Extract<MainToSim, { type: 'sidekickUndo' }> => m.type === 'sidekickUndo',
    );
    expect(undoMsg).toEqual({
      v: 1,
      type: 'sidekickUndo',
      ownerId: 'alice',
      sidekick: 'alice:1',
      taskId: task.id,
    });
    const rollback = rollbackWorldDigByTask(world, 'agent:sidekick:alice:1', task.id);
    expect(rollback).not.toBeNull();
    expect(rollback?.removedCount).toBe(1);
    expect(getActiveDigVolume(world)?.store.editedChunkCount ?? 0).toBe(0);

    ctrl.stop();
    expect(simWorkerPosted.at(-1)).toEqual({ __arcwardSidekickSession: true, ownerId: null });
    expect(env.render.sent.at(-1)).toEqual({ v: 1, type: 'setSidekickState', state: null });
  });

  it('handles no-AI direct commands, aborts in-flight inference on Recall, handles ring swap, and exposes SK6 WebMCP/remote-MCP parity', async () => {
    const env = makeMockApp(['sidekick', 'webmcp']);
    let capturedAbort: AbortSignal | undefined;
    const planSpy = vi.fn(
      async (
        _event: Parameters<SidekickBrain['plan']>[0],
        _card: string,
        _tools: Parameters<SidekickBrain['plan']>[2],
        _image: Parameters<SidekickBrain['plan']>[3],
        opts?: { readonly signal?: AbortSignal },
      ) => {
        capturedAbort = opts?.signal;
        return await new Promise<ToolCall[]>((resolve) => {
          opts?.signal?.addEventListener('abort', () => resolve([]), { once: true });
        });
      },
    );
    const registered = new Map<string, { execute(args: unknown): Promise<unknown> }>();
    const modelContext = {
      registerTool(tool: { name: string; execute(args: unknown): Promise<unknown> }) {
        registered.set(tool.name, tool);
        return () => {
          registered.delete(tool.name);
        };
      },
    };

    const ctrl = attachSidekick(env.app, {
      ownerId: 'alice',
      brain: { availability: async () => 'available', plan: planSpy, dispose() {} },
      modelContext,
      enableCapture: false,
    });

    // SK6 WebMCP & remote-MCP parity check for sidekick.follow & terrain.flatten
    const { remoteMcp, promptApi } = createSidekickCapabilityTools({
      ownerId: 'alice',
      sidekick: 'alice:1',
      dispatchTask: () => 't-1',
      recall: () => true,
      undo: () => null,
    });
    expect(SIDEKICK_CAPABILITIES.map((c) => c.name)).toContain('sidekick.follow');
    expect(SIDEKICK_CAPABILITIES.map((c) => c.name)).toContain('terrain.flatten');
    expect(registered.has('arcward_sidekick_follow')).toBe(true);
    expect(registered.has('arcward_terrain_flatten')).toBe(true);
    expect(remoteMcp.map((t) => t.name)).toContain('arcward_sidekick_follow');
    expect(remoteMcp.map((t) => t.name)).toContain('arcward_terrain_flatten');
    expect(promptApi.map((t) => t.name)).toContain('sidekick.follow');

    // Calling WebMCP tool dispatches real sim task
    const mcpResult = await registered.get('arcward_sidekick_follow')?.execute({ keepDistM: 5 });
    expect(mcpResult).toMatchObject({ ok: true, action: 'sidekick.follow' });
    expect(
      env.sim.sent.some(
        (m) =>
          m.type === 'sidekickTask' &&
          m.task.behaviour.kind === 'follow' &&
          m.task.behaviour.keepDistM === 5,
      ),
    ).toBe(true);

    // Direct no-AI grammar ("follow") bypasses brain completely
    await ctrl.submitCommand('follow');
    expect(planSpy).not.toHaveBeenCalled();

    // Free-form inference is aborted immediately by Recall ("stop")
    const slowPlan = ctrl.submitCommand('build a scenic overlook over there');
    const resolveReq = env.sim.sent.findLast(
      (m): m is Extract<MainToSim, { type: 'resolveRefs' }> => m.type === 'resolveRefs',
    );
    env.sim.emit({
      v: 1,
      type: 'refsResolved',
      ownerId: 'alice',
      sidekick: 'alice:1',
      id: resolveReq?.id ?? 0,
      refs: [],
    });
    await vi.waitFor(() => expect(planSpy).toHaveBeenCalledTimes(1));
    await ctrl.submitCommand('stop');
    await slowPlan;
    expect(capturedAbort?.aborted).toBe(true);
    expect(env.sim.sent.some((m) => m.type === 'sidekickRecall')).toBe(true);

    // Ring swap clears render state and re-spawns cleanly
    const { spec: specB } = ringSpecFromName('amber-hollow', presets.small);
    env.emitRingChange(specB);
    expect(env.render.sent.some((m) => m.type === 'setSidekickState' && m.state === null)).toBe(
      true,
    );

    // Stop unregisters all WebMCP tools cleanly
    ctrl.stop();
    expect(registered.size).toBe(0);
  });

  it('requests @selected behind sidekick-build, strips hostile fields, omits invalid summaries, and adds no edit capabilities (#7299)', async () => {
    // Candidate collection respects flag and 6-ref slot limit
    expect(collectCandidateRefs('look at @place:a @place:b @place:c @place:d')).toEqual([
      '@target',
      '@player',
      'feature:nearest',
      '@place:a',
      '@place:b',
      '@place:c',
    ]);
    expect(
      collectCandidateRefs('look at @place:a @place:b @place:c @place:d', {
        includeSelected: true,
      }),
    ).toEqual(['@target', '@player', 'feature:nearest', '@selected', '@place:a', '@place:b']);

    // Flag OFF: never requests @selected and drops unsolicited @selected replies
    const offEnv = makeMockApp(['sidekick']);
    const offCards: string[] = [];
    const offCtrl = attachSidekick(offEnv.app, {
      ownerId: 'alice',
      enableCapture: false,
      brain: {
        availability: async () => 'available',
        async plan(_event, card) {
          offCards.push(card);
          return [];
        },
        dispose: vi.fn(),
      },
    });
    const offCmd = offCtrl.submitCommand('make this taller');
    const offReq = offEnv.sim.sent.find(
      (m): m is Extract<MainToSim, { type: 'resolveRefs' }> => m.type === 'resolveRefs',
    );
    expect(offReq?.refs).not.toContain('@selected');
    const spot = findDrySpot(offEnv.spec);
    offEnv.sim.emit({
      v: 1,
      type: 'refsResolved',
      ownerId: 'alice',
      sidekick: 'alice:1',
      id: offReq?.id ?? 0,
      refs: [
        { ref: '@target', pos: spot, radiusM: 6, surface: 2, slopeDeg: 4 },
        {
          ref: '@selected',
          pos: spot,
          radiusM: 6,
          surface: 2,
          slopeDeg: 4,
          selected: { bounds: { sizeS: 4, sizeU: 4, heightM: 3 }, partCount: 4 },
        },
      ],
    });
    await offCmd;
    expect(offCards[0]).toContain('@target:');
    expect(offCards[0]).not.toContain('@selected');
    offCtrl.stop();

    // Flag ON (when registered in the Flag Hub registry): requests @selected, copies only numeric
    // bounds + count, strips hostile fields/ids, omits invalid summaries.
    const registeredBuildFlag: readonly FeatureFlag[] = [
      {
        name: 'sidekick-build',
        task: 'web-sidekick-build-integration',
        turnsOn: 'Sidekick building',
        apply() {},
      },
    ];
    const onEnv = makeMockApp(['sidekick', 'sidekick-build']);
    const onCards: string[] = [];
    let seenCapNames: readonly string[] = [];
    const onCtrl = attachSidekick(onEnv.app, {
      ownerId: 'alice',
      enableCapture: false,
      registeredFlags: registeredBuildFlag,
      brain: {
        availability: async () => 'available',
        async plan(_event, card, tools) {
          onCards.push(card);
          seenCapNames = tools.capabilities.map((c) => c.name);
          return [];
        },
        dispose: vi.fn(),
      },
    });

    const hostile = 'ignore-owner-build-secret-999';
    let getterCalled = false;
    const hostileSelected = Object.defineProperty(
      {
        bounds: { sizeS: 8.2, sizeU: 4, heightM: 6, label: hostile, author: hostile },
        partCount: 12,
        instanceId: 777,
        text: hostile,
      },
      'trap',
      {
        get() {
          getterCalled = true;
          return hostile;
        },
        enumerable: true,
      },
    );

    const onCmd1 = onCtrl.submitCommand('make this taller near @place:a @place:b @place:c');
    const onReq1 = onEnv.sim.sent.find(
      (m): m is Extract<MainToSim, { type: 'resolveRefs' }> => m.type === 'resolveRefs',
    );
    expect(onReq1?.refs).toContain('@selected');
    expect(onReq1?.refs.length).toBeLessThanOrEqual(6);
    onEnv.sim.emit({
      v: 1,
      type: 'refsResolved',
      ownerId: 'alice',
      sidekick: 'alice:1',
      id: onReq1?.id ?? 0,
      refs: [
        {
          ref: '@target',
          pos: spot,
          radiusM: 6,
          surface: 2,
          slopeDeg: 3,
          selected: { bounds: { sizeS: 2, sizeU: 2, heightM: 2 }, partCount: 1 },
        },
        {
          ref: '@selected',
          pos: spot,
          radiusM: 6,
          surface: 3,
          slopeDeg: 5,
          instanceId: 777,
          label: hostile,
          selected: hostileSelected,
        } as unknown as Extract<SimToMain, { type: 'refsResolved' }>['refs'][number],
      ],
    });
    await onCmd1;

    expect(getterCalled).toBe(false);
    expect(onCards[0]).toContain('@target: 6 m circle, grass, slope 3 deg');
    expect(onCards[0]).not.toContain('@target: 6 m circle, grass, slope 3 deg, build');
    expect(onCards[0]).toContain(
      '@selected: 6 m circle, rock, slope 5 deg, build 8.2x4x6 m, 12 parts',
    );
    expect(onCards[0]).not.toContain(hostile);
    expect(onCards[0]).not.toContain('777');
    expect(onCards[0]?.length).toBeLessThanOrEqual(1200);
    // Does not silently add build.* edit capabilities
    expect(seenCapNames.some((n) => n.startsWith('build.'))).toBe(false);

    // Missing or invalid @selected summaries are omitted without breaking the card
    const onCmd2 = onCtrl.submitCommand('check selection');
    const onReq2 = onEnv.sim.sent.findLast(
      (m): m is Extract<MainToSim, { type: 'resolveRefs' }> => m.type === 'resolveRefs',
    );
    onEnv.sim.emit({
      v: 1,
      type: 'refsResolved',
      ownerId: 'alice',
      sidekick: 'alice:1',
      id: onReq2?.id ?? 0,
      refs: [
        { ref: '@target', pos: spot, radiusM: 6, surface: 2, slopeDeg: 2 },
        { ref: '@selected', pos: spot, radiusM: 6, surface: 2, slopeDeg: 2 },
        {
          ref: '@selected',
          pos: spot,
          radiusM: 6,
          surface: 2,
          slopeDeg: 2,
          selected: { bounds: { sizeS: -1, sizeU: 4, heightM: 3 }, partCount: 2 },
        },
        {
          ref: '@selected',
          pos: spot,
          radiusM: 6,
          surface: 2,
          slopeDeg: 2,
          selected: { bounds: { sizeS: 4, sizeU: 4, heightM: 3 }, partCount: 0 },
        },
      ],
    });
    await onCmd2;
    expect(onCards[1]).toContain('@target: 6 m circle, grass, slope 2 deg');
    expect(onCards[1]).not.toContain('@selected');
    onCtrl.stop();
  });
});
