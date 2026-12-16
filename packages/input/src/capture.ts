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
import { type GamepadOptions, PAD, PAD_CODES, shapeStick } from './gamepad.ts';
import { createWheelLimiter } from './wheel.ts';

export interface DragLookOptions {
  /** Enable unlocked mouse/pen drag-to-look without taking pointer lock. Default true. */
  enabled?: boolean;
  /** Movement in CSS px before a primary press becomes a drag instead of a lock click. Default 4. */
  thresholdPx?: number;
  /** Multiplier applied to clientX/clientY drag deltas into lookAccum. Default 1. */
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
  /**
   * Normalized left-stick deflection threshold (`0..1`) beyond which touch movement
   * automatically engages sprint (`INPUT_BUTTONS.run`). Default: `0.85`. Set `0` or `>= 1` to disable.
   */
  autoSprintThreshold?: number;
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
  /** True while the thumb is pushed into the outer auto-sprint ring (`> autoSprintThreshold`). */
  sprinting?: boolean;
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
  /** Touch: left thumb moves, right thumb looks; or false. Default: on. */
  touch?: TouchOptions | false;
  /** Keyboard look speed in lookAccum px/s while lookUp/Down/Left/Right are held. Default: 900. */
  keyLookSpeed?: number;
}

export interface InputHandle {
  /** Replace the bindings. Releases everything held, since held keys may now mean something else. */
  setBindings(b: Bindings): void;
  /**
   * Release every held key, mouse/touch drag, touch stick, virtual button, and gamepad
   * bit without dispatching a synthetic window `blur`. Preserves monotonic look, wheel,
   * and discrete press-counter totals; no-op when stopped.
   */
  releaseAll(timeMs?: number): void;
  /**
   * Shift fly speed by `notches` wheel steps (positive speeds up, negative slows down) and
   * immediately publish the snapshot. No-op when stopped, zero, or non-finite.
   */
  adjustSpeed(notches: number): void;
  /**
   * Add look movement from a source outside this capture (device orientation, design 43):
   * `dx` > 0 turns right and `dy` > 0 looks down, in the same pixels as mouse movement
   * (`LOOK_RAD_PER_PX` radians each). Publishes at once. No-op when stopped or not finite.
   */
  addLook(dx: number, dy: number, timeMs?: number): void;
  /**
   * Set the move axes held by a source outside this capture (a flight stick, design 47):
   * `x` > 0 is right and `y` > 0 is forward, each -1..1. The value stays until set again,
   * so pass 0, 0 to let go. It adds to the keyboard, pad and touch move and the sum is
   * clamped to -1..1, so two sources pushing the same way do not double. Publishes when
   * the value changes. No-op when stopped or not finite.
   */
  setExternalMove(x: number, y: number, timeMs?: number): void;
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
  run: ACTIONS.indexOf('run'),
  flyToggle: ACTIONS.indexOf('flyToggle'),
  survey: ACTIONS.indexOf('survey'),
  release: ACTIONS.indexOf('releasePointer'),
  speedUp: ACTIONS.indexOf('speedUp'),
  speedDown: ACTIONS.indexOf('speedDown'),
  toggleLock: ACTIONS.indexOf('togglePointerLock'),
  holdRelease: ACTIONS.indexOf('holdReleasePointer'),
  lookUp: ACTIONS.indexOf('lookUp'),
  lookDown: ACTIONS.indexOf('lookDown'),
  lookLeft: ACTIONS.indexOf('lookLeft'),
  lookRight: ACTIONS.indexOf('lookRight'),
};
const clamp1 = (v: number): number => Math.min(1, Math.max(-1, v));
const addFinite = (base: number, delta: number): number => {
  if (!Number.isFinite(delta)) return base;
  const sum = base + delta;
  return Number.isFinite(sum) ? sum : base;
};
const nonNegFiniteOr = (v: number | undefined, fallback: number): number =>
  v !== undefined && Number.isFinite(v) && v >= 0 ? v : fallback;
const positiveFiniteOr = (v: number | undefined, fallback: number): number =>
  v !== undefined && Number.isFinite(v) && v > 0 ? v : fallback;
const deadZoneOr = (v: number | undefined, fallback: number): number =>
  v !== undefined && Number.isFinite(v) && v >= 0 && v < 1 ? v : fallback;
const BITS = ACTIONS.map((a) => ACTION_BUTTON_BITS[a]);

interface EditableTargetLike {
  isContentEditable?: unknown;
  tagName?: unknown;
  getAttribute?(name: string): unknown;
}

const EDITABLE_TAGS = new Set(['INPUT', 'TEXTAREA', 'SELECT']);
const EDITABLE_ROLES = new Set(['textbox', 'searchbox', 'combobox']);
const MAX_GAMEPADS = 32;

function isEditable(t: EventTarget | null | undefined): boolean {
  if (!t || typeof t !== 'object') return false;
  const el = t as EditableTargetLike;
  if (el.isContentEditable === true) return true;
  const tag = typeof el.tagName === 'string' ? el.tagName.toUpperCase() : '';
  if (EDITABLE_TAGS.has(tag)) return true;
  if (typeof el.getAttribute === 'function') {
    try {
      const ce = el.getAttribute('contenteditable');
      if (typeof ce === 'string') {
        const norm = ce.trim().toLowerCase();
        if (norm === '' || norm === 'true' || norm === 'plaintext-only') return true;
      }
      const role = el.getAttribute('role');
      if (typeof role === 'string' && EDITABLE_ROLES.has(role.trim().toLowerCase())) return true;
    } catch {
      return false;
    }
  }
  return false;
}

