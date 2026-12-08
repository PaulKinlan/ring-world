# Fix #327: Fly button feedback, unlocked wheel speed, keyboard speed keys, and fly HUD controls

- **Date:** 2026-12-08
- **Tool / model:** Antigravity (`auto`)
- **Issue:** #327 (`bug`, `found`, `size-M`)
- **Branch:** `antigravity/fix-327-fly-speed-controls`
- **Contracts changed:** None (zero edits to `packages/core`).

## Summary of changes

1. **`@arcward/input` (`packages/input/src/bindings.ts`, `packages/input/src/capture.ts`):**
   - Added keyboard defaults `BracketRight` / `Equal` to `defaultBindings.speedUp` and `BracketLeft` / `Minus` to `defaultBindings.speedDown` alongside the existing gamepad D-pad bindings.
   - Allowed `keydown` repeat events bound to `speedUp` / `speedDown` to step `wheelAccum` by `±SPEED_STEP` per repeat (other bound key repeats still only call `preventDefault()`).
   - Removed the `if (lookRequiresLock && !locked) return;` early exit in `onWheel` so scrolling over the canvas adjusts fly speed even when the pointer is unlocked (e.g. immediately after clicking the HTML `Fly` button). Pointer look in `onMove` remains gated on `lookRequiresLock && !locked`, and wheel events over overlay panels continue to stop inside `@arcward/ui` (`mount.ts`).
   - Added `InputHandle.adjustSpeed(notches: number): void` to shift `wheelAccum` by `notches * SPEED_STEP` and publish the snapshot immediately (no-op when stopped, zero, or non-finite).

2. **`@arcward/ui` (`packages/ui/src/types.ts`, `packages/ui/src/index.ts`, `packages/ui/src/panels/mode/panel.ts`, `packages/ui/src/panels/controls-hint/panel.ts`, `packages/ui/src/style.ts`, `packages/ui/src/testing.ts`):**
   - Exported `DebugHopKind` and added optional `setFlySpeedLog10?(log10: number)` and `debugHop?(kind: DebugHopKind)` callbacks to `UiApi` (recorded by `fakeApi`).
   - Blurred `Walk`, `Fly`, speed preset, and transport hop buttons on click so pressing `Space` ascends instead of re-activating the last clicked button.
   - Emitted `FLY_MODE_TOAST` (`Fly mode · WASD move · Space/C up-down · Scroll or [ / ] speed · Shift 10x`) when entering fly mode (either via button click or externally via `F`, staying silent when initially mounted in fly mode).
   - Added a compact fly-only `[data-role="fly-tools"]` section inside the `mode` panel when either optional callback is provided, containing speed preset chips (`10 m/s`, `100 m/s`, `1 km/s`, `10 km/s`, `100 km/s`, `1,000 km/s`, clearing `aria-pressed` on manual `wheel` or speed-key events, with listeners cleaned up in `destroy()`) and debug transport hop chips (`Ground`, `+200 m`, `+5 km`, `Orbit 50 km`, `+10 km`, `+500 km`). Preserved existing button tokens and `@media (pointer: coarse)` 36 px target height in `style.ts`.
   - Updated `controls-hint` (`FRESH_HINTS[1]` and `SHARED_HINTS[0]`) to include `Scroll / [ ] speed · Shift 10x`.

3. **`@arcward/web` (`apps/web/src/app.ts`, `apps/web/src/flags/ui-onboarding-and-privacy.ts`):**
   - Exposed `App.adjustSpeed(notches: number): void` delegating to `input.adjustSpeed(notches)` while running.
   - Tracked `lastLook` alongside `lastPos` from sim `view` messages (seeded from `placeFromAddress`).
   - Wired `setFlySpeedLog10(log10)` using local mirrors of `packages/sim/src/fly/fly.ts` constants (`0..6` log10 m/s, 4 notches/decade, 24 full-span notches) so `@arcward/sim` is not statically loaded at boot: resets to min (`-24`) immediately and schedules the upward offset after `50 ms` (~3 sim ticks at 60 Hz; `-24` / `+24` emit immediately at the endpoints), cancelling pending timers on replacement or teardown.
   - Wired `debugHop(kind)`: ascending/spinward hops send `setMode('fly')` followed by existing `MainToSim` `teleport`; `ground` lazily imports `@arcward/sim` (`defaultGroundForRing`, `EYE_HEIGHT_M`, `resolvePlacement`) guarded by a monotonic sequence counter `hopSeq` (also bumped on `setMode` and teardown), sending `teleport` before `setMode('walk')` when landing on dry ground so gravity never runs at altitude for a tick.

