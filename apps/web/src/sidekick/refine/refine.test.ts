import { expect, it, vi } from 'vitest';
import type { BuildJobUpdate } from '../stream/index.ts';
import { trackPlacements } from '../stream/placements.ts';
import { type RefineOptions, refineBuild } from './index.ts';

const edit = { kind: 'modify', target: '@selected', op: 'rotate', turns: 1 };

function setup() {
  const job: BuildJobUpdate = {
    ownerId: 'alice',
    sidekick: 'alice:1',
    id: 'tower',
    taskId: 'task',
    phase: 'done',
    partsPlaced: 1,
    stepsSkipped: 0,
  };
  const controller = new AbortController();
  const page = {
    solo: true,
    ringKey: 'ring',
    pathname: '/',
    job: { ...job },
    flags: ['sidekick', 'sidekick-build'],
  };
  const tools = new Set(['build.modify', 'build.layout_script']);
  const ledger = trackPlacements(job, 'ring', controller.signal);
  function place(partId: number) {
    ledger.add(1, {
      ...job,
      ringKey: 'ring',
      removedPartIds: [partId - 1],
      parts: [{ partId, ts0: 0, s: partId, u: 0, h: 2, radius: 1 }],
    });
  }
  place(1);
  const views = [new ArrayBuffer(1), new ArrayBuffer(2)] as const;
  const capture = vi.fn<RefineOptions['capture']>(async ({ id }) => ({
    v: 1,
    type: 'sidekickBuildCapture',
    id,
    webps: views,
  }));
  const ask = vi.fn<RefineOptions['ask']>(async () => [edit]);
  const apply = vi.fn<RefineOptions['apply']>(async () => {
    place(page.job.partsPlaced + 1);
    return { ok: true, changed: true, partsPlaced: 1, captureFor: ledger.captureFor };
  });
  const update = vi.fn<RefineOptions['update']>((state) => {
    page.job = state;
  });
  const run = () =>
    refineBuild({
      result: { job, captureFor: ledger.captureFor },
      tools,
      current: () => page,
      signal: controller.signal,
      capture,
      ask,
      apply,
      update,
    });
  return { run, page, controller, tools, capture, ask, apply, update, views };
}

it('frames surviving parts afresh, limits the brain to modify and stops after two fixes', async () => {
  const t = setup();
  await t.run();
  expect(t.capture.mock.calls.map(([r]) => r.parts[0]?.s)).toEqual([1, 2]);
  expect(new Set(t.capture.mock.calls.map(([r]) => r.id)).size).toBe(2);
  expect(t.ask).toHaveBeenCalledWith(t.views, ['build.modify'], t.controller.signal);
  expect(t.apply).toHaveBeenCalledTimes(2);
  expect(t.update.mock.calls[0]?.[0].phase).toBe('checking');
  expect(t.page.job).toMatchObject({ phase: 'done', refinement: 'Fixed 2 things', partsPlaced: 3 });
});

it('never captures without both flags, a solo route, authority and live provenance', async () => {
  for (const deny of [
    (t: ReturnType<typeof setup>) => t.page.flags.pop(),
    (t: ReturnType<typeof setup>) => t.page.flags.shift(),
    (t: ReturnType<typeof setup>) => {
      t.page.solo = false;
    },
    (t: ReturnType<typeof setup>) => {
      t.page.pathname = '/w/shared';
    },
    (t: ReturnType<typeof setup>) => t.tools.delete('build.modify'),
    (t: ReturnType<typeof setup>) => {
      t.page.job.taskId = 'replacement';
    },
    (t: ReturnType<typeof setup>) => {
      t.page.ringKey = 'other';
    },
    (t: ReturnType<typeof setup>) => t.controller.abort(),
  ]) {
    const t = setup();
    deny(t);
    await t.run();
    expect(t.capture).not.toHaveBeenCalled();
    expect(t.update).not.toHaveBeenCalled();
  }
});

it('skips injected tools, invalid fields and no-ops; stops on no change', async () => {
  const t = setup();
  t.ask.mockResolvedValue([
    { kind: 'save' },
    { ...edit, target: '@target' },
    { ...edit, script: 'x' },
    edit,
  ]);
  t.apply.mockResolvedValue({ ok: true, changed: false });
  await t.run();
  expect(t.apply).toHaveBeenCalledExactlyOnceWith(edit, t.controller.signal);
  expect(t.capture).toHaveBeenCalledTimes(1);
  expect(t.page.job).toMatchObject({
    phase: 'done',
    stepsSkipped: 3,
    refinement: 'Fixed 0 things',
  });
});

it('counts only committed fixes and never reuses a pre-edit ledger', async () => {
  const t = setup();
  t.ask.mockResolvedValue([edit, edit]);
  t.apply.mockResolvedValueOnce({ ok: false }).mockResolvedValueOnce({ ok: true, changed: true });
  await t.run();
  expect(t.capture).toHaveBeenCalledTimes(1);
  expect(t.page.job).toMatchObject({ phase: 'done', stepsSkipped: 1, refinement: 'Fixed 1 thing' });
});

it('bounds a long reply even when every proposal is a valid modify', async () => {
  const t = setup();
  t.ask.mockResolvedValue(Array(40).fill(edit));
  t.apply.mockResolvedValue({ ok: true, changed: false });
  await t.run();
  expect(t.apply).toHaveBeenCalledTimes(8);
  expect(t.page.job.stepsSkipped).toBe(32);
});

it('drops mismatched replies and restores Done after unavailable capture or brain failure', async () => {
  const t = setup();
  t.capture.mockResolvedValueOnce({ v: 1, type: 'sidekickBuildCapture', id: -1, webps: t.views });
  await t.run();
  expect(t.ask).not.toHaveBeenCalled();
  t.ask.mockRejectedValueOnce(new Error('offline'));
  await t.run();
  expect(t.page.job.phase).toBe('done');
  expect(t.apply).not.toHaveBeenCalled();
});

it('does not pass late pixels or edits across a world change or stop', async () => {
  const t = setup();
  t.capture.mockImplementation(async ({ id }) => {
    t.page.solo = false;
    return { v: 1, type: 'sidekickBuildCapture', id, webps: t.views };
  });
  await t.run();
  expect(t.ask).not.toHaveBeenCalled();
  const stopped = setup();
  stopped.ask.mockImplementation(async () => {
    stopped.controller.abort();
    return [edit];
  });
  await stopped.run();
  expect(stopped.apply).not.toHaveBeenCalled();
  expect(stopped.update).toHaveBeenCalledTimes(1);
});
