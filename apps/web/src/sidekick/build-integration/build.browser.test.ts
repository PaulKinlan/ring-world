import type { MainToSim, SidekickBuildJobMessage, SimToMain } from '@arcward/core';
import { presets, ringSpecFromName } from '@arcward/ringspec';
import { expect, it, vi } from 'vitest';
import type { App } from '../../app.ts';
import flag from '../../flags/sidekick-build.ts';
import { attachSidekick } from '../boot.ts';
import { mountBuild } from './panel.ts';

it('asks for a tower, stops a live placement, undoes, saves and places without a brain', async () => {
  expect(flag.bootWorkerFlags).toContain('sidekick');
  const events = new EventTarget();
  const emit = (m: SimToMain) => events.dispatchEvent(new CustomEvent(m.type, { detail: m }));
  const sent: MainToSim[] = [];
  const builds: SidekickBuildJobMessage[] = [];
  const sim = {
    send(m: MainToSim) {
      sent.push(m);
      if (m.type === 'sidekickBuildJob') builds.push(m);
      if (m.type === 'resolveRefs')
        emit({
          ...m,
          type: 'refsResolved',
          refs: [
            {
              ref: '@target',
              pos: { ts0: 0, s: 0, u: 0, h: 2 },
              surface: 1,
              radiusM: 2,
              slopeDeg: 0,
            },
          ],
        });
    },
    on(type: string, fn: (m: SimToMain) => void) {
      const listener = (e: Event) => fn((e as CustomEvent).detail);
      events.addEventListener(type, listener);
      return () => events.removeEventListener(type, listener);
    },
  };
  const app = {
    flags: ['sidekick', 'building', 'sidekick-build'],
    spec: ringSpecFromName('tower', presets.small).spec,
    address: { shared: false },
    sim,
  } as unknown as App;
  const worker = { postMessage: vi.fn() } as unknown as Worker;
  const controller = attachSidekick(app, { ownerId: crypto.randomUUID(), simWorker: worker });
  function required<T>(value: T | null | undefined): T {
    if (value == null) throw Error('Missing build control or message');
    return value;
  }
  const panel = required(controller.getPanelElement());
  const off = mountBuild(app, { controller, simWorker: worker });
  const button = (s: string) =>
    required(
      Array.from(panel.querySelectorAll('button')).find((b) => b.textContent === s && !b.disabled),
    );
  const progress = (index: number, phase: 'building' | 'done', partsPlaced: number) =>
    emit({
      v: 1,
      type: 'sidekickJobState',
      ...required(builds[index]).job,
      phase,
      partsPlaced,
      stepsSkipped: 0,
    });
  try {
    window.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyY', altKey: true }));
    expect(worker.postMessage).toHaveBeenCalledWith(
      expect.objectContaining({ __arcwardSidekickSelect: true, op: 'select' }),
    );
    const wish = required(panel.querySelector<HTMLInputElement>('[name=wish]'));
    wish.value = 'build a tower';
    button('Build').click();
    await vi.waitFor(() => expect(builds).toHaveLength(1));
    progress(0, 'building', 8);
    expect(panel.textContent).toContain('8 parts placed');
    button('Stop').click();
    expect(sent.at(-1)).toMatchObject({
      type: 'sidekickJobStop',
      jobId: required(builds[0]).job.id,
    });
    button('Undo').click();
    expect(sent.at(-1)).toMatchObject({ type: 'sidekickUndo', taskId: required(builds[0]).job.id });
    wish.value = 'build a tower';
    button('Build').click();
    await vi.waitFor(() => expect(builds).toHaveLength(2));
    const step = required(builds[1]).step;
    if (step.kind !== 'place') throw Error('expected tower');
    progress(1, 'done', step.blueprint.parts.length);
    await vi.waitFor(() => expect(panel.textContent).toContain('Done'));
    button('Save last build').click();
    button('Place').click();
    await vi.waitFor(() => expect(builds).toHaveLength(3));
    expect(required(builds[2]).step).toEqual(step);
    expect(required(builds[2]).job.taskId).not.toBe(required(builds[1]).job.taskId);
  } finally {
    off();
    controller.stop();
  }
});