## Verification

- `pnpm check` (`node tools/check/src/cli.ts && turbo run typecheck lint test --affected`): **9/9 Turbo tasks PASS** (`28.646s`).
  - Repo checks passed: layers, imports, determinism, task files, wgsl.
  - `@arcward/input`: lint (14 files, 0 issues), typecheck clean, tests **5/5 files, 54/54 passed** (`gamepad poll, 2 pads: 0.95 us per poll`, budget 0.1 ms).
  - `@arcward/ui`: lint (43 files, 0 issues), typecheck clean, tests **16/16 files, 69/69 passed** (`ui: 0.113 ms per update pass, 0.0075 ms per frame`, budget 1 ms/frame).
  - `@arcward/web`: lint (48 files, 0 issues), typecheck clean, browser isolated suite **13/13 files, 72/72 passed**, copy-fallback suite **4/4 files, 26/26 passed**.
- `pnpm --filter @arcward/web build`: built cleanly in `154ms` with `dist/assets/index-CHluQLC2.js` (`101.72 kB`, `@arcward/sim` remains code-split in lazy chunks).

## Round-2 review fixes (Copilot PR #345)

- Added `App.readLiveView(): LiveViewPose | null` (`apps/web/src/app.ts`) backed by a lock-free `@arcward/core` `readView` reader on the shared 60 Hz `ViewSnapshot` buffer (`snapshots.view`, returning `null` in non-isolated copy-fallback mode, before tick 1, or after `stop()`).
- Replaced the fixed `50 ms` timeout in `setFlySpeedLog10` with confirmed sim consumption (`apps/web/src/flags/ui-onboarding-and-privacy.ts`): waits for `2` tick advances (`(nowTick - baseTick) >>> 0 >= 2`) in shared-memory mode or `2` FIFO `sim.on('view')` messages in copy-fallback mode before emitting `upNotches`; reuses an in-flight reset-to-min across rapid clicks (including `1,000 km/s`) so resets cannot be cancelled out; and adds `lastCommittedUp` into the subsequent reset magnitude (`-(24 + lastCommittedUp)`) so back-to-back presets immediately after commit still clamp cleanly to `0`.
- Updated `debugHop` (including `ground`, sampled *after* the lazy `import('@arcward/sim')` settles) to read `App.readLiveView()` instead of the 30-tick / 500 ms `sim.on('view')` cache, retaining `pendingTeleport` only while `< 2` ticks have elapsed so rapid consecutive hops compose cleanly. Falls back to `sim.on('view')` when cross-origin isolation is unavailable.
- Filed follow-up issue #358 (`found`, `contract`, `size-S`) for atomic `setFlySpeed` and sim-relative hop `MainToSim` variants once the active `packages/core` contract slot (PR #334) clears.
- Expanded `apps/web/src/flags/ui-onboarding-and-privacy.browser.test.ts` with tests covering shared-mode 2-tick gating + rapid coalescing + `-(24 + lastCommittedUp)` reset, copy-fallback 2-view-message gating, and live per-tick `ViewSnapshot` pose resolution for hops.
- Re-verified `pnpm check` (**9/9 Turbo tasks PASS**, `28.034s`; `@arcward/web` isolated **13/13 files, 73/73 passed**, copy-fallback **4/4 files, 27/27 passed**) and `pnpm --filter @arcward/web build` (`160ms`, `dist/assets/index-C_QtMpPr.js` `103.48 kB`).
