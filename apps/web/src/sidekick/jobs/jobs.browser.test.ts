import { afterEach, assert, expect, it, vi } from 'vitest';
import { userEvent } from 'vitest/browser';
import { mountSidekickPanel } from '../hud/index.ts';
import { mountSidekickJobs } from './index.ts';

const ownerId = 'pilot';
const sidekick = 'pilot:1';
function job(id: string, request = `Job ${id}`) {
  return {
    ownerId,
    sidekick,
    id,
    taskId: `task-${id}`,
    request,
    phase: 'waiting' as const,
    partsPlaced: 0,
    stepsSkipped: 0,
  };
}
const cleanup: (() => void)[] = [];
afterEach(() => {
  vi.useRealTimers();
  for (const dispose of cleanup.splice(0)) dispose();
});

function mount(
  flags = ['sidekick', 'sidekick-build'],
  renderCost?: Parameters<typeof mountSidekickJobs>[0]['renderCost'],
) {
  const rail = document.createElement('div');
  const opener = document.createElement('button');
  rail.append(opener);
  document.body.append(rail);
  const hud = mountSidekickPanel({
    rail,
    opener,
    initial: {
      state: { ownerId, sidekick: 'pilot:1', mode: 'walk', status: 'idle', queue: [] },
      handoff: { available: false, enabled: false },
    },
    onRecall: vi.fn(),
    onUndo: vi.fn(),
    onHandoffChange: vi.fn(),
  });
  hud.open();
  const panel = rail.querySelector('dialog');
  assert(panel?.open);
  const onStop = vi.fn();
  const onUndo = vi.fn();
  const jobs = mountSidekickJobs({ panel, flags, ownerId, sidekick, onStop, onUndo, renderCost });
  cleanup.push(jobs.dispose, hud.dispose, () => rail.remove());
  return { jobs, panel, onStop, onUndo };
}

it('queues two requests, stops one and undoes the other by id without stealing focus', async () => {
  const { jobs, panel, onStop, onUndo } = mount();
  jobs.enqueue(job('a', 'Build a tower'));
  jobs.enqueue(job('b', 'Add a lamp'));
  const [tower, lamp] = panel.querySelectorAll('li');
  assert(tower && lamp);
  expect(tower.textContent).toContain('Build a tower');
  expect(lamp.textContent).toContain('Waiting');
  const stop = lamp.querySelector('button');
  assert(stop);
  stop.focus();
  for (const phase of ['thinking', 'building', 'checking'] as const) {
    jobs.update({ ...job('a'), phase, partsPlaced: 2 });
    expect(tower.textContent?.toLowerCase()).toContain(phase);
  }
  expect(document.activeElement).toBe(stop);
  await userEvent.keyboard('{Enter}');
  expect(onStop).toHaveBeenCalledExactlyOnceWith('b');
  jobs.update({ ...job('b'), phase: 'stopped' });
  expect(lamp.textContent).toContain('Stopped');
  expect(lamp.querySelector('button')).toBeNull();
  jobs.update({ ...job('a'), phase: 'done', partsPlaced: 2 });
  expect(tower.textContent).toContain("2 parts placed. Say 'undo that' to take it down.");
  const undo = tower.querySelector('button');
  assert(undo);
  expect(undo.textContent).toBe('Undo');
  undo.click();
  expect(onUndo).toHaveBeenCalledExactlyOnceWith('a');
});

it('announces refinement as literal text beside Done and clears it when omitted', () => {
  const { jobs, panel } = mount();
  jobs.enqueue(job('a'));
  const done = { ...job('a'), phase: 'done' as const, partsPlaced: 2 };
  jobs.update({ ...done, refinement: 'Fixed 2 things <img>' });
  const status = panel.querySelector('li [aria-live="polite"]');
  expect(status?.textContent).toBe('Done · Fixed 2 things <img>');
  expect(panel.querySelector('li img')).toBeNull();
  jobs.update(done);
  expect(status?.textContent).toBe('Done');
});

