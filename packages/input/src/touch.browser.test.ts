// Task input-touch-and-drag-look (#381): unlocked drag-to-look, dual-zone touch, keyboard
// look and virtual actions. Synthetic PointerEvents; the target is 400x200 at the top left.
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
import {
  defaultBindings,
  type InputHandle,
  type InputOptions,
  keyboardLookBindings,
  startInput,
  type TouchStickState,
} from './index.ts';

let target: HTMLDivElement;
let buffer: SharedArrayBuffer;
let handle: InputHandle | undefined;
let lockRequests = 0;

function read(): InputState {
  const s = emptyInputState();
  expect(readInput(snapshotViews(buffer), s)).toBe(true);
  return s;
}

function start(extra: Partial<InputOptions> = {}): InputHandle {
  handle = startInput(target, buffer, {
    bindings: defaultBindings,
    gamepad: false,
    ...extra,
  });
  return handle;
}

const ptr = (
  type: string,
  pointerId: number,
  clientX: number,
  clientY: number,
  pointerType = 'touch',
  button = 0,
): PointerEvent => {
  const e = new PointerEvent(type, {
    pointerId,
    clientX,
    clientY,
    pointerType,
    button,
    buttons: type === 'pointerdown' || type === 'pointermove' ? 1 : 0,
    isPrimary: true,
    bubbles: true,
    cancelable: true,
  });
  target.dispatchEvent(e);
  return e;
};
const key = (type: 'keydown' | 'keyup', code: string) =>
  window.dispatchEvent(new KeyboardEvent(type, { code, bubbles: true, cancelable: true }));

beforeEach(() => {
  target = document.createElement('div');
  target.style.cssText = 'position:fixed;left:0;top:0;width:400px;height:200px';
  document.body.append(target);
  buffer = new SharedArrayBuffer(INPUT_SNAPSHOT_BYTES);
  lockRequests = 0;
  // Count lock requests without really locking (headless cannot), and reject like a refusal.
  target.requestPointerLock = (() => {
    lockRequests++;
    return Promise.reject(new Error('refused'));
  }) as typeof target.requestPointerLock;
});
afterEach(() => {
  handle?.stop();
  handle = undefined;
  target.remove();
});

