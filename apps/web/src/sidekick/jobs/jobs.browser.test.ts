import { afterEach, assert, expect, it, vi } from 'vitest';
import { userEvent } from 'vitest/browser';
import { mountSidekickPanel } from '../hud/index.ts';
import { mountSidekickJobs } from './index.ts';

const ownerId = 'pilot';
const cleanup: (() => void)[] = [];
afterEach(() => {
  for (const dispose of cleanup.splice(0)) dispose();
});

function mount(flags = ['sidekick', 'sidekick-build']) {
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
  const jobs = mountSidekickJobs({ panel, flags, ownerId, onStop, onUndo });
  cleanup.push(jobs.dispose, hud.dispose, () => rail.remove());
  return { jobs, panel, onStop, onUndo };
}

it('queues two requests, stops one and undoes the other by id without stealing focus', async () => {
  const { jobs, panel, onStop, onUndo } = mount();
  jobs.enqueue(ownerId, 'a', 'Build a tower');
  jobs.enqueue(ownerId, 'b', 'Add a lamp');
  const [tower, lamp] = panel.querySelectorAll('li');
  expect(tower.textContent).toContain('Build a tower');
  expect(lamp.textContent).toContain('Waiting');
  const stop = lamp.querySelector('button');
  assert(stop);
  stop.focus();
  for (const phase of ['thinking', 'building', 'checking'] as const) {
    jobs.update({ ownerId, id: 'a', phase, placed: 2 });
    expect(tower.textContent?.toLowerCase()).toContain(phase);
  }
  expect(document.activeElement).toBe(stop);
  await userEvent.keyboard('{Enter}');
  expect(onStop).toHaveBeenCalledExactlyOnceWith('b');
  jobs.update({ ownerId, id: 'b', phase: 'stopped', placed: 0 });
  expect(lamp.textContent).toContain('Stopped');
  expect(lamp.querySelector('button')).toBeNull();
  jobs.update({ ownerId, id: 'a', phase: 'done', placed: 2 });
  expect(tower.textContent).toContain("2 parts placed. Say 'undo that' to take it down.");
  const undo = tower.querySelector('button');
  assert(undo);
  expect(undo.textContent).toBe('Undo');
  undo.click();
  expect(onUndo).toHaveBeenCalledExactlyOnceWith('a');
});

it('only renders local requests as literal text and ignores foreign or unknown progress', () => {
  const { jobs, panel, onUndo } = mount();
  jobs.enqueue('other', 'a', 'secret');
  jobs.enqueue(ownerId, 'a', '<img src=x>');
  jobs.update({ ownerId: 'other', id: 'a', phase: 'failed', placed: 0 });
  jobs.update({ ownerId, id: 'unknown', phase: 'done', placed: 3 });
  expect(panel.querySelectorAll('li')).toHaveLength(1);
  expect(panel.textContent).not.toContain('secret');
  expect(panel.textContent).toContain('<img src=x>');
  expect(panel.querySelector('img')).toBeNull();
  expect(panel.textContent).toContain('Waiting');
  jobs.update({ ownerId, id: 'a', phase: 'stopped', placed: 1 });
  expect(panel.textContent).toContain('1 part placed');
  panel.querySelector('li button')?.dispatchEvent(new MouseEvent('click'));
  expect(onUndo).toHaveBeenCalledExactlyOnceWith('a');
});

it('caps the list at six, preferring live jobs over history, and cleans up on dispose', () => {
  const { jobs, panel, onStop } = mount();
  for (let i = 0; i < 6; i++) jobs.enqueue(ownerId, String(i), `Job ${i}`);
  jobs.update({ ownerId, id: '1', phase: 'failed', placed: 0 });
  jobs.update({ ownerId, id: '2', phase: 'partial', placed: 3 });
  expect(panel.textContent).toContain('Failed');
  jobs.enqueue(ownerId, '6', 'Job 6');
  expect(panel.querySelectorAll('li')).toHaveLength(6);
  expect(panel.textContent).not.toContain('Job 1');
  expect(panel.textContent).toContain('Partial');
  const stop = panel.querySelector<HTMLButtonElement>('li button');
  assert(stop);
  jobs.dispose();
  stop.click();
  jobs.enqueue(ownerId, '7', 'Job 7');
  expect(onStop).not.toHaveBeenCalled();
  expect(panel.querySelector('li')).toBeNull();
});

it.each([['sidekick'], ['sidekick-build']])('stays absent with only %s', (flag) => {
  const { jobs, panel } = mount([flag]);
  const before = panel.innerHTML;
  jobs.enqueue(ownerId, 'a', 'Build a tower');
  expect(panel.innerHTML).toBe(before);
});
