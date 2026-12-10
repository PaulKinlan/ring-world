import { emptyInputState, INPUT_SNAPSHOT_BYTES, readInput, snapshotViews } from '@arcward/core';
import { describe, expect, it, vi } from 'vitest';
import { defaultBindings } from './bindings.ts';
import { startInput } from './capture.ts';

type Handler = (ev: unknown) => void;

class StubEmitter {
  readonly listeners = new Map<string, Set<Handler>>();
  throwOnRemoveFor: string | null = null;

  addEventListener(type: string, fn: Handler): void {
    let set = this.listeners.get(type);
    if (!set) {
      set = new Set();
      this.listeners.set(type, set);
    }
    set.add(fn);
  }

  removeEventListener(type: string, fn: Handler): void {
    if (this.throwOnRemoveFor === type) throw new Error(`remove failed for ${type}`);
    this.listeners.get(type)?.delete(fn);
  }

  emit(type: string, ev: Record<string, unknown>): { defaultPrevented: boolean } {
    let defaultPrevented = Boolean(ev.defaultPrevented);
    const eventObj = {
      ...ev,
      get defaultPrevented() {
        return defaultPrevented;
      },
      preventDefault() {
        defaultPrevented = true;
      },
    };
    for (const fn of [...(this.listeners.get(type) ?? [])]) {
      fn(eventObj);
    }
    return { defaultPrevented };
  }
}

function makeStubEnv(opts?: {
  withStyle?: boolean;
  withPointerLock?: boolean;
  withQuerySelector?: boolean;
}) {
  let modalOpen = false;
  let lastSelector = '';
  const win = Object.assign(new StubEmitter(), {
    navigator: { getGamepads: () => [] },
    requestAnimationFrame: () => 1,
    cancelAnimationFrame: () => {},
  });
  const doc = Object.assign(new StubEmitter(), {
    defaultView: win,
    visibilityState: 'visible',
    activeElement: null as unknown,
    pointerLockElement: opts?.withPointerLock ? null : (undefined as unknown),
    exitPointerLock: vi.fn(),
    querySelector:
      opts?.withQuerySelector === false
        ? (undefined as unknown)
        : (selector: string) => {
            lastSelector = selector;
            return modalOpen ? {} : null;
          },
  });
  const target = Object.assign(new StubEmitter(), {
    ownerDocument: doc,
    ...(opts?.withStyle === false ? {} : { style: { touchAction: 'auto' } }),
    getBoundingClientRect: () => ({ left: 0, top: 0, width: 800, height: 600 }),
    contains: (node: unknown) => node === target,
    setPointerCapture: () => {},
    hasPointerCapture: () => false,
    releasePointerCapture: () => {},
  });
  return {
    win,
    doc,
    target,
    setModalOpen(open: boolean) {
      modalOpen = open;
    },
    getLastSelector() {
      return lastSelector;
    },
  };
}

