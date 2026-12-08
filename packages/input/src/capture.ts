// Main-thread input capture (task `input`, design 14 and 26).
// Every event updates a small state and writes the whole InputSnapshot (seqlock, ~10 stores),
// so readers see it at once and nothing is batched behind a frame. No allocation per event.
import {
  emptyInputState,
  INPUT_BUTTONS,
  INPUT_SNAPSHOT_BYTES,
  type InputState,
  snapshotViews,
  writeInput,
} from '@arcward/core';
import {
  ACTION_BUTTON_BITS,
  ACTIONS,
  type Bindings,
  compileBindings,
  mouseCode,
} from './bindings.ts';

export interface InputOptions {
  bindings: Bindings;
  /** Called after every snapshot write, e.g. to post the copy fallback buffer. */
  onPublish?: () => void;
  /** Ask for pointer lock when the target is clicked. Default true. */
  lockOnClick?: boolean;
  /**
   * Count pointer movement as look only while pointer lock is held. Default true.
   * Tests and tools that cannot lock set it false.
   */
  lookRequiresLock?: boolean;
}

export interface InputHandle {
  /** Replace the bindings. Releases everything held, since held keys may now mean something else. */
  setBindings(b: Bindings): void;
  /** Remove every listener, release everything and publish the empty button state. */
  stop(): void;
}

const IDX = {
  fwd: ACTIONS.indexOf('moveForward'),
  back: ACTIONS.indexOf('moveBack'),
  left: ACTIONS.indexOf('moveLeft'),
  right: ACTIONS.indexOf('moveRight'),
  release: ACTIONS.indexOf('releasePointer'),
};
const BITS = ACTIONS.map((a) => ACTION_BUTTON_BITS[a]);

/** WheelEvent.deltaMode to pixels. Lines and pages are rare (Firefox, some mice). */
const WHEEL_SCALE = [1, 16, 800] as const;

function isEditable(t: EventTarget | null): boolean {
  if (!(t instanceof HTMLElement)) return false;
  return (
    t.isContentEditable ||
    t instanceof HTMLInputElement ||
    t instanceof HTMLTextAreaElement ||
    t instanceof HTMLSelectElement
  );
}

