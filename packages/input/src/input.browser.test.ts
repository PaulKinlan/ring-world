import {
  emptyInputState,
  INPUT_BUTTONS,
  INPUT_SNAPSHOT_BYTES,
  type InputState,
  readInput,
  snapshotViews,
} from '@arcward/core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { userEvent } from 'vitest/browser';
import { defaultBindings, type InputHandle, PAD, SPEED_STEP, startInput } from './index.ts';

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
    gamepad: false,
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

  it('caps bursty trackpad wheel swipes instead of jumping many decades at once', () => {
    // Simulate a fast macOS trackpad swipe: 40 rapid wheel events of -120 px (4,800 px raw).
    for (let i = 0; i < 40; i++) {
      target.dispatchEvent(new WheelEvent('wheel', { deltaY: -120, cancelable: true }));
    }
    const s = read();
    expect(s.wheelAccum).toBeGreaterThan(0);
    // Within a single synchronous burst, capped to ~1 notch (100 px), nowhere near 4,800 px.
    expect(s.wheelAccum).toBeLessThanOrEqual(SPEED_STEP + 50);
  });

  it('ignores look without pointer lock when lookRequiresLock is on, while still allowing wheel speed', () => {
    handle.stop();
    handle = startInput(target, buffer, { bindings: defaultBindings, lockOnClick: false });
    move(10, 10);
    expect(read().lookAccumX).toBe(0);
    target.dispatchEvent(new WheelEvent('wheel', { deltaY: -100, cancelable: true }));
    expect(read().wheelAccum).toBe(SPEED_STEP);
  });

  it('steps and repeats fly speed with default keyboard bindings and exposes adjustSpeed()', () => {
    key('keydown', 'BracketRight');
    key('keydown', 'BracketRight', true);
    key('keyup', 'BracketRight');
    key('keydown', 'Equal');
    key('keyup', 'Equal');
    expect(read().wheelAccum).toBe(3 * SPEED_STEP);

    key('keydown', 'BracketLeft');
    key('keydown', 'Minus', true);
    key('keyup', 'BracketLeft');
    expect(read().wheelAccum).toBe(SPEED_STEP);

    const before = publishes;
    handle.adjustSpeed(4);
    expect(read().wheelAccum).toBe(5 * SPEED_STEP);
    expect(publishes).toBe(before + 1);

    handle.adjustSpeed(0);
    handle.adjustSpeed(Number.NaN);
    expect(publishes).toBe(before + 1);

    handle.stop();
    const afterStop = read().wheelAccum;
    handle.adjustSpeed(4);
    expect(read().wheelAccum).toBe(afterStop);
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
    // Real pointer events from the click (and the lock re-centring) may already have added
    // look; compare against a baseline taken just before, in the same task.
    let base = read().lookAccumX;
    move(4, 0);
    expect(read().lookAccumX - base).toBe(4);
    const unlocked = new Promise((r) =>
      document.addEventListener('pointerlockchange', r, { once: true }),
    );
    key('keydown', 'Escape');
    await unlocked;
    expect(read().buttons & INPUT_BUTTONS.pointerLocked).toBe(0);
    base = read().lookAccumX;
    move(4, 0);
    expect(read().lookAccumX - base).toBe(0);
  });

  it('leaves initial unlocked Tab untouched, releases pointer lock on Tab, and re-locks on the next Tab (#326)', () => {
    handle.stop();
    let mockLocked = false;
    const reqSpy = vi.spyOn(target, 'requestPointerLock').mockImplementation(() => {
      mockLocked = true;
      document.dispatchEvent(new Event('pointerlockchange'));
      return Promise.resolve();
    });
    const exitSpy = vi.spyOn(document, 'exitPointerLock').mockImplementation(() => {
      mockLocked = false;
      document.dispatchEvent(new Event('pointerlockchange'));
    });
    const desc = Object.getOwnPropertyDescriptor(Document.prototype, 'pointerLockElement');
    Object.defineProperty(document, 'pointerLockElement', {
      configurable: true,
      get: () => (mockLocked ? target : null),
    });
    try {
      handle = startInput(target, buffer, { bindings: defaultBindings });

      // First Tab while never locked stays free for browser/keyboard focus order.
      const initialTab = new KeyboardEvent('keydown', { code: 'Tab', cancelable: true });
      window.dispatchEvent(initialTab);
      expect(initialTab.defaultPrevented).toBe(false);
      expect(reqSpy).not.toHaveBeenCalled();

      // Enter lock, then press Tab -> exits programmatically and arms Tab re-lock.
      handle.requestPointerLock();
      expect(mockLocked).toBe(true);
      const unlockTab = new KeyboardEvent('keydown', { code: 'Tab', cancelable: true });
      window.dispatchEvent(unlockTab);
      window.dispatchEvent(new KeyboardEvent('keyup', { code: 'Tab', cancelable: true }));
      expect(unlockTab.defaultPrevented).toBe(true);
      expect(exitSpy).toHaveBeenCalledTimes(1);
      expect(mockLocked).toBe(false);

      // Modified Shift+Tab / Alt+Tab are never hijacked.
      const shiftTab = new KeyboardEvent('keydown', {
        code: 'Tab',
        shiftKey: true,
        cancelable: true,
      });
      window.dispatchEvent(shiftTab);
      window.dispatchEvent(new KeyboardEvent('keyup', { code: 'Tab', shiftKey: true }));
      expect(shiftTab.defaultPrevented).toBe(false);
      expect(mockLocked).toBe(false);

      // Unmodified Tab immediately re-locks.
      const relockTab = new KeyboardEvent('keydown', { code: 'Tab', cancelable: true });
      window.dispatchEvent(relockTab);
      window.dispatchEvent(new KeyboardEvent('keyup', { code: 'Tab', cancelable: true }));
      expect(relockTab.defaultPrevented).toBe(true);
      expect(mockLocked).toBe(true);

      // Alt hold temporarily exits pointer lock and requests it again on keyup.
      const altDown = new KeyboardEvent('keydown', {
        code: 'AltLeft',
        altKey: true,
        cancelable: true,
      });
      window.dispatchEvent(altDown);
      expect(altDown.defaultPrevented).toBe(true);
      expect(mockLocked).toBe(false);
      window.dispatchEvent(new KeyboardEvent('keyup', { code: 'AltLeft', cancelable: true }));
      expect(mockLocked).toBe(true);

      // Blur while holding Alt cancels automatic re-lock (e.g. OS Alt+Tab away).
      window.dispatchEvent(new KeyboardEvent('keydown', { code: 'AltLeft', altKey: true }));
      expect(mockLocked).toBe(false);
      window.dispatchEvent(new Event('blur'));
      window.dispatchEvent(new KeyboardEvent('keyup', { code: 'AltLeft' }));
      expect(mockLocked).toBe(false);

      // Escape clears canTabRelock after programmatic exitPointerLock().
      handle.requestPointerLock();
      handle.exitPointerLock();
      expect(mockLocked).toBe(false);
      key('keydown', 'Escape');
      key('keyup', 'Escape');
      const tabAfterEsc = new KeyboardEvent('keydown', { code: 'Tab', cancelable: true });
      window.dispatchEvent(tabAfterEsc);
      expect(tabAfterEsc.defaultPrevented).toBe(false);
      expect(mockLocked).toBe(false);
    } finally {
      reqSpy.mockRestore();
      exitSpy.mockRestore();
      if (desc) Object.defineProperty(document, 'pointerLockElement', desc);
      else
        delete (document as unknown as { pointerLockElement?: Element | null }).pointerLockElement;
    }
  });

  it('supports unlocked mouse drag-to-look without locking pointer, and stops cleanly on cancel (#326)', () => {
    handle.stop();
    const reqSpy = vi
      .spyOn(target, 'requestPointerLock')
      .mockImplementation(() => Promise.resolve());
    try {
      handle = startInput(target, buffer, {
        bindings: defaultBindings,
        lockOnClick: true,
        lookRequiresLock: true,
        dragLook: { thresholdPx: 4, sensitivity: 1.5 },
      });
      const ptr = (
        el: EventTarget,
        type: string,
        x: number,
        y: number,
        extra: PointerEventInit = {},
      ) =>
        el.dispatchEvent(
          new PointerEvent(type, {
            pointerId: 7,
            pointerType: 'mouse',
            isPrimary: true,
            button: 0,
            clientX: x,
            clientY: y,
            bubbles: true,
            ...extra,
          }),
        );

      // Movements below threshold do not emit look.
      ptr(target, 'pointerdown', 100, 100);
      ptr(window, 'pointermove', 102, 101);
      expect(read().lookAccumX).toBe(0);

      // Crossing threshold starts drag-to-look and skips requestPointerLock on pointerup.
      ptr(window, 'pointermove', 110, 104);
      ptr(window, 'pointermove', 114, 106);
      expect(read().lookAccumX).toBeCloseTo(14 * 1.5);
      expect(read().lookAccumY).toBeCloseTo(6 * 1.5);
      ptr(target, 'pointerup', 114, 106);
      expect(reqSpy).not.toHaveBeenCalled();

      // Pointercancel clears drag tracking so subsequent pointermove is ignored.
      const before = read().lookAccumX;
      ptr(target, 'pointerdown', 50, 50);
      ptr(window, 'pointermove', 60, 50);
      const afterStart = read().lookAccumX;
      expect(afterStart).toBeGreaterThan(before);
      ptr(window, 'pointercancel', 60, 50);
      ptr(window, 'pointermove', 90, 50);
      expect(read().lookAccumX).toBe(afterStart);

      // Quick click (< threshold) released on target still requests pointer lock.
      ptr(target, 'pointerdown', 50, 50);
      ptr(target, 'pointerup', 51, 51);
      expect(reqSpy).toHaveBeenCalledTimes(1);

      // With lookRequiresLock: false, pending pre-threshold movement must not double-count via onMove.
      handle.stop();
      handle = startInput(target, buffer, {
        bindings: defaultBindings,
        lockOnClick: false,
        lookRequiresLock: false,
        dragLook: { thresholdPx: 4, sensitivity: 1 },
      });
      const startX = read().lookAccumX;
      ptr(target, 'pointerdown', 100, 100);
      ptr(target, moveEvent, 102, 100, { movementX: 2, movementY: 0 });
      ptr(window, 'pointermove', 102, 100, { movementX: 2, movementY: 0 });
      expect(read().lookAccumX - startX).toBe(0);
      ptr(target, moveEvent, 106, 100, { movementX: 4, movementY: 0 });
      ptr(window, 'pointermove', 106, 100, { movementX: 4, movementY: 0 });
      expect(read().lookAccumX - startX).toBe(6);
      ptr(target, 'pointerup', 106, 100);
    } finally {
      reqSpy.mockRestore();
    }
  });

  it('maps mouse buttons as Mouse<n> codes', () => {
    // Use continuous `crouch` to test immediate mousedown/mouseup mapping (discrete taps are tested below).
    handle.setBindings({ ...defaultBindings, survey: ['Mouse0'], crouch: ['Mouse2'] });
    target.dispatchEvent(new MouseEvent('mousedown', { button: 2, bubbles: true }));
    expect(read().buttons).toBe(INPUT_BUTTONS.crouch);
    window.dispatchEvent(new MouseEvent('mouseup', { button: 2 }));
    expect(read().buttons).toBe(0);
  });

  it('latches fast discrete key and mouse taps (E, F, Space, Mouse0) across at least one 60 Hz sim tick and clears after', async () => {
    key('keydown', 'KeyE');
    key('keyup', 'KeyE');
    key('keydown', 'KeyF');
    key('keyup', 'KeyF');
    key('keydown', 'Space');
    key('keyup', 'Space');
    // Immediately after 0 ms taps, all three discrete bits stay latched for sim to observe.
    expect(read().buttons).toBe(
      INPUT_BUTTONS.survey | INPUT_BUTTONS.flyToggle | INPUT_BUTTONS.jump,
    );
    // Continuous buttons (run) are not latched and clear immediately.
    key('keydown', 'ShiftLeft');
    key('keyup', 'ShiftLeft');
    expect(read().buttons & INPUT_BUTTONS.run).toBe(0);
    // After the latch window (~25 ms) expires, the latched bits clear automatically.
    await new Promise((r) => setTimeout(r, 60));
    expect(read().buttons).toBe(0);

    // Mouse-bound discrete action (Mouse0 -> survey) also latches on a fast click.
    handle.setBindings({ ...defaultBindings, survey: ['Mouse0'] });
    target.dispatchEvent(new MouseEvent('mousedown', { button: 0, bubbles: true }));
    window.dispatchEvent(new MouseEvent('mouseup', { button: 0 }));
    expect(read().buttons).toBe(INPUT_BUTTONS.survey);
    await new Promise((r) => setTimeout(r, 60));
    expect(read().buttons).toBe(0);
  });

  it('clears pending tap latches immediately on blur and stop()', () => {
    key('keydown', 'KeyE');
    key('keyup', 'KeyE');
    expect(read().buttons).toBe(INPUT_BUTTONS.survey);
    window.dispatchEvent(new Event('blur'));
    expect(read().buttons).toBe(0);

    key('keydown', 'KeyF');
    key('keyup', 'KeyF');
    expect(read().buttons).toBe(INPUT_BUTTONS.flyToggle);
    handle.stop();
    expect(read().buttons).toBe(0);
  });

  it('releases keys, tap latches, and unlocked drag-look via releaseAll() without fake blur or stop', () => {
    let publishes = 0;
    handle.stop();
    handle = startInput(target, buffer, {
      bindings: defaultBindings,
      lockOnClick: false,
      lookRequiresLock: false,
      onPublish: () => publishes++,
    });
    const onBlur = vi.fn();
    window.addEventListener('blur', onBlur);
    const ptr = (el: EventTarget, type: string, x: number, y: number) =>
      el.dispatchEvent(
        new PointerEvent(type, {
          pointerId: 9,
          pointerType: 'mouse',
          isPrimary: true,
          button: 0,
          clientX: x,
          clientY: y,
          bubbles: true,
        }),
      );
    try {
      key('keydown', 'KeyW');
      key('keydown', 'KeyE');
      key('keyup', 'KeyE');
      ptr(target, 'pointerdown', 50, 50);
      ptr(window, 'pointermove', 62, 50);
      handle.adjustSpeed(2);
      const lookBefore = read().lookAccumX;
      const wheelBefore = read().wheelAccum;
      expect(lookBefore).toBeGreaterThan(0);
      expect(read().moveY).toBe(1);
      expect(read().buttons & INPUT_BUTTONS.survey).toBe(INPUT_BUTTONS.survey);
      expect(handle.isLooking()).toBe(true);

      handle.releaseAll();
      expect(onBlur).not.toHaveBeenCalled();
      expect(read()).toMatchObject({
        moveX: 0,
        moveY: 0,
        buttons: 0,
        lookAccumX: lookBefore,
        wheelAccum: wheelBefore,
      });
      expect(handle.isLooking()).toBe(false);

      // Listeners remain active afterwards; releaseAll() after stop() is a no-op.
      key('keydown', 'KeyD');
      expect(read().moveX).toBe(1);
      handle.stop();
      const afterStop = publishes;
      handle.releaseAll();
      expect(publishes).toBe(afterStop);
    } finally {
      window.removeEventListener('blur', onBlur);
    }
  });

  it('latches queued events with spaced event timestamps when delivered back-to-back', async () => {
    // Construct keydown 35 ms before keyup so evUp.timeStamp - evDown.timeStamp > 25 ms,
    // then deliver both back-to-back as happens after a main-thread stall.
    const evDown = new KeyboardEvent('keydown', { code: 'KeyE', bubbles: true, cancelable: true });
    await new Promise((r) => setTimeout(r, 35));
    const evUp = new KeyboardEvent('keyup', { code: 'KeyE', bubbles: true, cancelable: true });
    expect(evUp.timeStamp - evDown.timeStamp).toBeGreaterThan(25);

    window.dispatchEvent(evDown);
    window.dispatchEvent(evUp);
    // Must still remain latched on the processing clock so sim observes the tap.
    expect(read().buttons).toBe(INPUT_BUTTONS.survey);
    await new Promise((r) => setTimeout(r, 60));
    expect(read().buttons).toBe(0);
  });

  it('preserves a sim-observable low interval when a discrete key is re-pressed before latch expiry', async () => {
    const observed: number[] = [];
    handle.stop();
    handle = startInput(target, buffer, {
      bindings: defaultBindings,
      lockOnClick: false,
      lookRequiresLock: false,
      gamepad: false,
      onPublish: () => observed.push(read().buttons & INPUT_BUTTONS.flyToggle),
    });
    observed.length = 0;

    // Fast tap, then re-press and hold before the 25 ms latch expires.
    key('keydown', 'KeyF');
    key('keyup', 'KeyF');
    await new Promise((r) => setTimeout(r, 10));
    key('keydown', 'KeyF');
    // Wait for tap 1 latch (~15 ms left) + low gap (25 ms) + margin.
    await new Promise((r) => setTimeout(r, 85));

    // Must observe HIGH -> LOW -> HIGH so sim sees two distinct rising edges.
    const lowIdx = observed.indexOf(0);
    expect(lowIdx).toBeGreaterThan(0);
    expect(observed.slice(lowIdx + 1)).toContain(INPUT_BUTTONS.flyToggle);
    expect(read().buttons & INPUT_BUTTONS.flyToggle).toBe(INPUT_BUTTONS.flyToggle);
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

  it('meets the main-thread budget: 1,000 events in under 2 ms', async () => {
    const events: Event[] = [];
    for (let i = 0; i < 1000; i++) {
      if (i % 4 === 3) {
        events.push(new KeyboardEvent(i % 8 === 3 ? 'keydown' : 'keyup', { code: 'KeyW' }));
      } else events.push(new PointerEvent(moveEvent, { movementX: 1, movementY: 1 }));
    }
    const runs: number[] = [];
    for (let r = -5; r < 20; r++) {
      // Short yield between timed rounds prevents one 62-task CI preemption burst from
      // skewing every sample back-to-back.
      if (r >= 0) await new Promise((resolve) => setTimeout(resolve, 15));
      const t0 = performance.now();
      for (const e of events) (e instanceof KeyboardEvent ? window : target).dispatchEvent(e);
      if (r >= 0) runs.push(performance.now() - t0); // the first 5 runs warm the JIT
    }
    runs.sort((a, b) => a - b);
    const median = runs[runs.length >> 1] ?? Infinity;
    const min = runs[0] ?? Infinity;
    console.log(
      `[input budget] 1000 events (750 ${moveEvent}, 250 key), median ${median.toFixed(3)} ms, min ${min.toFixed(3)} ms, max ${runs.at(-1)?.toFixed(3)} ms over ${runs.length} runs`,
    );
    // The budget is 2 ms. Shared CI runners are several times slower and noisier than a
    // laptop, so the test fails only at ten times the budget (AGENTS.md rule on timing);
    // spacing the 20 runs with short yields avoids one CI preemption burst skewing the
    // median, while the benchmark run holds the real number.
    expect(median).toBeLessThan(20);
  });
});

