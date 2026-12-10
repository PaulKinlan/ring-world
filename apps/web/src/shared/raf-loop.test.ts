import { describe, expect, it, vi } from 'vitest';
import {
  getSharedRafStats,
  type SharedRafDocLike,
  type SharedRafWindowLike,
  subscribeSharedRaf,
} from './raf-loop.ts';

function makeFakeWindow() {
  let nextId = 1;
  const pending = new Map<number, FrameRequestCallback>();
  const requestCalls: number[] = [];
  const cancelCalls: number[] = [];

  const win: SharedRafWindowLike = {
    requestAnimationFrame(cb: FrameRequestCallback): number {
      const id = nextId++;
      requestCalls.push(id);
      pending.set(id, cb);
      return id;
    },
    cancelAnimationFrame(id: number): void {
      cancelCalls.push(id);
      pending.delete(id);
    },
  };

  const step = (nowMs: number): void => {
    const callbacks = Array.from(pending.entries());
    pending.clear();
    for (const [, cb] of callbacks) {
      cb(nowMs);
    }
  };

  return { win, pending, requestCalls, cancelCalls, step };
}

function makeFakeDoc() {
  let hidden = false;
  const listeners = new Map<string, Set<EventListener>>();
  const doc: SharedRafDocLike = {
    get hidden() {
      return hidden;
    },
    get visibilityState() {
      return hidden ? 'hidden' : 'visible';
    },
    addEventListener(type: string, fn: EventListener) {
      let set = listeners.get(type);
      if (!set) {
        set = new Set();
        listeners.set(type, set);
      }
      set.add(fn);
    },
    removeEventListener(type: string, fn: EventListener) {
      listeners.get(type)?.delete(fn);
    },
  };

  const setHidden = (next: boolean): void => {
    hidden = next;
    for (const fn of [...(listeners.get('visibilitychange') ?? [])]) {
      fn({ type: 'visibilitychange' } as Event);
    }
  };

  return { doc, listeners, setHidden };
}

describe('apps/web/src/shared/raf-loop', () => {
  it('coalesces multiple subscribers onto one single requestAnimationFrame loop and cancels on last dispose', () => {
    const { win, requestCalls, cancelCalls, step } = makeFakeWindow();
    const { doc, listeners } = makeFakeDoc();
    const a = vi.fn();
    const b = vi.fn();

    const h1 = subscribeSharedRaf(a, { win, doc });
    const h2 = subscribeSharedRaf(b, { win, doc });
    expect(requestCalls).toHaveLength(1);
    expect(getSharedRafStats(win)).toEqual({
      subscriberCount: 2,
      activeCount: 2,
      running: true,
      frameCount: 0,
    });

    step(16);
    expect(a).toHaveBeenCalledTimes(1);
    expect(a).toHaveBeenLastCalledWith(16, 0);
    expect(b).toHaveBeenCalledTimes(1);
    expect(b).toHaveBeenLastCalledWith(16, 0);
    expect(requestCalls).toHaveLength(2);

    step(32);
    expect(a).toHaveBeenLastCalledWith(32, 16);
    expect(b).toHaveBeenLastCalledWith(32, 16);

    h1.dispose();
    expect(cancelCalls).toHaveLength(0);
    expect(getSharedRafStats(win).subscriberCount).toBe(1);

    h2.dispose();
    expect(cancelCalls).toHaveLength(1);
    expect(getSharedRafStats(win)).toEqual({
      subscriberCount: 0,
      activeCount: 0,
      running: false,
      frameCount: 2,
    });
    expect(listeners.get('visibilitychange')?.size ?? 0).toBe(0);
  });

  it('enforces per-subscriber intervalMs throttling and isolates throwing callbacks', () => {
    const { win, step } = makeFakeWindow();
    const { doc } = makeFakeDoc();
    const fast = vi.fn();
    const slow = vi.fn();
    const bad = vi.fn(() => {
      throw new Error('subscriber boom');
    });

    const hBad = subscribeSharedRaf(bad, { win, doc });
    const hFast = subscribeSharedRaf(fast, { win, doc });
    const hSlow = subscribeSharedRaf(slow, { win, doc, intervalMs: 100 });

    step(10);
    expect(bad).toHaveBeenCalledTimes(1);
    expect(fast).toHaveBeenCalledTimes(1);
    expect(slow).toHaveBeenCalledTimes(1);

    step(50);
    expect(fast).toHaveBeenCalledTimes(2);
    expect(slow).toHaveBeenCalledTimes(1);

    step(110);
    expect(fast).toHaveBeenCalledTimes(3);
    expect(slow).toHaveBeenCalledTimes(2);
    expect(slow).toHaveBeenLastCalledWith(110, 100);

    hBad.dispose();
    hFast.dispose();
    hSlow.dispose();
  });

  it('pauses rAF automatically when document becomes hidden and resumes cleanly on visibilitychange', () => {
    const { win, requestCalls, cancelCalls, step } = makeFakeWindow();
    const { doc, setHidden } = makeFakeDoc();
    const cb = vi.fn();

    const handle = subscribeSharedRaf(cb, { win, doc });
    expect(requestCalls).toHaveLength(1);
    expect(getSharedRafStats(win).running).toBe(true);

    setHidden(true);
    expect(cancelCalls).toHaveLength(1);
    expect(getSharedRafStats(win).running).toBe(false);

    step(100);
    expect(cb).not.toHaveBeenCalled();

    setHidden(false);
    expect(requestCalls).toHaveLength(2);
    expect(getSharedRafStats(win).running).toBe(true);

    step(120);
    expect(cb).toHaveBeenCalledTimes(1);

    handle.pause();
    expect(cancelCalls).toHaveLength(2);
    expect(handle.active).toBe(false);

    handle.resume();
    expect(requestCalls).toHaveLength(4);
    expect(handle.active).toBe(true);

    handle.dispose();
  });

  it('degrades safely to a no-op handle when win lacks requestAnimationFrame or opts is invalid', () => {
    const handle = subscribeSharedRaf(() => {}, { win: null, doc: null });
    expect(handle.active).toBe(false);
    expect(() => handle.pause()).not.toThrow();
    expect(() => handle.resume()).not.toThrow();
    expect(() => handle.dispose()).not.toThrow();
    expect(getSharedRafStats(null)).toEqual({
      subscriberCount: 0,
      activeCount: 0,
      running: false,
      frameCount: 0,
    });
  });
});
