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
  SPEED_STEP,
} from './bindings.ts';
import { type GamepadOptions, PAD_CODES, shapeStick } from './gamepad.ts';
import { createTapLatch, DISCRETE_BUTTON_MASK, TAP_LATCH_MS } from './tap-latch.ts';
import { createWheelLimiter } from './wheel.ts';

export interface DragLookOptions {
  /** Enable unlocked mouse/pen drag-to-look without taking pointer lock. Default true. */
  enabled?: boolean;
  /** Movement in CSS px before a primary press becomes a drag instead of a lock click. Default 4. */
  thresholdPx?: number;
  /** Multiplier applied to clientX/clientY drag deltas into lookAccum. Default 1. */
  sensitivity?: number;
}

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
  /** Unlocked mouse/pen drag-to-look settings, or false to disable. Default: enabled (4 px threshold). */
  dragLook?: DragLookOptions | false;
  /** Gamepad settings, or false for no gamepad. Default: on, with the defaults in GamepadOptions. */
  gamepad?: GamepadOptions | false;
  /**
   * Minimum pulse duration (ms) for discrete button taps (`survey`, `flyToggle`, `jump`)
   * so fast taps (< 16.7 ms) are not missed between 60 Hz sim ticks. Default 25 ms; 0 disables.
   */
  tapLatchMs?: number;
}

export interface InputHandle {
  /** Replace the bindings. Releases everything held, since held keys may now mean something else. */
  setBindings(b: Bindings): void;
  /**
   * Shift fly speed by `notches` wheel steps (positive speeds up, negative slows down) and
   * immediately publish the snapshot. No-op when stopped, zero, or non-finite.
   */
  adjustSpeed(notches: number): void;
  /** Request pointer lock on the target element (no-op when stopped or unsupported). */
  requestPointerLock(): void;
  /**
   * Programmatically exit pointer lock without incurring the browser's Escape re-lock cooldown,
   * allowing the next `Tab` press (from outside UI controls) to restore lock immediately.
   */
  exitPointerLock(): void;
  /** Remove every listener, release everything and publish the empty button state. */
  stop(): void;
  /**
   * Read the gamepads once and publish any change. Runs by itself every frame while a pad
   * is connected unless `gamepad.autoPoll` is false; call it from your own loop then.
   */
  pollGamepads(timeMs?: number): void;
}

