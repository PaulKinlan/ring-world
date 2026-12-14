import type { WorkerScope } from '@arcward/core';
import { describe, expect, it, vi } from 'vitest';
import { attachRenderWorkerStop, type StoppableRenderWorker } from './render-stop.ts';

class MockWorkerScope extends EventTarget {
  closed = false;
  close(): void {
    this.closed = true;
  }
}

describe('attachRenderWorkerStop', () => {
  it('stops the render worker, acks the port, closes the scope, and ignores unrelated messages', () => {
    const scope = new MockWorkerScope();
    const stop = vi.fn();
    let active: StoppableRenderWorker | null = { stop };
    const handle = attachRenderWorkerStop(scope as unknown as WorkerScope, () => {
      const cur = active;
      active = null;
      return cur;
    });

    scope.dispatchEvent(new MessageEvent('message', { data: { v: 1, type: 'init' } }));
    expect(handle.isStopped()).toBe(false);
    expect(stop).not.toHaveBeenCalled();
    expect(scope.closed).toBe(false);

    const port = { postMessage: vi.fn(), close: vi.fn() };
    const ev = new MessageEvent('message', { data: { __arcwardRenderStop: true, port } });
    const stopProp = vi.spyOn(ev, 'stopImmediatePropagation');
    scope.dispatchEvent(ev);

    expect(stopProp).toHaveBeenCalledTimes(1);
    expect(handle.isStopped()).toBe(true);
    expect(stop).toHaveBeenCalledTimes(1);
    expect(active).toBeNull();
    expect(port.postMessage).toHaveBeenCalledWith(true);
    expect(port.close).toHaveBeenCalledTimes(1);
    expect(scope.closed).toBe(true);
  });

  it('marks stopped before worker creation so delayed dynamic imports abort cleanly', () => {
    const scope = new MockWorkerScope();
    const handle = attachRenderWorkerStop(scope as unknown as WorkerScope, () => null);
    const port = { postMessage: vi.fn(), close: vi.fn() };

    scope.dispatchEvent(new MessageEvent('message', { data: { __arcwardRenderStop: true, port } }));

    expect(handle.isStopped()).toBe(true);
    expect(port.postMessage).toHaveBeenCalledWith(true);
    expect(port.close).toHaveBeenCalledTimes(1);
    expect(scope.closed).toBe(true);
  });

  it('awaits worker.stopAsync() before posting ack and closing the worker scope (#5942)', async () => {
    const scope = new MockWorkerScope();
    let resolveStop!: () => void;
    const stop = vi.fn();
    const stopAsync = vi.fn(
      () =>
        new Promise<void>((res) => {
          resolveStop = res;
        }),
    );
    let active: StoppableRenderWorker | null = { stop, stopAsync };
    attachRenderWorkerStop(scope as unknown as WorkerScope, () => {
      const cur = active;
      active = null;
      return cur;
    });
    const port = { postMessage: vi.fn(), close: vi.fn() };

    scope.dispatchEvent(new MessageEvent('message', { data: { __arcwardRenderStop: true, port } }));
    expect(stopAsync).toHaveBeenCalledTimes(1);
    expect(stop).not.toHaveBeenCalled();
    expect(port.postMessage).not.toHaveBeenCalled();
    expect(scope.closed).toBe(false);

    resolveStop();
    await Promise.resolve();
    await Promise.resolve();
    expect(port.postMessage).toHaveBeenCalledWith(true);
    expect(port.close).toHaveBeenCalledTimes(1);
    expect(scope.closed).toBe(true);
  });
});
