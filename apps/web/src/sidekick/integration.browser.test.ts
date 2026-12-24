// End-to-end Chromium browser test for `?flags=sidekick` (#4881, Design 39).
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
import { afterEach, describe, expect, it, vi } from 'vitest';
import { page } from 'vitest/browser';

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

import type { App } from '../app.ts';
import type { SidekickBrain, ToolCall } from './brain/types.ts';
import { attachSidekick, type SidekickController } from './index.ts';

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

describe('?flags=sidekick end-to-end browser flow (#4881)', () => {
  let root: HTMLDivElement | null = null;
  let ctrl: SidekickController | null = null;

  afterEach(() => {
    ctrl?.stop();
    ctrl = null;
    root?.remove();
    root = null;
  });

  it('feeds "flatten this area" through the real HUD form with a mocked brain, mutates volume, renders work state, and rolls back via Undo button', async () => {
    // Leave native speech APIs exposed: text-only use must not probe them (#5849).
    root = document.createElement('div');
    document.body.append(root);

    const { spec } = ringSpecFromName('delvor-furraszen', presets.small);
    const sim = makeMockChannel<SimToMain, MainToSim>();
    const render = makeMockChannel<RenderToMain, MainToRender>();
    const simWorkerPosted: unknown[] = [];

    const app = {
      flags: ['sidekick'],
      spec,
      address: { ring: 'delvor-furraszen', shared: false, overrides: {}, flags: ['sidekick'] },
      sim: sim.channel,
      render: render.channel,
      readCurrentView: () => ({
        pos: { ts0: 0, s: 120, u: 0, h: 12 },
        look: [0, -0.35] as readonly [number, number],
        timeS: 0,
        mode: 'walk' as const,
      }),
    } as unknown as App;

    const mockBrain: SidekickBrain = {
      availability: async () => 'available',
      async plan(event, card) {
        expect(card).toContain('@target');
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
            args: { text: 'Flattening the marked ground.' },
            ownerId: event.ownerId,
            commandId: event.commandId,
            effect: 'reply',
          },
        ];
        return calls;
      },
      dispose() {},
    };

    ctrl = attachSidekick(app, {
      root,
      ownerId: 'alice',
      simWorker: { postMessage: (m) => simWorkerPosted.push(m) },
      brain: mockBrain,
      enableCapture: false,
    });

    const opener = ctrl.getOpenerButton();
    const panel = ctrl.getPanelElement();
    expect(opener).not.toBeNull();
    expect(panel).not.toBeNull();
    // The play HUD can mount after the flag, then grow when the privacy card appears.
    const hud = document.createElement('div');
    hud.className = 'aw-ui';
    hud.style.cssText = 'position:fixed;inset:0;z-index:30;pointer-events:none';
    const corner = document.createElement('div');
    corner.className = 'aw-area aw-bottom-right';
    corner.style.cssText =
      'position:absolute;bottom:12px;right:12px;width:300px;height:120px;pointer-events:auto';
    const lower = document.createElement('div');
    lower.className = 'aw-area aw-bottom-left';
    hud.append(corner, lower);
    root.append(hud);
    opener?.click();
    expect(panel?.open).toBe(true);

    // Submit "flatten this area" via the real DOM form inside the panel
    const input = panel?.querySelector<HTMLInputElement>('input.aw-sidekick-input');
    const form = panel?.querySelector<HTMLFormElement>('form.aw-sidekick-form');
    expect(input).not.toBeNull();
    expect(form).not.toBeNull();
    if (!input || !panel || !opener) throw new Error('Missing Sidekick controls');
    expect(input.offsetWidth).toBeGreaterThan(150);
    const checkClearance = () =>
      vi.waitFor(() => {
        const toggle = opener.getBoundingClientRect();
        const dialog = panel.getBoundingClientRect();
        expect(toggle.bottom).toBeLessThan(corner.getBoundingClientRect().top);
        expect(dialog.bottom).toBeLessThan(toggle.top);
        expect(dialog.top).toBeGreaterThanOrEqual(0);
      });
    const checkTargets = () => {
      const notice = corner.getBoundingClientRect();
      expect(document.elementFromPoint(notice.left + 10, notice.top + 10)).toBe(corner);
      input.scrollIntoView({ block: 'nearest' });
      const box = input.getBoundingClientRect();
      expect(document.elementFromPoint(box.left + 10, box.top + 10)).toBe(input);
    };
    hud.style.pointerEvents = 'auto';
    await checkClearance();
    corner.style.height = '160px';
    await checkClearance();
    checkTargets();
    const original = [window.innerWidth, window.innerHeight] as const;
    try {
      await page.viewport(390, 844);
      // Portrait HUD: the bottom-left row sits below the bottom-right row.
      hud.style.cssText += ';display:grid;grid-template-rows:1fr auto auto;gap:6px;padding:8px';
      corner.style.cssText = 'grid-row:2;height:160px';
      lower.style.cssText = 'grid-row:3;height:120px';
      await checkClearance();
      checkTargets();
      lower.style.height = '180px';
      await checkClearance();
      checkTargets();
    } finally {
      await page.viewport(...original);
    }
    input.value = 'flatten this area';
    form?.requestSubmit();

    // Answer resolveRefs from sim
    await vi.waitFor(() => {
      expect(sim.sent.some((m) => m.type === 'resolveRefs')).toBe(true);
    });
    const resolveReq = sim.sent.find(
      (m): m is Extract<MainToSim, { type: 'resolveRefs' }> => m.type === 'resolveRefs',
    );
    const targetPos = findDrySpot(spec);
    sim.emit({
      v: 1,
      type: 'refsResolved',
      ownerId: 'alice',
      sidekick: 'alice:1',
      id: resolveReq?.id ?? 0,
      refs: [{ ref: '@target', pos: targetPos, radiusM: 6, surface: 2, slopeDeg: 6 }],
    });

    await vi.waitFor(() => {
      expect(sim.sent.some((m) => m.type === 'sidekickTask')).toBe(true);
    });
    const taskMsg = sim.sent.find(
      (m): m is Extract<MainToSim, { type: 'sidekickTask' }> => m.type === 'sidekickTask',
    );
    const task = taskMsg?.task as SidekickTask;
    expect(task.behaviour).toEqual({
      kind: 'terraform',
      shape: 'flatten',
      area: '@target',
      radiusM: 3,
    });
    expect(panel?.textContent).toContain('Flattening the marked ground.');

    // Execute real sim volume op and push running -> done state into the HUD & render channel
    const world = createWorld(['sidekick', 'digging']);
    setRing(world, spec, targetPos, [0, 0]);
    setWorldDigging(world, true);
    const dig = applyDigOp(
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
    expect(dig.applied).toBe(true);
    expect(getActiveDigVolume(world)?.store.editedChunkCount).toBeGreaterThan(0);

    const workingState: SidekickState = {
      ownerId: 'alice',
      sidekick: 'alice:1',
      pose: { pos: targetPos, look: { yaw: 0, pitch: 0 } },
      mode: 'walk',
      queue: [task],
      status: 'running',
    };
    sim.emit({ v: 1, type: 'sidekickState', ...workingState });
    expect(panel?.textContent).toContain('Working · On foot');
    expect(panel?.textContent).toContain('Flatten ground within 3 m');
    expect(render.sent.some((m) => m.type === 'setSidekickState' && m.state?.work === 'dig')).toBe(
      true,
    );

    // Finish task and click the real Undo button in the HUD
    sim.emit({
      v: 1,
      type: 'sidekickState',
      ...workingState,
      queue: [],
      status: 'idle',
    });
    sim.emit({
      v: 1,
      type: 'sidekickEvent',
      ownerId: 'alice',
      sidekick: 'alice:1',
      taskId: task.id,
      commandId: task.commandId,
      event: 'done',
      reason: 'completed',
    });

    const undoBtn = Array.from(panel?.querySelectorAll('button') ?? []).find((b) =>
      b.textContent?.startsWith('Undo:'),
    );
    expect(undoBtn).toBeDefined();
    expect(undoBtn?.disabled).toBe(false);
    undoBtn?.click();

    expect(sim.sent.some((m) => m.type === 'sidekickUndo' && m.taskId === task.id)).toBe(true);
    const rollback = rollbackWorldDigByTask(world, 'agent:sidekick:alice:1', task.id);
    expect(rollback).not.toBeNull();
    expect(rollback?.removedCount).toBe(1);
    expect(getActiveDigVolume(world)?.store.editedChunkCount ?? 0).toBe(0);

    // Clean teardown removes DOM and revokes worker session
    ctrl.stop();
    expect(root.querySelector('.aw-sidekick-rail')).toBeNull();
    expect(simWorkerPosted.at(-1)).toEqual({ __arcwardSidekickSession: true, ownerId: null });
    expect(render.sent.at(-1)).toEqual({ v: 1, type: 'setSidekickState', state: null });
  });
});