describe('startInput defensive guards', () => {
  it('handles stub documents without pointerLockElement, querySelector, or target.style', () => {
    const env = makeStubEnv({ withStyle: false, withPointerLock: false, withQuerySelector: false });
    const buf = new ArrayBuffer(INPUT_SNAPSHOT_BYTES);
    const handle = startInput(env.target as unknown as HTMLElement, buf, {
      bindings: defaultBindings,
      gamepad: false,
    });
    expect(handle.isLooking()).toBe(false);
    expect(() => handle.stop()).not.toThrow();
  });

  it('ignores IME composing keydown and Shadow DOM composedPath editable targets', () => {
    const env = makeStubEnv();
    const buf = new ArrayBuffer(INPUT_SNAPSHOT_BYTES);
    const views = snapshotViews(buf);
    const snap = emptyInputState();
    const handle = startInput(env.target as unknown as HTMLElement, buf, {
      bindings: defaultBindings,
      gamepad: false,
      touch: false,
    });

    const composing = env.win.emit('keydown', {
      code: 'KeyW',
      key: 'w',
      isComposing: true,
      timeStamp: 10,
    });
    expect(composing.defaultPrevented).toBe(false);
    expect(readInput(views, snap)).toBe(true);
    expect(snap.moveY).toBe(0);

    const shadowInput = {
      tagName: 'input',
      isContentEditable: false,
      getAttribute: () => null,
    };
    const shadowHost = { tagName: 'CUSTOM-HUD', isContentEditable: false };
    const shadowRes = env.win.emit('keydown', {
      code: 'KeyW',
      key: 'w',
      target: shadowHost,
      composedPath: () => [shadowInput, shadowHost],
      timeStamp: 20,
    });
    expect(shadowRes.defaultPrevented).toBe(false);
    expect(readInput(views, snap)).toBe(true);
    expect(snap.moveY).toBe(0);

    const ariaTextbox = {
      tagName: 'DIV',
      isContentEditable: false,
      getAttribute: (name: string) => (name === 'role' ? 'textbox' : null),
    };
    const ariaWheel = env.target.emit('wheel', {
      deltaY: 120,
      deltaMode: 0,
      target: ariaTextbox,
      timeStamp: 30,
    });
    expect(ariaWheel.defaultPrevented).toBe(false);
    expect(readInput(views, snap)).toBe(true);
    expect(snap.wheelAccum).toBe(0);

    handle.stop();
  });

  it('blocks input and releases held keys and active drag when an aria-modal dialog opens', () => {
    const env = makeStubEnv();
    const buf = new ArrayBuffer(INPUT_SNAPSHOT_BYTES);
    const views = snapshotViews(buf);
    const snap = emptyInputState();
    const handle = startInput(env.target as unknown as HTMLElement, buf, {
      bindings: defaultBindings,
      gamepad: false,
      touch: false,
    });

    env.win.emit('keydown', { code: 'KeyW', key: 'w', timeStamp: 10 });
    expect(readInput(views, snap)).toBe(true);
    expect(snap.moveY).toBe(1);

    env.target.emit('pointerdown', {
      pointerId: 7,
      pointerType: 'mouse',
      isPrimary: true,
      button: 0,
      clientX: 100,
      clientY: 100,
      target: env.target,
    });
    env.win.emit('pointermove', {
      pointerId: 7,
      pointerType: 'mouse',
      clientX: 120,
      clientY: 100,
      timeStamp: 20,
    });
    expect(handle.isLooking()).toBe(true);

    env.setModalOpen(true);
    env.win.emit('keydown', { code: 'KeyD', key: 'd', timeStamp: 30 });
    expect(env.getLastSelector()).toContain('[aria-modal="true"]');
    expect(readInput(views, snap)).toBe(true);
    expect(snap.moveY).toBe(0);
    expect(snap.moveX).toBe(0);

    env.win.emit('pointermove', {
      pointerId: 7,
      pointerType: 'mouse',
      clientX: 140,
      clientY: 100,
      timeStamp: 40,
    });
    expect(handle.isLooking()).toBe(false);

    handle.stop();
  });

  it('isolates throwing subscribers and teardown errors inside stop()', () => {
    const env = makeStubEnv();
    const buf = new ArrayBuffer(INPUT_SNAPSHOT_BYTES);
    const handle = startInput(env.target as unknown as HTMLElement, buf, {
      bindings: defaultBindings,
      gamepad: false,
    });

    const observedLook: boolean[] = [];
    handle.onLookingChange(() => {
      throw new Error('broken reticle subscriber');
    });
    handle.onLookingChange((v) => {
      observedLook.push(v);
    });

    const observedStick: boolean[] = [];
    handle.onTouchStick(() => {
      throw new Error('broken stick subscriber');
    });
    handle.onTouchStick((s) => {
      observedStick.push(s.active);
    });

    env.target.emit('pointerdown', {
      pointerId: 9,
      pointerType: 'mouse',
      isPrimary: true,
      button: 0,
      clientX: 10,
      clientY: 10,
      target: env.target,
    });
    env.win.emit('pointermove', {
      pointerId: 9,
      pointerType: 'mouse',
      clientX: 30,
      clientY: 10,
      timeStamp: 10,
    });
    expect(observedLook).toEqual([true]);

    env.target.emit('pointerdown', {
      pointerId: 10,
      pointerType: 'touch',
      clientX: 100,
      clientY: 100,
      target: env.target,
    });
    expect(observedStick).toEqual([true]);

    env.win.throwOnRemoveFor = 'keydown';
    expect(() => handle.stop()).not.toThrow();
    expect(env.win.listeners.get('keyup')?.size ?? 0).toBe(0);
    expect(env.doc.listeners.get('pointerlockchange')?.size ?? 0).toBe(0);
    expect(env.target.style?.touchAction).toBe('auto');
  });

  it('cancels active mouse drag-look and touch gestures immediately when a modal opens without a keydown', () => {
    const env = makeStubEnv();
    const buf = new ArrayBuffer(INPUT_SNAPSHOT_BYTES);
    const views = snapshotViews(buf);
    const snap = emptyInputState();
    const handle = startInput(env.target as unknown as HTMLElement, buf, {
      bindings: defaultBindings,
      gamepad: false,
    });

    // Start mouse drag-look and verify look accumulates.
    env.target.emit('pointerdown', {
      pointerId: 11,
      pointerType: 'mouse',
      isPrimary: true,
      button: 0,
      clientX: 100,
      clientY: 100,
      target: env.target,
    });
    env.win.emit('pointermove', {
      pointerId: 11,
      pointerType: 'mouse',
      clientX: 125,
      clientY: 100,
      timeStamp: 10,
    });
    expect(handle.isLooking()).toBe(true);
    expect(readInput(views, snap)).toBe(true);
    const lookBeforeModal = snap.lookAccumX;
    expect(lookBeforeModal).toBeGreaterThan(0);

    // Modal opens with NO keydown: next pointermove must cancel drag without moving camera.
    env.setModalOpen(true);
    env.win.emit('pointermove', {
      pointerId: 11,
      pointerType: 'mouse',
      clientX: 200,
      clientY: 100,
      timeStamp: 20,
    });
    expect(handle.isLooking()).toBe(false);
    expect(readInput(views, snap)).toBe(true);
    expect(snap.lookAccumX).toBe(lookBeforeModal);

    // Close modal, start left touch move + right touch look, then open modal mid-touch.
    env.setModalOpen(false);
    env.target.emit('pointerdown', {
      pointerId: 21,
      pointerType: 'touch',
      clientX: 100,
      clientY: 300,
      target: env.target,
    });
    env.win.emit('pointermove', {
      pointerId: 21,
      pointerType: 'touch',
      clientX: 100,
      clientY: 240,
      timeStamp: 30,
    });
    env.target.emit('pointerdown', {
      pointerId: 22,
      pointerType: 'touch',
      clientX: 600,
      clientY: 300,
      target: env.target,
    });
    expect(handle.isLooking()).toBe(true);
    expect(readInput(views, snap)).toBe(true);
    expect(snap.moveY).toBeGreaterThan(0);

    env.setModalOpen(true);
    env.win.emit('pointermove', {
      pointerId: 21,
      pointerType: 'touch',
      clientX: 100,
      clientY: 200,
      timeStamp: 40,
    });
    env.win.emit('pointermove', {
      pointerId: 22,
      pointerType: 'touch',
      clientX: 650,
      clientY: 300,
      timeStamp: 45,
    });
    expect(handle.isLooking()).toBe(false);
    expect(readInput(views, snap)).toBe(true);
    expect(snap.moveY).toBe(0);
    expect(snap.lookAccumX).toBe(lookBeforeModal);

    handle.stop();
  });

  it('guards non-buffer inputs, missing navigator, null opts, and prototype virtual action names', () => {
    const env = makeStubEnv();
    expect(() =>
      startInput(env.target as unknown as HTMLElement, null as unknown as ArrayBuffer, {
        bindings: defaultBindings,
      }),
    ).toThrow(RangeError);

    (env.win as { navigator?: unknown }).navigator = undefined;
    const buf = new ArrayBuffer(INPUT_SNAPSHOT_BYTES);
    const handle = startInput(
      env.target as unknown as HTMLElement,
      buf,
      null as unknown as { bindings: typeof defaultBindings },
    );
    expect(() => handle.pollGamepads(10)).not.toThrow();
    expect(() => handle.setVirtualAction('toString' as never, true, 20)).not.toThrow();
    expect(() => handle.setVirtualAction('constructor' as never, false, 30)).not.toThrow();
    handle.stop();
  });

  it('ignores legacy WebKit IME keyCode 229, isolates throwing onPublish/rAF/DOM hooks, and bounds gamepad arrays', () => {
    const env = makeStubEnv();
    let publishCalls = 0;
    const buf = new ArrayBuffer(INPUT_SNAPSHOT_BYTES);
    const views = snapshotViews(buf);
    const snap = emptyInputState();

    expect(() =>
      startInput(null as unknown as HTMLElement, buf, { bindings: defaultBindings }),
    ).toThrow(TypeError);

    env.win.requestAnimationFrame = () => {
      throw new Error('detached frame');
    };
    env.win.cancelAnimationFrame = () => {
      throw new Error('cancel failed');
    };
    (env.doc as { querySelector: unknown }).querySelector = () => {
      throw new Error('querySelector unavailable');
    };
    env.target.getBoundingClientRect = () => {
      throw new Error('rect failed');
    };

    const handle = startInput(env.target as unknown as HTMLElement, buf, {
      bindings: defaultBindings,
      onPublish: () => {
        publishCalls++;
        throw new Error('detached worker port');
      },
      gamepad: {
        autoPoll: true,
        getGamepads: () =>
          ({
            length: 1_000_000,
            0: {
              connected: true,
              mapping: 'standard',
              buttons: { length: 1_000_000, 0: { pressed: true, value: 1 } },
              axes: { length: 4, 0: 0.5, 1: -1, 2: 0, 3: 0 },
            },
          }) as unknown as ArrayLike<Gamepad | null>,
      },
    });

    // Initial publish threw, yet handle was still returned cleanly without leaking.
    expect(publishCalls).toBe(1);

    // Non-function listeners are ignored safely.
    const unsubLook = handle.onLookingChange(
      null as unknown as Parameters<typeof handle.onLookingChange>[0],
    );
    const unsubStick = handle.onTouchStick(
      null as unknown as Parameters<typeof handle.onTouchStick>[0],
    );
    expect(() => unsubLook()).not.toThrow();
    expect(() => unsubStick()).not.toThrow();

    // Legacy Safari/WebKit IME keyCode 229 must not move or call preventDefault.
    const ime = env.win.emit('keydown', {
      code: 'KeyW',
      key: 'Process',
      isComposing: false,
      keyCode: 229,
      timeStamp: 10,
    });
    expect(ime.defaultPrevented).toBe(false);
    expect(readInput(views, snap)).toBe(true);
    expect(snap.moveY).toBe(0);

    // Throwing composedPath / getAttribute on event target must not crash keydown.
    const hostileTarget = {
      tagName: 'DIV',
      isContentEditable: false,
      getAttribute: () => {
        throw new Error('hostile attr');
      },
    };
    expect(() =>
      env.win.emit('keydown', {
        code: 'KeyW',
        key: 'w',
        target: hostileTarget,
        composedPath: () => {
          throw new Error('hostile composedPath');
        },
        timeStamp: 15,
      }),
    ).not.toThrow();
    expect(readInput(views, snap)).toBe(true);
    expect(snap.moveY).toBe(1);

    // Touch pointerdown with throwing getBoundingClientRect falls back cleanly.
    expect(() =>
      env.target.emit('pointerdown', {
        pointerId: 42,
        pointerType: 'touch',
        clientX: 10,
        clientY: 20,
        target: env.target,
      }),
    ).not.toThrow();

    // Infinite-length gamepad array is bounded and polled without hanging.
    expect(() => handle.pollGamepads(50)).not.toThrow();
    expect(readInput(views, snap)).toBe(true);
    expect(snap.moveX).toBeGreaterThan(0);

    expect(() => handle.stop()).not.toThrow();
  });
});
