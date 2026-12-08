---
id: input-touch-and-drag-look
title: "Pointer-lock-free drag-to-look, keyboard look, and mobile touch controls"
milestone: M1.5
wave: 6
package: packages/input
owns:
  - packages/input/**
  - packages/ui/src/panels/touch-controls/**
  - packages/ui/src/panels/reticle/**
  - packages/ui/src/types.ts
  - apps/web/src/app.ts
  - apps/web/src/integration/**
depends_on: [input, ui-onboarding-and-privacy, m1-integration]
critical_path: false
size: M
design: [14-threads-and-workers.md, 26-input-and-devices.md, 30-accessibility.md, 31-onboarding.md]
---

## Goal

Make Arcward fully explorable without requiring Pointer Lock or a hardware mouse (tracking
enhancement #213 and design 26 open choice I1 / design 30 accessibility target AC1): add
seamless unlocked drag-to-look for mouse and pen users, dual-zone multitouch movement and
look with coarse-pointer action controls for phones and tablets, and optional keyboard-look
actions for keyboard-only and switch users — all writing directly into the existing 64-byte
`InputSnapshot` with zero per-event heap allocations and zero breaking changes to desktop
Pointer Lock play.

## Consumes

- `INPUT_BUTTONS`, `INPUT_SNAPSHOT_BYTES`, `InputState`, `emptyInputState`, `snapshotViews`,
  and `writeInput` from `@arcward/core` (`packages/core/src/layouts/input-snapshot.ts` — no
  contract changes needed; every feature fits inside `moveX`, `moveY`, `lookAccumX`,
  `lookAccumY`, `wheelAccum`, and `buttons`).
- Existing input capture, bindings, gamepad shaping (`shapeStick`), and trackpad wheel
  limiter (`createWheelLimiter`) in `@arcward/input` (`packages/input/src/{capture,bindings,gamepad,wheel}.ts`).
- Overlay discovery (`import.meta.glob('./panels/*/panel.ts')`), focus boundary
  (`pointerdown`/`mousedown` propagation stop in `packages/ui/src/mount.ts`), and `UiApi`
  (`isAiming?()`) from `@arcward/ui`.
- Boot wiring (`startApp`, `App`, `AppOptions`) in `apps/web/src/app.ts` and feature flag
  loader `apps/web/src/flags/input-touch-and-drag-look.ts` (owned implicitly by this task
  id per `docs/tasks/README.md`).

Note on package layers (`packages/input/AGENTS.md` and `packages/ui/AGENTS.md`): both
`@arcward/input` and `@arcward/ui` are layer 5 and MUST NOT import each other. The
`touch-controls` panel stays pure UI calling additive `UiApi` callbacks, while `apps/web`
(layer 7) wires `UiApi` to `InputHandle`.

Note on parallel Wave 6 work: if `ui-theodolite-and-controls` is in flight concurrently,
keep the edit to `packages/ui/src/types.ts` strictly additive (two optional callbacks on
`UiApi`: `setVirtualAction?` and `subscribeAiming?`) and keep
`packages/ui/src/panels/touch-controls/panel.ts` self-styled with a scoped `<style>`
element (matching `controls-hint`, `reticle`, and `telemetry-notice`) so neither
`packages/ui/src/style.ts` nor `packages/ui/src/mount.ts` needs modification.

## Produces

### 1. `@arcward/input` — unlocked drag-to-look, multitouch dual-zone capture, keyboard look, and virtual actions

Backwards-compatible additive extensions exported from `packages/input/src/index.ts`:

```ts
export type VirtualAction = 'survey' | 'jump' | 'flyToggle' | 'crouch';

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

export interface InputOptions {
  // ...existing fields unchanged...
  dragLook?: DragLookOptions | false;
  touch?: TouchOptions | false;
  /** Keyboard look speed in lookAccum px/s when lookUp/Down/Left/Right are held. Default: 900. */
  keyLookSpeed?: number;
}

export interface InputHandle {
  // ...existing methods unchanged...
  /** Press or release a discrete virtual action (e.g. from touch UI buttons). */
  setVirtualAction(action: VirtualAction, down: boolean, timeMs?: number): void;
  /** True while pointer lock, unlocked drag-to-look, or a touch look gesture is active. */
  isLooking(): boolean;
  /** Subscribe to transitions in `isLooking()` (for unlocked drag/touch aim reticle). Returns unsubscribe. */
  onLookingChange(listener: (looking: boolean) => void): () => void;
}
```