function eventTarget(e: Event): EventTarget | null {
  if (typeof e.composedPath === 'function') {
    try {
      const path = e.composedPath();
      if (Array.isArray(path) && path.length > 0) return path[0] ?? e.target ?? null;
    } catch {
      // Fall through to e.target when composedPath throws on restricted/synthetic events.
    }
  }
  return e.target ?? null;
}

function targetContains(target: HTMLElement, rawTarget: EventTarget | null): boolean {
  if (rawTarget === target) return true;
  if (typeof target.contains !== 'function' || !rawTarget) return false;
  try {
    if (typeof Node !== 'undefined') {
      return rawTarget instanceof Node && target.contains(rawTarget);
    }
    return typeof rawTarget === 'object' && target.contains(rawTarget as Node);
  } catch {
    return false;
  }
}

function padCount(pads: ArrayLike<Gamepad | null> | null | undefined): number {
  if (!pads || typeof pads.length !== 'number' || !Number.isFinite(pads.length)) return 0;
  return Math.min(Math.max(0, Math.floor(pads.length)), MAX_GAMEPADS);
}

function safeCall(fn: () => void): void {
  try {
    fn();
  } catch {
    // Isolate teardown or external callback errors so remaining cleanup finishes.
  }
}

export function startInput(
  target: HTMLElement,
  buffer: SharedArrayBuffer | ArrayBuffer,
  opts: InputOptions,
): InputHandle {
  if (!target || typeof target !== 'object') {
    throw new TypeError('input target must be an element');
  }
  if (
    !buffer ||
    typeof buffer.byteLength !== 'number' ||
    buffer.byteLength < INPUT_SNAPSHOT_BYTES
  ) {
    throw new RangeError(
      `input buffer needs ${INPUT_SNAPSHOT_BYTES} bytes, got ${buffer?.byteLength ?? 0}`,
    );
  }
  const safeOpts = opts && typeof opts === 'object' ? opts : ({} as InputOptions);
  const views = snapshotViews(buffer);
  const state: InputState = emptyInputState();
  const onPublish = typeof safeOpts.onPublish === 'function' ? safeOpts.onPublish : undefined;
  const lockOnClick = safeOpts.lockOnClick ?? true;
  const lookRequiresLock = safeOpts.lookRequiresLock ?? true;
  const dragOpt = safeOpts.dragLook === false ? null : (safeOpts.dragLook ?? {});
  const dragLookEnabled = dragOpt !== null && (dragOpt.enabled ?? true);
  const dragThresholdPx = nonNegFiniteOr(dragOpt?.thresholdPx, 4);
  const dragSensitivity = nonNegFiniteOr(dragOpt?.sensitivity, 1);
  const doc = target.ownerDocument;
  const win = doc?.defaultView ?? (typeof window !== 'undefined' ? window : undefined);
  const isTargetLocked = (): boolean => Boolean(doc && doc.pointerLockElement === target);

  let map = compileBindings(safeOpts.bindings);
  /** Codes currently down. A code counts once however many times keydown repeats. */
  const held = new Set<string>();
  /** How many held codes drive each action. */
  const counts = new Int32Array(ACTIONS.length);
  let locked = isTargetLocked();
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

  const pad = safeOpts.gamepad === false ? null : (safeOpts.gamepad ?? {});
  const deadZone = deadZoneOr(pad?.deadZone, 0.15);
  const lookSpeed = nonNegFiniteOr(pad?.lookSpeed, 1200);
  const lookCurve = positiveFiniteOr(pad?.lookCurve, 2);
  const padSprintToggle = pad?.sprintToggle ?? true;
  const padTriggerThreshold =
    pad?.triggerThreshold !== undefined &&
    Number.isFinite(pad.triggerThreshold) &&
    pad.triggerThreshold > 0 &&
    pad.triggerThreshold <= 1
      ? pad.triggerThreshold
      : 0.35;
  const PAD_SPRINT_NEUTRAL_RELEASE_MS = 300;
  const nav = win?.navigator;
  const getGamepads =
    typeof pad?.getGamepads === 'function'
      ? pad.getGamepads
      : () => (typeof nav?.getGamepads === 'function' ? nav.getGamepads() : ([] as Gamepad[]));
  const readGamepads = (): ArrayLike<Gamepad | null> => {
    try {
      return getGamepads() ?? [];
    } catch {
      return [];
    }
  };
  /** Left stick after shaping, added to the keyboard axes. */
  let extMoveX = 0;
  let extMoveY = 0;
  let padMoveX = 0;
  let padMoveY = 0;
  /** Pad buttons down at the last poll, one bit per standard index. */
  let padMask = 0;
  let padSprintLatched = false;
  let padNeutralSinceMs = -1;
  let lastPollMs = -1;
  const stickOut = { x: 0, y: 0 };
  const wheel = createWheelLimiter();
  let stopped = false;

  // Touch: one move thumb (left half) and one look thumb (right half), tracked by pointerId.
  const touch = safeOpts.touch === false ? null : (safeOpts.touch ?? {});
  const touchOn = touch !== null && (touch.enabled ?? true);
  const stickRadius =
    touch?.stickRadiusPx !== undefined && Number.isFinite(touch.stickRadiusPx)
      ? Math.max(1, touch.stickRadiusPx)
      : 56;
  const touchDeadZone = deadZoneOr(touch?.deadZone, 0.15);
  const touchLookScale = nonNegFiniteOr(touch?.lookScale, 1.4);
  const touchAutoSprintThreshold =
    touch?.autoSprintThreshold !== undefined && Number.isFinite(touch.autoSprintThreshold)
      ? touch.autoSprintThreshold
      : 0.85;
  let leftId = -1;
  let rightId = -1;
  let rightLastX = 0;
  let rightLastY = 0;
  let touchMoveX = 0;
  let touchMoveY = 0;
  let touchAutoSprinting = false;
  const stick: TouchStickState = {
    active: false,
    originX: 0,
    originY: 0,
    x: 0,
    y: 0,
    radiusPx: stickRadius,
    sprinting: false,
  };
  const stickListeners = new Set<(s: Readonly<TouchStickState>) => void>();
  const prevTouchAction = target.style?.touchAction ?? '';
  if (touchOn && target.style) target.style.touchAction = 'none';

  // Looking state, for the reticle.
  let lookingNow = locked;
  const lookingListeners = new Set<(looking: boolean) => void>();

  // Keyboard look: integrated on animation frames only while a look key is held.
  const keyLookSpeed = nonNegFiniteOr(safeOpts.keyLookSpeed, 900);
  let keyLookRaf = 0;
  let keyLookLastMs = -1;

  const down = (i: number): boolean => (counts[i] ?? 0) > 0;
  const hasOpenDialog = (): boolean => {
    if (typeof doc?.querySelector !== 'function') return false;
    try {
      return doc.querySelector('dialog[open], [aria-modal="true"]:not([hidden])') !== null;
    } catch {
      return false;
    }
  };
  const scheduleFrame = (cb: FrameRequestCallback): number => {
    if (typeof win?.requestAnimationFrame !== 'function') return 0;
    try {
      const id = win.requestAnimationFrame(cb);
      return typeof id === 'number' && Number.isFinite(id) ? id : 0;
    } catch {
      return 0;
    }
  };
  const cancelFrame = (id: number): void => {
    if (id !== 0 && typeof win?.cancelAnimationFrame === 'function') {
      safeCall(() => win.cancelAnimationFrame(id));
    }
  };

  function isLookingNow(): boolean {
    return locked || dragging || rightId !== -1;
  }

  function syncLooking(): void {
    const now = isLookingNow();
    if (now === lookingNow) return;
    lookingNow = now;
    for (const fn of [...lookingListeners]) {
      safeCall(() => fn(now));
    }
  }

  function emitStick(): void {
    for (const fn of [...stickListeners]) {
      safeCall(() => fn(stick));
    }
  }

  const anyKeyLook = (): boolean =>
    down(IDX.lookUp) || down(IDX.lookDown) || down(IDX.lookLeft) || down(IDX.lookRight);

  function keyLookFrame(t: number): void {
    keyLookRaf = 0;
    if (stopped || !anyKeyLook()) {
      keyLookLastMs = -1;
      return;
    }
    if (!Number.isFinite(t)) {
      keyLookRaf = scheduleFrame(keyLookFrame);
      return;
    }
    const dt = keyLookLastMs < 0 ? 0 : Math.min(0.1, Math.max(0, (t - keyLookLastMs) / 1000));
    keyLookLastMs = t;
    if (dt > 0) {
      const x = (down(IDX.lookRight) ? 1 : 0) - (down(IDX.lookLeft) ? 1 : 0);
      const y = (down(IDX.lookDown) ? 1 : 0) - (down(IDX.lookUp) ? 1 : 0);
      if (x !== 0 || y !== 0) {
        state.lookAccumX = addFinite(state.lookAccumX, x * keyLookSpeed * dt);
        state.lookAccumY = addFinite(state.lookAccumY, y * keyLookSpeed * dt);
        publish(performance.now());
      }
    }
    if (!stopped && anyKeyLook()) {
      keyLookRaf = scheduleFrame(keyLookFrame);
    } else {
      keyLookLastMs = -1;
    }
  }

  function startKeyLook(): void {
    if (stopped || keyLookRaf !== 0 || !anyKeyLook()) return;
    keyLookLastMs = -1;
    keyLookRaf = scheduleFrame(keyLookFrame);
  }

  function publish(timeMs: number): void {
    let buttons = locked ? INPUT_BUTTONS.pointerLocked : 0;
    for (let i = 0; i < BITS.length; i++) if (down(i)) buttons |= BITS[i] ?? 0;
    if (touchAutoSprinting || padSprintLatched) buttons |= INPUT_BUTTONS.run;
    state.buttons = buttons;
    state.moveX = clamp1(
      (down(IDX.right) ? 1 : 0) - (down(IDX.left) ? 1 : 0) + padMoveX + touchMoveX + extMoveX,
    );
    state.moveY = clamp1(
      (down(IDX.fwd) ? 1 : 0) - (down(IDX.back) ? 1 : 0) + padMoveY + touchMoveY + extMoveY,
    );
    state.timeMs = Number.isFinite(timeMs) ? timeMs : performance.now();
    writeInput(views, state);
    if (onPublish) safeCall(onPublish);
  }

  function exitLock(): void {
    if (typeof doc?.exitPointerLock !== 'function') return;
    try {
      void Promise.resolve(doc.exitPointerLock()).catch(() => {});
    } catch {
      // Restricted frames or already-unlocked documents may throw synchronously.
    }
  }

  function clearDrag(releaseCaptureId?: number): void {
    const id = releaseCaptureId ?? dragPointerId;
    dragPointerId = -1;
    dragging = false;
    releaseCapture(id);
    syncLooking();
  }

  function releaseCapture(id: number): void {
    if (id !== -1 && typeof target.hasPointerCapture === 'function') {
      try {
        if (target.hasPointerCapture(id)) target.releasePointerCapture(id);
      } catch {
        // Ignore if the browser already released capture.
      }
    }
  }

  function capture(id: number): void {
    if (typeof target.setPointerCapture !== 'function') return;
    try {
      target.setPointerCapture(id);
    } catch {
      // Synthetic or already-ended pointers cannot be captured; tracking by id still works.
    }
  }

  function endLeft(): void {
    if (leftId === -1) return;
    const id = leftId;
    leftId = -1;
    touchMoveX = 0;
    touchMoveY = 0;
    touchAutoSprinting = false;
    stick.active = false;
    stick.sprinting = false;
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
    if (!Number.isFinite(dx) || !Number.isFinite(dy) || !Number.isFinite(d)) {
      stick.originX = x;
      stick.originY = y;
      stick.x = x;
      stick.y = y;
      touchMoveX = 0;
      touchMoveY = 0;
      touchAutoSprinting = false;
      stick.sprinting = false;
      return;
    }
    const rawNorm = d / stickRadius;
    touchAutoSprinting =
      touchAutoSprintThreshold > 0 &&
      touchAutoSprintThreshold < 1 &&
      rawNorm > touchAutoSprintThreshold;
    stick.sprinting = touchAutoSprinting;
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

  /** Returns true if the code was actively handled (so the caller may suppress the browser default). */
  function press(code: string, timeMs: number, pub = true, suppressToggle = false): boolean {
    const actions = map.get(code);
    if (!actions) return false;
    if (held.has(code)) return true;
    let handled = false;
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
      // Modifier chords (e.g. Shift+F Flag Hub, Shift+E Ecology, Ctrl+F browser Find) must pass
      // through unconsumed rather than firing one-shot fly/survey toggles or calling preventDefault (#2001).
      if ((a === IDX.flyToggle || a === IDX.survey) && suppressToggle) continue;
      const prev = counts[a] ?? 0;
      counts[a] = prev + 1;
      if (prev === 0) {
        const bit = BITS[a] ?? 0;
        if (bit === INPUT_BUTTONS.jump) state.jumpPresses = (state.jumpPresses + 1) >>> 0;
        else if (bit === INPUT_BUTTONS.flyToggle) {
          state.flyTogglePresses = (state.flyTogglePresses + 1) >>> 0;
        } else if (bit === INPUT_BUTTONS.survey) {
          state.surveyPresses = (state.surveyPresses + 1) >>> 0;
        }
      }
      handled = true;
      if (a === IDX.release) {
        canTabRelock = false;
        releasedByAlt = false;
        if (locked) exitLock();
      } else if (a === IDX.speedUp) state.wheelAccum = addFinite(state.wheelAccum, SPEED_STEP);
      else if (a === IDX.speedDown) state.wheelAccum = addFinite(state.wheelAccum, -SPEED_STEP);
    }
    if (!handled) return false;
    held.add(code);
    if (pub) publish(timeMs);
    startKeyLook();
    return true;
  }

  function release(code: string, timeMs: number, pub = true): boolean {
    const actions = map.get(code);
    if (!actions) return false;
    if (!held.delete(code)) return false;
    let handled = false;
    for (const a of actions) {
      const prev = counts[a] ?? 0;
      if (prev === 0) continue;
      const next = prev - 1;
      counts[a] = next;
      if (a === IDX.holdRelease) {
        if (next === 0 && releasedByAlt) {
          releasedByAlt = false;
          handled = true;
          if (
            !stopped &&
            !locked &&
            lockOnClick &&
            !isEditable(doc?.activeElement) &&
            !hasOpenDialog()
          ) {
            requestLock();
          }
        }
      } else if (a === IDX.toggleLock) {
        if (locked || canTabRelock) handled = true;
      } else {
        handled = true;
      }
    }
    if (pub && handled) publish(timeMs);
    return handled;
  }

  const isNonKeyboardCode = (code: string): boolean =>
    code.startsWith('Mouse') || code.startsWith('Pad') || code.startsWith('Virtual');

  function releaseKeyboardKeys(timeMs: number): void {
    if (held.size === 0) return;
    releasedByAlt = false;
    let changed = false;
    for (const code of held) {
      if (isNonKeyboardCode(code)) continue;
      if (release(code, timeMs, false)) changed = true;
    }
    if (changed) {
      if (!anyKeyLook() && keyLookRaf !== 0) {
        const id = keyLookRaf;
        keyLookRaf = 0;
        cancelFrame(id);
        keyLookLastMs = -1;
      }
      publish(timeMs);
    }
  }

  function releaseAll(timeMs: number): void {
    held.clear();
    counts.fill(0);
    if (keyLookRaf !== 0) {
      const id = keyLookRaf;
      keyLookRaf = 0;
      cancelFrame(id);
    }
    keyLookLastMs = -1;
    clearDrag();
    canTabRelock = false;
    releasedByAlt = false;
    // Pad buttons still down are pressed again at the next poll; sticks are re-read there too.
    padMask = 0;
    padMoveX = 0;
    padMoveY = 0;
    // The outside source sets its move again on its next reading.
    extMoveX = 0;
    extMoveY = 0;
    padSprintLatched = false;
    padNeutralSinceMs = -1;
    lastPollMs = -1;
    touchAutoSprinting = false;
    stick.sprinting = false;
    endLeft();
    endRight();
    wheel.reset();
    publish(timeMs);
  }

  function pollGamepads(timeMs = performance.now()): void {
    if (!pad || stopped) return;
    if (hasOpenDialog() || doc?.visibilityState === 'hidden') {
      let changed = false;
      if (padMoveX !== 0 || padMoveY !== 0) {
        padMoveX = 0;
        padMoveY = 0;
        changed = true;
      }
      if (padMask !== 0) {
        const t = Number.isFinite(timeMs) ? timeMs : performance.now();
        for (let j = 0; j < 32; j++) {
          if (!(padMask & (1 << j))) continue;
          release(PAD_CODES[j] ?? '', t, false);
        }
        padMask = 0;
        changed = true;
      }
      if (padSprintLatched) {
        padSprintLatched = false;
        changed = true;
      }
      padNeutralSinceMs = -1;
      lastPollMs = -1;
      if (changed) publish(Number.isFinite(timeMs) ? timeMs : performance.now());
      return;
    }
    const pads = readGamepads();
    const numPads = padCount(pads);
    let mask = 0;
    let lx = 0;
    let ly = 0;
    let rx = 0;
    let ry = 0;
    let any = false;
    for (let i = 0; i < numPads; i++) {
      let p: Gamepad | null | undefined;
      try {
        p = pads[i];
        // Only the standard mapping has known button and axis positions (26).
        if (!p?.connected || p.mapping !== 'standard') continue;
      } catch {
        continue;
      }
      any = true;
      const b = p.buttons;
      if (b && typeof b.length === 'number' && Number.isFinite(b.length)) {
        const bLen = Math.min(Math.max(0, Math.floor(b.length)), 32);
        for (let j = 0; j < bLen; j++) {
          const btn = b[j];
          if (!btn) continue;
          const analogTrigger =
            (j === PAD.lt || j === PAD.rt) &&
            typeof btn.value === 'number' &&
            Number.isFinite(btn.value) &&
            btn.value >= padTriggerThreshold;
          if (btn.pressed || analogTrigger) mask |= 1 << j;
        }
      }
      // Several pads add up, so a second pad or a handheld's built-in one both work.
      const a = p.axes;
      if (a && typeof a.length === 'number' && Number.isFinite(a.length)) {
        const a0 = a[0];
        const a1 = a[1];
        const a2 = a[2];
        const a3 = a[3];
        if (a0 !== undefined && Number.isFinite(a0)) lx += a0;
        if (a1 !== undefined && Number.isFinite(a1)) ly += a1;
        if (a2 !== undefined && Number.isFinite(a2)) rx += a2;
        if (a3 !== undefined && Number.isFinite(a3)) ry += a3;
      }
    }
    const validTime = Number.isFinite(timeMs);
    const dt =
      lastPollMs < 0 || !validTime ? 0 : Math.min(0.1, Math.max(0, (timeMs - lastPollMs) / 1000));
    if (validTime) lastPollMs = any ? timeMs : -1;
    else if (!any) lastPollMs = -1;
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
      state.lookAccumX = addFinite(state.lookAccumX, stickOut.x * lookSpeed * dt);
      state.lookAccumY = addFinite(state.lookAccumY, stickOut.y * lookSpeed * dt);
      changed = true;
    }
    const nowT = validTime ? timeMs : performance.now();
    const diff = mask ^ padMask;
    const l3Actions = map.get(PAD_CODES[PAD.leftStick] ?? '');
    const l3IsRunToggle = padSprintToggle && l3Actions?.length === 1 && l3Actions[0] === IDX.run;
    if (diff !== 0) {
      for (let j = 0; j < 32; j++) {
        const bit = 1 << j;
        if (!(diff & bit)) continue;
        if (j === PAD.leftStick && l3IsRunToggle) {
          if (mask & bit) {
            padSprintLatched = !padSprintLatched;
            padNeutralSinceMs = padSprintLatched && padMoveX === 0 && padMoveY === 0 ? nowT : -1;
            changed = true;
          }
          continue;
        }
        const code = PAD_CODES[j] ?? '';
        if (mask & bit) press(code, nowT, false);
        else release(code, nowT, false);
      }
      padMask = mask;
      changed = true;
    }
    if (!any && padSprintLatched) {
      padSprintLatched = false;
      padNeutralSinceMs = -1;
      changed = true;
    } else if (padSprintLatched) {
      if (padMoveX === 0 && padMoveY === 0) {
        if (padNeutralSinceMs < 0 || nowT < padNeutralSinceMs) padNeutralSinceMs = nowT;
        else if (nowT - padNeutralSinceMs >= PAD_SPRINT_NEUTRAL_RELEASE_MS) {
          padSprintLatched = false;
          padNeutralSinceMs = -1;
          changed = true;
        }
      } else {
        padNeutralSinceMs = -1;
      }
    }
    if (changed) publish(nowT);
  }

  // Poll on animation frames only while a pad is connected, so a page with no pad does
  // no gamepad work at all.
  let rafId = 0;
  const autoPoll = pad !== null && (pad.autoPoll ?? true);
  const anyPad = (): boolean => {
    const pads = readGamepads();
    const numPads = padCount(pads);
    for (let i = 0; i < numPads; i++) {
      try {
        if (pads[i]?.connected) return true;
      } catch {
        // Ignore torn-down Gamepad proxy entries.
      }
    }
    return false;
  };
  const frame = (t: number): void => {
    rafId = 0;
    pollGamepads(t);
    if (!stopped && anyPad()) rafId = scheduleFrame(frame);
  };
  const startPolling = (): void => {
    if (autoPoll && !stopped && rafId === 0) rafId = scheduleFrame(frame);
  };
  const onPadChange = (): void => {
    if (anyPad()) startPolling();
    else pollGamepads(); // the last pad went away: release what it held
  };

  const isMetaEvent = (e: KeyboardEvent): boolean =>
    e.key === 'Meta' || e.code === 'MetaLeft' || e.code === 'MetaRight';

  const isAlt = (code: string): boolean => code === 'AltLeft' || code === 'AltRight';
  const isControl = (code: string): boolean => code === 'ControlLeft' || code === 'ControlRight';
  const isAltGraph = (e: KeyboardEvent): boolean =>
    e.key === 'AltGraph' || e.getModifierState?.('AltGraph');

  const onKeyDown = (e: KeyboardEvent): void => {
    if (stopped) return;
    // Let OS/browser Meta (Cmd) shortcuts pass through, and clear held keyboard keys on Meta
    // transitions because macOS suppresses keyup events for keys released while Cmd is held.
    if (e.metaKey || isMetaEvent(e)) {
      releaseKeyboardKeys(e.timeStamp);
      return;
    }
    if (e.isComposing || e.keyCode === 229 || e.defaultPrevented || isEditable(eventTarget(e))) {
      return;
    }
    if (hasOpenDialog()) {
      releaseKeyboardKeys(e.timeStamp);
      clearDrag();
      return;
    }
    if (typeof e.code !== 'string' || e.code.length === 0) return;
    // AltGraph can arrive as right Alt or Ctrl+Alt. Never treat it as pointer release.
    if (isAltGraph(e)) return;
    // Observe standalone Alt (temporary unlock) and Ctrl (crouch) without cancelling
    // the start of a native shortcut. Chords bypass even the speed-repeat path.
    if ((e.ctrlKey && !isControl(e.code)) || (e.altKey && !isAlt(e.code))) return;
    if (isAlt(e.code) || isControl(e.code)) {
      if (!e.repeat && !e.shiftKey) press(e.code, e.timeStamp);
      return;
    }
    const suppressToggle = e.shiftKey;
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
        } else if (a === IDX.flyToggle || a === IDX.survey) {
          if (!suppressToggle) shouldPrevent = true;
        } else {
          shouldPrevent = true;
        }
      }
      if (speedDelta !== 0) {
        state.wheelAccum = addFinite(state.wheelAccum, speedDelta);
        publish(e.timeStamp);
      }
      if (shouldPrevent) e.preventDefault();
      return;
    }
    if (press(e.code, e.timeStamp, true, suppressToggle)) e.preventDefault();
  };
  const onKeyUp = (e: KeyboardEvent): void => {
    if (stopped) return;
    if (isMetaEvent(e)) {
      releaseKeyboardKeys(e.timeStamp);
      return;
    }
    // Release first: focus or modifiers may have changed since the original press.
    if (!release(e.code, e.timeStamp)) return;
    if (e.metaKey || e.ctrlKey || e.altKey || isAltGraph(e) || isAlt(e.code) || isControl(e.code)) {
      return;
    }
    if (!isEditable(eventTarget(e))) e.preventDefault();
  };
  const onDragDown = (e: PointerEvent): void => {
    if (stopped || !dragLookEnabled || locked || dragPointerId !== -1 || hasOpenDialog()) return;
    if (!e.isPrimary || e.button !== 0) return;
    if (e.pointerType !== 'mouse' && e.pointerType !== 'pen') return;
    if (isEditable(eventTarget(e))) return;
    if (!Number.isFinite(e.clientX) || !Number.isFinite(e.clientY)) return;
    dragPointerId = e.pointerId;
    dragStartX = e.clientX;
    dragStartY = e.clientY;
    dragLastX = e.clientX;
    dragLastY = e.clientY;
    dragging = false;
  };
  const onDragMove = (e: PointerEvent): void => {
    if (stopped || e.pointerId !== dragPointerId || locked) return;
    if (hasOpenDialog()) {
      clearDrag(e.pointerId);
      return;
    }
    if (!Number.isFinite(e.clientX) || !Number.isFinite(e.clientY)) return;
    if (!dragging) {
      const totalX = e.clientX - dragStartX;
      const totalY = e.clientY - dragStartY;
      if (Math.hypot(totalX, totalY) < dragThresholdPx) return;
      dragging = true;
      syncLooking();
      capture(e.pointerId);
      dragLastX = e.clientX;
      dragLastY = e.clientY;
      if (totalX !== 0 || totalY !== 0) {
        state.lookAccumX = addFinite(state.lookAccumX, totalX * dragSensitivity);
        state.lookAccumY = addFinite(state.lookAccumY, totalY * dragSensitivity);
        publish(e.timeStamp);
      }
      return;
    }
    const dx = e.clientX - dragLastX;
    const dy = e.clientY - dragLastY;
    if (dx === 0 && dy === 0) return;
    dragLastX = e.clientX;
    dragLastY = e.clientY;
    state.lookAccumX = addFinite(state.lookAccumX, dx * dragSensitivity);
    state.lookAccumY = addFinite(state.lookAccumY, dy * dragSensitivity);
    publish(e.timeStamp);
  };
  const onDragUp = (e: PointerEvent): void => {
    if (stopped || e.pointerId !== dragPointerId) return;
    const wasDragging = dragging;
    clearDrag(e.pointerId);
    if (
      !wasDragging &&
      lockOnClick &&
      !locked &&
      !stopped &&
      !hasOpenDialog() &&
      targetContains(target, eventTarget(e))
    ) {
      requestLock();
    }
  };
  const onDragCancel = (e: PointerEvent): void => {
    if (!stopped && e.pointerId === dragPointerId) clearDrag(e.pointerId);
  };
  const onLostCapture = (e: PointerEvent): void => {
    if (!stopped && e.pointerId === dragPointerId) clearDrag();
  };
  const onTouchDown = (e: PointerEvent): void => {
    if (stopped || e.pointerType !== 'touch' || isEditable(eventTarget(e)) || hasOpenDialog()) {
      return;
    }
    if (!Number.isFinite(e.clientX) || !Number.isFinite(e.clientY)) return;
    // No compatibility mouse events: a tap must not ask for pointer lock or press Mouse0.
    e.preventDefault();
    let rect: { left?: number; width?: number } | undefined;
    if (typeof target.getBoundingClientRect === 'function') {
      try {
        rect = target.getBoundingClientRect();
      } catch {
        rect = undefined;
      }
    }
    const rectLeft = Number.isFinite(rect?.left) ? (rect?.left ?? 0) : 0;
    const rectWidth = Number.isFinite(rect?.width) ? (rect?.width ?? 0) : 0;
    const left = e.clientX - rectLeft < rectWidth * 0.5;
    if (left && leftId === -1) {
      leftId = e.pointerId;
      stick.active = true;
      stick.originX = e.clientX;
      stick.originY = e.clientY;
      stick.x = e.clientX;
      stick.y = e.clientY;
      stick.sprinting = false;
      touchMoveX = 0;
      touchMoveY = 0;
      touchAutoSprinting = false;
      capture(e.pointerId);
      emitStick();
    } else if (!left && rightId === -1) {
      rightId = e.pointerId;
      rightLastX = e.clientX;
      rightLastY = e.clientY;
      capture(e.pointerId);
      syncLooking();
    }
  };
  const onTouchMove = (e: PointerEvent): void => {
    if (stopped) return;
    const id = e.pointerId;
    if (id !== leftId && id !== rightId) return;
    if (hasOpenDialog()) {
      if (id === leftId) {
        endLeft();
        publish(e.timeStamp);
      } else {
        endRight();
      }
      return;
    }
    if (!Number.isFinite(e.clientX) || !Number.isFinite(e.clientY)) return;
    if (id === leftId) {
      updateStick(e.clientX, e.clientY);
      publish(e.timeStamp);
      emitStick();
    } else {
      const dx = e.clientX - rightLastX;
      const dy = e.clientY - rightLastY;
      rightLastX = e.clientX;
      rightLastY = e.clientY;
      if (dx === 0 && dy === 0) return;
      state.lookAccumX = addFinite(state.lookAccumX, dx * touchLookScale);
      state.lookAccumY = addFinite(state.lookAccumY, dy * touchLookScale);
      publish(e.timeStamp);
    }
  };
  const onTouchEnd = (e: PointerEvent): void => {
    if (stopped) return;
    const id = e.pointerId;
    if (id === leftId) {
      endLeft();
      publish(e.timeStamp);
    } else if (id === rightId) endRight();
  };
  const onMouseDown = (e: MouseEvent): void => {
    if (stopped || isEditable(eventTarget(e)) || hasOpenDialog()) return;
    // The click that takes the lock is only for that: it must not also fire, say, survey.
    // When unlocked drag-to-look is on, pointerup takes the lock only if the press did not drag.
    if (lockOnClick && !locked) {
      if (!dragLookEnabled) requestLock();
      return;
    }
    const code = mouseCode(e.button);
    if (code !== '') press(code, e.timeStamp);
  };
  const onMouseUp = (e: MouseEvent): void => {
    if (stopped) return;
    const code = mouseCode(e.button);
    if (code !== '') release(code, e.timeStamp);
  };
  const onMove = (e: PointerEvent): void => {
    if (
      stopped ||
      e.pointerType === 'touch' ||
      dragPointerId !== -1 ||
      (lookRequiresLock && !locked) ||
      hasOpenDialog()
    ) {
      return;
    }
    const dx = e.movementX;
    const dy = e.movementY;
    if (!Number.isFinite(dx) || !Number.isFinite(dy) || (dx === 0 && dy === 0)) return;
    state.lookAccumX = addFinite(state.lookAccumX, dx);
    state.lookAccumY = addFinite(state.lookAccumY, dy);
    publish(e.timeStamp);
  };
  const onWheel = (e: WheelEvent): void => {
    if (stopped || isEditable(eventTarget(e)) || hasOpenDialog()) return;
    // Allow fly-speed wheel steps over the canvas even when unlocked (e.g. after clicking Fly).
    e.preventDefault();
    const delta = wheel.apply(e.deltaY, e.deltaMode, e.timeStamp);
    if (delta === 0) return;
    state.wheelAccum = addFinite(state.wheelAccum, delta);
    publish(e.timeStamp);
  };
  const onContextMenu = (e: Event): void => {
    if (!stopped && locked) e.preventDefault();
  };
  const onLockChange = (): void => {
    if (stopped) return;
    locked = isTargetLocked();
    if (locked) {
      canTabRelock = false;
      releasedByAlt = false;
      clearDrag();
    }
    publish(performance.now());
    syncLooking();
  };
  const onBlur = (): void => {
    if (!stopped) releaseAll(performance.now());
  };
  const onVisibility = (): void => {
    if (!stopped && doc?.visibilityState === 'hidden') releaseAll(performance.now());
  };

  /** A lock request can still be pending when stopped or a dialog opens; if it lands afterwards, give it back. */
  const dropIfBlocked = (): void => {
    if ((stopped || hasOpenDialog()) && isTargetLocked()) exitLock();
  };

  function requestLock(): void {
    if (stopped || hasOpenDialog() || typeof target.requestPointerLock !== 'function') return;
    // unadjustedMovement gives raw mouse input (no OS acceleration) where supported (26).
    // Some platforms reject it; fall back to a plain lock, unless stopped or blocked meanwhile.
    let p: Promise<void> | undefined;
    try {
      p = target.requestPointerLock({ unadjustedMovement: true }) as Promise<void> | undefined;
    } catch {
      p = Promise.reject();
    }
    if (typeof p?.then === 'function') {
      p.then(dropIfBlocked, () => {
        if (stopped || hasOpenDialog()) return;
        try {
          const fallback = target.requestPointerLock() as Promise<void> | undefined;
          if (typeof fallback?.then === 'function') {
            fallback.then(dropIfBlocked, () => {});
          }
        } catch {
          // Refused: drag-to-look keeps working.
        }
      });
    }
  }

  // pointerrawupdate fires for every hardware report, before coalescing into pointermove,
  // so look latency is lowest. Chrome-only today; pointermove elsewhere. Never both.
  const moveEvent = win && 'onpointerrawupdate' in win ? 'pointerrawupdate' : 'pointermove';

  win?.addEventListener('keydown', onKeyDown);
  win?.addEventListener('keyup', onKeyUp);
  if (dragLookEnabled) {
    target.addEventListener('pointerdown', onDragDown);
    win?.addEventListener('pointermove', onDragMove);
    win?.addEventListener('pointerup', onDragUp);
    win?.addEventListener('pointercancel', onDragCancel);
    target.addEventListener('lostpointercapture', onLostCapture);
  }
  if (touchOn) {
    target.addEventListener('pointerdown', onTouchDown);
    win?.addEventListener('pointermove', onTouchMove);
    win?.addEventListener('pointerup', onTouchEnd);
    win?.addEventListener('pointercancel', onTouchEnd);
    target.addEventListener('lostpointercapture', onTouchEnd);
  }
  target.addEventListener('mousedown', onMouseDown);
  win?.addEventListener('mouseup', onMouseUp);
  target.addEventListener(moveEvent, onMove as EventListener);
  target.addEventListener('wheel', onWheel, { passive: false });
  target.addEventListener('contextmenu', onContextMenu);
  doc?.addEventListener('pointerlockchange', onLockChange);
  win?.addEventListener('blur', onBlur);
  doc?.addEventListener('visibilitychange', onVisibility);
  if (pad) {
    win?.addEventListener('gamepadconnected', onPadChange);
    win?.addEventListener('gamepaddisconnected', onPadChange);
  }

  publish(performance.now());
  // A pad connected before we started (Chrome lists it only after its first button press).
  if (pad && anyPad()) startPolling();

  return {
    pollGamepads,
    adjustSpeed(notches: number): void {
      if (stopped || !Number.isFinite(notches) || notches === 0) return;
      const delta = notches * SPEED_STEP;
      const next = state.wheelAccum + delta;
      if (!Number.isFinite(delta) || !Number.isFinite(next)) return;
      state.wheelAccum = next;
      publish(performance.now());
    },
    addLook(dx: number, dy: number, timeMs?: number): void {
      if (stopped || !Number.isFinite(dx) || !Number.isFinite(dy) || (dx === 0 && dy === 0)) return;
      state.lookAccumX = addFinite(state.lookAccumX, dx);
      state.lookAccumY = addFinite(state.lookAccumY, dy);
      publish(timeMs !== undefined && Number.isFinite(timeMs) ? timeMs : performance.now());
    },
    setExternalMove(x: number, y: number, timeMs?: number): void {
      if (stopped || !Number.isFinite(x) || !Number.isFinite(y)) return;
      const nx = clamp1(x);
      const ny = clamp1(y);
      if (nx === extMoveX && ny === extMoveY) return;
      extMoveX = nx;
      extMoveY = ny;
      publish(timeMs !== undefined && Number.isFinite(timeMs) ? timeMs : performance.now());
    },
    requestPointerLock(): void {
      requestLock();
    },
    exitPointerLock(): void {
      if (stopped) return;
      if (locked || isTargetLocked()) {
        canTabRelock = true;
        releasedByAlt = false;
        exitLock();
      }
    },
    setVirtualAction(action: VirtualAction, isDown: boolean, timeMs = performance.now()): void {
      if (stopped || typeof action !== 'string' || !Object.hasOwn(VIRTUAL_CODES, action)) return;
      const code = VIRTUAL_CODES[action];
      if (!code) return;
      if (isDown) press(code, timeMs);
      else release(code, timeMs);
    },
    isLooking: isLookingNow,
    onLookingChange(listener) {
      if (stopped || typeof listener !== 'function') return () => {};
      lookingListeners.add(listener);
      return () => {
        lookingListeners.delete(listener);
      };
    },
    onTouchStick(listener) {
      if (stopped || typeof listener !== 'function') return () => {};
      stickListeners.add(listener);
      return () => {
        stickListeners.delete(listener);
      };
    },
    setBindings(b: Bindings): void {
      if (stopped) return;
      map = compileBindings(b);
      releaseAll(performance.now());
    },
    releaseAll(timeMs = performance.now()): void {
      if (stopped) return;
      releaseAll(timeMs);
    },
    stop(): void {
      if (stopped) return;
      stopped = true;
      const off = (
        src: EventTarget | null | undefined,
        ev: string,
        fn: EventListenerOrEventListenerObject,
      ): void => safeCall(() => src?.removeEventListener(ev, fn));
      off(win, 'keydown', onKeyDown as EventListener);
      off(win, 'keyup', onKeyUp as EventListener);
      if (dragLookEnabled) {
        off(target, 'pointerdown', onDragDown as EventListener);
        off(win, 'pointermove', onDragMove as EventListener);
        off(win, 'pointerup', onDragUp as EventListener);
        off(win, 'pointercancel', onDragCancel as EventListener);
        off(target, 'lostpointercapture', onLostCapture as EventListener);
      }
      if (touchOn) {
        off(target, 'pointerdown', onTouchDown as EventListener);
        off(win, 'pointermove', onTouchMove as EventListener);
        off(win, 'pointerup', onTouchEnd as EventListener);
        off(win, 'pointercancel', onTouchEnd as EventListener);
        off(target, 'lostpointercapture', onTouchEnd as EventListener);
        safeCall(() => {
          if (target.style) target.style.touchAction = prevTouchAction;
        });
      }
      off(target, 'mousedown', onMouseDown as EventListener);
      off(win, 'mouseup', onMouseUp as EventListener);
      off(target, moveEvent, onMove as EventListener);
      off(target, 'wheel', onWheel as EventListener);
      off(target, 'contextmenu', onContextMenu);
      off(doc, 'pointerlockchange', onLockChange);
      off(win, 'blur', onBlur);
      off(doc, 'visibilitychange', onVisibility);
      off(win, 'gamepadconnected', onPadChange);
      off(win, 'gamepaddisconnected', onPadChange);
      if (rafId !== 0) {
        const id = rafId;
        rafId = 0;
        cancelFrame(id);
      }
      if (isTargetLocked()) exitLock();
      locked = false;
      safeCall(() => releaseAll(performance.now()));
      syncLooking();
      lookingListeners.clear();
      stickListeners.clear();
    },
  };
}
