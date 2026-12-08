import { afterEach, describe, expect, it } from 'vitest';
import { Channel, RemoteError, TimeoutError } from './index.ts';
import type { FromEcho, ToEcho } from './test-workers/types.ts';

const workers: Worker[] = [];
function echo(): Channel<FromEcho, ToEcho> {
  const w = new Worker(new URL('./test-workers/echo.worker.ts', import.meta.url), {
    type: 'module',
  });
  workers.push(w);
  return new Channel<FromEcho, ToEcho>(w, { types: ['pong'] });
}
afterEach(() => {
  for (const w of workers.splice(0)) w.terminate();
});

describe('Channel', () => {
  it('matches replies to requests by id, even out of order', async () => {
    const ch = echo();
    const slow = ch.request<number>({ v: 1, type: 'slowAdd', a: 1, b: 2, ms: 40 });
    const fast = ch.request<number>({ v: 1, type: 'add', a: 10, b: 20 });
    expect(await fast).toBe(30);
    expect(await slow).toBe(3);
    const many = await Promise.all(
      Array.from({ length: 50 }, (_, i) => ch.request<number>({ v: 1, type: 'add', a: i, b: i })),
    );
    expect(many).toEqual(Array.from({ length: 50 }, (_, i) => 2 * i));
    expect(ch.pending).toBe(0);
  });

  it('delivers plain messages to typed listeners', async () => {
    const ch = echo();
    const got = new Promise<number>((resolve) => ch.on('pong', (m) => resolve(m.n)));
    ch.send({ v: 1, type: 'ping', n: 7 });
    expect(await got).toBe(7);
  });

  it('rejects with the remote error when the handler throws', async () => {
    const ch = echo();
    await expect(ch.request({ v: 1, type: 'fail' })).rejects.toBeInstanceOf(RemoteError);
    await expect(ch.request({ v: 1, type: 'fail' })).rejects.toThrow(/nope/);
  });

  it('times out when nobody replies', async () => {
    const ch = echo();
    const t0 = performance.now();
    await expect(
      ch.request({ v: 1, type: 'never' }, undefined, { timeoutMs: 50 }),
    ).rejects.toBeInstanceOf(TimeoutError);
    expect(performance.now() - t0).toBeGreaterThanOrEqual(45);
    expect(ch.pending).toBe(0);
  });

  it('cancels with an AbortSignal, before or after sending', async () => {
    const ch = echo();
    const ac = new AbortController();
    const p = ch.request({ v: 1, type: 'never' }, undefined, { signal: ac.signal });
    ac.abort();
    await expect(p).rejects.toMatchObject({ name: 'AbortError' });
    await expect(
      ch.request({ v: 1, type: 'add', a: 1, b: 1 }, undefined, { signal: ac.signal }),
    ).rejects.toMatchObject({ name: 'AbortError' });
    expect(ch.pending).toBe(0);
  });

  it('transfers buffers: the sender is left with a detached buffer', async () => {
    const ch = echo();
    const buffer = new ArrayBuffer(1024);
    new Uint8Array(buffer)[5] = 42;
    const back = ch.request<ArrayBuffer>({ v: 1, type: 'echoBuffer', buffer }, [buffer]);
    expect(buffer.byteLength).toBe(0);
    expect((buffer as ArrayBuffer & { detached: boolean }).detached).toBe(true);
    const got = await back;
    expect(got.byteLength).toBe(1024);
    expect(new Uint8Array(got)[5]).toBe(42);
  });

  it('reports messages without v: 1 or of unknown type (development builds)', async () => {
    const { port1, port2 } = new MessageChannel();
    const errors: string[] = [];
    const ch = new Channel<{ v: 1; type: 'a' }, { v: 1; type: 'a' }>(port1, {
      types: ['a'],
      onError: (e) => errors.push(e.message),
    });
    let seen = 0;
    ch.on('a', () => seen++);
    port2.postMessage({ v: 2, type: 'a' });
    port2.postMessage({ v: 1, type: 'b' });
    port2.postMessage({ v: 1, type: 'a' });
    await new Promise((r) => setTimeout(r, 30));
    expect(seen).toBe(1);
    expect(errors).toHaveLength(2);
    ch.close();
  });

  it('close() rejects outstanding requests', async () => {
    const ch = echo();
    const p = ch.request({ v: 1, type: 'never' });
    ch.close();
    await expect(p).rejects.toThrow(/closed/);
  });

  it('reports a reply that cannot be cloned as a remote error', async () => {
    const ch = echo();
    await expect(ch.request({ v: 1, type: 'uncloneable' })).rejects.toBeInstanceOf(RemoteError);
  });

  it('settles the request when sending throws', async () => {
    const ch = echo();
    const buffer = new ArrayBuffer(8);
    await expect(
      ch.request({ v: 1, type: 'echoBuffer', buffer }, [buffer, buffer]),
    ).rejects.toThrow();
    expect(ch.pending).toBe(0);
  });

  it('still reaches every listener when one unsubscribes during dispatch', async () => {
    const { port1, port2 } = new MessageChannel();
    const ch = new Channel<{ v: 1; type: 'a' }, { v: 1; type: 'a' }>(port1);
    const seen: string[] = [];
    const off = ch.on('a', () => {
      seen.push('first');
      off();
    });
    ch.on('a', () => seen.push('second'));
    port2.postMessage({ v: 1, type: 'a' });
    port2.postMessage({ v: 1, type: 'a' });
    await new Promise((r) => setTimeout(r, 30));
    expect(seen).toEqual(['first', 'second', 'second']);
    ch.close();
  });
});
