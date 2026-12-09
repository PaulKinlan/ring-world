# 2026-12-09 — Ringworld Ballistic-Chord Flight Path & Drop-Zone Planner (`?flags=chord-planner`)

- **Tool / Model:** Antigravity (`[antigravity hydrogen-l-tf-high]`)
- **Branch:** `antigravity/feat-ring-chord-planner`
- **Issue Refs:** `Refs #331, #736, #1844`

## What Was Built

1. **`apps/web/src/chord-planner/planner.ts`**:
   - Deterministic ballistic-chord planner `computeChordPlan()` via `@arcward/detmath` (`clamp`, `dsin`, `dcos`, `dsqrt`, `floorMod`), covering `Live`, `Great`, `Small`, and `Bishop` presets across `1°..160°` arc hops from live ring coordinates (`s`, `u`).
   - Computes chord distance (`2*r*sin(phi/2)`), rim arc (`r*phi`), time savings vs `90 m/s` Flycycle and `600 m/s` Ship, apex sagitta drop (`r*(1-cos(phi/2))`), launch delta-V, minimum effective-g (`g*cos(phi/2)`), drop-zone `targetAbsSM`, lateral Rimwall risk (`±W/2`), and internal-star solar-corona clearance warning (`CORONA_CAUTION`).
   - Guards `NaN`/`-0` via `normZero()` and normalizes positions safely; isolates `globalThis.localStorage` persistence (`loadChordPlannerPrefs` / `saveChordPlannerPrefs`) in `try/catch`.
2. **`apps/web/src/chord-planner/ui.ts`**:
   - Accessible `.aw-ui.aw-chord-planner` HUD with preset selector buttons (`Live`, `Great`, `Small`, `Bishop`), `1°..160°` arc slider, telemetry readout, and `createElementNS` SVG curved ring-arc vs chord trajectory diagram + sagitta drop + corona exclusion circle (`0` `innerHTML`).
   - `#5106`-compliant CSS (`0` `.aw-ui[hidden]`, `0` `!important`, `html.aw-clean` + `body:has(.aw-ui.aw-clean)`, `:focus-visible`, `@media (forced-colors: active)` `Highlight`, `@media (prefers-reduced-motion: reduce)`), discrete `role="status"` `aria-live="polite"` region, `keydown` `stopPropagation()` passing `Escape`/`KeyH`/`Alt+Shift+P`, and full DOM + `<style>` teardown in `destroy()`.
3. **`apps/web/src/chord-planner/boot.ts` & `apps/web/src/flags/chord-planner.ts`**:
   - Lazy `?flags=chord-planner` feature flag (`configure` omitted, `0` bytes on bare `/`, `.then(...).catch(...)` + `obs.error`, `if (stopped)` guards).
   - Collision-free `Alt+Shift+P` (`KeyP` = postcard; `Shift+P` = photo mode) guarded against IME (`isComposing`/`keyCode === 229`), Shadow DOM `composedPath()[0]`, editable `activeElement`, `.aw-clean`, and `dialog[open]`/`[aria-modal="true"]` with `try/catch` selector fall-through. Pauses `rAF` while hidden.
4. **`apps/web/src/chord-planner/planner.test.ts`**:
   - Unit, hotkey, CSS/SVG/teardown, and `@arcward/perfkit` `measureBudget` tests (`0` raw `performance.now()`).

## Verification

- `npx biome check --write apps/web/src/chord-planner apps/web/src/flags/chord-planner.ts`: checked 5 files, clean.
- `pnpm --filter @arcward/web typecheck`: passed with 0 errors.
- `pnpm --filter @arcward/web exec vitest run --project node src/chord-planner/planner.test.ts`: `6 passed (6)` — measured `computeChordPlan = 0.00034 ms/call` (`<= 0.050 ms` real budget, `<= 0.50 ms` Rule-9 10x CI cap, `factor=1.00`).
- `pnpm --filter @arcward/web exec vitest run --project node`: `140 passed (140)` test files, `695 passed (695)` tests in `23.97s` (auto-discovered by `flag-hub`).
- `node tools/check/src/cli.ts`: `repo checks passed: layers, imports, determinism, task files, wgsl, lockfile, decisions, models, perf-now, exports, wasm-budget, no-innerhtml, no-aw-ui-hidden`.
- `pnpm --filter @arcward/web run build`: `✓ built in 1.19s`.
