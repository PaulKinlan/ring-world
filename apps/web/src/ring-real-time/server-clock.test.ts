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
    const fetch = vi.fn(async () => {
      vi.setSystemTime(Date.now() + 200);
      return new Response(null, { headers: { Date: new Date(server).toUTCString() } });
    });
    vi.stubGlobal('fetch', fetch);
    const publish = vi.fn();
    const clock = createServerClock(publish);
    clock.setShared(false);
    expect(fetch).not.toHaveBeenCalled();
    clock.setShared(true);
    await vi.advanceTimersByTimeAsync(0);
    expect(fetch).toHaveBeenCalledWith(
      '/health',
      expect.objectContaining({ method: 'HEAD', cache: 'no-store' }),
    );
    expect(publish).toHaveBeenCalledWith(-skew);
    expect(clock.now()).toBe(server + 600);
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
  const fetch = vi.fn().mockResolvedValueOnce(new Response(null)).mockReturnValue(pending);
  vi.stubGlobal('fetch', fetch);
  const publish = vi.fn();
  const clock = createServerClock(publish);
  clock.setShared(true);
  await vi.advanceTimersByTimeAsync(30_000);
  expect(fetch).toHaveBeenCalledTimes(2);
  clock.setShared(false);
  resolve(new Response(null, { headers: { Date: new Date(server).toUTCString() } }));
  await vi.advanceTimersByTimeAsync(0);
  expect(clock.now()).toBe(Date.now());
  expect(publish).not.toHaveBeenCalled();
  expect(vi.getTimerCount()).toBe(0);
});
