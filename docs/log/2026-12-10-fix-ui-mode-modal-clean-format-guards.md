# 2026-12-10 — fix(ui/mode): guard wheel/key speed clearing under modals, IME & Clean View, bound extreme readout values & sanitize sector

Tool/model: `antigravity gemini-4-neon` (`m2-world`)

## What was found

Auditing the bare-`/` Movement & Flight Mode panel (`packages/ui/src/panels/mode/`):

1. **Modal scroll, IME & Clean View leaks (`panel.ts`):**
   - `win.addEventListener('wheel', clearSelectedSpeed)` had no modal or Clean View guard, so scrolling inside an open Help/Options dialog or `[aria-modal="true"]` cleared the player's selected fly-speed preset behind the modal.
   - `onKeyDown` only checked `dialog[open]` (missing `[aria-modal="true"]:not([hidden])`), lacked `defaultPrevented`, `isComposing || keyCode === 229`, and Clean View checks, and `isTyping` missed ARIA `textbox`/`searchbox`/`combobox` roles.
   - `syncReadout` read `state.address.sector` without optional chaining `state.address?.sector`.
2. **Unbounded readout formatting & non-finite delta (`format.ts`):**
   - `formatModeSpeed(1e308)` / `formatModeAltitude(1e308)` emitted 306-digit strings; `stepFlySpeedLog10(4, NaN)` reset speed to `DEFAULT_FLY_SPEED_LOG10` instead of keeping `base`; `formatModeReadout` did not guard nullish `input`, non-string `sector`, or C0/C1 control characters.

## What was changed

- `packages/ui/src/panels/mode/format.ts`: preserved `base` on non-finite `delta` in `stepFlySpeedLog10`; capped extreme finite speed/altitude formatting at `1e12 m/s` / `1e12 m`; guarded nullish `input` / non-string `sector`, stripped C0/C1/DEL control chars, and capped `sector` at 48 chars in `formatModeReadout`.
- `packages/ui/src/panels/mode/panel.ts`: guarded `state.address?.sector`, added `hasOpenModal` (`dialog[open], [aria-modal="true"]:not([hidden])`) and `isCleanViewActive` to both `onWheel` and `onKeyDown`, added `defaultPrevented` / IME `229` / ARIA textbox role checks.
- `packages/ui/src/panels/mode/{format,panel}.test.ts`: added unit regression tests covering all guards.

## Verification

- `./node_modules/.bin/biome check packages/ui/src/panels/mode/`: 0 issues.
- `./node_modules/.bin/tsc -p packages/ui/tsconfig.json --noEmit`: 0 errors.
- `node tools/check/src/cli.ts`: 17/17 PASS.
- `./node_modules/.bin/vitest run --root packages/ui --project node`: full `@arcward/ui` Node suite PASS.
- `./node_modules/.bin/vitest run --root packages/ui --project chromium-isolated src/panels/mode/panel.browser.test.ts`: real Chromium PASS.