describe('unlocked drag-to-look', () => {
  it('a drag past 4 px looks without asking for the lock', () => {
    start();
    ptr('pointerdown', 1, 100, 100, 'mouse');
    ptr('pointermove', 1, 103, 100, 'mouse'); // under the threshold
    expect(read().lookAccumX).toBe(0);
    ptr('pointermove', 1, 110, 96, 'mouse');
    let s = read();
    expect(s.lookAccumX).toBe(10); // from the press, so no movement is lost to the threshold
    expect(s.lookAccumY).toBe(-4);
    expect(handle?.isLooking()).toBe(true);
    ptr('pointerup', 1, 110, 96, 'mouse');
    expect(lockRequests).toBe(0);
    expect(handle?.isLooking()).toBe(false);
    s = read();
    expect(s.buttons & INPUT_BUTTONS.survey).toBe(0);
  });

  it('a quick click still asks for the lock, and a refused lock does not stop dragging', async () => {
    start();
    ptr('pointerdown', 1, 100, 100, 'mouse');
    ptr('pointerup', 1, 101, 100, 'mouse');
    expect(lockRequests).toBe(1);
    await new Promise((r) => setTimeout(r, 0));
    ptr('pointerdown', 1, 100, 100, 'mouse');
    ptr('pointermove', 1, 120, 100, 'mouse');
    expect(read().lookAccumX).toBe(20);
    ptr('pointerup', 1, 120, 100, 'mouse');
  });

  it('pointercancel, lostpointercapture and blur end a drag cleanly', () => {
    start();
    for (const end of ['pointercancel', 'lostpointercapture', 'blur'] as const) {
      ptr('pointerdown', 1, 100, 100, 'mouse');
      ptr('pointermove', 1, 120, 100, 'mouse');
      expect(handle?.isLooking()).toBe(true);
      if (end === 'blur') window.dispatchEvent(new Event('blur'));
      else ptr(end, 1, 120, 100, 'mouse');
      expect(handle?.isLooking()).toBe(false);
      const before = read().lookAccumX;
      ptr('pointermove', 1, 200, 100, 'mouse');
      expect(read().lookAccumX).toBe(before);
    }
    expect(lockRequests).toBe(0);
  });

  it('a press released outside the target is dropped without a lock', () => {
    start();
    ptr('pointerdown', 1, 100, 100, 'mouse');
    window.dispatchEvent(
      new PointerEvent('pointerup', { pointerId: 1, pointerType: 'mouse', clientX: 900 }),
    );
    // Back over the target with no button held: hovering must not look.
    target.dispatchEvent(
      new PointerEvent('pointermove', {
        pointerId: 1,
        pointerType: 'mouse',
        isPrimary: true,
        clientX: 150,
        clientY: 100,
        buttons: 0,
        bubbles: true,
      }),
    );
    expect(read().lookAccumX).toBe(0);
    expect(lockRequests).toBe(0);
  });

  it('dragLook: false keeps the M1 click-to-lock on mousedown', () => {
    start({ dragLook: false });
    target.dispatchEvent(new MouseEvent('mousedown', { button: 0, bubbles: true }));
    expect(lockRequests).toBe(1);
    ptr('pointerdown', 1, 100, 100, 'mouse');
    ptr('pointermove', 1, 150, 100, 'mouse');
    expect(read().lookAccumX).toBe(0);
  });

  it('tells listeners when looking starts and stops', () => {
    start();
    const seen: boolean[] = [];
    const off = handle?.onLookingChange((v) => seen.push(v));
    ptr('pointerdown', 1, 100, 100, 'mouse');
    ptr('pointermove', 1, 120, 100, 'mouse');
    ptr('pointerup', 1, 120, 100, 'mouse');
    off?.();
    ptr('pointerdown', 1, 100, 100, 'mouse');
    ptr('pointermove', 1, 120, 100, 'mouse');
    expect(seen).toEqual([true, false]);
  });
});

