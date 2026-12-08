import {
  emptyInputState,
  INPUT_BUTTONS,
  INPUT_SNAPSHOT_BYTES,
  type InputState,
  readInput,
  snapshotViews,
} from '@arcward/core';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { userEvent } from 'vitest/browser';
import { defaultBindings, type InputHandle, startInput } from './index.ts';

const moveEvent = 'onpointerrawupdate' in window ? 'pointerrawupdate' : 'pointermove';

let target: HTMLDivElement;
let buffer: SharedArrayBuffer;
let handle: InputHandle;
let publishes = 0;

function read(): InputState {
  const s = emptyInputState();
  expect(readInput(snapshotViews(buffer), s)).toBe(true);
  return s;
}
const key = (type: 'keydown' | 'keyup', code: string, repeat = false) =>
  window.dispatchEvent(new KeyboardEvent(type, { code, repeat, bubbles: true, cancelable: true }));
const move = (movementX: number, movementY: number) =>
  target.dispatchEvent(new PointerEvent(moveEvent, { movementX, movementY, bubbles: true }));

beforeEach(() => {
  target = document.createElement('div');
  document.body.append(target);
  buffer = new SharedArrayBuffer(INPUT_SNAPSHOT_BYTES);
  publishes = 0;
  handle = startInput(target, buffer, {
    bindings: defaultBindings,
    lockOnClick: false,
    lookRequiresLock: false,
    onPublish: () => publishes++,
  });
});
afterEach(() => {
  handle.stop();
  target.remove();
});

