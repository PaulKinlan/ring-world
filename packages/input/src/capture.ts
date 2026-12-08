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
  VIRTUAL_CODES,
  type VirtualAction,
} from './bindings.ts';
import { type GamepadOptions, PAD_CODES, shapeStick } from './gamepad.ts';
import { createTapLatch, DISCRETE_BUTTON_MASK, TAP_LATCH_MS } from './tap-latch.ts';
import { createWheelLimiter } from './wheel.ts';

export interface DragLookOptions {
  /** Enable drag-to-look while pointer lock is inactive. Default: true. */
  enabled?: boolean;
  /** Movement in CSS px before a press becomes a drag instead of a lock click. Default: 4. */
  thresholdPx?: number;
  /** Multiplier applied to clientX/clientY drag deltas into lookAccum. Default: 1. */
  sensitivity?: number;
}

export interface TouchOptions {
  /** Enable dual-zone touch movement (left half) and look (right half). Default: true. */
  enabled?: boolean;
  /** Virtual thumbstick maximum radius in CSS px. Default: 56. */
  stickRadiusPx?: number;
  /** Radial dead zone (0..1), reused with `shapeStick`. Default: 0.15. */
  deadZone?: number;
  /** Multiplier applied to right-zone touch drag deltas into lookAccum. Default: 1.4. */
  lookScale?: number;
}

/** Where the floating move stick is, for drawing it: viewport CSS px (clientX/clientY). */
export interface TouchStickState {
  active: boolean;
  /** Where the thumb first landed (the stick's centre; it follows a thumb that runs past the edge). */
  originX: number;
  originY: number;
  /** Where the thumb is now. */
  x: number;
  y: number;
  radiusPx: number;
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
  /** Gamepad settings, or false for no gamepad. Default: on, with the defaults in GamepadOptions. */
  gamepad?: GamepadOptions | false;
  /**
   * Minimum pulse duration (ms) for discrete button taps (`survey`, `flyToggle`, `jump`)
   * so fast taps (< 16.7 ms) are not missed between 60 Hz sim ticks. Default 25 ms; 0 disables.
   */
  tapLatchMs?: number;
  /** Unlocked mouse and pen drag-to-look, or false (the M1 behaviour). Default: on. */
  dragLook?: DragLookOptions | false;
  /** Touch: left thumb moves, right thumb looks; or false. Default: on. */
  touch?: TouchOptions | false;
  /** Keyboard look speed in lookAccum px/s while lookUp/Down/Left/Right are held. Default: 900. */
  keyLookSpeed?: number;
}

export interface InputHandle {
  /** Replace the bindings. Releases everything held, since held keys may now mean something else. */
  setBindings(b: Bindings): void;
  /**
   * Shift fly speed by `notches` wheel steps (positive speeds up, negative slows down) and
   * immediately publish the snapshot. No-op when stopped, zero, or non-finite.
   */
  adjustSpeed(notches: number): void;
  /** Remove every listener, release everything and publish the empty button state. */
  stop(): void;
  /**
   * Read the gamepads once and publish any change. Runs by itself every frame while a pad
   * is connected unless `gamepad.autoPoll` is false; call it from your own loop then.
   */
  pollGamepads(timeMs?: number): void;
  /** Press or release a discrete virtual action (e.g. from touch UI buttons). */
  setVirtualAction(action: VirtualAction, down: boolean, timeMs?: number): void;
  /** True while pointer lock, unlocked drag-to-look, or a touch look gesture is active. */
  isLooking(): boolean;
  /** Subscribe to transitions in `isLooking()` (for the aim reticle). Returns unsubscribe. */
  onLookingChange(listener: (looking: boolean) => void): () => void;
  /**
   * Subscribe to the floating move stick: called when a left-thumb touch starts, moves and
   * ends, with one reused state object (read it, do not keep it). Returns unsubscribe.
   */
  onTouchStick(listener: (stick: Readonly<TouchStickState>) => void): () => void;
}