describe('dual-zone touch', () => {
  it('sets touch-action none and restores it on stop', () => {
    target.style.touchAction = 'pan-y';
    start();
    expect(target.style.touchAction).toBe('none');
    handle?.stop();
    handle = undefined;
    expect(target.style.touchAction).toBe('pan-y');
  });

  it('left thumb moves (up is forward) while the right thumb looks', () => {
    start({ touch: { stickRadiusPx: 50, deadZone: 0.1, lookScale: 2 } });
    const down = ptr('pointerdown', 7, 80, 150);
    expect(down.defaultPrevented).toBe(true); // no compatibility mouse events
    ptr('pointermove', 7, 80, 100); // full up
    let s = read();
    expect(s.moveY).toBeCloseTo(1, 5);
    expect(s.moveX).toBe(0);
    ptr('pointerdown', 9, 300, 100);
    expect(handle?.isLooking()).toBe(true);
    ptr('pointermove', 9, 310, 95);
    s = read();
    expect(s.lookAccumX).toBe(20);
    expect(s.lookAccumY).toBe(-10);
    expect(s.moveY).toBeCloseTo(1, 5); // still walking
    ptr('pointermove', 7, 105, 150); // half right, back at the original height
    s = read();
    expect(s.moveY).toBeLessThan(1);
    expect(s.moveX).toBeGreaterThan(0);
    ptr('pointerup', 7, 105, 150);
    s = read();
    expect(s.moveX).toBe(0);
    expect(s.moveY).toBe(0);
    expect(handle?.isLooking()).toBe(true);
    ptr('pointerup', 9, 310, 95);
    expect(handle?.isLooking()).toBe(false);
    expect(lockRequests).toBe(0);
  });

  it('applies the dead zone and lets the stick follow a thumb past its edge', () => {
    start({ touch: { stickRadiusPx: 50, deadZone: 0.2 } });
    ptr('pointerdown', 1, 100, 100);
    ptr('pointermove', 1, 105, 100); // 0.1 of the radius: inside the dead zone
    expect(read().moveX).toBe(0);
    ptr('pointermove', 1, 100, 300); // far down: centre follows
    expect(read().moveY).toBeCloseTo(-1, 5);
    ptr('pointermove', 1, 100, 225); // 25 px back up turns round at once
    expect(read().moveY).toBeGreaterThan(0);
  });

  it('reports the floating stick for drawing', () => {
    start({ touch: { stickRadiusPx: 50 } });
    const seen: TouchStickState[] = [];
    handle?.onTouchStick((s) => seen.push({ ...s }));
    ptr('pointerdown', 1, 60, 120);
    ptr('pointermove', 1, 70, 120);
    ptr('pointerup', 1, 70, 120);
    expect(seen[0]).toMatchObject({ active: true, originX: 60, originY: 120, radiusPx: 50 });
    expect(seen[1]).toMatchObject({ active: true, x: 70 });
    expect(seen.at(-1)?.active).toBe(false);
  });

  it('a third finger is ignored and cancel or blur clears only what is held', () => {
    start();
    ptr('pointerdown', 1, 50, 100);
    ptr('pointerdown', 2, 60, 100); // second left finger: ignored
    ptr('pointermove', 2, 60, 20);
    expect(read().moveY).toBe(0);
    ptr('pointermove', 1, 50, 20);
    expect(read().moveY).toBeGreaterThan(0);
    ptr('pointercancel', 1, 50, 20);
    expect(read().moveY).toBe(0);
    ptr('pointerdown', 3, 300, 100);
    ptr('pointerdown', 4, 50, 100);
    ptr('pointermove', 4, 50, 20);
    window.dispatchEvent(new Event('blur'));
    expect(read().moveY).toBe(0);
    expect(handle?.isLooking()).toBe(false);
  });

  it('touch: false leaves touches alone', () => {
    target.style.touchAction = '';
    start({ touch: false });
    expect(target.style.touchAction).toBe('');
    const e = ptr('pointerdown', 1, 50, 100);
    expect(e.defaultPrevented).toBe(false);
    ptr('pointermove', 1, 50, 20);
    expect(read().moveY).toBe(0);
  });

  it('releases left stick and right touch-look when pointerup or pointercancel lands on window outside target (#524)', () => {
    start({ touch: { stickRadiusPx: 50, deadZone: 0.1, lookScale: 1 } });
    const stickStates: TouchStickState[] = [];
    handle?.onTouchStick((s) => stickStates.push({ ...s }));

    // Left stick starts on target, slides outside target, and releases on window.
    ptr('pointerdown', 11, 80, 150);
    window.dispatchEvent(
      new PointerEvent('pointermove', {
        pointerId: 11,
        pointerType: 'touch',
        clientX: 80,
        clientY: 80,
      }),
    );
    expect(read().moveY).toBeCloseTo(1, 5);
    window.dispatchEvent(
      new PointerEvent('pointerup', {
        pointerId: 11,
        pointerType: 'touch',
        clientX: 80,
        clientY: 80,
      }),
    );
    expect(read().moveX).toBe(0);
    expect(read().moveY).toBe(0);
    expect(stickStates.at(-1)?.active).toBe(false);

    // Right touch-look starts on target and cancels on window outside target.
    ptr('pointerdown', 12, 300, 100);
    expect(handle?.isLooking()).toBe(true);
    window.dispatchEvent(
      new PointerEvent('pointermove', {
        pointerId: 12,
        pointerType: 'touch',
        clientX: 315,
        clientY: 100,
      }),
    );
    expect(read().lookAccumX).toBe(15);
    window.dispatchEvent(
      new PointerEvent('pointercancel', {
        pointerId: 12,
        pointerType: 'touch',
        clientX: 315,
        clientY: 100,
      }),
    );
    expect(handle?.isLooking()).toBe(false);
    // Further moves after cancel do not affect look.
    window.dispatchEvent(
      new PointerEvent('pointermove', {
        pointerId: 12,
        pointerType: 'touch',
        clientX: 350,
        clientY: 100,
      }),
    );
    expect(read().lookAccumX).toBe(15);
  });

  it('does not leak touch pointermove/pointerrawupdate into onMove when lookRequiresLock is false (#524)', () => {
    start({
      lookRequiresLock: false,
      touch: { stickRadiusPx: 50, deadZone: 0.1, lookScale: 2 },
    });
    const moveEv = 'onpointerrawupdate' in window ? 'pointerrawupdate' : 'pointermove';

    // Left stick drag must move only, never rotate look even when movementX/Y are populated.
    ptr('pointerdown', 21, 80, 150);
    target.dispatchEvent(
      new PointerEvent(moveEv, {
        pointerId: 21,
        pointerType: 'touch',
        clientX: 110,
        clientY: 150,
        movementX: 30,
        movementY: 0,
        bubbles: true,
      }),
    );
    target.dispatchEvent(
      new PointerEvent('pointermove', {
        pointerId: 21,
        pointerType: 'touch',
        clientX: 110,
        clientY: 150,
        movementX: 30,
        movementY: 0,
        bubbles: true,
      }),
    );
    expect(read().moveX).toBeGreaterThan(0);
    expect(read().lookAccumX).toBe(0);
    ptr('pointerup', 21, 110, 150);

    // Right look thumb applies touchLookScale exactly once (not + movementX from onMove).
    ptr('pointerdown', 22, 300, 100);
    target.dispatchEvent(
      new PointerEvent(moveEv, {
        pointerId: 22,
        pointerType: 'touch',
        clientX: 310,
        clientY: 100,
        movementX: 10,
        movementY: 0,
        bubbles: true,
      }),
    );
    target.dispatchEvent(
      new PointerEvent('pointermove', {
        pointerId: 22,
        pointerType: 'touch',
        clientX: 310,
        clientY: 100,
        movementX: 10,
        movementY: 0,
        bubbles: true,
      }),
    );
    expect(read().lookAccumX).toBe(20);
    ptr('pointerup', 22, 310, 100);
  });

  it('clamps non-positive stickRadiusPx and ignores non-finite touch coordinates (#524)', () => {
    start({ touch: { stickRadiusPx: 0, deadZone: 0.1, lookScale: 1 } });
    ptr('pointerdown', 31, 80, 150);
    ptr('pointermove', 31, 80, 140);
    const s = read();
    expect(Number.isFinite(s.moveX)).toBe(true);
    expect(Number.isFinite(s.moveY)).toBe(true);
    expect(s.moveY).toBeCloseTo(1, 5);
    ptr('pointerup', 31, 80, 140);

    // Non-finite clientX/clientY on touch look must not poison lookAccum.
    ptr('pointerdown', 32, 300, 100);
    const badMove = new PointerEvent('pointermove', {
      pointerId: 32,
      pointerType: 'touch',
      bubbles: true,
    });
    Object.defineProperty(badMove, 'clientX', { value: Number.NaN });
    window.dispatchEvent(badMove);
    ptr('pointermove', 32, 312, 100);
    expect(read().lookAccumX).toBe(12);
    ptr('pointerup', 32, 312, 100);
  });
});