- **Unlocked mouse/pen drag-to-look (`packages/input/src/capture.ts`):**
  - When `dragLook` is enabled and `!locked`, primary-button `pointerdown` (`pointerType`
    `'mouse'` or `'pen'`, `e.button === 0`, `!isEditable(e.target)`) records a pending press
    (`dragPointerId`, `startX/Y`, `lastX/Y`, `dragging = false`) without immediately calling
    `requestLock()` or firing `Mouse0`.
  - Once `pointermove` exceeds `thresholdPx` (`4` CSS px), the press transitions to
    `dragging = true`, requests guarded `target.setPointerCapture(e.pointerId)`, and adds
    `(e.clientX - lastX) * sensitivity` / `(e.clientY - lastY) * sensitivity` to
    `lookAccumX` / `lookAccumY`.
  - On `pointerup`: if `!dragging` and `lockOnClick` and `!locked`, calls `requestLock()`
    so quick click-to-lock FPS play is unchanged; if `dragging`, ends cleanly without
    requesting Pointer Lock.
  - On `pointercancel`, `lostpointercapture`, `blur`, or `visibilitychange` (`hidden`):
    clears drag state with zero stuck buttons or look jumps.
  - When `requestPointerLock()` is unsupported or rejects (iOS Safari, sandboxed iframes,
    Esc cooldown, user refusal), drag-to-look continues working cleanly without throwing.
  - Preserves existing `mousedown`/`mouseup` behaviour when `locked === true` or when
    `dragLook: false` (keeping all existing synthetic-event tests green).

- **Dual-zone multitouch capture (`packages/input/src/capture.ts`):**
  - While `touch` is enabled, sets `target.style.touchAction = 'none'` (restoring the
    previous inline `touchAction` value in `stop()`) to prevent browser scrolling,
    pinch-zoom, and pull-to-refresh during exploration.
  - Tracks at most one `leftPointerId` and one `rightPointerId` in plain scalar fields
    (`-1` when inactive — zero `Map` or object allocations per event), using guarded
    `target.setPointerCapture(e.pointerId)`.
  - Left half (`(e.clientX - rect.left) < rect.width * 0.5`): floating virtual thumbstick
    anchored at `pointerdown`, normalised by `stickRadiusPx` and shaped with existing
    `shapeStick(nx, ny, deadZone, 1, stickOut)`. Upward drag (`dy < 0`) maps to `+moveY`
    (forward), summed with keyboard and gamepad axes and clamped to `[-1, 1]`.
  - Right half: direct-drag look using `clientX`/`clientY` deltas scaled by `lookScale`
    into `lookAccumX`/`lookAccumY` (never relying on `movementX`/`movementY`, which are `0`
    for touch pointers on mobile browsers).
  - Simultaneous left-thumb walk + right-thumb look works smoothly; `pointerup`,
    `pointercancel`, `lostpointercapture`, `blur`, and `visibilitychange` reset only the
    affected pointer slot (and clear both on `releaseAll`).

- **Keyboard-look actions and preset (`packages/input/src/bindings.ts` & `capture.ts`):**
  - Keeps `defaultBindings` 100% backwards-compatible (`ArrowUp`/`ArrowDown`/`ArrowLeft`/
    `ArrowRight` remain bound to `moveForward`/`moveBack`/`moveLeft`/`moveRight`).
  - Adds four non-button actions (`lookUp`, `lookDown`, `lookLeft`, `lookRight`) to
    `ACTIONS` with `ACTION_BUTTON_BITS` = `0`, bound to `[]` in `defaultBindings`.
  - Exports `keyboardLookBindings: Bindings` (identical to `defaultBindings` except WASD
    moves and `ArrowUp`/`ArrowDown`/`ArrowLeft`/`ArrowRight` drive `lookUp`/`lookDown`/
    `lookLeft`/`lookRight`) for keyboard-only and switch users (design 30).
  - Deployed activation: `?flags=input-touch-and-drag-look,keyboard-look` selects
    `keyboardLookBindings` in `boot.inputOptions.bindings` at boot (making keyboard-only
    exploration immediately reachable by URL bookmark and testable in step 7 without
    waiting for the full key-remapping UI).
  - Integrates held `look*` actions smoothly into `lookAccumX`/`lookAccumY` on
    `requestAnimationFrame` at `keyLookSpeed` px/s only while at least one `look*` action
    is held (zero idle rAF work otherwise, mirroring gamepad auto-polling).