it('only renders local requests as literal text and ignores foreign or unknown progress', () => {
  const { jobs, panel, onUndo } = mount();
  jobs.enqueue({ ...job('a', 'secret'), ownerId: 'other' });
  jobs.enqueue(job('a', '<img src=x>'));
  for (const identity of [
    { ownerId: 'other' },
    { sidekick: 'pilot:2' },
    { taskId: 'old' },
    { id: 'unknown' },
  ]) {
    jobs.update({ ...job('a'), ...identity, phase: 'failed' });
  }
  expect(panel.querySelectorAll('li')).toHaveLength(1);
  expect(panel.textContent).not.toContain('secret');
  expect(panel.textContent).toContain('<img src=x>');
  expect(panel.querySelector('img')).toBeNull();
  expect(panel.textContent).toContain('Waiting');
  jobs.update({ ...job('a'), phase: 'stopped', partsPlaced: 1 });
  expect(panel.textContent).toContain('1 part placed');
  panel.querySelector<HTMLButtonElement>('li button')?.click();
  expect(onUndo).toHaveBeenCalledExactlyOnceWith('a');
});

it('mounts cost once per visible job even for identical requests and promoted cards', () => {
  vi.useFakeTimers();
  const rendered: string[] = [];
  const { jobs, panel } = mount(undefined, ({ id, taskId }) => {
    rendered.push(id);
    if (id === '2') return undefined;
    const cost = document.createElement('small');
    cost.textContent = taskId;
    return cost;
  });
  for (let i = 0; i < 7; i++) jobs.enqueue(job(String(i), 'Build a tower'));
  const costs = () =>
    [...panel.querySelectorAll('li > div')].map(
      (details) => details.querySelector('small')?.textContent,
    );
  expect(costs()).toEqual(['task-0', 'task-1', undefined, 'task-3', 'task-4', 'task-5']);
  expect(panel.textContent).not.toContain('undefined');
  expect(rendered).toHaveLength(6);
  jobs.update({ ...job('0'), phase: 'done' });
  vi.advanceTimersByTime(6400);
  expect(costs()).toEqual(['task-1', undefined, 'task-3', 'task-4', 'task-5', 'task-6']);
  expect(rendered).toEqual(['0', '1', '2', '3', '4', '5', '6']);
});

it('caps the list at six, preferring live jobs over history, and cleans up on dispose', () => {
  vi.useFakeTimers();
  const { jobs, panel, onStop } = mount();
  for (let i = 0; i < 6; i++) jobs.enqueue(job(String(i)));
  jobs.update({ ...job('1'), phase: 'failed' });
  jobs.update({ ...job('2'), phase: 'partial', partsPlaced: 3, stepsSkipped: 2 });
  expect(panel.textContent).toContain('2 steps skipped');
  expect(panel.textContent).toContain('Failed');
  vi.advanceTimersByTime(6400);
  jobs.enqueue(job('6'));
  expect(panel.querySelectorAll('li')).toHaveLength(6);
  expect(panel.textContent).not.toContain('Job 1');
  expect(panel.textContent).toContain('Partial');
  const stop = panel.querySelector<HTMLButtonElement>('li button');
  assert(stop);
  jobs.dispose();
  stop.click();
  jobs.enqueue(job('7'));
  expect(onStop).not.toHaveBeenCalled();
  expect(panel.querySelector('li')).toBeNull();
});

it('never drops the running job when seven live jobs are queued', () => {
  const { jobs, panel, onStop } = mount();
  for (let i = 0; i < 6; i++) jobs.enqueue(job(String(i)));
  jobs.update({ ...job('0'), phase: 'building', partsPlaced: 2 });
  jobs.enqueue(job('6'));
  const rows = [...panel.querySelectorAll('li')];
  expect(rows).toHaveLength(6);
  expect(panel.textContent).toContain('Job 0');
  expect(panel.textContent).toContain('Job 1');
  expect(panel.textContent).not.toContain('Job 6');
  const stop = rows[0]?.querySelector('button');
  assert(stop);
  stop.click();
  expect(onStop).toHaveBeenCalledWith('0');
  jobs.update({ ...job('0'), phase: 'stopped', partsPlaced: 2 });
  expect(rows[0]?.querySelector('button')?.textContent).toBe('Undo');
});