describe('keyboard look', () => {
  it('default bindings keep the arrows on movement', () => {
    start();
    key('keydown', 'ArrowUp');
    expect(read().moveY).toBe(1);
    key('keyup', 'ArrowUp');
  });

  it('keyboard-look preset turns the view while an arrow is held, then stops', async () => {
    const rawRaf = window.requestAnimationFrame.bind(window);
    const nextFrames = (count = 2): Promise<void> =>
      new Promise((resolve) => {
        let left = count;
        const step = (): void => {
          if (--left <= 0) resolve();
          else rawRaf(step);
        };
        rawRaf(step);
      });

    start({ bindings: keyboardLookBindings, keyLookSpeed: 1000 });
    const raf = vi.spyOn(window, 'requestAnimationFrame');
    try {
      key('keydown', 'KeyW');
      expect(read().moveY).toBe(1);
      expect(raf).not.toHaveBeenCalled(); // no idle frames for movement keys
      key('keydown', 'ArrowRight');
      // keyLookFrame skips dt=0 on rAF #1 and advances starting on rAF #2; poll instead of a fixed sleep.
      await vi.waitFor(() => expect(read().lookAccumX).toBeGreaterThan(0), {
        timeout: 5_000,
        interval: 16,
      });
      expect(read().lookAccumY).toBe(0);
      key('keyup', 'ArrowRight');
      // Let any already-queued rAF tick see the released key before asserting the loop stopped.
      await nextFrames(2);
      const calls = raf.mock.calls.length;
      const x = read().lookAccumX;
      await nextFrames(2);
      expect(raf.mock.calls.length).toBe(calls); // the loop has stopped
      expect(read().lookAccumX).toBe(x);
    } finally {
      raf.mockRestore();
    }
  });

  it('ignores non-finite rAF timestamps without poisoning keyLookFrame (#740)', async () => {
    const queued: FrameRequestCallback[] = [];
    const raf = vi
      .spyOn(window, 'requestAnimationFrame')
      .mockImplementation((cb: FrameRequestCallback) => {
        queued.push(cb);
        return queued.length;
      });
    const cancel = vi.spyOn(window, 'cancelAnimationFrame').mockImplementation(() => {});
    try {
      start({ bindings: keyboardLookBindings, keyLookSpeed: 1000 });
      key('keydown', 'ArrowRight');
      expect(queued).toHaveLength(1);
      queued.shift()?.(Number.NaN);
      queued.shift()?.(100);
      queued.shift()?.(150);
      expect(Number.isFinite(read().lookAccumX)).toBe(true);
      expect(read().lookAccumX).toBeCloseTo(50, 5);
      key('keyup', 'ArrowRight');
    } finally {
      raf.mockRestore();
      cancel.mockRestore();
    }
  });
});