- **Virtual action channel (`InputHandle.setVirtualAction`):**
  - Routes `'survey' | 'jump' | 'flyToggle' | 'crouch'` through the existing `press` /
    `release` action reference counters (and any tap-latch logic from #230) using dedicated
    virtual codes (e.g. `VirtualSurvey`, `VirtualJump`, `VirtualFlyToggle`, `VirtualCrouch`),
    so releasing a virtual button never cancels a simultaneously held physical key or
    gamepad button, and `releaseAll` clears virtual holds on `blur`/`visibilitychange`.

### 2. `@arcward/ui` — coarse-pointer touch controls panel and unlocked aim-reticle sync

- `packages/ui/src/types.ts`: additive optional callbacks on `UiApi`:
  - `setVirtualAction?(action: 'survey' | 'jump' | 'flyToggle' | 'crouch', down: boolean): void`
  - `subscribeAiming?(listener: (aiming: boolean) => void): () => void`
- `packages/ui/src/panels/touch-controls/panel.ts` (and `panel.browser.test.ts`):
  - Auto-discovered panel that **MUST gate rendering on `typeof api.setVirtualAction === 'function'`**:
    when `api.setVirtualAction` is omitted (non-flag pages and existing callers), the panel
    stays `hidden` and mounts no interactive buttons even on coarse-pointer devices.
  - When `api.setVirtualAction` is supplied, stays hidden on fine-pointer desktops
    (`@media (pointer: fine)` before any touch interaction) and in clean view (`H`), and
    shows when `@media (pointer: coarse)` matches (or after a touch pointer is observed /
    explicitly enabled in tests), providing WCAG 2.2 AA touch targets (`>= 44×44 CSS px`,
    `>= 8 px` spacing, `>= 4.5:1` contrast, `forced-colors` support, keyboard reachable) for:
    - **Survey** (hold or toggle button with `aria-pressed`, driving `setVirtualAction('survey', ...)`),
    - **Jump** (walk mode) / **Up** & **Down** (fly mode, driving `'jump'` and `'crouch'`),
    - **Fly / Walk** toggle (using existing `api.setMode` or `setVirtualAction('flyToggle', ...)`).
  - Respects `env(safe-area-inset-*)` and coordinates cleanly with the narrow-viewport
    mobile layout fix (#244) so touch controls never overlap `time`, `mode`, `share`, or
    `telemetry-notice` at `390×844`.
  - Uses `setPointerCapture` + `pointerup` / `pointercancel` / `lostpointercapture` / `blur`
    so a finger sliding off a hold button always releases cleanly.
- `packages/ui/src/panels/reticle/panel.ts` (and `panel.browser.test.ts`):
  - Subscribes to `api.subscribeAiming?.(...)` on mount (unsubscribing in `destroy()`) so
    the centre aim reticle shows and hides immediately when unlocked drag-to-look or touch
    look starts and ends, without depending on `pointerlockchange`.

### 3. `apps/web` — single-overlay wiring and feature flag

- `apps/web/src/app.ts`: expose additive `readonly input?: InputHandle` on `App` and
  optional `inputOptions?: Partial<InputOptions>` on `AppOptions` (defaulting to current
  options until switched on by the flag).
- `apps/web/src/integration/**` (the single default `@arcward/ui` mount owned after
  `m1-integration`, never mounting a second `.aw-ui` host): when
  `app.flags.includes('input-touch-and-drag-look')` and `app.input` is present, passes
  `setVirtualAction`, `isAiming: () => document.pointerLockElement !== null || app.input.isLooking()`,
  and `subscribeAiming: (fn) => app.input.onLookingChange(() => fn(document.pointerLockElement !== null || app.input.isLooking()))`
  into the single `mountUi(...)` `UiApi`.
- `apps/web/src/flags/input-touch-and-drag-look.ts`: configures `boot.inputOptions` in
  `configure(boot)` to enable `dragLook` and `touch`, and selects `keyboardLookBindings`
  when `keyboard-look` is also present in `?flags=`.

## Steps

1. Confirm design 26 open choice I1 status and #230 (`packages/input` tap-latch) / #244
   (mobile narrow-viewport overlay overlap) state on `main`.
2. Write unit and browser tests first in `packages/input/src/`:
   - Unlocked mouse drag (`> 4 px`) emits `lookAccumX/Y` without calling
     `requestPointerLock`; quick click (`<= 4 px`) still calls `requestPointerLock`;
     rejected `requestPointerLock()` does not break subsequent drag-to-look;
     `pointercancel`/`lostpointercapture`/`blur` clear drag state.
   - Dual-zone multitouch: simultaneous left-half virtual stick (`moveX`/`moveY`, up = `+moveY`,
     dead zone) + right-half look (`lookAccumX`/`lookAccumY`) tracked independently by
     `pointerId`; `touch-action: none` set and restored on `stop()`.
   - `defaultBindings` unchanged (arrows still move); `keyboardLookBindings` moves on WASD
     and smoothly accumulates `lookAccumX/Y` on arrows with zero idle rAF when released.
   - `setVirtualAction` integrates cleanly with physical keys and `blur` release-all.
   - Zero regression on existing trackpad wheel limiter (`wheel.test.ts`) and 1,000-event
     main-thread budget (`< 2 ms`, CI test guard `10×` per AGENTS.md rule 9).
3. Implement `@arcward/input` additions cleanly with zero per-event heap allocations.
4. Write browser + accessibility tests first in `packages/ui/src/panels/touch-controls/panel.browser.test.ts`
   and `packages/ui/src/panels/reticle/panel.browser.test.ts`:
   - `touch-controls` stays hidden with no active controls when `api.setVirtualAction` is
     omitted (even on coarse pointers);
   - Hidden on desktop fine pointer; shown on coarse pointer when wired; hidden in clean view (`H`);
   - All buttons `>= 44×44 CSS px`, `>= 4.5:1` contrast, proper `aria-label`/`aria-pressed`;
   - Pointer capture release on `pointercancel`/`lostpointercapture` emits `down: false`;
   - Zero overlap at `390×844` mobile viewport; panel render stays `< 0.2 ms/frame`;
   - `reticle` updates visibility immediately when `api.subscribeAiming` fires on unlocked
     gesture start/end with zero `pointerlockchange` events, and cleans up its subscription
     on `destroy()`.
5. Implement `packages/ui/src/panels/touch-controls/panel.ts`, the `reticle` subscription
   update, and the additive `UiApi` callbacks.
6. Expose `app.input` / `AppOptions.inputOptions` in `apps/web/src/app.ts`, wire the
   additive `UiApi` callbacks in `apps/web/src/integration/**`, and add
   `apps/web/src/flags/input-touch-and-drag-look.ts` (selecting `keyboardLookBindings`
   when `keyboard-look` is also in `?flags=`).
7. Verify on the Cloudflare preview URL in desktop Chromium (unlocked drag-to-look + click
   to lock + `?flags=input-touch-and-drag-look,keyboard-look`) and mobile emulation
   (`390×844`, `hasTouch: true`, `dpr: 3` — dual-thumb walk + look + survey button),
   inspect screenshots, and record budgets in
   `docs/log/YYYY-MM-DD-input-touch-and-drag-look.md`.

## Definition of done

- `pnpm test input`, `pnpm test ui`, `pnpm test web`, and `pnpm check` all pass.
- Unlocked mouse/pen drag rotates the camera smoothly without Pointer Lock, while quick
  click still engages Pointer Lock as in M1, and failed/refused Pointer Lock never blocks
  look.
- Simultaneous left-thumb movement and right-thumb look work cleanly in touch emulation
  with `touch-action: none` restored on `stop()` and zero stuck inputs on `pointercancel`
  or `blur`.
- `defaultBindings` is unchanged; `keyboardLookBindings` allows full WASD + Arrow-key
  exploration with zero idle rAF when no look key is held.
- Touch action buttons meet WCAG 2.2 AA (`>= 44×44 CSS px`, `>= 4.5:1` contrast, keyboard
  and screen-reader accessible, hidden on pure mouse desktops and in clean view `H`) with
  zero panel overlap at `390×844`.
- Performance budgets verified and logged: 1,000 input events `< 2 ms`, touch panel
  `< 0.2 ms/frame`, whole overlay `< 1 ms/frame`, zero per-event allocations in hot paths.
- Switched on behind `?flags=input-touch-and-drag-look` and visually verified on the
  Cloudflare preview URL in both desktop and `390×844` touch viewports.

## Out of scope

- Full key-remapping settings UI, hold-vs-toggle preference screen, and gamepad glyph icons
  (design 26 & 30, separate settings UI task).
- Changing the 64-byte `InputSnapshot` binary layout in `@arcward/core` (tracked separately
  in #242 if discrete press counters or a dedicated `flyUp` bit are added later).
- Pinch-to-zoom FOV gestures, gyro/accelerometer look, and mobile GPU performance tiering
  (design 26 & 34, later tasks).
- Modifying `packages/ui/src/panels/survey-readout/**` or `packages/ui/src/style.ts` (owned
  by #244 / `ui-theodolite-and-controls`).
