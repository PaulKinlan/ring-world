# 2026-12-08 — Fix `#1040`: `packages/input` modal/overflow/NaN guards, `touch-controls` stuck-Down/mouse/overflow fixes, and `craft` prototype-key/roll-overflow/forced-colors fixes

Tool / model: `antigravity gemini-4-neon` (`@water-border` swarm worker).

## What I did

Ran a deep bug, accessibility, and edge-case audit across `packages/input/src/**` and `packages/ui/src/panels/{touch-controls,craft}/**` and fixed all 10 verified bugs (`Closes #1040`):

1. **`packages/input/src/capture.ts`:**
   - Guarded `onKeyDown` on `e.defaultPrevented` and open modal `dialog[open]` (`hasOpenDialog()`), preventing game keys (`Space`/`WASD`/`KeyF`/`KeyE`/`Tab`) from firing behind modal dialogs or after another handler consumed the event.
   - Guarded `holdRelease` Alt-release re-lock and `requestLock()` on `!hasOpenDialog()` so releasing `Alt` or calling `requestPointerLock()` while a modal `<dialog>` is open never steals pointer lock over the dialog.
   - Guarded `updateStick()` against non-finite `dx`/`dy`/`d` overflow (`±1e308`) that produced `(Infinity - r) / Infinity = NaN`.
   - Added finite overflow guards (`addFinite` and `adjustSpeed`) so `lookAccumX/Y` and `wheelAccum` cannot overflow to `Infinity`.
2. **`packages/input/src/wheel.ts`:**
   - Fixed `Infinity * 0 = NaN` decay poisoning in `createWheelLimiter(burst, 0)` on extreme timestamp spans (`±1e308`) by gating decay on `ratePxPerMs > 0` with explicit finite `elapsed` handling.
   - Replaced array bracket indexing `WHEEL_SCALE[deltaMode]` with an explicit `0 | 1 | 2` switch/ternary immune to prototype keys.
3. **`packages/input/src/bindings.ts`:**
   - Skipped empty or non-string binding codes in `compileBindings` so dead/unidentified browser keys (`""`) cannot bind.
4. **`packages/ui/src/panels/touch-controls/panel.ts`:**
   - Released active holds and pending keyboard `tapTimer` on `Down` (`crouch`) inside `syncMode()` before hiding `down` on Fly -> Walk transitions, preventing stuck crouch in Walk mode.
   - Filtered non-primary mouse buttons (`e.pointerType === 'mouse' && e.button !== 0`) in `holdButton` `pointerdown`.
   - Guarded `drawStick()` against overflowing `s.x - s.originX` producing `translate(NaNpx, NaNpx)`.
5. **`packages/ui/src/panels/craft/{format,panel}.ts`:**
   - Replaced `tier in TIER_BY_ID` / `TIER_BY_ID[tier]` with a `Map`-backed `TIER_MAP` lookup in `defaultCraftTelemetry`, `craftTierLabel`, and `craftTierHint` (prototype-pollution safe).
   - Guarded `formatCraftRoll` with `Number.isFinite(deg)` after `(rollRad * 180) / Math.PI` so `±1e308` renders `'0° level'` instead of `'+Infinity°'`.
   - Added `@media (forced-colors: active)` styling for `.aw-craft-track`/`.aw-craft-fill` boost meter (`30-accessibility.md`) and a `destroyed` guard + `destroy()` hook in `craft/panel.ts`.

## Checks run

- `node tools/check/src/cli.ts`: **PASS** (`layers, imports, determinism, task files, wgsl`)
- `pnpm --filter @arcward/input typecheck` & `lint`: **PASS** (`13` files, `0` issues)
- `pnpm --filter @arcward/ui typecheck` & `lint`: **PASS** (`103` files, `0` issues)
- `pnpm --filter @arcward/input exec vitest run --project node`: **3/3** files, **22/22** tests **PASS**
- `pnpm --filter @arcward/input exec vitest run --project chromium-isolated`: **2/2** files, **65/65** tests **PASS** (`1000` input events `0.540 ms`, `1000` touch events `0.755 ms`, gamepad poll `1.09 us`)
- `pnpm --filter @arcward/ui exec vitest run --project node src/panels/craft/format.test.ts`: **7/7** tests **PASS**
- `pnpm --filter @arcward/ui exec vitest run --project chromium-isolated src/panels/touch-controls/panel.browser.test.ts src/panels/craft/panel.browser.test.ts`: **2/2** files, **21/21** tests **PASS** (`craft render mean: 0.021 ms` vs `0.200 ms`)
