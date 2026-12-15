import { afterEach, describe, expect, it, vi } from 'vitest';

const startInputMock = vi.fn();
const fakeDefaultBindings = { moveForward: ['KeyW'] };

vi.mock('./input-boot.ts', () => ({
  defaultBindings: fakeDefaultBindings,
  startInput: startInputMock,
}));

import { attachLazyInput } from './lazy-input.ts';

type ListenerMap = Map<string, Set<(ev: Event) => void>>;

function makeTarget() {
  const listeners: ListenerMap = new Map();
  return {
    listeners,
    addEventListener(type: string, fn: (ev: Event) => void) {
      let set = listeners.get(type);
      if (!set) {
        set = new Set();
        listeners.set(type, set);
      }
      set.add(fn);
    },
    removeEventListener(type: string, fn: (ev: Event) => void) {
      listeners.get(type)?.delete(fn);
    },
    dispatchEvent(ev: Event) {
      for (const fn of [...(listeners.get(ev.type) ?? [])]) fn(ev);
      return true;
    },
  };
}

function flushMicrotasks(): Promise<void> {
  return Promise.resolve().then(() => Promise.resolve());
}

afterEach(() => {
  vi.unstubAllGlobals();
  startInputMock.mockReset();
});

describe('attachLazyInput (#5374)', () => {
  it('loads input-boot lazily, replays still-held keys, handles early click lock, and tears down cleanly', async () => {
    const win = makeTarget();
    const canvas = makeTarget();
    const requestPointerLock = vi.fn(() => Promise.resolve());
    Object.assign(canvas, { requestPointerLock });

    class FakeKeyboardEvent {
      readonly type: string;
      readonly code: string;
      readonly key: string;
      constructor(type: string, init: { code?: string; key?: string } = {}) {
        this.type = type;
        this.code = init.code ?? '';
        this.key = init.key ?? '';
      }
    }

    vi.stubGlobal('window', win);
    vi.stubGlobal('document', { pointerLockElement: null });
    vi.stubGlobal('KeyboardEvent', FakeKeyboardEvent);

    const stopMock = vi.fn();
    const fakeHandle = {
      stop: stopMock,
      adjustSpeed: vi.fn(),
      exitPointerLock: vi.fn(),
    };
    const replayedDuringStart: string[] = [];
    startInputMock.mockImplementation(() => {
      // Simulate real `capture.ts` attaching a `keydown` listener during `startInput`.
      win.addEventListener('keydown', (ev) => {
        replayedDuringStart.push((ev as unknown as { code: string }).code);
      });
      return fakeHandle;
    });

    const states: unknown[] = [];
    const onError = vi.fn();
    const ctrl = attachLazyInput({
      canvas: canvas as unknown as HTMLCanvasElement,
      buffer: new ArrayBuffer(64),
      onPublish: vi.fn(),
      isStopped: () => false,
      onInput: (input) => states.push(input),
      onError,
    });

    // Press KeyW (stays held) and Space (released before load), plus editable INPUT key (ignored).
    win.dispatchEvent({ type: 'keydown', code: 'KeyW', key: 'w' } as unknown as Event);
    win.dispatchEvent({ type: 'keydown', code: 'Space', key: ' ' } as unknown as Event);
    win.dispatchEvent({ type: 'keyup', code: 'Space', key: ' ' } as unknown as Event);
    win.dispatchEvent({
      type: 'keydown',
      code: 'KeyQ',
      key: 'q',
      target: { tagName: 'INPUT' },
    } as unknown as Event);

    // Primary click (< 4 px travel) triggers early pointer lock synchronously inside gesture.
    canvas.dispatchEvent({
      type: 'pointerdown',
      isPrimary: true,
      button: 0,
      pointerType: 'mouse',
      pointerId: 1,
      clientX: 10,
      clientY: 10,
    } as unknown as Event);
    win.dispatchEvent({
      type: 'pointerup',
      pointerId: 1,
      clientX: 11,
      clientY: 11,
    } as unknown as Event);
    expect(requestPointerLock).toHaveBeenCalledTimes(1);

    await ctrl.ready;
    expect(onError).not.toHaveBeenCalled();
    expect(startInputMock).toHaveBeenCalledTimes(1);
    expect(states).toEqual([fakeHandle]);
    expect(replayedDuringStart).toEqual(['KeyW']);

    ctrl.stop();
    expect(stopMock).toHaveBeenCalledTimes(1);
    expect(states).toEqual([fakeHandle, undefined]);
  });

  it('ignores drags for early lock and cancels attachment if stopped before import resolves', async () => {
    const win = makeTarget();
    const canvas = makeTarget();
    const requestPointerLock = vi.fn();
    Object.assign(canvas, { requestPointerLock });
    vi.stubGlobal('window', win);
    vi.stubGlobal('document', { pointerLockElement: null });

    let stopped = false;
    const ctrl = attachLazyInput({
      canvas: canvas as unknown as HTMLCanvasElement,
      buffer: new ArrayBuffer(64),
      isStopped: () => stopped,
      onInput: vi.fn(),
      onError: vi.fn(),
    });

    canvas.dispatchEvent({
      type: 'pointerdown',
      isPrimary: true,
      button: 0,
      pointerType: 'mouse',
      pointerId: 2,
      clientX: 0,
      clientY: 0,
    } as unknown as Event);
    win.dispatchEvent({
      type: 'pointermove',
      pointerId: 2,
      clientX: 12,
      clientY: 0,
    } as unknown as Event);
    win.dispatchEvent({
      type: 'pointerup',
      pointerId: 2,
      clientX: 12,
      clientY: 0,
    } as unknown as Event);
    expect(requestPointerLock).not.toHaveBeenCalled();

    stopped = true;
    ctrl.stop();
    await ctrl.ready;
    await flushMicrotasks();

    expect(startInputMock).not.toHaveBeenCalled();
    expect(win.listeners.get('keydown')?.size ?? 0).toBe(0);
    expect(canvas.listeners.get('pointerdown')?.size ?? 0).toBe(0);
  });
});
