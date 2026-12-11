// A flight stick reaches the input snapshot's move axes through `InputHandle.setExternalMove`.
import { emptyInputState, INPUT_SNAPSHOT_BYTES, readInput, snapshotViews } from '@arcward/core';
import { describe, expect, it } from 'vitest';
import { defaultBindings } from '../bindings.ts';
import { startInput } from '../capture.ts';

type Fn = (e: unknown) => void;
class Emitter {
  readonly listeners = new Map<string, Set<Fn>>();
  addEventListener(type: string, fn: Fn): void {
    let set = this.listeners.get(type);
    if (!set) {
      set = new Set();
      this.listeners.set(type, set);
    }
    set.add(fn);
  }
  removeEventListener(type: string, fn: Fn): void {
    this.listeners.get(type)?.delete(fn);
  }
  emit(type: string, e: unknown): void {
    for (const fn of [...(this.listeners.get(type) ?? [])]) fn(e);
  }
}

function start() {
  const win = Object.assign(new Emitter(), {
    navigator: { getGamepads: () => [] },
    requestAnimationFrame: () => 1,
    cancelAnimationFrame: () => {},
  });
  const doc = Object.assign(new Emitter(), { defaultView: win, visibilityState: 'visible' });
  const target = Object.assign(new Emitter(), { ownerDocument: doc });
  const buf = new ArrayBuffer(INPUT_SNAPSHOT_BYTES);
  let published = 0;
  const handle = startInput(target as unknown as HTMLElement, buf, {
    bindings: defaultBindings,
    gamepad: false,
    onPublish: () => published++,
  });
  const views = snapshotViews(buf);
  const read = () => {
    const out = emptyInputState();
    readInput(views, out);
    return out;
  };
  const key = (type: 'keydown' | 'keyup', code: string): void =>
    win.emit(type, { code, repeat: false, timeStamp: 1, preventDefault() {}, target: null });
  return { win, handle, read, key, published: () => published };
}

describe('InputHandle.setExternalMove', () => {
  it('holds the move until it is set again, and publishes only on a change', () => {
    const { handle, read, published } = start();
    const before = published();
    handle.setExternalMove(0.25, 0.5, 777);
    expect(read()).toMatchObject({ moveX: 0.25, moveY: 0.5, timeMs: 777 });
    handle.setExternalMove(0.25, 0.5);
    expect(published()).toBe(before + 1);
    handle.setExternalMove(0, 0);
    expect(read()).toMatchObject({ moveX: 0, moveY: 0 });
    expect(published()).toBe(before + 2);
  });

  it('adds to the keyboard without doubling', () => {
    const { handle, read, key } = start();
    handle.setExternalMove(0, 1); // throttle fully forward
    key('keydown', 'KeyW');
    expect(read().moveY).toBe(1); // not 2
    key('keyup', 'KeyW');
    expect(read().moveY).toBe(1);
    key('keydown', 'KeyS'); // back on the keyboard pulls against the lever
    expect(read().moveY).toBe(0);
    key('keyup', 'KeyS');
    handle.setExternalMove(0, 0.4);
    key('keydown', 'KeyW');
    expect(read().moveY).toBe(1); // keyboard forward wins to full
    key('keyup', 'KeyW');
    expect(read().moveY).toBeCloseTo(0.4, 6);
  });

  it('clamps, ignores non-finite values, lets go on releaseAll and after stop', () => {
    const { handle, read, published } = start();
    handle.setExternalMove(5, -5);
    expect(read()).toMatchObject({ moveX: 1, moveY: -1 });
    const before = published();
    handle.setExternalMove(Number.NaN, 0);
    handle.setExternalMove(0, Number.POSITIVE_INFINITY);
    expect(published()).toBe(before);
    handle.releaseAll();
    expect(read()).toMatchObject({ moveX: 0, moveY: 0 });
    handle.setExternalMove(1, 1); // the source's next reading puts it back
    expect(read()).toMatchObject({ moveX: 1, moveY: 1 });
    handle.stop();
    const after = published();
    handle.setExternalMove(0.5, 0.5);
    expect(published()).toBe(after);
  });
});
