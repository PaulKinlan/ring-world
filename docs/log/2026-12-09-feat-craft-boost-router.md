# 2026-12-09 — Ship & Kzinti Flycycle Power/Boost Pip Router HUD (`?flags=boost-router`)

- **Tool / Model:** Antigravity (`[antigravity hydrogen-l-tf-high]`)
- **Branch:** `antigravity/feat-craft-boost-router`
- **Issue Refs:** `Refs #736, #2329`

## What Was Built

1. **`apps/web/src/boost-router/model.ts`**:
   - Deterministic 12-pip power & thermal-boost model `evaluateBoostRouter()` + `adjustPip()` + `sanitizePips()` via `@arcward/detmath` (`clamp`, `dsqrt`) with zero banned `Math.*`/`Date`/`**`, `NaN`/`-0` guarded via `normZero()`.
   - Balances `THRUST`, `BOOST`, and `COOLING` (`0..8` per channel, always summing to `12` pips) across craft classes (`Kzinti Flycycle`, `Personal Shuttle`, `Orbital Skiff`) and profiles (`Balanced`, `Pursuit`, `Eco-Cruise`, `Thermal Dump`), computing peak Mach, boost burn duration, capacitor recharge rate, thermal ceiling margin, effective Isp, and thermal regime (`NOMINAL`, `HOT`, `OVERHEAT_RISK`).
   - Safe `globalThis.localStorage` persistence (`loadBoostRouterPrefs` / `saveBoostRouterPrefs`) inside `try/catch`.
2. **`apps/web/src/boost-router/ui.ts`**:
   - Accessible `.aw-ui.aw-boost-router` HUD with craft-class selector, profile chips, `-/+` pip steppers + 8-segment bars, telemetry readout, and `createElementNS` SVG boost-thermal envelope curve (`0` `innerHTML`).
   - `#5106`-compliant CSS (`0` `.aw-ui[hidden]`, `0` `!important`, `html.aw-clean` + `body:has(.aw-ui.aw-clean)`, `:focus-visible`, `@media (forced-colors: active)` `Highlight`, `@media (prefers-reduced-motion: reduce)`), discrete `role="status"` `aria-live="polite"` status region, `keydown` `stopPropagation()` passing `Escape`/plain `KeyH`/`Alt+Shift+J`, and full `destroy()` teardown.
3. **`apps/web/src/boost-router/boot.ts` & `apps/web/src/flags/boost-router.ts`**:
   - Lazy `?flags=boost-router` feature flag (`configure` omitted, `0` bytes on bare `/`, `.then(...).catch(...)` + `obs.error`, `if (stopped)` guards).
   - Collision-free `Alt+Shift+J` (`KeyJ` = field-journal) guarded against IME (`isComposing`/`keyCode === 229`), Shadow DOM `composedPath()[0]`, editable `activeElement`, `.aw-clean`, and `dialog[open]`/`[aria-modal="true"]` with `try/catch` selector fall-through. Pauses `rAF` while hidden.
4. **`apps/web/src/boost-router/model.test.ts`**:
   - Unit, 12-pip conservation, hotkey, CSS/SVG/teardown, and `@arcward/perfkit` `measureBudget` tests (`0` raw `performance.now()`).

## Verification

- `npx biome check --write apps/web/src/boost-router apps/web/src/flags/boost-router.ts`: checked 5 files, clean.
- `pnpm --filter @arcward/web typecheck`: passed with 0 errors.
- `src/boost-router/model.test.ts`: `6/6` passed — measured `evaluateBoostRouter = 0.00031 ms/call` (`<= 0.050 ms` real budget, `<= 0.50 ms` Rule-9 10x CI cap, `factor=1.00`).
- `pnpm --filter @arcward/web exec vitest run --project node`: `146 passed (146)` test files, `715 passed (715)` tests in `9.70s` (auto-discovered by `flag-hub`).
- `node tools/check/src/cli.ts`: `repo checks passed: layers, imports, determinism, task files, wgsl, lockfile, decisions, models, perf-now, exports, wasm-budget, no-innerhtml, no-aw-ui-hidden`.
- `pnpm --filter @arcward/web run build`: `✓ built in 913ms`.
