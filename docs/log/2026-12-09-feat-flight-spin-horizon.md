# 2026-12-09 — Flycycle & Ship Artificial Horizon + Ringworld Coriolis Bank/G-Load HUD (`?flags=spin-horizon`)

- **Tool / Model:** Antigravity (`[antigravity hydrogen-l-tf-high]`)
- **Branch:** `antigravity/feat-flight-spin-horizon`
- **Issue Refs:** `Refs #736, #2329`

## What Was Built

1. **`apps/web/src/spin-horizon/telemetry.ts`**:
   - Deterministic aerospace artificial horizon sampler `sampleSpinHorizon()` via `@arcward/detmath` (`clamp`, `datan2`, `dsin`, `dsqrt`, `floorMod`) with zero banned `Math.*`/`Date`/`**`, `NaN`/`-0` guarded via `normZero()`.
   - Computes spinward vs antispinward apparent gravity (`g_eff = (v_spin ± v_ground)^2 / (R * g0)`), Coriolis lateral bank-angle compensation, pitch & roll attitude, boost G-load, dynamic pressure `q`, and stall speed / stall margin (`NOMINAL`, `CAUTION`, `STALL_WARN`) across `Live`, `Great`, `Small`, and `Bishop` presets.
   - Safe `globalThis.localStorage` persistence (`loadSpinHorizonPrefs` / `saveSpinHorizonPrefs`) inside `try/catch`.
2. **`apps/web/src/spin-horizon/ui.ts`**:
   - Accessible `.aw-ui.aw-spin-horizon` HUD with preset toggles, telemetry grid, and `createElementNS` SVG artificial horizon pitch/roll ladder + G-meter bar + spinward/antispinward direction indicator (`0` `innerHTML`).
   - `#5106`-compliant CSS (`0` `.aw-ui[hidden]`, `0` `!important`, `html.aw-clean` + `body:has(.aw-ui.aw-clean)`, `:focus-visible`, `@media (forced-colors: active)` `Highlight`, `@media (prefers-reduced-motion: reduce)`), discrete `role="status"` `aria-live="polite"` status region, `keydown` `stopPropagation()` passing `Escape`/`KeyH`/`Alt+Shift+H`, and full `destroy()` teardown.
3. **`apps/web/src/spin-horizon/boot.ts` & `apps/web/src/flags/spin-horizon.ts`**:
   - Lazy `?flags=spin-horizon` feature flag (`configure` omitted, `0` bytes on bare `/`, `.then(...).catch(...)` + `obs.error`, `if (stopped)` guards).
   - Collision-free `Alt+Shift+H` (`KeyH` = Clean View / chord drive; `Shift+H` = craft-boost-gates) guarded against IME (`isComposing`/`keyCode === 229`), Shadow DOM `composedPath()[0]`, editable `activeElement`, `.aw-clean`, and `dialog[open]`/`[aria-modal="true"]` with `try/catch` selector fall-through. Pauses `rAF` while hidden.
4. **`apps/web/src/spin-horizon/telemetry.test.ts`**:
   - Unit, hotkey, CSS/SVG/teardown, and `@arcward/perfkit` `measureBudget` tests (`0` raw `performance.now()`).

## Verification

- `npx biome check --write apps/web/src/spin-horizon apps/web/src/flags/spin-horizon.ts`: checked 5 files, clean.
- `pnpm --filter @arcward/web typecheck`: passed with 0 errors.
- `src/spin-horizon/telemetry.test.ts`: `6/6` passed — measured `sampleSpinHorizon = 0.00049 ms/call` (`<= 0.050 ms` real budget, `<= 0.50 ms` Rule-9 10x CI cap, `factor=1.00`).
- `pnpm --filter @arcward/web exec vitest run --project node`: `145 passed (145)` test files, `712 passed (712)` tests in `14.01s` (auto-discovered by `flag-hub`).
- `node tools/check/src/cli.ts`: `repo checks passed: layers, imports, determinism, task files, wgsl, lockfile, decisions, models, perf-now, exports, wasm-budget, no-innerhtml, no-aw-ui-hidden`.
- `pnpm --filter @arcward/web run build`: `✓ built in 1.01s`.