describe('virtual actions', () => {
  it('press and release buttons without cancelling a held physical key', () => {
    start();
    handle?.setVirtualAction('survey', true);
    expect(read()).toMatchObject({ buttons: INPUT_BUTTONS.survey, surveyPresses: 1 });
    key('keydown', 'KeyE');
    handle?.setVirtualAction('survey', false);
    expect(read()).toMatchObject({ buttons: INPUT_BUTTONS.survey, surveyPresses: 1 });
    key('keyup', 'KeyE');
    expect(read()).toMatchObject({ buttons: 0, surveyPresses: 1 });
  });

  it('every virtual action sets its bit, and blur releases them', () => {
    start();
    handle?.setVirtualAction('jump', true);
    handle?.setVirtualAction('crouch', true);
    handle?.setVirtualAction('flyToggle', true);
    const b = read().buttons;
    expect(b & INPUT_BUTTONS.jump).toBeTruthy();
    expect(b & INPUT_BUTTONS.crouch).toBeTruthy();
    expect(b & INPUT_BUTTONS.flyToggle).toBeTruthy();
    window.dispatchEvent(new Event('blur'));
    expect(read().buttons).toBe(0);
  });

  it('releaseAll() drops held touch stick, look thumb, virtual buttons, and key look cleanly', async () => {
    start({ bindings: keyboardLookBindings, keyLookSpeed: 1000 });
    const stickStates: TouchStickState[] = [];
    handle?.onTouchStick((s) => stickStates.push({ ...s }));
    ptr('pointerdown', 1, 50, 100);
    ptr('pointermove', 1, 50, 20);
    ptr('pointerdown', 2, 300, 100);
    handle?.setVirtualAction('jump', true);
    handle?.setVirtualAction('flyToggle', true);
    key('keydown', 'ArrowRight');

    expect(read().moveY).toBeGreaterThan(0.5);
    expect(handle?.isLooking()).toBe(true);
    expect(read().buttons).toBe(INPUT_BUTTONS.run | INPUT_BUTTONS.jump | INPUT_BUTTONS.flyToggle);

    handle?.releaseAll();
    expect(read().moveX).toBe(0);
    expect(read().moveY).toBe(0);
    expect(read().buttons).toBe(0);
    expect(handle?.isLooking()).toBe(false);
    expect(stickStates.at(-1)?.active).toBe(false);

    const lookAtRelease = read().lookAccumX;
    await new Promise((r) => setTimeout(r, 50));
    expect(read().lookAccumX).toBe(lookAtRelease);

    // Subsequent touch and virtual inputs still work after releaseAll().
    handle?.setVirtualAction('survey', true);
    expect(read().buttons & INPUT_BUTTONS.survey).toBe(INPUT_BUTTONS.survey);
  });

  it('engages auto-sprint past the touch stick outer ring (> 0.85) and clears cleanly without dropping Shift', () => {
    start({ touch: { stickRadiusPx: 50, deadZone: 0.1 } });
    const sticks: TouchStickState[] = [];
    handle?.onTouchStick((s) => sticks.push({ ...s }));

    ptr('pointerdown', 1, 100, 150);
    expect(sticks.at(-1)?.sprinting).toBe(false);
    expect(read().buttons & INPUT_BUTTONS.run).toBe(0);

    // 70% radius: walking pace, no auto-sprint.
    ptr('pointermove', 1, 100, 115);
    expect(sticks.at(-1)?.sprinting).toBe(false);
    expect(read().buttons & INPUT_BUTTONS.run).toBe(0);

    // 96% radius (> 0.85): auto-sprint engages and sets sprinting flag + INPUT_BUTTONS.run.
    ptr('pointermove', 1, 100, 102);
    expect(sticks.at(-1)?.sprinting).toBe(true);
    expect(read().buttons & INPUT_BUTTONS.run).toBe(INPUT_BUTTONS.run);

    // Pulling back inside 85% clears touch auto-sprint while leaving keyboard Shift intact if held.
    key('keydown', 'ShiftLeft');
    ptr('pointermove', 1, 100, 125);
    expect(sticks.at(-1)?.sprinting).toBe(false);
    expect(read().buttons & INPUT_BUTTONS.run).toBe(INPUT_BUTTONS.run);
    key('keyup', 'ShiftLeft');
    expect(read().buttons & INPUT_BUTTONS.run).toBe(0);

    // Re-entering outer ring then lifting finger clears both sprinting and run bit.
    ptr('pointermove', 1, 100, 95);
    expect(sticks.at(-1)?.sprinting).toBe(true);
    expect(read().buttons & INPUT_BUTTONS.run).toBe(INPUT_BUTTONS.run);
    ptr('pointerup', 1, 100, 95);
    expect(sticks.at(-1)?.sprinting).toBe(false);
    expect(read().buttons & INPUT_BUTTONS.run).toBe(0);

    // Virtual 'run' action also drives INPUT_BUTTONS.run directly.
    handle?.setVirtualAction('run', true);
    expect(read().buttons & INPUT_BUTTONS.run).toBe(INPUT_BUTTONS.run);
    handle?.setVirtualAction('run', false);
    expect(read().buttons & INPUT_BUTTONS.run).toBe(0);
  });
});

describe('budget', () => {
  it('1,000 touch events stay well inside the main-thread budget', async () => {
    start();
    ptr('pointerdown', 1, 100, 100);
    ptr('pointerdown', 2, 300, 100);
    const events: PointerEvent[] = [];
    for (let i = 0; i < 1000; i++) {
      const id = i % 2 === 0 ? 1 : 2;
      events.push(
        new PointerEvent('pointermove', {
          pointerId: id,
          pointerType: 'touch',
          clientX: (id === 1 ? 100 : 300) + (i % 40),
          clientY: 100 - (i % 30),
          bubbles: true,
        }),
      );
    }
    const m = await measureBudget(
      () => {
        for (const e of events) target.dispatchEvent(e);
      },
      { rounds: 5, warmups: 2, pauseMs: 25 },
    );
    console.log(
      `[touch budget] 1,000 touch pointermove events: raw=${m.ms.toFixed(3)} ms, norm=${m.normalisedMs.toFixed(3)} ms (runner ${m.runnerFactor.toFixed(2)}x)`,
    );
    // Real budget 2 ms (AGENTS.md rule 9: CI guard at ten times).
    expect(m.normalisedMs).toBeLessThan(20);
  });
});
