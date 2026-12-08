import type { ObsContext, ObsRecord } from '@arcward/core';
import { describe, expect, it } from 'vitest';
import { parseBatch } from './batch.ts';
import { networkSink } from './sinks/network.ts';

const ctxA: ObsContext = {
  build: 'b',
  gen: '1-dev',
  address: 'seed:a',
  quality: 'low',
  gpu: 'g',
  session: 's',
};
const ctxB: ObsContext = { ...ctxA, address: 'seed:b' };
const ev = (n: string): ObsRecord => ({ k: 'event', n, th: 'main', t: 1 });

describe('network sink', () => {
  it('posts with keepalive on flush, one batch per context, and beacons on final flush', async () => {
    const posts: Array<{ url: string; init: RequestInit }> = [];
    const beacons: string[] = [];
    const sink = networkSink({
      endpoint: '/_/obs',
      fetch: async (url, init) => {
        posts.push({ url: String(url), init: init ?? {} });
        return new Response(null, { status: 204 });
      },
      beacon: (_url, body) => {
        beacons.push(body);
        return true;
      },
    });
    sink.write([ev('a1'), ev('a2')], ctxA);
    sink.write([ev('b1')], ctxB);
    sink.flush?.(false);
    expect(posts).toHaveLength(2);
    expect(posts[0]?.init.keepalive).toBe(true);
    expect(posts[0]?.url).toBe('/_/obs');
    expect(parseBatch(String(posts[0]?.init.body)).ctx.address).toBe('seed:a');
    expect(parseBatch(String(posts[1]?.init.body)).records).toEqual([ev('b1')]);
    sink.write([ev('c')], ctxA);
    sink.flush?.(true);
    expect(beacons).toHaveLength(1);
    await Promise.resolve();
    expect(sink.stats.sent).toBeGreaterThanOrEqual(1);
  });
});
