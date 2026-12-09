# 2026-12-09 — Ringworld Shadow-Square Sundial & Arch-Phase Solar Compass (`?flags=shadow-sundial`)

- **Tool / Model:** Antigravity (`[antigravity hydrogen-l-tf-high]`)
- **Branch:** `antigravity/feat-ring-shadow-sundial`
- **Issue Refs:** `Refs #736, #1844`

## What Was Built

1. **`apps/web/src/shadow-sundial/sundial.ts`**:
   - Deterministic solar-clock and Shadow-Square phase sampler `sampleShadowSundial()` using `@arcward/light` (`dayFractionAt`, `dayLengthS`, `duskDurationS`, `lightAtInto`, `createLightSample`) and `@arcward/detmath` (`clamp`, `dcos`, `floorMod`).
   - Computes local Ringworld solar clock (`HH:MM`), phase (`UMBRA`, `DAWN`, `DAYLIGHT`, `DUSK`), active Shadow-Square plate index & transit angle (for `squares` rings) or orbital/artificial sun hour angle, exact countdown to next `Dawn`/`Dusk`/`Umbra` transition, solar irradiance (`W/m²`), and opposite-Arch reflected twilight lux across `Live`, `Great`, `Small`, and `Bishop` presets.
   - Guards `NaN`/`-0` via `normZero()` and `normalisePos()`; isolates `globalThis.localStorage` (`loadSundialPrefs` / `saveSundialPrefs`) inside `try/catch`.
2. **`apps/web/src/shadow-sundial/ui.ts`**:
   - Accessible `.aw-ui.aw-shadow-sundial` HUD with `Live`/`Great`/`Small`/`Bishop` preset toggles, `±1/8 Day` time-scrub & `Sync Now` controls, telemetry readout, and radial `createElementNS` SVG Shadow-Square orbital sundial (`0` `innerHTML`).
   - `#5106`-compliant CSS (`0` `.aw-ui[hidden]`, `0` `!important`, `html.aw-clean` + `body:has(.aw-ui.aw-clean)`, `:focus-visible`, `@media (forced-colors: active)` `Highlight`, `@media (prefers-reduced-motion: reduce)`), discrete `role="status"` `aria-live="polite"` status region, `keydown` `stopPropagation()` passing `Escape`/`KeyH`/`Alt+Shift+U`, and clean `destroy()` DOM + `<style>` teardown.
3. **`apps/web/src/shadow-sundial/boot.ts` & `apps/web/src/flags/shadow-sundial.ts`**:
   - Lazy `?flags=shadow-sundial` feature flag (`configure` omitted, `0` bytes on bare `/`, `.then(...).catch(...)` + `obs.error`, `if (stopped)` guards).
   - Collision-free `Alt+Shift+U` (`KeyU` = sky-arch beacons; `Shift+U` = system-space star chart) guarded against IME (`isComposing`/`keyCode === 229`), Shadow DOM `composedPath()[0]`, editable `activeElement`, `.aw-clean`, and `dialog[open]`/`[aria-modal="true"]` with `try/catch` selector fall-through. Pauses `rAF` while hidden.
4. **`apps/web/src/shadow-sundial/sundial.test.ts`**:
   - Unit, hotkey, CSS/SVG/teardown, and `@arcward/perfkit` `measureBudget` tests (`0` raw `performance.now()`).

## Verification

- `npx biome check --write apps/web/src/shadow-sundial apps/web/src/flags/shadow-sundial.ts`: checked 5 files, clean.
- `pnpm --filter @arcward/web typecheck`: passed with 0 errors.
- `pnpm --filter @arcward/web exec vitest run --project node src/shadow-sundial/sundial.test.ts`: `6 passed (6)` — measured `sampleShadowSundial = 0.00214 ms/call` (`<= 0.050 ms` real budget, `<= 0.50 ms` Rule-9 10x CI cap, `factor=1.00`).
- `pnpm --filter @arcward/web exec vitest run --project node`: `143 passed (143)` test files, `705 passed (705)` tests in `12.09s` (auto-discovered by `flag-hub`).
- `node tools/check/src/cli.ts`: `repo checks passed: layers, imports, determinism, task files, wgsl, lockfile, decisions, models, perf-now, exports, wasm-budget, no-innerhtml, no-aw-ui-hidden`.
- `pnpm --filter @arcward/web run build`: `✓ built in 758ms`.