export function startInput(
  target: HTMLElement,
  buffer: SharedArrayBuffer | ArrayBuffer,
  opts: InputOptions,
): InputHandle {
  if (buffer.byteLength < INPUT_SNAPSHOT_BYTES) {
    throw new RangeError(
      `input buffer needs ${INPUT_SNAPSHOT_BYTES} bytes, got ${buffer.byteLength}`,
    );
  }
  const views = snapshotViews(buffer);
  const state: InputState = emptyInputState();
  const onPublish = opts.onPublish;
  const lockOnClick = opts.lockOnClick ?? true;
  const lookRequiresLock = opts.lookRequiresLock ?? true;
  const doc = target.ownerDocument;
  const win = doc.defaultView ?? window;

  let map = compileBindings(opts.bindings);
  /** Codes currently down. A code counts once however many times keydown repeats. */
  const held = new Set<string>();
  /** How many held codes drive each action. */
  const counts = new Int32Array(ACTIONS.length);
  let locked = doc.pointerLockElement === target;

  const down = (i: number): boolean => (counts[i] ?? 0) > 0;

  function publish(timeMs: number): void {
    let buttons = locked ? INPUT_BUTTONS.pointerLocked : 0;
    for (let i = 0; i < BITS.length; i++) if (down(i)) buttons |= BITS[i] ?? 0;
    state.buttons = buttons;
    state.moveX = (down(IDX.right) ? 1 : 0) - (down(IDX.left) ? 1 : 0);
    state.moveY = (down(IDX.fwd) ? 1 : 0) - (down(IDX.back) ? 1 : 0);
    state.timeMs = timeMs;
    writeInput(views, state);
    onPublish?.();
  }

  /** Returns true if the code is bound (so the caller may suppress the browser default). */
  function press(code: string, timeMs: number): boolean {
    const actions = map.get(code);
    if (!actions) return false;
    if (held.has(code)) return true;
    held.add(code);
    for (const a of actions) {
      counts[a] = (counts[a] ?? 0) + 1;
      if (a === IDX.release && locked) doc.exitPointerLock();
    }
    publish(timeMs);
    return true;
  }

  function release(code: string, timeMs: number): boolean {
    const actions = map.get(code);
    if (!actions) return false;
    if (!held.delete(code)) return true;
    for (const a of actions) counts[a] = (counts[a] ?? 0) - 1;
    publish(timeMs);
    return true;
  }

  function releaseAll(timeMs: number): void {
    held.clear();
    counts.fill(0);
    publish(timeMs);
  }

  const onKeyDown = (e: KeyboardEvent): void => {
    if (isEditable(e.target)) return;
    // Repeats change nothing, but are still cancelled so a held Space or arrow cannot scroll.
    if (e.repeat ? map.has(e.code) : press(e.code, e.timeStamp)) e.preventDefault();
  };
  const onKeyUp = (e: KeyboardEvent): void => {
    // Key-ups are honoured even in text fields, so a key pressed before focus moved is not stuck.
    if (release(e.code, e.timeStamp) && !isEditable(e.target)) e.preventDefault();
  };
  const onMouseDown = (e: MouseEvent): void => {
    if (isEditable(e.target)) return;
    // The click that takes the lock is only for that: it must not also fire, say, survey.
    if (lockOnClick && !locked) {
      requestLock();
      return;
    }
    press(mouseCode(e.button), e.timeStamp);
  };
  const onMouseUp = (e: MouseEvent): void => {
    release(mouseCode(e.button), e.timeStamp);
  };
  const onMove = (e: PointerEvent): void => {
    if (lookRequiresLock && !locked) return;
    const dx = e.movementX;
    const dy = e.movementY;
    if (dx === 0 && dy === 0) return;
    state.lookAccumX += dx;
    state.lookAccumY += dy;
    publish(e.timeStamp);
  };
  const onWheel = (e: WheelEvent): void => {
    if (lookRequiresLock && !locked) return;
    e.preventDefault();
    // Positive = wheel rolled away from the player (up), which means faster.
    state.wheelAccum -= e.deltaY * (WHEEL_SCALE[e.deltaMode as 0 | 1 | 2] ?? 1);
    publish(e.timeStamp);
  };
  const onContextMenu = (e: Event): void => {
    if (locked) e.preventDefault();
  };
  const onLockChange = (): void => {
    locked = doc.pointerLockElement === target;
    publish(performance.now());
  };
  const onBlur = (): void => releaseAll(performance.now());
  const onVisibility = (): void => {
    if (doc.visibilityState === 'hidden') releaseAll(performance.now());
  };

  let stopped = false;
  /** A lock request can still be pending at stop(); if it lands afterwards, give it back. */
  const dropIfStopped = (): void => {
    if (stopped && doc.pointerLockElement === target) doc.exitPointerLock();
  };

  function requestLock(): void {
    // unadjustedMovement gives raw mouse input (no OS acceleration) where supported (26).
    // Some platforms reject it; fall back to a plain lock, unless stopped meanwhile.
    const p = target.requestPointerLock({ unadjustedMovement: true }) as Promise<void> | undefined;
    p?.then(dropIfStopped, () => {
      if (stopped) return;
      (target.requestPointerLock() as Promise<void> | undefined)?.then(dropIfStopped, () => {});
    });
  }

  // pointerrawupdate fires for every hardware report, before coalescing into pointermove,
  // so look latency is lowest. Chrome-only today; pointermove elsewhere. Never both.
  const moveEvent = 'onpointerrawupdate' in win ? 'pointerrawupdate' : 'pointermove';

  win.addEventListener('keydown', onKeyDown);
  win.addEventListener('keyup', onKeyUp);
  target.addEventListener('mousedown', onMouseDown);
  win.addEventListener('mouseup', onMouseUp);
  target.addEventListener(moveEvent, onMove as EventListener);
  target.addEventListener('wheel', onWheel, { passive: false });
  target.addEventListener('contextmenu', onContextMenu);
  doc.addEventListener('pointerlockchange', onLockChange);
  win.addEventListener('blur', onBlur);
  doc.addEventListener('visibilitychange', onVisibility);

  publish(performance.now());

  return {
    setBindings(b: Bindings): void {
      map = compileBindings(b);
      releaseAll(performance.now());
    },
    stop(): void {
      stopped = true;
      win.removeEventListener('keydown', onKeyDown);
      win.removeEventListener('keyup', onKeyUp);
      target.removeEventListener('mousedown', onMouseDown);
      win.removeEventListener('mouseup', onMouseUp);
      target.removeEventListener(moveEvent, onMove as EventListener);
      target.removeEventListener('wheel', onWheel);
      target.removeEventListener('contextmenu', onContextMenu);
      doc.removeEventListener('pointerlockchange', onLockChange);
      win.removeEventListener('blur', onBlur);
      doc.removeEventListener('visibilitychange', onVisibility);
      if (doc.pointerLockElement === target) doc.exitPointerLock();
      locked = false;
      releaseAll(performance.now());
    },
  };
}
