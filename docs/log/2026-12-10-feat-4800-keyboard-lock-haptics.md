# 2026-12-10 — Keyboard Lock & Gamepad `dual-rumble` Haptics (`Refs #4800` Slice 1)

- **Date:** 2026-12-10
- **Tool / Model:** Antigravity (`gemini-flash-next`, swarm role `player-controller`)
- **Issue:** `Refs #4800` (Bundle D Slice 1 — Chrome Capabilities: Desktop Keyboard Lock & Gamepad Haptics)
- **Branch:** `antigravity/feat-4800-keyboard-lock-haptics` (off `origin/main` `e4c4b292c`)

## Summary of Changes

1. **Keyboard Lock (`apps/web/src/immersion/keyboard-lock.ts` + `apps/web/src/flags/keyboard-lock.ts`):**
   - Strictly feature-detects `navigator.keyboard.lock` (`isKeyboardLockSupported`).
   - Locks `['Escape']` ONLY while BOTH `document.fullscreenElement` and `document.pointerLockElement` are active, window is focused and visible, and no modal dialog or Clean View is active.
   - Uses a monotonic lock sequence counter so stale async `lock()` resolutions after blur, fullscreen exit, pointer-lock exit, or `stop()` unlock immediately; catches all API errors/rejections silently.
   - Capture-phase brief `Escape` tap handler (`!ev.repeat`, `!ev.defaultPrevented`, non-IME, non-modifier, non-editable, no open modal) prevents default, exits Pointer Lock while preserving Fullscreen, unlocks Keyboard Lock, and dispatches `arcward:options-open` (`{ open: true }`) so players reach the in-game Options / pause dialog seamlessly while hold-`Escape` continues to exit Fullscreen normally.

2. **Gamepad `dual-rumble` Haptics (`apps/web/src/immersion/gamepad-haptics.ts` + `apps/web/src/immersion/preferences.ts` + `apps/web/src/flags/gamepad-haptics.ts`):**
   - Strictly feature-detects connected gamepads exposing `vibrationActuator.playEffect` with `dual-rumble` support (ignoring sparse nulls, disconnected pads, and incompatible actuators).
   - Delivers subtle, intensity-bounded (`<= 0.50` magnitude, `95–180 ms` duration) `dual-rumble` pulses with per-cue cooldowns:
     - `craft-boost` (`150 ms`, `450 ms` cooldown): on mounted craft `boostActive` rising edge via `subscribeCraftTelemetry`.
     - `landing-touchdown` (`180 ms`, velocity-scaled, `500 ms` cooldown): on airborne-to-grounded craft transition (reset cleanly on ring switch).
     - `thermal-updraft` (`160 ms`, lift-scaled, `1800 ms` sustained / `400 ms` hysteresis entry cooldown): on `arcward:ring-thermals` (`liftMps >= 0.35`).
     - `terrain-dig` (`95 ms`, `140 ms` cooldown): on `arcward:digging-state` `editCount` increments (skipping initial save restore and undo decrements).
   - Strictly gated OFF (and immediately calls `actuator.reset()`) when Reduced Motion (`prefers-reduced-motion: reduce`, `arcward.a11y.v1` `reducedMotion`, `data-aw-reduced-motion="true"`), hidden document visibility, or Options toggle (`gamepad-haptics` / `gamepadHaptics: false` in `arcward.options.v1` / `arcward:gamepad-haptics`) disables haptics.

3. **Options Drawer Catalog, Docs Snapshot & Cold-Boot Diet (`apps/web/src/options-drawer/preferences.ts`, `README.md`):**
   - Registered `keyboard-lock` and `gamepad-haptics` under `hud-comfort` (`defaultOn: true`, `applyMode: 'live'`) and updated the `README.md` flags table snapshot via `pnpm --filter @arcward/web flags:doc`.
   - Both lazy flag modules inline their flag constants with zero heavy static imports and defer dynamic chunk loading on bare `/` until Fullscreen/Pointer Lock (`keyboard-lock-*.js`: `3,046 B` raw / `1,318 B` gz, `inHtml=false`) or `gamepadconnected` (`gamepad-haptics-*.js`: `4,117 B` raw / `1,828 B` gz, `inHtml=false`), keeping `<modulepreload>` JS within budget (`43` chunks, `415,800 B` raw / `144,604 B` gz, `< 450 kB` cap).

4. **Tests (`apps/web/src/immersion/immersion.test.ts`):**
   - Added 9 comprehensive test suites covering Keyboard Lock lifecycle, async race cancellation, Escape tap Options menu vs hold-Escape/modals/editables, Gamepad `dual-rumble` feature detection & cues, Reduced Motion & Options suppression, bare-`/` lazy wakeup, and Option Catalog parity (`9/9` x10 pass).

## Verification

- `pnpm --filter @arcward/web exec vitest run --project node --repeats 10 src/immersion/immersion.test.ts src/options-drawer/options-drawer.test.ts src/skeleton/bundle-diet.test.ts src/flag-hub/catalog.test.ts`: `4/4` files, `28/28` tests x10 passed (`1.45 s`).
- `pnpm --filter @arcward/web flags:doc`: updated `README.md` snapshot cleanly (`4/4` tests).
- Off-GPU `pnpm check --browser=none` and full `[chromium-slot]` `pnpm check`: recorded on PR.