const IDX = {
  fwd: ACTIONS.indexOf('moveForward'),
  back: ACTIONS.indexOf('moveBack'),
  left: ACTIONS.indexOf('moveLeft'),
  right: ACTIONS.indexOf('moveRight'),
  release: ACTIONS.indexOf('releasePointer'),
  speedUp: ACTIONS.indexOf('speedUp'),
  speedDown: ACTIONS.indexOf('speedDown'),
  toggleLock: ACTIONS.indexOf('togglePointerLock'),
  holdRelease: ACTIONS.indexOf('holdReleasePointer'),
};
const clamp1 = (v: number): number => Math.min(1, Math.max(-1, v));
const BITS = ACTIONS.map((a) => ACTION_BUTTON_BITS[a]);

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
  const dragOpt = opts.dragLook === false ? null : (opts.dragLook ?? {});
  const dragLookEnabled = dragOpt !== null && (dragOpt.enabled ?? true);
  const dragThresholdPx = Math.max(0, dragOpt?.thresholdPx ?? 4);
  const dragSensitivity = dragOpt?.sensitivity ?? 1;
  const doc = target.ownerDocument;
  const win = doc.defaultView ?? window;

  let map = compileBindings(opts.bindings);
  /** Codes currently down. A code counts once however many times keydown repeats. */
  const held = new Set<string>();
  /** How many held codes drive each action. */
  const counts = new Int32Array(ACTIONS.length);
  let locked = doc.pointerLockElement === target;
  /** True after programmatic release via Tab or exitPointerLock(), so the next Tab re-locks. */
  let canTabRelock = false;
  /** True while holdReleasePointer (Alt) is temporarily suspending pointer lock. */
  let releasedByAlt = false;
  let dragPointerId = -1;
  let dragStartX = 0;
  let dragStartY = 0;
  let dragLastX = 0;
  let dragLastY = 0;
  let dragging = false;

  const pad = opts.gamepad === false ? null : (opts.gamepad ?? {});
  const deadZone = pad?.deadZone ?? 0.15;
  const lookSpeed = pad?.lookSpeed ?? 1200;
  const lookCurve = pad?.lookCurve ?? 2;
  const nav = win.navigator;
  const getGamepads =
    pad?.getGamepads ?? (() => (nav.getGamepads ? nav.getGamepads() : ([] as Gamepad[])));
  /** Left stick after shaping, added to the keyboard axes. */
  let padMoveX = 0;
  let padMoveY = 0;
  /** Pad buttons down at the last poll, one bit per standard index. */
  let padMask = 0;
  let lastPollMs = -1;
  const stickOut = { x: 0, y: 0 };
  const wheel = createWheelLimiter();
  const latch = createTapLatch(ACTIONS.length, opts.tapLatchMs ?? TAP_LATCH_MS);
  let latchTimer = 0;
  let scheduledExpiry = Number.POSITIVE_INFINITY;
  let stopped = false;

  const down = (i: number): boolean => (counts[i] ?? 0) > 0;

  function clearLatchTimer(): void {
    if (latchTimer !== 0) {
      win.clearTimeout(latchTimer);
      latchTimer = 0;
    }
    scheduledExpiry = Number.POSITIVE_INFINITY;
  }

  function onLatchTimer(): void {
    latchTimer = 0;
    scheduledExpiry = Number.POSITIVE_INFINITY;
    if (stopped) return;
    const now = performance.now();
    const prevButtons = state.buttons;
    let buttons = locked ? INPUT_BUTTONS.pointerLocked : 0;
    for (let i = 0; i < BITS.length; i++) if (down(i)) buttons |= BITS[i] ?? 0;
    buttons = latch.apply(buttons, down, now);
    if (buttons !== prevButtons) {
      state.buttons = buttons;
      state.timeMs = now;
      writeInput(views, state);
      onPublish?.();
    }
    scheduleLatch(now);
  }

  function scheduleLatch(nowMs: number): void {
    if (stopped) return;
    const earliest = latch.nextExpiry();
    if (!Number.isFinite(earliest)) {
      clearLatchTimer();
      return;
    }
    if (latchTimer !== 0 && earliest >= scheduledExpiry) return;
    clearLatchTimer();
    scheduledExpiry = earliest;
    latchTimer = win.setTimeout(onLatchTimer, Math.max(1, Math.ceil(earliest - nowMs)));
  }

  function publish(timeMs: number, nowMs?: number): void {
    let buttons = locked ? INPUT_BUTTONS.pointerLocked : 0;
    for (let i = 0; i < BITS.length; i++) if (down(i)) buttons |= BITS[i] ?? 0;
    if (latch.hasActive()) buttons = latch.apply(buttons, down, nowMs ?? performance.now());
    state.buttons = buttons;
    state.moveX = clamp1((down(IDX.right) ? 1 : 0) - (down(IDX.left) ? 1 : 0) + padMoveX);
    state.moveY = clamp1((down(IDX.fwd) ? 1 : 0) - (down(IDX.back) ? 1 : 0) + padMoveY);
    state.timeMs = timeMs;
    writeInput(views, state);
    onPublish?.();
  }

  function exitLock(): void {
    if (typeof doc.exitPointerLock === 'function') doc.exitPointerLock();
  }

  function clearDrag(releaseCaptureId?: number): void {
    const id = releaseCaptureId ?? dragPointerId;
    dragPointerId = -1;
    dragging = false;
    if (id !== -1 && typeof target.hasPointerCapture === 'function') {
      try {
        if (target.hasPointerCapture(id)) target.releasePointerCapture(id);
      } catch {
        // Ignore if the browser already released capture.
      }
    }
  }

  /**
   * Returns true if the code was actively handled (so the caller may suppress the browser default).
   * `clockMs` overrides the processing clock for hold-duration measurement (used by `pollGamepads`).
   */
  function press(
    code: string,
    timeMs: number,
    pub = true,
    clockMs?: number,
    suppressToggle = false,
  ): boolean {
    const actions = map.get(code);
    if (!actions) return false;
    if (held.has(code)) return true;
    let handled = false;
    let now: number | undefined;
    for (const a of actions) {
      if (a === IDX.toggleLock) {
        if (suppressToggle || (!locked && !(canTabRelock && lockOnClick))) continue;
        counts[a] = (counts[a] ?? 0) + 1;
        if (locked) {
          canTabRelock = true;
          releasedByAlt = false;
          exitLock();
        } else {
          canTabRelock = false;
          requestLock();
        }
        handled = true;
        continue;
      }
      if (a === IDX.holdRelease) {
        if (!locked) continue;
        counts[a] = (counts[a] ?? 0) + 1;
        releasedByAlt = true;
        canTabRelock = false;
        exitLock();
        handled = true;
        continue;
      }
      const prev = counts[a] ?? 0;
      counts[a] = prev + 1;
      const bit = BITS[a] ?? 0;
      if (prev === 0 && (bit & DISCRETE_BUTTON_MASK) !== 0) {
        if (now === undefined) now = performance.now();
        latch.onPress(a, bit, clockMs ?? now, now);
      }
      handled = true;
      if (a === IDX.release) {
        canTabRelock = false;
        releasedByAlt = false;
        if (locked) exitLock();
      } else if (a === IDX.speedUp) state.wheelAccum += SPEED_STEP;
      else if (a === IDX.speedDown) state.wheelAccum -= SPEED_STEP;
    }
    if (!handled) return false;
    held.add(code);
    if (latchTimer !== 0) scheduleLatch(now ?? performance.now());
    if (pub) publish(timeMs, now);
    return true;
  }

  function release(code: string, timeMs: number, pub = true, clockMs?: number): boolean {
    const actions = map.get(code);
    if (!actions) return false;
    if (!held.delete(code)) return false;
    let handled = false;
    let latched = false;
    let now: number | undefined;
    for (const a of actions) {
      const prev = counts[a] ?? 0;
      if (prev === 0) continue;
      const next = prev - 1;
      counts[a] = next;
      const bit = BITS[a] ?? 0;
      if (next === 0 && (bit & DISCRETE_BUTTON_MASK) !== 0) {
        if (now === undefined) now = performance.now();
        if (latch.onRelease(a, bit, clockMs ?? now, now)) latched = true;
      }
      if (a === IDX.holdRelease) {
        if (next === 0 && releasedByAlt) {
          releasedByAlt = false;
          handled = true;
          if (!stopped && !locked && lockOnClick && !isEditable(doc.activeElement)) requestLock();
        }
      } else if (a === IDX.toggleLock) {
        if (locked || canTabRelock) handled = true;
      } else {
        handled = true;
      }
    }
    if (latched && now !== undefined) scheduleLatch(now);
    if (pub && handled) publish(timeMs, now);
    return handled;
  }

  function releaseAll(timeMs: number): void {
    held.clear();
    counts.fill(0);
    clearDrag();
    canTabRelock = false;
    releasedByAlt = false;
    clearLatchTimer();
    latch.reset();
    // Pad buttons still down are pressed again at the next poll; sticks are re-read there too.
    padMask = 0;
    padMoveX = 0;
    padMoveY = 0;
    lastPollMs = -1;
    wheel.reset();
    publish(timeMs);
  }

  function pollGamepads(timeMs = performance.now()): void {
    if (!pad || stopped) return;
    const pads = getGamepads();
    let mask = 0;
    let lx = 0;
    let ly = 0;
    let rx = 0;
    let ry = 0;
    let any = false;
    for (let i = 0; i < pads.length; i++) {
      const p = pads[i];
      // Only the standard mapping has known button and axis positions (26).
      if (!p?.connected || p.mapping !== 'standard') continue;
      any = true;
      const b = p.buttons;
      for (let j = 0; j < b.length && j < 32; j++) if (b[j]?.pressed) mask |= 1 << j;
      // Several pads add up, so a second pad or a handheld's built-in one both work.
      const a = p.axes;
      lx += a[0] ?? 0;
      ly += a[1] ?? 0;
      rx += a[2] ?? 0;
      ry += a[3] ?? 0;
    }
    const dt = lastPollMs < 0 ? 0 : Math.min(0.1, Math.max(0, (timeMs - lastPollMs) / 1000));
    lastPollMs = any ? timeMs : -1;
    let changed = false;

    shapeStick(clamp1(lx), clamp1(ly), deadZone, 1, stickOut);
    // Stick up is -1 on the pad; forward is +1 in the snapshot.
    const mx = stickOut.x;
    const my = stickOut.y === 0 ? 0 : -stickOut.y;
    if (mx !== padMoveX || my !== padMoveY) {
      padMoveX = mx;
      padMoveY = my;
      changed = true;
    }
    shapeStick(clamp1(rx), clamp1(ry), deadZone, lookCurve, stickOut);
    if (dt > 0 && (stickOut.x !== 0 || stickOut.y !== 0)) {
      state.lookAccumX += stickOut.x * lookSpeed * dt;
      state.lookAccumY += stickOut.y * lookSpeed * dt;
      changed = true;
    }
    const diff = mask ^ padMask;
    if (diff !== 0) {
      for (let j = 0; j < 32; j++) {
        const bit = 1 << j;
        if (!(diff & bit)) continue;
        const code = PAD_CODES[j] ?? '';
        if (mask & bit) press(code, timeMs, false, timeMs);
        else release(code, timeMs, false, timeMs);
      }
      padMask = mask;
      changed = true;
    }
    if (changed) publish(timeMs);
  }

  // Poll on animation frames only while a pad is connected, so a page with no pad does
  // no gamepad work at all.
  let rafId = 0;
  const autoPoll = pad !== null && (pad.autoPoll ?? true);
  const anyPad = (): boolean => {
    const pads = getGamepads();
    for (let i = 0; i < pads.length; i++) if (pads[i]?.connected) return true;
    return false;
  };
  const frame = (t: number): void => {
    rafId = 0;
    pollGamepads(t);
    if (!stopped && anyPad()) rafId = win.requestAnimationFrame(frame);
  };
  const startPolling = (): void => {
    if (autoPoll && !stopped && rafId === 0) rafId = win.requestAnimationFrame(frame);
  };
  const onPadChange = (): void => {
    if (anyPad()) startPolling();
    else pollGamepads(); // the last pad went away: release what it held
  };

  const onKeyDown = (e: KeyboardEvent): void => {
    if (isEditable(e.target)) return;
    const suppressToggle = e.ctrlKey || e.metaKey || e.altKey || e.shiftKey;
    if (e.repeat) {
      const actions = map.get(e.code);
      if (!actions) return;
      // Holding a speed key ramps across fly-speed decades; other active repeats only suppress scrolling.
      let speedDelta = 0;
      let shouldPrevent = false;
      for (const a of actions) {
        if (a === IDX.speedUp) {
          speedDelta += SPEED_STEP;
          shouldPrevent = true;
        } else if (a === IDX.speedDown) {
          speedDelta -= SPEED_STEP;
          shouldPrevent = true;
        } else if (a === IDX.toggleLock) {
          if (!suppressToggle && (locked || canTabRelock)) shouldPrevent = true;
        } else if (a === IDX.holdRelease) {
          if (locked || releasedByAlt) shouldPrevent = true;
        } else {
          shouldPrevent = true;
        }
      }
      if (speedDelta !== 0) {
        state.wheelAccum += speedDelta;
        publish(e.timeStamp);
      }
      if (shouldPrevent) e.preventDefault();
      return;
    }
    if (press(e.code, e.timeStamp, true, undefined, suppressToggle)) e.preventDefault();
  };
  const onKeyUp = (e: KeyboardEvent): void => {
    // Key-ups are honoured even in text fields, so a key pressed before focus moved is not stuck.
    if (release(e.code, e.timeStamp) && !isEditable(e.target)) e.preventDefault();
  };
  const onDragDown = (e: PointerEvent): void => {
    if (!dragLookEnabled || locked || dragPointerId !== -1) return;
    if (!e.isPrimary || e.button !== 0) return;
    if (e.pointerType !== 'mouse' && e.pointerType !== 'pen') return;
    if (isEditable(e.target)) return;
    dragPointerId = e.pointerId;
    dragStartX = e.clientX;
    dragStartY = e.clientY;
    dragLastX = e.clientX;
    dragLastY = e.clientY;
    dragging = false;
  };
  const onDragMove = (e: PointerEvent): void => {
    if (e.pointerId !== dragPointerId || locked) return;
    if (!dragging) {
      const totalX = e.clientX - dragStartX;
      const totalY = e.clientY - dragStartY;
      if (Math.hypot(totalX, totalY) < dragThresholdPx) return;
      dragging = true;
      if (typeof target.setPointerCapture === 'function') {
        try {
          target.setPointerCapture(e.pointerId);
        } catch {
          // Synthetic PointerEvents carry no active pointer id; window listeners still finish the drag.
        }
      }
      dragLastX = e.clientX;
      dragLastY = e.clientY;
      if (totalX !== 0 || totalY !== 0) {
        state.lookAccumX += totalX * dragSensitivity;
        state.lookAccumY += totalY * dragSensitivity;
        publish(e.timeStamp);
      }
      return;
    }
    const dx = e.clientX - dragLastX;
    const dy = e.clientY - dragLastY;
    if (dx === 0 && dy === 0) return;
    dragLastX = e.clientX;
    dragLastY = e.clientY;
    state.lookAccumX += dx * dragSensitivity;
    state.lookAccumY += dy * dragSensitivity;
    publish(e.timeStamp);
  };
  const onDragUp = (e: PointerEvent): void => {
    if (e.pointerId !== dragPointerId) return;
    const wasDragging = dragging;
    clearDrag(e.pointerId);
    if (
      !wasDragging &&
      lockOnClick &&
      !locked &&
      !stopped &&
      e.target instanceof Node &&
      target.contains(e.target)
    ) {
      requestLock();
    }
  };
  const onDragCancel = (e: PointerEvent): void => {
    if (e.pointerId === dragPointerId) clearDrag(e.pointerId);
  };
  const onLostCapture = (e: PointerEvent): void => {
    if (e.pointerId === dragPointerId) clearDrag();
  };
  const onMouseDown = (e: MouseEvent): void => {
    if (isEditable(e.target)) return;
    // The click that takes the lock is only for that: it must not also fire, say, survey.
    // When unlocked drag-to-look is on, pointerup takes the lock only if the press did not drag.
    if (lockOnClick && !locked) {
      if (!dragLookEnabled) requestLock();
      return;
    }
    press(mouseCode(e.button), e.timeStamp);
  };
  const onMouseUp = (e: MouseEvent): void => {
    release(mouseCode(e.button), e.timeStamp);
  };
  const onMove = (e: PointerEvent): void => {
    if (dragPointerId !== -1 || (lookRequiresLock && !locked)) return;
    const dx = e.movementX;
    const dy = e.movementY;
    if (dx === 0 && dy === 0) return;
    state.lookAccumX += dx;
    state.lookAccumY += dy;
    publish(e.timeStamp);
  };
  const onWheel = (e: WheelEvent): void => {
    // Allow fly-speed wheel steps over the canvas even when unlocked (e.g. after clicking Fly).
    e.preventDefault();
    const delta = wheel.apply(e.deltaY, e.deltaMode, e.timeStamp);
    if (delta === 0) return;
    state.wheelAccum += delta;
    publish(e.timeStamp);
  };
  const onContextMenu = (e: Event): void => {
    if (locked) e.preventDefault();
  };
  const onLockChange = (): void => {
    locked = doc.pointerLockElement === target;
    if (locked) {
      canTabRelock = false;
      releasedByAlt = false;
      clearDrag();
    }
    publish(performance.now());
  };
  const onBlur = (): void => releaseAll(performance.now());
  const onVisibility = (): void => {
    if (doc.visibilityState === 'hidden') releaseAll(performance.now());
  };

  /** A lock request can still be pending at stop(); if it lands afterwards, give it back. */
  const dropIfStopped = (): void => {
    if (stopped && doc.pointerLockElement === target) exitLock();
  };

  function requestLock(): void {
    if (stopped || typeof target.requestPointerLock !== 'function') return;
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
  if (dragLookEnabled) {
    target.addEventListener('pointerdown', onDragDown);
    win.addEventListener('pointermove', onDragMove);
    win.addEventListener('pointerup', onDragUp);
    win.addEventListener('pointercancel', onDragCancel);
    target.addEventListener('lostpointercapture', onLostCapture);
  }
  target.addEventListener('mousedown', onMouseDown);
  win.addEventListener('mouseup', onMouseUp);
  target.addEventListener(moveEvent, onMove as EventListener);
  target.addEventListener('wheel', onWheel, { passive: false });
  target.addEventListener('contextmenu', onContextMenu);
  doc.addEventListener('pointerlockchange', onLockChange);
  win.addEventListener('blur', onBlur);
  doc.addEventListener('visibilitychange', onVisibility);
  if (pad) {
    win.addEventListener('gamepadconnected', onPadChange);
    win.addEventListener('gamepaddisconnected', onPadChange);
  }

  publish(performance.now());
  // A pad connected before we started (Chrome lists it only after its first button press).
  if (pad && anyPad()) startPolling();

  return {
    pollGamepads,
    adjustSpeed(notches: number): void {
      if (stopped || !Number.isFinite(notches) || notches === 0) return;
      state.wheelAccum += notches * SPEED_STEP;
      publish(performance.now());
    },
    requestPointerLock(): void {
      requestLock();
    },
    exitPointerLock(): void {
      if (stopped) return;
      if (locked || doc.pointerLockElement === target) {
        canTabRelock = true;
        releasedByAlt = false;
        exitLock();
      }
    },
    setBindings(b: Bindings): void {
      map = compileBindings(b);
      releaseAll(performance.now());
    },
    stop(): void {
      stopped = true;
      win.removeEventListener('keydown', onKeyDown);
      win.removeEventListener('keyup', onKeyUp);
      if (dragLookEnabled) {
        target.removeEventListener('pointerdown', onDragDown);
        win.removeEventListener('pointermove', onDragMove);
        win.removeEventListener('pointerup', onDragUp);
        win.removeEventListener('pointercancel', onDragCancel);
        target.removeEventListener('lostpointercapture', onLostCapture);
      }
      target.removeEventListener('mousedown', onMouseDown);
      win.removeEventListener('mouseup', onMouseUp);
      target.removeEventListener(moveEvent, onMove as EventListener);
      target.removeEventListener('wheel', onWheel);
      target.removeEventListener('contextmenu', onContextMenu);
      doc.removeEventListener('pointerlockchange', onLockChange);
      win.removeEventListener('blur', onBlur);
      doc.removeEventListener('visibilitychange', onVisibility);
      win.removeEventListener('gamepadconnected', onPadChange);
      win.removeEventListener('gamepaddisconnected', onPadChange);
      if (rafId !== 0) win.cancelAnimationFrame(rafId);
      rafId = 0;
      if (doc.pointerLockElement === target) exitLock();
      locked = false;
      releaseAll(performance.now());
    },
  };
}
