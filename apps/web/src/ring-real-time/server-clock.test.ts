import { afterEach, expect, it, vi } from 'vitest';
import { createServerClock } from './server-clock.ts';

const server = Date.UTC(2026, 11, 22, 12);

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it('aligns fast and slow devices using the midpoint of a fresh server response', async () => {
  for (const skew of [-60_000, 60_000]) {
    vi.useFakeTimers({ now: server + 400 + skew });
    const response = Promise.resolve(
      new Response(null, { headers: { Date: new Date(server).toUTCString() } }),
    );
    const fetch = vi.fn(() => {
      vi.setSystemTime(Date.now() + 200);
      return response;
    });
    vi.stubGlobal('fetch', fetch);
    const publish = vi.fn();
    const clock = createServerClock(publish);
    clock.setShared(false);
    expect(fetch).not.toHaveBeenCalled();
    clock.setShared(true);
    // The sampler awaits this promise first. Stay in microtasks so unrelated Node
    // callbacks cannot register timers on the fake clock during the sample.
    await response;
    expect(fetch).toHaveBeenCalledWith(
      '/health',
      expect.objectContaining({ method: 'HEAD', cache: 'no-store' }),
    );
    expect(publish).toHaveBeenCalledWith(-skew);
    expect(clock.now()).toBe(server + 600);
    expect(vi.getTimerCount()).toBe(1);
    clock.setShared(false);
    expect(publish).toHaveBeenLastCalledWith(0);
    expect(clock.now()).toBe(Date.now());
    expect(vi.getTimerCount()).toBe(0);
    vi.useRealTimers();
  }
});

it('retries missing server time and ignores a late result after leaving shared play', async () => {
  vi.useFakeTimers({ now: server + 60_000 });
  let resolve!: (response: Response) => void;
  const pending = new Promise<Response>((done) => {
    resolve = done;
  });
  const missing = Promise.resolve(new Response(null));
  const fetch = vi.fn().mockReturnValueOnce(missing).mockReturnValue(pending);
  vi.stubGlobal('fetch', fetch);
  const publish = vi.fn();
  const clock = createServerClock(publish);
  clock.setShared(true);
  await missing;
  vi.advanceTimersByTime(30_000);
  expect(fetch).toHaveBeenCalledTimes(2);
  clock.setShared(false);
  resolve(new Response(null, { headers: { Date: new Date(server).toUTCString() } }));
  await pending;
  expect(clock.now()).toBe(Date.now());
  expect(publish).not.toHaveBeenCalled();
  expect(vi.getTimerCount()).toBe(0);
});
