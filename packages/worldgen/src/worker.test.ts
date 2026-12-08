import { type GenJob, type GenResult, PROTOCOL_VERSION, type WorkerScope } from '@arcward/core';
import { presets, ringKey, ringSpecFromName } from '@arcward/ringspec';
import { JobPool, type PortLike } from '@arcward/transport';
import { describe, expect, it } from 'vitest';
import type { RingContext } from './context/ring-context.ts';
import { startWorldgenWorker, type WorldgenJobHandler } from './worker.ts';

function makeFakeScope() {
  const listeners = new Map<string, Set<(ev: unknown) => void>>();
  const scope = {
    addEventListener(type: string, fn: (ev: unknown) => void) {
      let set = listeners.get(type);
      if (!set) {
        set = new Set();
        listeners.set(type, set);
      }
      set.add(fn);
    },
    removeEventListener(type: string, fn: (ev: unknown) => void) {
      listeners.get(type)?.delete(fn);
    },
    postMessage(_msg: unknown) {},
    dispatch(type: string, ev: unknown) {
      for (const fn of [...(listeners.get(type) ?? [])]) {
        fn(ev);
      }
    },
    listenerCount(type: string) {
      return listeners.get(type)?.size ?? 0;
    },
  };
  return scope;
}

describe('startWorldgenWorker lifecycle, LRU ring cache, and payload guards (#679)', () => {
  it('removes error/unhandledrejection listeners and clears RingContext on stop(), and survives closed obsPort', () => {
    const scope = makeFakeScope();
    const jobsChannel = new MessageChannel();
    const obsChannel = new MessageChannel();
    const specA = ringSpecFromName('worker-test-a', presets.small).spec;
    const specB = ringSpecFromName('worker-test-b', presets.small).spec;
    const specC = ringSpecFromName('worker-test-c', presets.small).spec;

    const handlers = new Map<string, WorldgenJobHandler<GenJob, GenResult>>();
    handlers.set('ping', {
      kind: 'ping',
      handle(ctx: RingContext) {
        return { result: { ringKey: ctx.ringKey } as unknown as GenResult };
      },
    } as unknown as WorldgenJobHandler<GenJob, GenResult>);

    const handle = startWorldgenWorker(scope as unknown as WorkerScope, handlers);
    expect(scope.listenerCount('message')).toBe(1);
    expect(scope.listenerCount('error')).toBe(0);
    expect(scope.listenerCount('unhandledrejection')).toBe(0);

    // Send init message to attach jobs port, obs port, and error listeners.
    scope.dispatch('message', {
      data: {
        v: PROTOCOL_VERSION,
        type: 'init',
        index: 0,
        jobs: jobsChannel.port2,
        obs: obsChannel.port2,
      },
    });
    expect(scope.listenerCount('error')).toBe(1);
    expect(scope.listenerCount('unhandledrejection')).toBe(1);

    // Set 3 rings via jobs port; LRU cache keeps at most 2 (B and C), evicting A.
    jobsChannel.port1.postMessage({ v: PROTOCOL_VERSION, type: 'setRing', spec: specA });
    jobsChannel.port1.postMessage({ v: PROTOCOL_VERSION, type: 'setRing', spec: specB });
    jobsChannel.port1.postMessage({ v: PROTOCOL_VERSION, type: 'setRing', spec: specC });

    // Dispatch error even if obsPort throws on postMessage (must not throw).
    const origPost = obsChannel.port2.postMessage.bind(obsChannel.port2);
    obsChannel.port2.postMessage = () => {
      throw new Error('detached obsPort');
    };
    expect(() =>
      scope.dispatch('error', { message: 'boom', error: new Error('boom'), filename: 'x.ts' }),
    ).not.toThrow();
    obsChannel.port2.postMessage = origPost;

    handle.stop();
    expect(scope.listenerCount('message')).toBe(0);
    expect(scope.listenerCount('error')).toBe(0);
    expect(scope.listenerCount('unhandledrejection')).toBe(0);
    expect(handle.context).toBeNull();

    jobsChannel.port1.close();
    jobsChannel.port2.close();
    obsChannel.port1.close();
    obsChannel.port2.close();
  });

  it('rejects malformed job payloads and evicted ringKeys cleanly via JobPool', async () => {
    const scope = makeFakeScope();
    const jobsChannel = new MessageChannel();
    const obsChannel = new MessageChannel();
    const specA = ringSpecFromName('worker-lru-a', presets.small).spec;
    const specB = ringSpecFromName('worker-lru-b', presets.small).spec;
    const specC = ringSpecFromName('worker-lru-c', presets.small).spec;

    const handlers = new Map<string, WorldgenJobHandler<GenJob, GenResult>>();
    handlers.set('ping', {
      kind: 'ping',
      handle(ctx: RingContext) {
        return { result: { ok: ctx.ringKey } as unknown as GenResult };
      },
    } as unknown as WorldgenJobHandler<GenJob, GenResult>);

    const handle = startWorldgenWorker(scope as unknown as WorkerScope, handlers);
    scope.dispatch('message', {
      data: {
        v: PROTOCOL_VERSION,
        type: 'init',
        index: 1,
        jobs: jobsChannel.port2,
        obs: obsChannel.port2,
      },
    });

    const pool = new JobPool<GenJob, GenResult>([jobsChannel.port1 as unknown as PortLike], {
      maxInFlightPerWorker: 2,
    });
    type BroadcastMsg = Parameters<typeof pool.broadcast>[0];
    pool.broadcast({
      v: PROTOCOL_VERSION,
      type: 'setRing',
      spec: specA,
    } as unknown as BroadcastMsg);
    pool.broadcast({
      v: PROTOCOL_VERSION,
      type: 'setRing',
      spec: specB,
    } as unknown as BroadcastMsg);
    pool.broadcast({
      v: PROTOCOL_VERSION,
      type: 'setRing',
      spec: specC,
    } as unknown as BroadcastMsg);

    // C is cached -> resolves cleanly.
    const okRes = (await pool.submit(
      { kind: 'ping', ringKey: ringKey(specC) } as unknown as GenJob,
      0,
    ).result) as unknown as { ok: string };
    expect(okRes.ok).toBe(ringKey(specC));

    // A was evicted beyond MAX_CACHED_RINGS=2 -> rejects cleanly.
    await expect(
      pool.submit({ kind: 'ping', ringKey: ringKey(specA) } as unknown as GenJob, 0).result,
    ).rejects.toThrow(/no RingContext/);

    // Malformed null job payload -> rejects with descriptive error instead of TypeError.
    await expect(pool.submit(null as unknown as GenJob, 0).result).rejects.toThrow(
      /malformed job payload/,
    );

    pool.close();
    handle.stop();
    jobsChannel.port1.close();
    jobsChannel.port2.close();
    obsChannel.port1.close();
    obsChannel.port2.close();
  });
});