interface FakePad {
  connected: boolean;
  mapping: string;
  axes: number[];
  buttons: { pressed: boolean; value: number }[];
}
function fakePad(): FakePad {
  return {
    connected: true,
    mapping: 'standard',
    axes: [0, 0, 0, 0],
    buttons: Array.from({ length: 17 }, () => ({ pressed: false, value: 0 })),
  };
}
const setButton = (p: FakePad, i: number, pressed: boolean) => {
  const b = p.buttons[i];
  if (b) b.pressed = pressed;
};

describe('gamepad', () => {
  let pads: (FakePad | null)[];
  let pad: FakePad;
  beforeEach(() => {
    handle.stop();
    pad = fakePad();
    pads = [pad];
    handle = startInput(target, buffer, {
      bindings: defaultBindings,
      lockOnClick: false,
      gamepad: { autoPoll: false, getGamepads: () => pads as unknown as Gamepad[] },
    });
  });

  it('drives move from the left stick, forward is stick up, with a dead zone', () => {
    pad.axes = [0.1, -0.1, 0, 0];
    handle.pollGamepads(0);
    expect(read()).toMatchObject({ moveX: 0, moveY: 0 });
    pad.axes = [0, -1, 0, 0];
    handle.pollGamepads(16);
    let s = read();
    expect(s.moveX).toBe(0);
    expect(s.moveY).toBeCloseTo(1);
    pad.axes = [1, 0, 0, 0];
    handle.pollGamepads(32);
    s = read();
    expect(s.moveX).toBeCloseTo(1);
    expect(s.moveY).toBe(0);
  });

  it('adds keyboard and stick, clamped to -1..1', () => {
    key('keydown', 'KeyW');
    pad.axes = [0, -1, 0, 0];
    handle.pollGamepads(0);
    expect(read().moveY).toBe(1);
    pad.axes = [0, 1, 0, 0];
    handle.pollGamepads(16);
    expect(read().moveY).toBeCloseTo(0);
  });

  it('turns the right stick into look movement at lookSpeed per second', () => {
    pad.axes = [0, 0, 1, 0];
    handle.pollGamepads(1000); // first poll sets the clock
    expect(read().lookAccumX).toBe(0);
    handle.pollGamepads(1100); // 0.1 s at full tilt, default 1200 px/s
    expect(read().lookAccumX).toBeCloseTo(120);
    handle.pollGamepads(3000); // a long gap is capped at 0.1 s
    expect(read().lookAccumX).toBeCloseTo(240);
  });

  it('presses and releases bound buttons, with one publish per poll', () => {
    setButton(pad, PAD.a, true);
    setButton(pad, PAD.x, true);
    const before = publishes;
    handle.stop();
    handle = startInput(target, buffer, {
      bindings: defaultBindings,
      onPublish: () => publishes++,
      gamepad: { autoPoll: false, getGamepads: () => pads as unknown as Gamepad[] },
    });
    const afterStart = publishes;
    expect(afterStart).toBeGreaterThan(before);
    handle.pollGamepads(0);
    expect(publishes).toBe(afterStart + 1);
    expect(read().buttons).toBe(INPUT_BUTTONS.jump | INPUT_BUTTONS.survey);
    handle.pollGamepads(16); // nothing changed: no publish
    expect(publishes).toBe(afterStart + 1);
    setButton(pad, PAD.a, false);
    handle.pollGamepads(32);
    expect(read().buttons).toBe(INPUT_BUTTONS.survey);
  });

  it('steps fly speed with the d-pad, once per press', () => {
    setButton(pad, PAD.up, true);
    handle.pollGamepads(0);
    handle.pollGamepads(16);
    expect(read().wheelAccum).toBe(SPEED_STEP);
    setButton(pad, PAD.up, false);
    handle.pollGamepads(32);
    setButton(pad, PAD.down, true);
    handle.pollGamepads(48);
    expect(read().wheelAccum).toBe(0);
  });

  it('ignores pads without the standard mapping', () => {
    pad.mapping = '';
    pad.axes = [0, -1, 0, 0];
    setButton(pad, PAD.a, true);
    handle.pollGamepads(0);
    expect(read()).toMatchObject({ moveY: 0, buttons: 0 });
  });

  it('releases what a pad held when it disconnects, and on blur until the next poll', () => {
    setButton(pad, PAD.a, true);
    pad.axes = [0, -1, 0, 0];
    handle.pollGamepads(0);
    window.dispatchEvent(new Event('blur'));
    expect(read()).toMatchObject({ moveY: 0, buttons: 0 });
    handle.pollGamepads(16); // still physically held: comes back
    expect(read().buttons).toBe(INPUT_BUTTONS.jump);
    pads = [];
    window.dispatchEvent(new Event('gamepaddisconnected'));
    expect(read()).toMatchObject({ moveY: 0, buttons: 0 });
  });

  it('polls by itself on animation frames once a pad connects, and stops with stop()', async () => {
    handle.stop();
    pads = [];
    handle = startInput(target, buffer, {
      bindings: defaultBindings,
      gamepad: { getGamepads: () => pads as unknown as Gamepad[] },
    });
    pads = [pad];
    setButton(pad, PAD.a, true);
    window.dispatchEvent(new Event('gamepadconnected'));
    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
    expect(read().buttons).toBe(INPUT_BUTTONS.jump);
    handle.stop();
    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
    expect(read().buttons).toBe(0);
  });

  it('meets the budget: a poll of two pads in well under 0.1 ms', () => {
    pads = [pad, fakePad()];
    pad.axes = [0.5, -0.5, 0.3, 0.2];
    const n = 1000;
    for (let i = 0; i < 100; i++) handle.pollGamepads(i * 16);
    const t0 = performance.now();
    for (let i = 0; i < n; i++) {
      setButton(pad, PAD.a, (i & 1) === 0);
      handle.pollGamepads(10000 + i * 16);
    }
    const per = (performance.now() - t0) / n;
    console.log(`[input budget] gamepad poll, 2 pads: ${(per * 1000).toFixed(2)} us per poll`);
    // The budget is 0.1 ms. Shared CI runners are several times slower and noisier than a
    // laptop, so the test fails only at ten times the budget (AGENTS.md rule on timing);
    // the benchmark run holds the real number.
    expect(per).toBeLessThan(1);
  });
});
