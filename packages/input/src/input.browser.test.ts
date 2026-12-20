import {
  emptyInputState,
  INPUT_BUTTONS,
  INPUT_SNAPSHOT_BYTES,
  type InputState,
  readInput,
  snapshotViews,
} from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { userEvent } from 'vitest/browser';
import {
  defaultBindings,
  type InputHandle,
  keyboardLookBindings,
  PAD,
  SPEED_STEP,
  startInput,
} from './index.ts';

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

  it('leaves native zoom and consumed wheel events alone without spending the speed burst', () => {
    for (const modifiers of [{ ctrlKey: true }, { metaKey: true }]) {
      const zoom = new WheelEvent('wheel', { ...modifiers, deltaY: -100, cancelable: true });
      expect(target.dispatchEvent(zoom)).toBe(true);
    }
    const consumed = new WheelEvent('wheel', { deltaY: -100, cancelable: true });
    consumed.preventDefault();
    target.dispatchEvent(consumed);
    expect(read().wheelAccum).toBe(0);
    target.dispatchEvent(new WheelEvent('wheel', { deltaY: -100, cancelable: true }));
    expect(read().wheelAccum).toBe(SPEED_STEP);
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

  it('leaves browser zoom and Option shortcuts alone, including held repeats', () => {
    for (const code of ['Equal', 'Minus']) {
      for (const modifier of ['ctrlKey', 'metaKey', 'altKey']) {
        for (const repeat of [false, true]) {
          const event = new KeyboardEvent('keydown', {
            code,
            [modifier]: true,
            repeat,
            cancelable: true,
          });
          window.dispatchEvent(event);
          expect(event.defaultPrevented).toBe(false);
          expect(read().wheelAccum).toBe(0);
        }
      }
    }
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

      // AltGraph shares the physical right Alt key, but must not release the pointer.
      for (const init of [{ key: 'AltGraph' }, { modifierAltGraph: true }]) {
        const graph = new KeyboardEvent('keydown', {
          code: 'AltRight',
          altKey: true,
          cancelable: true,
          ...init,
        });
        window.dispatchEvent(graph);
        expect(graph.defaultPrevented).toBe(false);
        expect(mockLocked).toBe(true);
      }

      // Alt hold temporarily exits pointer lock and requests it again on keyup.
      const altDown = new KeyboardEvent('keydown', {
        code: 'AltLeft',
        altKey: true,
        cancelable: true,
      });
      window.dispatchEvent(altDown);
      expect(altDown.defaultPrevented).toBe(false);
      expect(mockLocked).toBe(false);
      const altRepeat = new KeyboardEvent('keydown', {
        code: 'AltLeft',
        altKey: true,
        cancelable: true,
        repeat: true,
      });
      window.dispatchEvent(altRepeat);
      expect(altRepeat.defaultPrevented).toBe(false);
      const altUp = new KeyboardEvent('keyup', { code: 'AltLeft', cancelable: true });
      window.dispatchEvent(altUp);
      expect(altUp.defaultPrevented).toBe(false);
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
    handle.setBindings({ ...defaultBindings, survey: ['Mouse0'], crouch: ['Mouse2'] });
    target.dispatchEvent(new MouseEvent('mousedown', { button: 2, bubbles: true }));
    expect(read().buttons).toBe(INPUT_BUTTONS.crouch);
    window.dispatchEvent(new MouseEvent('mouseup', { button: 2 }));
    expect(read().buttons).toBe(0);
  });

  it('increments monotonic press counters on discrete key and mouse taps while releasing button bits immediately', () => {
    key('keydown', 'KeyE');
    expect(read()).toMatchObject({
      buttons: INPUT_BUTTONS.survey,
      surveyPresses: 1,
      flyTogglePresses: 0,
      jumpPresses: 0,
    });
    key('keyup', 'KeyE');
    key('keydown', 'KeyF');
    key('keyup', 'KeyF');
    key('keydown', 'Space');
    key('keyup', 'Space');
    // Immediately after 0 ms taps, level bits are cleared (no tap latch extending fly-up)
    // while every discrete press is retained in its wrapping uint32 counter.
    expect(read()).toMatchObject({
      buttons: 0,
      surveyPresses: 1,
      flyTogglePresses: 1,
      jumpPresses: 1,
    });

    // Mouse-bound discrete action (Mouse0 -> survey) also counts without latching `buttons`.
    handle.setBindings({ ...defaultBindings, survey: ['Mouse0'] });
    target.dispatchEvent(new MouseEvent('mousedown', { button: 0, bubbles: true }));
    window.dispatchEvent(new MouseEvent('mouseup', { button: 0 }));
    expect(read()).toMatchObject({
      buttons: 0,
      surveyPresses: 2,
      flyTogglePresses: 1,
      jumpPresses: 1,
    });
  });

  it('does not double-count key repeats or a second simultaneously bound key', () => {
    handle.setBindings({ ...defaultBindings, jump: ['Space', 'KeyJ'] });
    window.dispatchEvent(new KeyboardEvent('keydown', { code: 'Space', bubbles: true }));
    window.dispatchEvent(
      new KeyboardEvent('keydown', { code: 'Space', repeat: true, bubbles: true }),
    );
    window.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyJ', bubbles: true }));
    expect(read()).toMatchObject({ buttons: INPUT_BUTTONS.jump, jumpPresses: 1 });
    key('keyup', 'Space');
    expect(read()).toMatchObject({ buttons: INPUT_BUTTONS.jump, jumpPresses: 1 });
    key('keydown', 'Space');
    expect(read()).toMatchObject({ buttons: INPUT_BUTTONS.jump, jumpPresses: 1 });
    key('keyup', 'Space');
    key('keyup', 'KeyJ');
    expect(read()).toMatchObject({ buttons: 0, jumpPresses: 1 });
    key('keydown', 'KeyJ');
    key('keyup', 'KeyJ');
    expect(read()).toMatchObject({ buttons: 0, jumpPresses: 2 });
  });

  it('clears held discrete bits on blur and stop() while preserving monotonic press counters', () => {
    key('keydown', 'KeyE');
    window.dispatchEvent(new Event('blur'));
    expect(read()).toMatchObject({ buttons: 0, surveyPresses: 1 });

    key('keydown', 'KeyF');
    handle.stop();
    expect(read()).toMatchObject({ buttons: 0, surveyPresses: 1, flyTogglePresses: 1 });
  });

  it('releases keys and unlocked drag-look via releaseAll() without resetting monotonic counters', () => {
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
      key('keydown', 'Space');
      key('keyup', 'Space');
      ptr(target, 'pointerdown', 50, 50);
      ptr(window, 'pointermove', 62, 50);
      handle.adjustSpeed(2);
      const lookBefore = read().lookAccumX;
      const wheelBefore = read().wheelAccum;
      expect(lookBefore).toBeGreaterThan(0);
      expect(read().moveY).toBe(1);
      expect(read().buttons).toBe(INPUT_BUTTONS.survey);
      expect(handle.isLooking()).toBe(true);

      handle.releaseAll();
      expect(onBlur).not.toHaveBeenCalled();
      expect(read()).toMatchObject({
        moveX: 0,
        moveY: 0,
        buttons: 0,
        lookAccumX: lookBefore,
        wheelAccum: wheelBefore,
        surveyPresses: 1,
        jumpPresses: 1,
        flyTogglePresses: 0,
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

  it('counts back-to-back queued events with spaced timestamps and rapid double-taps without delay', async () => {
    const evDown = new KeyboardEvent('keydown', { code: 'KeyE', bubbles: true, cancelable: true });
    await new Promise((r) => setTimeout(r, 35));
    const evUp = new KeyboardEvent('keyup', { code: 'KeyE', bubbles: true, cancelable: true });
    expect(evUp.timeStamp - evDown.timeStamp).toBeGreaterThan(25);

    window.dispatchEvent(evDown);
    window.dispatchEvent(evUp);
    expect(read()).toMatchObject({ buttons: 0, surveyPresses: 1 });

    // Back-to-back double-tap plus immediate hold increments flyTogglePresses twice synchronously.
    key('keydown', 'KeyF');
    key('keyup', 'KeyF');
    key('keydown', 'KeyF');
    expect(read()).toMatchObject({
      buttons: INPUT_BUTTONS.flyToggle,
      flyTogglePresses: 2,
    });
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

  it('makes stop() idempotent and ignores setBindings() after stop() (#524)', () => {
    handle.stop();
    target.style.touchAction = 'auto';
    let count = 0;
    const first = startInput(target, buffer, {
      bindings: defaultBindings,
      lockOnClick: false,
      lookRequiresLock: false,
      onPublish: () => count++,
    });
    expect(target.style.touchAction).toBe('none');
    first.stop();
    expect(target.style.touchAction).toBe('auto');
    const publishesAfterFirstStop = count;

    // A second handle mounted on the same canvas sets touchAction = 'none';
    // calling first.stop() again must be a no-op and must not clobber it.
    handle = startInput(target, buffer, {
      bindings: defaultBindings,
      lockOnClick: false,
      lookRequiresLock: false,
    });
    expect(target.style.touchAction).toBe('none');
    first.stop();
    first.setBindings({ ...defaultBindings, moveForward: ['KeyI'] });
    expect(count).toBe(publishesAfterFirstStop);
    expect(target.style.touchAction).toBe('none');
  });

  it('leaves modified bindings and repeats native but still releases held movement', () => {
    for (const modifiers of [{ ctrlKey: true }, { altKey: true }, { modifierAltGraph: true }]) {
      for (const code of ['KeyW', 'Equal', 'Space', 'Tab']) {
        for (const repeat of [false, true]) {
          const event = new KeyboardEvent('keydown', {
            code,
            repeat,
            cancelable: true,
            ...modifiers,
          });
          window.dispatchEvent(event);
          expect(event.defaultPrevented).toBe(false);
        }
      }
      expect(read().moveY).toBe(0);
      expect(read().wheelAccum).toBe(0);
      expect(read().jumpPresses).toBe(0);
      key('keydown', 'KeyW');
      expect(read().moveY).toBe(1);
      const up = new KeyboardEvent('keyup', { code: 'KeyW', cancelable: true, ...modifiers });
      window.dispatchEvent(up);
      expect(up.defaultPrevented).toBe(false);
      expect(read().moveY).toBe(0);
    }
  });

  it('ignores Meta (Cmd) keydown shortcuts and clears held keyboard keys on Meta transitions without affecting other sources (#524)', () => {
    const cmdW = new KeyboardEvent('keydown', { code: 'KeyW', metaKey: true, cancelable: true });
    window.dispatchEvent(cmdW);
    expect(cmdW.defaultPrevented).toBe(false);
    expect(read().moveY).toBe(0);

    const cmdEqual = new KeyboardEvent('keydown', {
      code: 'Equal',
      metaKey: true,
      cancelable: true,
    });
    window.dispatchEvent(cmdEqual);
    expect(cmdEqual.defaultPrevented).toBe(false);
    expect(read().wheelAccum).toBe(0);

    // Control alone still crouches, but Ctrl+W belongs to the browser.
    const ctrlDown = new KeyboardEvent('keydown', {
      code: 'ControlLeft',
      ctrlKey: true,
      cancelable: true,
    });
    window.dispatchEvent(ctrlDown);
    const ctrlW = new KeyboardEvent('keydown', { code: 'KeyW', ctrlKey: true, cancelable: true });
    window.dispatchEvent(ctrlW);
    expect(ctrlDown.defaultPrevented).toBe(false);
    expect(ctrlW.defaultPrevented).toBe(false);
    expect(read().buttons & INPUT_BUTTONS.crouch).toBeTruthy();
    expect(read().moveY).toBe(0);
    window.dispatchEvent(new KeyboardEvent('keyup', { code: 'KeyW' }));
    window.dispatchEvent(new KeyboardEvent('keyup', { code: 'ControlLeft' }));

    // macOS sequence: hold W + a virtual button, press Cmd, release W (keyup suppressed by OS),
    // then release Cmd -> keyboard W is cleared while non-keyboard inputs stay held.
    handle.setVirtualAction('survey', true);
    key('keydown', 'KeyW');
    expect(read().moveY).toBe(1);
    expect(read().buttons & INPUT_BUTTONS.survey).toBeTruthy();
    window.dispatchEvent(
      new KeyboardEvent('keydown', { code: 'MetaLeft', key: 'Meta', metaKey: true }),
    );
    window.dispatchEvent(new KeyboardEvent('keyup', { code: 'MetaLeft', key: 'Meta' }));
    expect(read().moveY).toBe(0);
    expect(read().buttons & INPUT_BUTTONS.survey).toBeTruthy();
    handle.setVirtualAction('survey', false);
    expect(read().buttons).toBe(0);
  });

  it('ignores non-finite pointer movement and drag coordinates instead of poisoning lookAccum (#524)', () => {
    move(4, -2);
    const badMove = new PointerEvent(moveEvent, { bubbles: true });
    Object.defineProperty(badMove, 'movementX', { value: Number.NaN });
    Object.defineProperty(badMove, 'movementY', { value: Number.POSITIVE_INFINITY });
    target.dispatchEvent(badMove);
    move(3, 1);
    expect(read().lookAccumX).toBe(7);
    expect(read().lookAccumY).toBe(-1);

    // Drag-to-look also ignores non-finite clientX/clientY.
    target.dispatchEvent(
      new PointerEvent('pointerdown', {
        pointerId: 55,
        pointerType: 'mouse',
        isPrimary: true,
        button: 0,
        clientX: 100,
        clientY: 100,
        bubbles: true,
      }),
    );
    const badDrag = new PointerEvent('pointermove', {
      pointerId: 55,
      pointerType: 'mouse',
      isPrimary: true,
      clientY: 100,
      bubbles: true,
    });
    Object.defineProperty(badDrag, 'clientX', { value: Number.NaN });
    window.dispatchEvent(badDrag);
    window.dispatchEvent(
      new PointerEvent('pointermove', {
        pointerId: 55,
        pointerType: 'mouse',
        isPrimary: true,
        clientX: 110,
        clientY: 100,
        bubbles: true,
      }),
    );
    window.dispatchEvent(
      new PointerEvent('pointerup', {
        pointerId: 55,
        pointerType: 'mouse',
        isPrimary: true,
        clientX: 110,
        clientY: 100,
        bubbles: true,
      }),
    );
    expect(read().lookAccumX).toBe(17);
    expect(read().lookAccumY).toBe(-1);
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
    const m = await measureBudget(
      () => {
        for (const e of events) (e instanceof KeyboardEvent ? window : target).dispatchEvent(e);
      },
      { rounds: 5, warmups: 2, pauseMs: 25 },
    );
    console.log(
      `[input budget] 1000 events (750 ${moveEvent}, 250 key): raw=${m.ms.toFixed(3)} ms, norm=${m.normalisedMs.toFixed(3)} ms (runner ${m.runnerFactor.toFixed(2)}x)`,
    );
    // The budget is 2 ms; CI guard at 10x = 20 ms (AGENTS.md rule 9).
    expect(m.normalisedMs).toBeLessThan(20);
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

  it('ignores non-finite gamepad axes and poll timestamps without poisoning lookAccum (#524)', () => {
    pad.axes = [Number.NaN, -1, Number.POSITIVE_INFINITY, 0];
    handle.pollGamepads(1000);
    expect(read().moveX).toBe(0);
    expect(read().moveY).toBeCloseTo(1);
    expect(read().lookAccumX).toBe(0);

    pad.axes = [0, 0, 1, 0];
    handle.pollGamepads(Number.NaN);
    expect(read().lookAccumX).toBe(0);
    handle.pollGamepads(1100);
    expect(read().lookAccumX).toBeCloseTo(120);
  });

  it('toggles latched sprint on L3 click with 300 ms neutral-stick auto-release and supports analog R2/L2 triggers', () => {
    // Move stick forward and click L3 -> latches sprint even after releasing L3.
    pad.axes = [0, -1, 0, 0];
    pad.buttons[10] = { pressed: true, value: 1 };
    handle.pollGamepads(100);
    expect(read().buttons & INPUT_BUTTONS.run).toBe(INPUT_BUTTONS.run);

    pad.buttons[10] = { pressed: false, value: 0 };
    handle.pollGamepads(150);
    expect(read().buttons & INPUT_BUTTONS.run).toBe(INPUT_BUTTONS.run);

    // Stopping movement (neutral stick) holds sprint briefly, then auto-releases after 300 ms.
    pad.axes = [0, 0, 0, 0];
    handle.pollGamepads(200);
    expect(read().buttons & INPUT_BUTTONS.run).toBe(INPUT_BUTTONS.run);
    handle.pollGamepads(450);
    expect(read().buttons & INPUT_BUTTONS.run).toBe(INPUT_BUTTONS.run);
    handle.pollGamepads(520);
    expect(read().buttons & INPUT_BUTTONS.run).toBe(0);

    // Second L3 click toggles sprint off immediately while still moving.
    pad.axes = [0, -1, 0, 0];
    pad.buttons[10] = { pressed: true, value: 1 };
    handle.pollGamepads(600);
    expect(read().buttons & INPUT_BUTTONS.run).toBe(INPUT_BUTTONS.run);
    pad.buttons[10] = { pressed: false, value: 0 };
    handle.pollGamepads(650);
    pad.buttons[10] = { pressed: true, value: 1 };
    handle.pollGamepads(700);
    expect(read().buttons & INPUT_BUTTONS.run).toBe(0);
    pad.buttons[10] = { pressed: false, value: 0 };
    handle.pollGamepads(750);

    // Analog R2 (7) and L2 (6) triggers fire at value >= 0.35 even when pressed === false.
    pad.buttons[7] = { pressed: false, value: 0.2 };
    pad.buttons[6] = { pressed: false, value: 0.2 };
    handle.pollGamepads(800);
    expect(read().buttons & (INPUT_BUTTONS.run | INPUT_BUTTONS.crouch)).toBe(0);

    pad.buttons[7] = { pressed: false, value: 0.5 };
    pad.buttons[6] = { pressed: false, value: 0.6 };
    handle.pollGamepads(850);
    expect(read().buttons & INPUT_BUTTONS.run).toBe(INPUT_BUTTONS.run);
    expect(read().buttons & INPUT_BUTTONS.crouch).toBe(INPUT_BUTTONS.crouch);

    pad.buttons[7] = { pressed: false, value: 0 };
    pad.buttons[6] = { pressed: false, value: 0 };
    handle.pollGamepads(900);
    expect(read().buttons & (INPUT_BUTTONS.run | INPUT_BUTTONS.crouch)).toBe(0);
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
    expect(read()).toMatchObject({
      buttons: INPUT_BUTTONS.jump | INPUT_BUTTONS.survey,
      jumpPresses: 1,
      surveyPresses: 1,
      flyTogglePresses: 0,
    });
    handle.pollGamepads(16); // nothing changed: no publish
    expect(publishes).toBe(afterStart + 1);
    setButton(pad, PAD.a, false);
    handle.pollGamepads(32);
    expect(read()).toMatchObject({
      buttons: INPUT_BUTTONS.survey,
      jumpPresses: 1,
      surveyPresses: 1,
    });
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

  it('meets the budget: a poll of two pads in well under 0.1 ms', async () => {
    pads = [pad, fakePad()];
    pad.axes = [0.5, -0.5, 0.3, 0.2];
    const n = 1000;
    const m = await measureBudget(
      () => {
        for (let i = 0; i < n; i++) {
          setButton(pad, PAD.a, (i & 1) === 0);
          handle.pollGamepads(10000 + i * 16);
        }
      },
      { rounds: 5, warmups: 1, pauseMs: 25 },
    );
    const rawUs = (m.ms / n) * 1000;
    const normMs = m.normalisedMs / n;
    console.log(
      `[input budget] gamepad poll, 2 pads: raw=${rawUs.toFixed(2)} us, norm=${(normMs * 1000).toFixed(2)} us per poll (runner ${m.runnerFactor.toFixed(2)}x)`,
    );
    // The budget is 0.1 ms; CI guard at 10x = 1 ms (AGENTS.md rule 9).
    expect(normMs).toBeLessThan(1);
  });

  it('clamps out-of-range options, guards non-finite timestamps, and ignores listener registration after stop() (#740)', () => {
    handle.stop();
    handle = startInput(target, buffer, {
      bindings: defaultBindings,
      lockOnClick: false,
      lookRequiresLock: false,
      dragLook: { sensitivity: -5 },
      gamepad: {
        autoPoll: false,
        deadZone: 1.5,
        lookSpeed: -100,
        lookCurve: 0,
        getGamepads: () => pads as unknown as Gamepad[],
      },
      touch: { deadZone: -0.5, lookScale: -2 },
      keyLookSpeed: -50,
    });

    // deadZone >= 1 falls back to safe default 0.15 so stick input still moves.
    pads = [pad];
    pad.axes = [0.8, 0, 0.8, 0];
    handle.pollGamepads(Number.NaN);
    expect(read().moveX).toBeGreaterThan(0.5);
    expect(Number.isFinite(read().timeMs)).toBe(true);

    // Non-finite event timeStamp does not poison snapshot.timeMs.
    const badKey = new KeyboardEvent('keydown', { code: 'KeyW', cancelable: true });
    Object.defineProperty(badKey, 'timeStamp', { value: Number.NaN });
    window.dispatchEvent(badKey);
    expect(Number.isFinite(read().timeMs)).toBe(true);
    expect(read().moveY).toBe(1);
    window.dispatchEvent(new KeyboardEvent('keyup', { code: 'KeyW' }));

    // Negative drag sensitivity falls back instead of inverting or producing negative scale.
    handle.stop();
    let lookCalls = 0;
    let stickCalls = 0;
    const offLook = handle.onLookingChange(() => lookCalls++);
    const offStick = handle.onTouchStick(() => stickCalls++);
    expect(typeof offLook).toBe('function');
    expect(typeof offStick).toBe('function');
    offLook();
    offStick();
    expect(lookCalls).toBe(0);
    expect(stickCalls).toBe(0);
  });

  it('does not reschedule keyLookFrame after onPublish calls stop() or releaseAll() (#839)', () => {
    handle.stop();
    const pending = new Map<number, FrameRequestCallback>();
    let nextId = 1;
    const rafSpy = vi.spyOn(window, 'requestAnimationFrame').mockImplementation((cb) => {
      const id = nextId++;
      pending.set(id, cb);
      return id;
    });
    const cancelSpy = vi.spyOn(window, 'cancelAnimationFrame').mockImplementation((id) => {
      pending.delete(id);
    });
    const flushOne = (t: number) => {
      const first = pending.entries().next();
      if (first.done) return false;
      const [id, cb] = first.value;
      pending.delete(id);
      cb(t);
      return true;
    };

    try {
      // Case 1: onPublish calls stop()
      let stopPublishes = 0;
      let stopHandle: InputHandle;
      stopHandle = startInput(target, buffer, {
        bindings: keyboardLookBindings,
        lockOnClick: false,
        lookRequiresLock: false,
        gamepad: false,
        onPublish: () => {
          stopPublishes++;
          if (stopPublishes >= 3) stopHandle.stop();
        },
      });
      key('keydown', 'ArrowRight');
      expect(pending.size).toBe(1);
      expect(flushOne(100)).toBe(true); // dt = 0 -> reschedules
      expect(pending.size).toBe(1);
      expect(flushOne(116)).toBe(true); // publishes and calls stop()
      expect(pending.size).toBe(0);
      expect(rafSpy).toHaveBeenCalledTimes(2);
      stopHandle.stop();

      // Case 2: onPublish calls releaseAll()
      rafSpy.mockClear();
      cancelSpy.mockClear();
      let releasePublishes = 0;
      let releaseHandle: InputHandle;
      releaseHandle = startInput(target, buffer, {
        bindings: keyboardLookBindings,
        lockOnClick: false,
        lookRequiresLock: false,
        gamepad: false,
        onPublish: () => {
          releasePublishes++;
          if (releasePublishes === 3) releaseHandle.releaseAll();
        },
      });
      key('keydown', 'ArrowRight');
      expect(pending.size).toBe(1);
      expect(flushOne(200)).toBe(true);
      expect(pending.size).toBe(1);
      expect(flushOne(216)).toBe(true); // publishes and calls releaseAll()
      expect(pending.size).toBe(0);
      expect(rafSpy).toHaveBeenCalledTimes(2);

      // Re-pressing a look key schedules cleanly again.
      key('keydown', 'ArrowRight');
      expect(pending.size).toBe(1);
      releaseHandle.stop();
      expect(pending.size).toBe(0);
    } finally {
      rafSpy.mockRestore();
      cancelSpy.mockRestore();
    }
  });

  it('guards navigator.getGamepads SecurityError, partial pad arrays, and exitPointerLock errors (#910)', () => {
    handle.stop();

    const getGamepadsSpy = vi.spyOn(navigator, 'getGamepads').mockImplementation(() => {
      throw new DOMException('gamepad blocked by permissions policy', 'SecurityError');
    });
    let secHandle: InputHandle | null = null;
    try {
      secHandle = startInput(target, buffer, {
        bindings: defaultBindings,
        lockOnClick: false,
        lookRequiresLock: false,
      });
      secHandle.pollGamepads(100);
      window.dispatchEvent(new Event('gamepadconnected'));
      key('keydown', 'KeyW');
      expect(read().moveY).toBe(1);
      secHandle.stop();
      expect(read().moveY).toBe(0);
    } finally {
      secHandle?.stop();
      getGamepadsSpy.mockRestore();
    }

    // Partial Gamepad omitting buttons/axes must not crash pollGamepads().
    const partialHandle = startInput(target, buffer, {
      bindings: defaultBindings,
      lockOnClick: false,
      lookRequiresLock: false,
      gamepad: {
        autoPoll: false,
        getGamepads: () => [{ connected: true, mapping: 'standard' } as unknown as Gamepad],
      },
    });
    expect(() => partialHandle.pollGamepads(200)).not.toThrow();
    partialHandle.stop();

    // If document.exitPointerLock throws during stop(), held state and looking listeners still clean up.
    const lockElSpy = vi.spyOn(document, 'pointerLockElement', 'get').mockReturnValue(null);
    const exitLockSpy = vi.spyOn(document, 'exitPointerLock').mockImplementation(() => {
      throw new DOMException('exitPointerLock blocked', 'SecurityError');
    });
    const lockHandle = startInput(target, buffer, {
      bindings: defaultBindings,
      lockOnClick: false,
      gamepad: false,
    });
    try {
      const lookEvents: boolean[] = [];
      lockHandle.onLookingChange((v) => lookEvents.push(v));
      lockElSpy.mockReturnValue(target);
      document.dispatchEvent(new Event('pointerlockchange'));
      expect(lockHandle.isLooking()).toBe(true);
      key('keydown', 'ShiftLeft');
      expect(read().buttons & INPUT_BUTTONS.run).toBeTruthy();

      expect(() => lockHandle.stop()).not.toThrow();
      expect(lockHandle.isLooking()).toBe(false);
      expect(lookEvents).toEqual([true, false]);
      expect(read().buttons).toBe(0);
    } finally {
      lockElSpy.mockRestore();
      exitLockSpy.mockRestore();
      lockHandle.stop();
    }
  });

  it('ignores defaultPrevented and modal dialog[open] keys, refuses pointer lock over open dialogs, and guards adjustSpeed overflow (#1040)', () => {
    // 1. defaultPrevented keydown must not trigger game input.
    const preHandled = new KeyboardEvent('keydown', {
      code: 'KeyW',
      bubbles: true,
      cancelable: true,
    });
    preHandled.preventDefault();
    window.dispatchEvent(preHandled);
    expect(read().moveY).toBe(0);

    // 2. Open modal <dialog> blocks game keydown and pointer lock requests.
    const dlg = document.createElement('dialog');
    dlg.setAttribute('open', '');
    document.body.append(dlg);
    const reqSpy = vi.spyOn(target, 'requestPointerLock').mockResolvedValue(undefined);
    try {
      const wEv = key('keydown', 'KeyW');
      expect(wEv).toBe(true);
      expect(read().moveY).toBe(0);

      handle.requestPointerLock();
      expect(reqSpy).not.toHaveBeenCalled();
    } finally {
      reqSpy.mockRestore();
      dlg.remove();
    }

    // 3. Overflowing adjustSpeed(notches) must never poison wheelAccum to Infinity.
    handle.adjustSpeed(2);
    const before = read().wheelAccum;
    handle.adjustSpeed(1e307);
    expect(Number.isFinite(read().wheelAccum)).toBe(true);
    expect(read().wheelAccum).toBe(before);
  });

  it('suppresses and releases gamepad input over open dialogs and hidden tabs without dt jump on resume (#1638)', () => {
    pad.axes = [0, -1, 1, 0];
    setButton(pad, PAD.a, true);
    handle.pollGamepads(1000);
    handle.pollGamepads(1050);
    const lookBefore = read().lookAccumX;
    expect(read().moveY).toBeCloseTo(1);
    expect(read().buttons & INPUT_BUTTONS.jump).toBeTruthy();
    expect(lookBefore).toBeGreaterThan(0);

    // Opening a modal <dialog> immediately releases held pad axes/buttons on next poll.
    const dlg = document.createElement('dialog');
    dlg.setAttribute('open', '');
    document.body.append(dlg);
    try {
      handle.pollGamepads(1100);
      expect(read()).toMatchObject({ moveX: 0, moveY: 0, buttons: 0, lookAccumX: lookBefore });
      handle.pollGamepads(1200);
      expect(read()).toMatchObject({ moveX: 0, moveY: 0, buttons: 0, lookAccumX: lookBefore });
    } finally {
      dlg.remove();
    }

    // Resuming after dialog closes re-reads sticks/buttons with dt = 0 (no sudden look jump).
    handle.pollGamepads(2000);
    expect(read().moveY).toBeCloseTo(1);
    expect(read().buttons & INPUT_BUTTONS.jump).toBeTruthy();
    expect(read().lookAccumX).toBe(lookBefore);

    // Hidden document also suppresses & releases held gamepad input.
    const visSpy = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
    try {
      handle.pollGamepads(2100);
      expect(read()).toMatchObject({ moveX: 0, moveY: 0, buttons: 0, lookAccumX: lookBefore });
    } finally {
      visSpy.mockRestore();
    }
  });

  it('blocks pointer/touch/mouse/wheel over open dialogs, wheel in inputs, and in-flight pointer-lock fallback/resolution (#1638)', async () => {
    handle.stop();
    handle = startInput(target, buffer, {
      bindings: { ...defaultBindings, survey: ['Mouse0'] },
      lockOnClick: false,
      lookRequiresLock: false,
      dragLook: {},
      touch: {},
      gamepad: false,
    });

    const dlg = document.createElement('dialog');
    dlg.setAttribute('open', '');
    document.body.append(dlg);
    try {
      // Mouse drag-look blocked
      target.dispatchEvent(
        new PointerEvent('pointerdown', {
          pointerId: 10,
          pointerType: 'mouse',
          isPrimary: true,
          button: 0,
          clientX: 50,
          clientY: 50,
          bubbles: true,
        }),
      );
      window.dispatchEvent(
        new PointerEvent('pointermove', {
          pointerId: 10,
          pointerType: 'mouse',
          isPrimary: true,
          clientX: 100,
          clientY: 50,
          bubbles: true,
        }),
      );
      expect(handle.isLooking()).toBe(false);
      expect(read().lookAccumX).toBe(0);

      // Touch pointerdown neither preventsDefault nor starts stick/look
      const touchDown = new PointerEvent('pointerdown', {
        pointerId: 11,
        pointerType: 'touch',
        isPrimary: true,
        clientX: 20,
        clientY: 20,
        bubbles: true,
        cancelable: true,
      });
      target.dispatchEvent(touchDown);
      expect(touchDown.defaultPrevented).toBe(false);

      // Mouse0 action, pointer move, and wheel all blocked
      target.dispatchEvent(new MouseEvent('mousedown', { button: 0, bubbles: true }));
      move(12, -8);
      const wheelEv = new WheelEvent('wheel', { deltaY: -100, bubbles: true, cancelable: true });
      target.dispatchEvent(wheelEv);
      expect(wheelEv.defaultPrevented).toBe(false);
      expect(read()).toMatchObject({ buttons: 0, lookAccumX: 0, lookAccumY: 0, wheelAccum: 0 });
    } finally {
      dlg.remove();
    }

    // Wheel inside an editable input inside target is not hijacked.
    const field = document.createElement('input');
    target.append(field);
    const fieldWheel = new WheelEvent('wheel', { deltaY: -100, bubbles: true, cancelable: true });
    field.dispatchEvent(fieldWheel);
    expect(fieldWheel.defaultPrevented).toBe(false);
    expect(read().wheelAccum).toBe(0);
    field.remove();

    // Pending requestPointerLock must neither invoke fallback nor keep lock if a dialog opens in flight.
    let rejectFirst!: () => void;
    const reqSpy = vi.spyOn(target, 'requestPointerLock').mockImplementationOnce(
      () =>
        new Promise<void>((_res, rej) => {
          rejectFirst = () => rej(new Error('unadjusted rejected'));
        }),
    );
    handle.requestPointerLock();
    const dlg2 = document.createElement('dialog');
    dlg2.setAttribute('open', '');
    document.body.append(dlg2);
    try {
      rejectFirst();
      await Promise.resolve();
      await Promise.resolve();
      expect(reqSpy).toHaveBeenCalledTimes(1);
    } finally {
      reqSpy.mockRestore();
      dlg2.remove();
    }

    let resolveLock!: () => void;
    const reqSpy2 = vi.spyOn(target, 'requestPointerLock').mockImplementationOnce(
      () =>
        new Promise<void>((res) => {
          resolveLock = res;
        }),
    );
    const lockElSpy = vi.spyOn(document, 'pointerLockElement', 'get').mockReturnValue(target);
    const exitSpy = vi.spyOn(document, 'exitPointerLock').mockImplementation(() => {});
    handle.requestPointerLock();
    const dlg3 = document.createElement('dialog');
    dlg3.setAttribute('open', '');
    document.body.append(dlg3);
    try {
      resolveLock();
      await Promise.resolve();
      await Promise.resolve();
      expect(exitSpy).toHaveBeenCalledTimes(1);
    } finally {
      reqSpy2.mockRestore();
      lockElSpy.mockRestore();
      exitSpy.mockRestore();
      dlg3.remove();
    }
  });

  it('passes modified KeyF/KeyE chords (Shift+F, Shift+E, Ctrl+F) through unconsumed while keeping Shift+WASD movement and plain F/E (#2001)', () => {
    const shiftF = new KeyboardEvent('keydown', {
      code: 'KeyF',
      shiftKey: true,
      cancelable: true,
    });
    window.dispatchEvent(shiftF);
    expect(shiftF.defaultPrevented).toBe(false);
    expect(read().flyTogglePresses).toBe(0);
    expect(read().buttons & INPUT_BUTTONS.flyToggle).toBe(0);

    const shiftFRepeat = new KeyboardEvent('keydown', {
      code: 'KeyF',
      shiftKey: true,
      repeat: true,
      cancelable: true,
    });
    window.dispatchEvent(shiftFRepeat);
    expect(shiftFRepeat.defaultPrevented).toBe(false);

    const ctrlF = new KeyboardEvent('keydown', {
      code: 'KeyF',
      ctrlKey: true,
      cancelable: true,
    });
    window.dispatchEvent(ctrlF);
    expect(ctrlF.defaultPrevented).toBe(false);
    expect(read().flyTogglePresses).toBe(0);

    const shiftE = new KeyboardEvent('keydown', {
      code: 'KeyE',
      shiftKey: true,
      cancelable: true,
    });
    window.dispatchEvent(shiftE);
    expect(shiftE.defaultPrevented).toBe(false);
    expect(read().surveyPresses).toBe(0);
    expect(read().buttons & INPUT_BUTTONS.survey).toBe(0);

    // Sprint movement (Shift+W) must stay fully active.
    const shiftW = new KeyboardEvent('keydown', {
      code: 'KeyW',
      shiftKey: true,
      cancelable: true,
    });
    window.dispatchEvent(shiftW);
    expect(shiftW.defaultPrevented).toBe(true);
    expect(read().moveY).toBe(1);
    key('keyup', 'KeyW');

    // Plain unshifted F and E still trigger flyToggle and survey cleanly.
    const plainF = new KeyboardEvent('keydown', { code: 'KeyF', cancelable: true });
    window.dispatchEvent(plainF);
    expect(plainF.defaultPrevented).toBe(true);
    expect(read().flyTogglePresses).toBe(1);
    key('keyup', 'KeyF');

    const plainE = new KeyboardEvent('keydown', { code: 'KeyE', cancelable: true });
    window.dispatchEvent(plainE);
    expect(plainE.defaultPrevented).toBe(true);
    expect(read().surveyPresses).toBe(1);
    key('keyup', 'KeyE');
  });
});