const IDX = {
  fwd: ACTIONS.indexOf('moveForward'),
  back: ACTIONS.indexOf('moveBack'),
  left: ACTIONS.indexOf('moveLeft'),
  right: ACTIONS.indexOf('moveRight'),
  release: ACTIONS.indexOf('releasePointer'),
  speedUp: ACTIONS.indexOf('speedUp'),
  speedDown: ACTIONS.indexOf('speedDown'),
  lookUp: ACTIONS.indexOf('lookUp'),
  lookDown: ACTIONS.indexOf('lookDown'),
  lookLeft: ACTIONS.indexOf('lookLeft'),
  lookRight: ACTIONS.indexOf('lookRight'),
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
  const doc = target.ownerDocument;
  const win = doc.defaultView ?? window;

  let map = compileBindings(opts.bindings);
  /** Codes currently down. A code counts once however many times keydown repeats. */
  const held = new Set<string>();
  /** How many held codes drive each action. */
  const counts = new Int32Array(ACTIONS.length);
  let locked = doc.pointerLockElement === target;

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

  // Unlocked drag-to-look (mouse and pen). One press at a time, plain scalars.
  const drag = opts.dragLook === false ? null : (opts.dragLook ?? {});
  const dragOn = drag !== null && (drag.enabled ?? true);
  const dragThreshold = drag?.thresholdPx ?? 4;
  const dragSens = drag?.sensitivity ?? 1;
  let dragId = -1;
  let dragStartX = 0;
  let dragStartY = 0;
  let dragLastX = 0;
  let dragLastY = 0;
  let dragging = false;

  // Touch: one move thumb (left half) and one look thumb (right half), tracked by pointerId.
  const touch = opts.touch === false ? null : (opts.touch ?? {});
  const touchOn = touch !== null && (touch.enabled ?? true);
  const stickRadius = touch?.stickRadiusPx ?? 56;
  const touchDeadZone = touch?.deadZone ?? 0.15;
  const touchLookScale = touch?.lookScale ?? 1.4;
  let leftId = -1;
  let rightId = -1;
  let rightLastX = 0;
  let rightLastY = 0;
  let touchMoveX = 0;
  let touchMoveY = 0;
  const stick: TouchStickState = {
    active: false,
    originX: 0,
    originY: 0,
    x: 0,
    y: 0,
    radiusPx: stickRadius,
  };
  const stickListeners = new Set<(s: Readonly<TouchStickState>) => void>();
  const prevTouchAction = target.style.touchAction;
  if (touchOn) target.style.touchAction = 'none';

  // Looking state, for the reticle.
  let lookingNow = locked;
  const lookingListeners = new Set<(looking: boolean) => void>();

  // Keyboard look: integrated on animation frames only while a look key is held.
  const keyLookSpeed = opts.keyLookSpeed ?? 900;
  let keyLookRaf = 0;
  let keyLookLastMs = -1;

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

  function isLookingNow(): boolean {
    return locked || dragging || rightId !== -1;
  }

  function syncLooking(): void {
    const now = isLookingNow();
    if (now === lookingNow) return;
    lookingNow = now;
    for (const fn of lookingListeners) fn(now);
  }

  function emitStick(): void {
    for (const fn of stickListeners) fn(stick);
  }

  const anyKeyLook = (): boolean =>
    down(IDX.lookUp) || down(IDX.lookDown) || down(IDX.lookLeft) || down(IDX.lookRight);

  function keyLookFrame(t: number): void {
    keyLookRaf = 0;
    if (stopped || !anyKeyLook()) {
      keyLookLastMs = -1;
      return;
    }
    const dt = keyLookLastMs < 0 ? 0 : Math.min(0.1, Math.max(0, (t - keyLookLastMs) / 1000));
    keyLookLastMs = t;
    if (dt > 0) {
      const x = (down(IDX.lookRight) ? 1 : 0) - (down(IDX.lookLeft) ? 1 : 0);
      const y = (down(IDX.lookDown) ? 1 : 0) - (down(IDX.lookUp) ? 1 : 0);
      if (x !== 0 || y !== 0) {
        state.lookAccumX += x * keyLookSpeed * dt;
        state.lookAccumY += y * keyLookSpeed * dt;
        publish(performance.now());
      }
    }
    keyLookRaf = win.requestAnimationFrame(keyLookFrame);
  }

  function startKeyLook(): void {
    if (stopped || keyLookRaf !== 0 || !anyKeyLook()) return;
    keyLookLastMs = -1;
    keyLookRaf = win.requestAnimationFrame(keyLookFrame);
  }

  function publish(timeMs: number, nowMs?: number): void {
    let buttons = locked ? INPUT_BUTTONS.pointerLocked : 0;
    for (let i = 0; i < BITS.length; i++) if (down(i)) buttons |= BITS[i] ?? 0;
    if (latch.hasActive()) buttons = latch.apply(buttons, down, nowMs ?? performance.now());
    state.buttons = buttons;
    state.moveX = clamp1(
      (down(IDX.right) ? 1 : 0) - (down(IDX.left) ? 1 : 0) + padMoveX + touchMoveX,
    );
    state.moveY = clamp1(
      (down(IDX.fwd) ? 1 : 0) - (down(IDX.back) ? 1 : 0) + padMoveY + touchMoveY,
    );
    state.timeMs = timeMs;
    writeInput(views, state);
    onPublish?.();
  }

  /**
   * Returns true if the code is bound (so the caller may suppress the browser default).
   * `clockMs` overrides the processing clock for hold-duration measurement (used by `pollGamepads`).
   */
  function press(code: string, timeMs: number, pub = true, clockMs?: number): boolean {
    const actions = map.get(code);
    if (!actions) return false;
    if (held.has(code)) return true;
    held.add(code);
    let now: number | undefined;
    for (const a of actions) {
      const prev = counts[a] ?? 0;
      counts[a] = prev + 1;
      const bit = BITS[a] ?? 0;
      if (prev === 0 && (bit & DISCRETE_BUTTON_MASK) !== 0) {
        if (now === undefined) now = performance.now();
        latch.onPress(a, bit, clockMs ?? now, now);
      }
      if (a === IDX.release && locked) doc.exitPointerLock();
      else if (a === IDX.speedUp) state.wheelAccum += SPEED_STEP;
      else if (a === IDX.speedDown) state.wheelAccum -= SPEED_STEP;
    }
    if (latchTimer !== 0) scheduleLatch(now ?? performance.now());
    if (pub) publish(timeMs, now);
    startKeyLook();
    return true;
  }

  function release(code: string, timeMs: number, pub = true, clockMs?: number): boolean {
    const actions = map.get(code);
    if (!actions) return false;
    if (!held.delete(code)) return true;
    let latched = false;
    let now: number | undefined;
    for (const a of actions) {
      const next = (counts[a] ?? 0) - 1;
      counts[a] = next;
      const bit = BITS[a] ?? 0;
      if (next === 0 && (bit & DISCRETE_BUTTON_MASK) !== 0) {
        if (now === undefined) now = performance.now();
        if (latch.onRelease(a, bit, clockMs ?? now, now)) latched = true;
      }
    }
    if (latched && now !== undefined) scheduleLatch(now);
    if (pub) publish(timeMs, now);
    return true;
  }

  function releaseAll(timeMs: number): void {
    held.clear();
    counts.fill(0);
    clearLatchTimer();
    latch.reset();
    // Pad buttons still down are pressed again at the next poll; sticks are re-read there too.
    padMask = 0;
    padMoveX = 0;
    padMoveY = 0;
    lastPollMs = -1;
    wheel.reset();
    endDrag();
    endLeft();
    endRight();
    publish(timeMs);
  }

  function releaseCapture(id: number): void {
    try {
      if (target.hasPointerCapture?.(id)) target.releasePointerCapture(id);
    } catch {
      // The pointer may already be gone.
    }
  }

  function capture(id: number): void {
    try {
      target.setPointerCapture?.(id);
    } catch {
      // Synthetic or already-ended pointers cannot be captured; tracking by id still works.
    }
  }

  function endDrag(): void {
    if (dragId === -1) return;
    const id = dragId;
    dragId = -1;
    dragging = false;
    releaseCapture(id);
    syncLooking();
  }

  function endLeft(): void {
    if (leftId === -1) return;
    const id = leftId;
    leftId = -1;
    touchMoveX = 0;
    touchMoveY = 0;
    stick.active = false;
    releaseCapture(id);
    emitStick();
  }

  function endRight(): void {
    if (rightId === -1) return;
    const id = rightId;
    rightId = -1;
    releaseCapture(id);
    syncLooking();
  }

  /** Moves the floating stick to the thumb and writes the shaped move axes. */
  function updateStick(x: number, y: number): void {
    let dx = x - stick.originX;
    let dy = y - stick.originY;
    const d = Math.hypot(dx, dy);
    if (d > stickRadius) {
      // The stick follows a thumb that runs past its edge, so turning back answers at once.
      const k = (d - stickRadius) / d;
      stick.originX += dx * k;
      stick.originY += dy * k;
      dx = x - stick.originX;
      dy = y - stick.originY;
    }
    stick.x = x;
    stick.y = y;
    shapeStick(dx / stickRadius, dy / stickRadius, touchDeadZone, 1, stickOut);
    touchMoveX = stickOut.x;
    // Screen up is negative y; forward is +1 in the snapshot.
    touchMoveY = stickOut.y === 0 ? 0 : -stickOut.y;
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
    if (e.repeat) {
      const actions = map.get(e.code);
      if (!actions) return;
      // Holding a speed key ramps across fly-speed decades; other repeats only suppress scrolling.
      let speedDelta = 0;
      for (const a of actions) {
        if (a === IDX.speedUp) speedDelta += SPEED_STEP;
        else if (a === IDX.speedDown) speedDelta -= SPEED_STEP;
      }
      if (speedDelta !== 0) {
        state.wheelAccum += speedDelta;
        publish(e.timeStamp);
      }
      e.preventDefault();
      return;
    }
    if (press(e.code, e.timeStamp)) e.preventDefault();
  };
  const onKeyUp = (e: KeyboardEvent): void => {
    // Key-ups are honoured even in text fields, so a key pressed before focus moved is not stuck.
    if (release(e.code, e.timeStamp) && !isEditable(e.target)) e.preventDefault();
  };
  const onMouseDown = (e: MouseEvent): void => {
    if (isEditable(e.target)) return;
    // The click that takes the lock is only for that: it must not also fire, say, survey.
    if (lockOnClick && !locked) {
      // With drag-to-look the lock waits for pointerup, so a drag can look instead.
      if (!dragOn) requestLock();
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
  const onPointerDown = (e: PointerEvent): void => {
    if (isEditable(e.target)) return;
    if (e.pointerType === 'touch') {
      if (!touchOn) return;
      // No compatibility mouse events: a tap must not ask for pointer lock or press Mouse0.
      e.preventDefault();
      const rect = target.getBoundingClientRect();
      const left = e.clientX - rect.left < rect.width * 0.5;
      if (left && leftId === -1) {
        leftId = e.pointerId;
        stick.active = true;
        stick.originX = e.clientX;
        stick.originY = e.clientY;
        stick.x = stick.originX;
        stick.y = stick.originY;
        touchMoveX = 0;
        touchMoveY = 0;
        capture(e.pointerId);
        emitStick();
      } else if (!left && rightId === -1) {
        rightId = e.pointerId;
        rightLastX = e.clientX;
        rightLastY = e.clientY;
        capture(e.pointerId);
        syncLooking();
      }
      return;
    }
    if (!dragOn || locked || e.button !== 0) return;
    // A press whose release landed outside the target (no capture yet) is dropped here.
    if (dragId !== -1) endDrag();
    dragId = e.pointerId;
    dragStartX = dragLastX = e.clientX;
    dragStartY = dragLastY = e.clientY;
    dragging = false;
  };
  const onPointerMove = (e: PointerEvent): void => {
    const id = e.pointerId;
    if (id === leftId) {
      updateStick(e.clientX, e.clientY);
      publish(e.timeStamp);
      emitStick();
      return;
    }
    if (id === rightId) {
      const dx = e.clientX - rightLastX;
      const dy = e.clientY - rightLastY;
      rightLastX = e.clientX;
      rightLastY = e.clientY;
      if (dx === 0 && dy === 0) return;
      state.lookAccumX += dx * touchLookScale;
      state.lookAccumY += dy * touchLookScale;
      publish(e.timeStamp);
      return;
    }
    if (id !== dragId || locked) return;
    if (!dragging && (e.buttons & 1) === 0) {
      // The button came up somewhere we did not hear it: a hover must not look.
      endDrag();
      return;
    }
    if (!dragging) {
      if (Math.hypot(e.clientX - dragStartX, e.clientY - dragStartY) <= dragThreshold) return;
      dragging = true;
      capture(id);
      syncLooking();
    }
    const dx = e.clientX - dragLastX;
    const dy = e.clientY - dragLastY;
    dragLastX = e.clientX;
    dragLastY = e.clientY;
    // With lookRequiresLock false, plain pointer movement already looks; do not count it twice.
    if (!lookRequiresLock || (dx === 0 && dy === 0)) return;
    state.lookAccumX += dx * dragSens;
    state.lookAccumY += dy * dragSens;
    publish(e.timeStamp);
  };
  const onPointerUp = (e: PointerEvent): void => {
    const id = e.pointerId;
    if (id === leftId) {
      endLeft();
      publish(e.timeStamp);
      return;
    }
    if (id === rightId) {
      endRight();
      return;
    }
    if (id !== dragId) return;
    const wasDragging = dragging;
    endDrag();
    // A quick click still takes the lock, exactly as in M1.
    if (!wasDragging && lockOnClick && !locked && e.type === 'pointerup') requestLock();
  };
  /** A press released outside the target, before a drag took capture: drop it, no lock. */
  const onWindowPointerEnd = (e: PointerEvent): void => {
    if (e.pointerId === dragId) endDrag();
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
    if (locked) endDrag();
    publish(performance.now());
    syncLooking();
  };
  const onBlur = (): void => releaseAll(performance.now());
  const onVisibility = (): void => {
    if (doc.visibilityState === 'hidden') releaseAll(performance.now());
  };

  /** A lock request can still be pending at stop(); if it lands afterwards, give it back. */
  const dropIfStopped = (): void => {
    if (stopped && doc.pointerLockElement === target) doc.exitPointerLock();
  };

  function requestLock(): void {
    // unadjustedMovement gives raw mouse input (no OS acceleration) where supported (26).
    // Some platforms reject it; fall back to a plain lock, unless stopped meanwhile.
    // Where locking is not offered at all (iOS Safari, some embeds), drag-to-look still works.
    if (typeof target.requestPointerLock !== 'function') return;
    let p: Promise<void> | undefined;
    try {
      p = target.requestPointerLock({ unadjustedMovement: true }) as Promise<void> | undefined;
    } catch {
      p = Promise.reject();
    }
    p?.then(dropIfStopped, () => {
      if (stopped) return;
      try {
        (target.requestPointerLock() as Promise<void> | undefined)?.then(dropIfStopped, () => {});
      } catch {
        // Refused: drag-to-look keeps working.
      }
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
  const pointerOn = dragOn || touchOn;
  if (pointerOn) {
    target.addEventListener('pointerdown', onPointerDown);
    target.addEventListener('pointermove', onPointerMove);
    target.addEventListener('pointerup', onPointerUp);
    target.addEventListener('pointercancel', onPointerUp);
    target.addEventListener('lostpointercapture', onPointerUp);
    win.addEventListener('pointerup', onWindowPointerEnd);
    win.addEventListener('pointercancel', onWindowPointerEnd);
  }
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
    setVirtualAction(action: VirtualAction, isDown: boolean, timeMs = performance.now()): void {
      if (stopped) return;
      const code = VIRTUAL_CODES[action];
      if (!code) return;
      if (isDown) press(code, timeMs);
      else release(code, timeMs);
    },
    isLooking: isLookingNow,
    onLookingChange(listener) {
      lookingListeners.add(listener);
      return () => {
        lookingListeners.delete(listener);
      };
    },
    onTouchStick(listener) {
      stickListeners.add(listener);
      return () => {
        stickListeners.delete(listener);
      };
    },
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
      if (pointerOn) {
        target.removeEventListener('pointerdown', onPointerDown);
        target.removeEventListener('pointermove', onPointerMove);
        target.removeEventListener('pointerup', onPointerUp);
        target.removeEventListener('pointercancel', onPointerUp);
        target.removeEventListener('lostpointercapture', onPointerUp);
        win.removeEventListener('pointerup', onWindowPointerEnd);
        win.removeEventListener('pointercancel', onWindowPointerEnd);
      }
      if (touchOn) target.style.touchAction = prevTouchAction;
      doc.removeEventListener('pointerlockchange', onLockChange);
      win.removeEventListener('blur', onBlur);
      doc.removeEventListener('visibilitychange', onVisibility);
      win.removeEventListener('gamepadconnected', onPadChange);
      win.removeEventListener('gamepaddisconnected', onPadChange);
      if (rafId !== 0) win.cancelAnimationFrame(rafId);
      rafId = 0;
      if (keyLookRaf !== 0) win.cancelAnimationFrame(keyLookRaf);
      keyLookRaf = 0;
      if (doc.pointerLockElement === target) doc.exitPointerLock();
      locked = false;
      releaseAll(performance.now());
      syncLooking();
      lookingListeners.clear();
      stickListeners.clear();
    },
  };
}