it('keeps every live job reachable: a seventh waits off-list and appears when a slot frees', () => {
  vi.useFakeTimers();
  const { jobs, panel, onStop } = mount();
  for (let i = 0; i < 7; i++) jobs.enqueue(job(String(i)));
  expect(panel.querySelectorAll('li')).toHaveLength(6);
  expect(panel.textContent).not.toContain('Job 6');
  // Job 0 finishes: its result stays readable first, then its card makes room for the seventh.
  jobs.update({ ...job('0'), phase: 'done', partsPlaced: 1 });
  jobs.update({ ...job('6'), phase: 'waiting' });
  expect(panel.textContent).toContain("1 part placed. Say 'undo that'");
  expect(panel.textContent).not.toContain('Job 6');
  vi.advanceTimersByTime(6400);
  expect(panel.textContent).toContain('Job 6');
  expect(panel.textContent).not.toContain('Job 0');
  // Job 1 starts building and still has its own Stop.
  jobs.update({ ...job('1'), phase: 'building' });
  const row1 = [...panel.querySelectorAll('li')].find((li) => li.textContent?.includes('Job 1'));
  const stop = row1?.querySelector('button');
  assert(stop);
  stop.click();
  expect(onStop).toHaveBeenCalledWith('1');
});

it('shows a job that finished while waiting off-list before dropping it', () => {
  vi.useFakeTimers();
  const { jobs, panel } = mount();
  for (let i = 0; i < 8; i++) jobs.enqueue(job(String(i)));
  // Job 6 is refused while it waits off-list; job 0 then finishes.
  jobs.update({ ...job('6'), phase: 'failed' });
  jobs.update({ ...job('0'), phase: 'done', partsPlaced: 3 });
  const texts = () => [...panel.querySelectorAll('li')].map((li) => li.textContent ?? '');
  expect(texts().some((t) => t.includes('Job 0') && t.includes('3 parts placed'))).toBe(true);
  vi.advanceTimersByTime(6400);
  // Job 0 made room for job 6, whose failure is now on screen; job 7 still waits.
  jobs.update({ ...job('7'), phase: 'done', partsPlaced: 1, refinement: 'Fixed 1 thing' });
  expect(panel.textContent).not.toContain('Fixed 1 thing');
  expect(texts().some((t) => t.includes('Job 6') && t.includes('Failed'))).toBe(true);
  expect(panel.textContent).not.toContain('Job 7');
  expect(panel.querySelectorAll('li')).toHaveLength(6);
  vi.advanceTimersByTime(6400);
  expect(panel.textContent).not.toContain('Job 6');
  expect(panel.textContent).toContain('Job 7');
  expect(panel.textContent).toContain('Done · Fixed 1 thing · 1 part placed.');
});

it('keeps a focused finished card while jobs wait, then frees it on blur; dispose clears timers', () => {
  vi.useFakeTimers();
  const { jobs, panel } = mount();
  for (let i = 0; i < 7; i++) jobs.enqueue(job(String(i)));
  jobs.update({ ...job('0'), phase: 'partial', partsPlaced: 2 });
  const undo = panel.querySelector<HTMLButtonElement>('li button');
  assert(undo && undo.textContent === 'Undo');
  undo.focus();
  vi.advanceTimersByTime(6400);
  expect(panel.textContent).toContain('Job 0');
  expect(panel.textContent).not.toContain('Job 6');
  undo.blur();
  vi.advanceTimersByTime(1);
  expect(panel.textContent).not.toContain('Job 0');
  expect(panel.textContent).toContain('Job 6');
  jobs.update({ ...job('1'), phase: 'stopped' });
  expect(vi.getTimerCount()).toBe(1);
  jobs.dispose();
  expect(vi.getTimerCount()).toBe(0);
});

it('keeps a focused Undo available and removes the card when the fade finishes', async () => {
  const { jobs, panel } = mount();
  jobs.enqueue({ ...job('a'), phase: 'done', partsPlaced: 4 });
  const undo = panel.querySelector('li button');
  assert(undo instanceof HTMLButtonElement);
  undo.focus();
  expect(panel.getAnimations({ subtree: true })).toHaveLength(0);
  undo.blur();
  const [fade] = panel.getAnimations({ subtree: true });
  assert(fade);
  expect(fade.effect?.getTiming().delay).toBe(6000);
  fade.finish();
  await expect.poll(() => panel.querySelector('li')).toBeNull();
});

it.each([['sidekick'], ['sidekick-build']])('stays absent with only %s', (flag) => {
  const { jobs, panel } = mount([flag]);
  const before = panel.innerHTML;
  jobs.enqueue(job('a', 'Build a tower'));
  expect(panel.innerHTML).toBe(before);
});
