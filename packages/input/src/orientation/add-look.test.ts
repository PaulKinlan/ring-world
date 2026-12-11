// The orientation source reaches the input snapshot through `InputHandle.addLook`.
import {
  emptyInputState,
  INPUT_SNAPSHOT_BYTES,
  LOOK_RAD_PER_PX,
  readInput,
  snapshotViews,
} from '@arcward/core';
import { describe, expect, it } from 'vitest';
import { defaultBindings } from '../bindings.ts';
import { startInput } from '../capture.ts';
import { createOrientationLook, type OrientationReading, type OrientationTarget } from './look.ts';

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
  return { win, handle, read, published: () => published };
}

describe('InputHandle.addLook', () => {
  it('adds to lookAccum and publishes at once', () => {
    const { handle, read, published } = start();
    const before = published();
    handle.addLook(12.5, -3, 4321);
    const s = read();
    expect(s.lookAccumX).toBe(12.5);
    expect(s.lookAccumY).toBe(-3);
    expect(s.timeMs).toBe(4321);
    expect(published()).toBe(before + 1);
    handle.addLook(-2.5, 3);
    expect(read().lookAccumX).toBe(10);
    expect(read().lookAccumY).toBe(0);
  });

  it('ignores zero, non-finite values and calls after stop', () => {
    const { handle, read, published } = start();
    const before = published();
    handle.addLook(0, 0);
    handle.addLook(Number.NaN, 1);
    handle.addLook(1, Number.POSITIVE_INFINITY);
    expect(published()).toBe(before);
    handle.stop();
    handle.addLook(5, 5);
    expect(read().lookAccumX).toBe(0);
    expect(read().lookAccumY).toBe(0);
  });

  it('carries a phone turn into the snapshot as the same angle', () => {
    const { win, handle, read } = start();
    const look = createOrientationLook({
      target: win as unknown as OrientationTarget,
      screenAngle: () => 0,
      smoothing: false,
      onLook: (dx, dy, t) => handle.addLook(dx, dy, t),
    });
    look.start(0, 0);
    const reading = (alpha: number, beta: number, t: number): OrientationReading => ({
      alpha,
      beta,
      gamma: 0,
      timeStamp: t,
    });
    win.emit('deviceorientation', reading(0, 90, 100));
    win.emit('deviceorientation', reading(330, 110, 116));
    const s = read();
    expect(s.lookAccumX * LOOK_RAD_PER_PX).toBeCloseTo((30 * Math.PI) / 180, 9);
    expect(-s.lookAccumY * LOOK_RAD_PER_PX).toBeCloseTo((20 * Math.PI) / 180, 9);
    look.stop();
  });
});
