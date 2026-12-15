# Log: Lazy-Load `@arcward/input` Capture Out of Tick-0 `boot-shell` (#6412)

- **Issue:** #6412 (`found`, `perf`, `size-S`, parent `#5374`)
- **Branch:** `antigravity/perf-6412-lazy-input-boot`
- **Contributor:** `antigravity wave41-builder`
- **Base:** `origin/main` (`6550c9735`)

## Summary of Changes

1. **Tree-Shaken Lazy `@arcward/input` Facade (`apps/web/src/input-boot.ts`):**
   - Added a minimal named-export bridge (`export { defaultBindings, startInput } from '@arcward/input'`) outside `MAIN_BOOT_SHELL_RE` so Rolldown retains `"sideEffects": false` tree-shaking (excluding `midi/`, `flight-stick/`, `orientation/`, and `rebind.ts`) and splits `packages/input/src/capture.ts` + `wheel.ts` into a dedicated **`16,760 B` raw (`5,974 B` gz9)** lazy chunk loaded in parallel during boot.

2. **Deferred Input Loader & Early Key/Pointer Buffering (`apps/web/src/lazy-input.ts`, `apps/web/src/app.ts`):**
   - Replaced the synchronous `startInput` / `defaultBindings` static value import in `apps/web/src/app.ts` (`1,369 <= 1,374` LOC frozen cap) with `attachLazyInput(...)` inside `step('input')`, joining `inputReady` into `Promise.all([ringSent, extraGenWorkersReady, inputReady])` so `app.started` still guarantees `app.input` is ready while off-loading capture JS from tick-0 parse/eval.
   - Buffers early non-repeat non-editable `keydown` events (clearing on `keyup` / `blur`) and replays still-held keys once `startInput` attaches; preserves early primary click-to-lock pointer intent (`pointerdown` -> `pointerup` with `< 4 px` travel) synchronously inside the user gesture; cancels attachment cleanly on early `app.stop()`.

3. **Rolldown Chunk Isolation (`apps/web/vite.config.ts`):**
   - Updated `MAIN_BOOT_SHELL_RE` (`priority: 40`) to include `lazy-input.ts` (avoiding capture into `lazy-shared`) and release `packages/input/src/(capture|wheel).ts` from `boot-shell` (retaining `bindings|gamepad` for synchronous flag configs).

4. **Unit Tests (`apps/web/src/lazy-input.test.ts`):**
   - Verified lazy `input-boot.ts` loading, held-key replay (`keyup`/editable filtering), early `< 4 px` click-to-lock vs drag suppression, and clean `stop()` listener/attachment cancellation.

## Measured Bundle Impact (`@arcward/web build`, `gz9`)

Measured on `origin/main@5a7a2a086` (`app.ts` static import -> lazy `input-boot.ts`) and verified after merging `6550c9735`:
- **`boot-shell` chunk:** `223,138 -> 209,334 B` raw (**`-13,804 B` raw**), `78,478 -> 73,826 B` gz9 (**`-4,652 B` gz9**); `210,260 B` raw / `74,065 B` gz9 after merging `#6405` (`6550c9735`).
- **Bare `/` `index.html` + initial `<modulepreload>` closure:** `247,571 -> 233,767 B` raw (**`-13,804 B` raw**), `86,960 -> 82,306 B` gz9 (**`-4,654 B` gz9**); `234,693 B` raw / `82,543 B` gz9 on `6550c9735` (`7` preloads, `bootClosure = 72 <= 80`, `jsAssets = 811` pending `PR #6407` `810 -> 825` bump).
- **Emitted lazy chunk:** `assets/input-boot-*.js` = `16,760 B` raw / `5,974 B` gz9.

## Verification (Stage 1 Off-GPU, `0` Chromium)

- `pnpm --filter @arcward/web exec vitest run src/lazy-input.test.ts src/app.test.ts vite.config.test.ts`: `3/3` files (`25/25` tests) passed.
- `pnpm --filter @arcward/tool-check test:node`: `29/29` files (`225/225` tests) passed (`max-loc`, `dead-code`, `bundle-budget`, `ui-hygiene`, `no-model-names` clean).
- Remaining `pnpm check --strict --browser=none` run recorded on committed PR branch (`dev/worklet-dist.test.ts:264` `811 <= 810` waiting on `PR #6407` `810 -> 825` bump).
