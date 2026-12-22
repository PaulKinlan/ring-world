import { afterEach, assert, expect, it, vi } from 'vitest';
import { mountSidekickCost } from './index.ts';

const ownerId = 'pilot';
const sidekick = 'pilot:1';
const job = { ownerId, sidekick, id: 'job', taskId: 'task' };
const receipt = {
  kind: 'usage',
  inputTokens: 1500,
  cachedTokens: 1024,
  outputTokens: 100,
  costMicros: 2264,
  day: new Date().toISOString().slice(0, 10),
  jobs: 2,
  jobCap: 20,
  dailyMicros: 3820,
  capMicros: 500000,
  skipped: 0,
};
const flags = ['sidekick', 'sidekick-build'];
const cleanup: (() => void)[] = [];
afterEach(() => {
  for (const dispose of cleanup.splice(0)) dispose();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

function setup(active = flags) {
  const panel = document.createElement('dialog');
  const meter = mountSidekickCost({ panel, flags: active, ownerId, sidekick });
  cleanup.push(meter.dispose);
  return { meter, panel };
}

it('takes the trailing collector receipt off the step stream and prices only its card', async () => {
  const { meter, panel } = setup();
  const local = meter.renderCost({ ...job, id: 'other' });
  assert(local);
  panel.append(local);
  const hosted = meter.renderCost(job);
  assert(hosted);
  panel.append(hosted);
  expect(local.hidden).toBe(true);
  expect(panel.textContent).toBe('');
  const body = new Response(`{"kind":"say"}\n${JSON.stringify(receipt)}\n`).body;
  assert(body);
  const steps = [];
  for await (const line of meter.steps(job, body)) steps.push(line);
  expect(steps).toEqual(['{"kind":"say"}\n']);
  expect(local.hidden).toBe(true);
  expect(hosted.hidden).toBe(false);
  expect(hosted.textContent).toBe('1,600 tokens · $0.002264');
  expect(panel.textContent).toContain('$0.00382 / $0.50');
  meter.dispose();
  expect(hosted.parentNode).toBeNull();
  expect(panel.textContent).toBe('');
});

it('matches delayed cards by task and rejects foreign and malformed usage', () => {
  const { meter, panel } = setup();
  meter.recordUsage({ ...job, ownerId: 'other' }, receipt);
  meter.recordUsage(job, { ...receipt, dailyMicros: -1 });
  expect(panel.textContent).toBe('');
  meter.recordUsage(job, receipt);
  expect(meter.renderCost({ ...job, taskId: 'different' })?.hidden).toBe(true);
  expect(meter.renderCost(job)?.textContent).toContain('$0.002264');
});

it('clears the UTC snapshot at midnight and ignores late receipts for yesterday', () => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date(`${receipt.day}T23:59:59Z`));
  const { meter, panel } = setup();
  meter.recordUsage(job, receipt);
  expect(panel.textContent).toContain('Hosted today');
  vi.advanceTimersByTime(1000);
  meter.recordUsage(job, receipt);
  expect(panel.textContent).toBe('');
});

it('shows warm spend without attributing it to a local job', async () => {
  vi.stubGlobal('fetch', async () => Response.json(receipt));
  const { meter, panel } = setup();
  const local = meter.renderCost(job);
  assert(local);
  panel.append(local);
  await meter.onWishOpen(true);
  expect(local.hidden).toBe(true);
  expect(panel.textContent).toContain('2 / 20 requests');
});

it('warms only on hosted open with both flags, and does not overwrite newer spend', async () => {
  const fetch = vi.fn(async () => Response.json({ ...receipt, jobs: 1, dailyMicros: 1556 }));
  vi.stubGlobal('fetch', fetch);
  for (const active of [['sidekick'], ['sidekick-build']]) {
    const { meter, panel } = setup(active);
    await meter.onWishOpen(true);
    meter.recordUsage(job, receipt);
    expect(panel.childElementCount).toBe(0);
    expect(meter.renderCost(job)).toBeUndefined();
  }
  const { meter, panel } = setup();
  await meter.onWishOpen(false);
  expect(fetch).not.toHaveBeenCalled();
  const warm = meter.onWishOpen(true);
  void meter.onWishOpen(true);
  meter.recordUsage(job, receipt);
  await warm;
  expect(fetch).toHaveBeenCalledTimes(1);
  expect(fetch).toHaveBeenCalledWith(
    '/_/sidekick/build/warm?flags=sidekick-build',
    expect.objectContaining({
      method: 'POST',
      body: JSON.stringify({ ownerId, sidekick }),
    }),
  );
  expect(panel.textContent).toContain('$0.00382');
  fetch.mockRejectedValueOnce(new Error('offline'));
  await meter.onWishOpen(true);
  expect(panel.textContent).toContain('$0.00382');
});