describe('startInput', () => {
  it('publishes an empty snapshot at start', () => {
    expect(publishes).toBe(1);
    expect(read()).toMatchObject({ buttons: 0, moveX: 0, moveY: 0, lookAccumX: 0 });
  });

  it('turns held keys into move axes and buttons, by physical code', () => {
    key('keydown', 'KeyW');
    key('keydown', 'KeyD');
    key('keydown', 'ShiftLeft');
    let s = read();
    expect(s.moveY).toBe(1);
    expect(s.moveX).toBe(1);
    expect(s.buttons).toBe(INPUT_BUTTONS.run);
    key('keydown', 'KeyA'); // left and right cancel
    expect(read().moveX).toBe(0);
    key('keyup', 'KeyD');
    expect(read().moveX).toBe(-1);
    key('keyup', 'KeyW');
    key('keydown', 'ArrowDown');
    key('keydown', 'Space');
    key('keydown', 'KeyF');
    key('keydown', 'KeyE');
    s = read();
    expect(s.moveY).toBe(-1);
    expect(s.buttons).toBe(
      INPUT_BUTTONS.run | INPUT_BUTTONS.jump | INPUT_BUTTONS.flyToggle | INPUT_BUTTONS.survey,
    );
  });

  it('cancels repeats of bound keys so a held Space cannot scroll', () => {
    key('keydown', 'Space');
    const rep = new KeyboardEvent('keydown', { code: 'Space', repeat: true, cancelable: true });
    window.dispatchEvent(rep);
    expect(rep.defaultPrevented).toBe(true);
    const other = new KeyboardEvent('keydown', { code: 'KeyQ', repeat: true, cancelable: true });
    window.dispatchEvent(other);
    expect(other.defaultPrevented).toBe(false);
  });

  it('ignores mouse buttons pressed in text fields inside the target', () => {
    handle.setBindings({ ...defaultBindings, survey: ['Mouse0'] });
    const field = document.createElement('input');
    target.append(field);
    field.dispatchEvent(new MouseEvent('mousedown', { button: 0, bubbles: true }));
    expect(read().buttons).toBe(0);
    field.remove();
  });

  it('does not leave the pointer locked when stop() beats the lock request', async () => {
    handle.stop();
    handle = startInput(target, buffer, { bindings: defaultBindings });
    target.style.cssText = 'width:100px;height:100px';
    const changes: (Element | null)[] = [];
    const settled = new Promise<void>((r) => {
      const on = () => {
        changes.push(document.pointerLockElement);
        if (document.pointerLockElement === null) {
          document.removeEventListener('pointerlockchange', on);
          r();
        }
      };
      document.addEventListener('pointerlockchange', on);
    });
    // Runs right after our mousedown handler has asked for the lock, before it lands.
    target.addEventListener('mousedown', () => handle.stop(), { once: true });
    await userEvent.click(target);
    // Headless Chromium rejects unadjustedMovement, so this exercises the fallback request:
    // before the fix it locked the pointer after stop() and kept it.
    await Promise.race([settled, new Promise((r) => setTimeout(r, 500))]);
    expect(document.pointerLockElement).toBeNull();
    expect(changes.at(-1) ?? null).toBeNull();
  });

  it('keeps an action held while any of its keys is down, and ignores repeats', () => {
    key('keydown', 'ShiftLeft');
    key('keydown', 'ShiftRight');
    const before = publishes;
    key('keydown', 'ShiftLeft', true);
    expect(publishes).toBe(before);
    key('keyup', 'ShiftLeft');
    expect(read().buttons & INPUT_BUTTONS.run).toBeTruthy();
    key('keyup', 'ShiftRight');
    expect(read().buttons & INPUT_BUTTONS.run).toBe(0);
  });

  it('suppresses the browser default only for bound keys outside text fields', () => {
    const bound = new KeyboardEvent('keydown', { code: 'Space', cancelable: true });
    window.dispatchEvent(bound);
    expect(bound.defaultPrevented).toBe(true);
    const unbound = new KeyboardEvent('keydown', { code: 'KeyQ', cancelable: true });
    window.dispatchEvent(unbound);
    expect(unbound.defaultPrevented).toBe(false);
    const field = document.createElement('input');
    document.body.append(field);
    const typed = new KeyboardEvent('keydown', { code: 'KeyW', cancelable: true, bubbles: true });
    field.dispatchEvent(typed);
    expect(typed.defaultPrevented).toBe(false);
    expect(read().moveY).toBe(0);
    field.remove();
  });

  it('accumulates look and wheel totals and never resets them', () => {
    move(5, -3);
    move(2, 1);
    target.dispatchEvent(new WheelEvent('wheel', { deltaY: -100, cancelable: true }));
    target.dispatchEvent(new WheelEvent('wheel', { deltaY: 3, deltaMode: 1, cancelable: true }));
    let s = read();
    expect(s.lookAccumX).toBe(7);
    expect(s.lookAccumY).toBe(-2);
    expect(s.wheelAccum).toBe(100 - 48);
    window.dispatchEvent(new Event('blur'));
    move(1, 1);
    s = read();
    expect(s.lookAccumX).toBe(8);
    expect(s.wheelAccum).toBe(52);
  });

  it('ignores look without pointer lock when lookRequiresLock is on', () => {
    handle.stop();
    handle = startInput(target, buffer, { bindings: defaultBindings, lockOnClick: false });
    move(10, 10);
    expect(read().lookAccumX).toBe(0);
  });

  it('takes pointer lock on click, sets the locked bit and releases it on Escape', async () => {
    handle.stop();
    handle = startInput(target, buffer, { bindings: { ...defaultBindings, survey: ['Mouse0'] } });
    target.style.cssText = 'width:100px;height:100px';
    const locked = new Promise((r) =>
      document.addEventListener('pointerlockchange', r, { once: true }),
    );
    await userEvent.click(target);
    await locked;
    expect(document.pointerLockElement).toBe(target);
    // The locking click does not fire its bound action; later clicks do.
    expect(read().buttons).toBe(INPUT_BUTTONS.pointerLocked);
    target.dispatchEvent(new MouseEvent('mousedown', { button: 0, bubbles: true }));
    expect(read().buttons).toBe(INPUT_BUTTONS.pointerLocked | INPUT_BUTTONS.survey);
    window.dispatchEvent(new MouseEvent('mouseup', { button: 0 }));
    move(4, 0);
    expect(read().lookAccumX).toBe(4);
    const unlocked = new Promise((r) =>
      document.addEventListener('pointerlockchange', r, { once: true }),
    );
    key('keydown', 'Escape');
    await unlocked;
    expect(read().buttons & INPUT_BUTTONS.pointerLocked).toBe(0);
    move(4, 0);
    expect(read().lookAccumX).toBe(4);
  });

  it('maps mouse buttons as Mouse<n> codes', () => {
    handle.setBindings({ ...defaultBindings, survey: ['Mouse0'], jump: ['Mouse2'] });
    target.dispatchEvent(new MouseEvent('mousedown', { button: 2, bubbles: true }));
    expect(read().buttons).toBe(INPUT_BUTTONS.jump);
    window.dispatchEvent(new MouseEvent('mouseup', { button: 2 }));
    expect(read().buttons).toBe(0);
  });

  it('releases everything on blur', () => {
    key('keydown', 'KeyW');
    key('keydown', 'Space');
    window.dispatchEvent(new Event('blur'));
    const s = read();
    expect(s.buttons).toBe(0);
    expect(s.moveY).toBe(0);
    key('keyup', 'KeyW'); // late key-up after blur is harmless
    expect(read().moveY).toBe(0);
  });

  it('releases everything when the page is hidden', () => {
    key('keydown', 'KeyS');
    Object.defineProperty(document, 'visibilityState', { value: 'hidden', configurable: true });
    document.dispatchEvent(new Event('visibilitychange'));
    delete (document as { visibilityState?: unknown }).visibilityState;
    expect(read().moveY).toBe(0);
  });

  it('rebinds: new keys work, old keys stop, held keys are released', () => {
    key('keydown', 'KeyW');
    handle.setBindings({ ...defaultBindings, moveForward: ['KeyI'], jump: ['KeyJ'] });
    expect(read().moveY).toBe(0);
    key('keydown', 'KeyW');
    expect(read().moveY).toBe(0);
    key('keydown', 'KeyI');
    key('keydown', 'KeyJ');
    key('keydown', 'Space');
    const s = read();
    expect(s.moveY).toBe(1);
    expect(s.buttons).toBe(INPUT_BUTTONS.jump);
  });

  it('stops listening after stop()', () => {
    key('keydown', 'KeyW');
    handle.stop();
    expect(read().moveY).toBe(0);
    key('keydown', 'KeyD');
    move(9, 9);
    expect(read()).toMatchObject({ moveX: 0, lookAccumX: 0 });
  });

  it('works on a plain ArrayBuffer (copy fallback) and rejects a short buffer', () => {
    handle.stop();
    const plain = new ArrayBuffer(INPUT_SNAPSHOT_BYTES);
    handle = startInput(target, plain, { bindings: defaultBindings, lookRequiresLock: false });
    key('keydown', 'KeyW');
    const s = emptyInputState();
    readInput(snapshotViews(plain), s);
    expect(s.moveY).toBe(1);
    expect(() => startInput(target, new ArrayBuffer(8), { bindings: defaultBindings })).toThrow(
      RangeError,
    );
  });

  it('meets the main-thread budget: 1,000 events in under 2 ms', () => {
    const events: Event[] = [];
    for (let i = 0; i < 1000; i++) {
      if (i % 4 === 3) {
        events.push(new KeyboardEvent(i % 8 === 3 ? 'keydown' : 'keyup', { code: 'KeyW' }));
      } else events.push(new PointerEvent(moveEvent, { movementX: 1, movementY: 1 }));
    }
    const runs: number[] = [];
    for (let r = -5; r < 20; r++) {
      const t0 = performance.now();
      for (const e of events) (e instanceof KeyboardEvent ? window : target).dispatchEvent(e);
      if (r >= 0) runs.push(performance.now() - t0); // the first 5 runs warm the JIT
    }
    runs.sort((a, b) => a - b);
    const median = runs[runs.length >> 1] ?? Infinity;
    console.log(
      `[input budget] 1000 events (750 ${moveEvent}, 250 key), median ${median.toFixed(3)} ms, min ${runs[0]?.toFixed(3)} ms, max ${runs.at(-1)?.toFixed(3)} ms over ${runs.length} runs`,
    );
    expect(median).toBeLessThan(2);
  });
});
