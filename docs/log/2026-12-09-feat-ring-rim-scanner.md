# 2026-12-09 — Forward Topographic Cross-Section & Upward-Curvature Horizon Profiler (`?flags=rim-scanner`)

- **Tool / Model:** Antigravity (`[antigravity hydrogen-l-tf-high]`)
- **Branch:** `antigravity/feat-ring-rim-scanner`
- **Issue Refs:** `Refs #736, #1844`

## What Was Built

1. **`apps/web/src/rim-scanner/profiler.ts`**:
   - Deterministic 48-sample forward terrain & upward-curvature profiler `sampleRimProfile()` via `@arcward/detmath` (`clamp`, `datan2`, `dcos`, `dsin`, `floorMod`) with zero banned `Math.*`/`Date`/`**`, `NaN`/`-0` guarded via `normZero()`.
   - Computes exact Rule-7 upward Ringworld floor rise `d^2 / (2*R)`, synthetic or supplied terrain elevation, biome bands (`OCEAN`, `COAST`, `STEPPE`, `TIMBERLINE`, `ALPINE`, `SPILL_PEAK`, `RIMWALL`), steepest grade %, and line-of-sight horizon crest angle across `Live`, `Great`, `Small`, and `Bishop` presets (`5 km` / `15 km` / `25 km` range).
   - Safe `globalThis.localStorage` persistence (`loadRimScannerPrefs` / `saveRimScannerPrefs`) inside `try/catch`.
2. **`apps/web/src/rim-scanner/ui.ts`**:
   - Accessible `.aw-ui.aw-rim-scanner` HUD with preset toggles, range buttons, `createElementNS` SVG forward topographic cross-section + curvature-rise arc + horizon crest dot (`0` `innerHTML`), and telemetry readouts.
   - `#5106`-compliant CSS (`0` `.aw-ui[hidden]`, `0` `!important`, `html.aw-clean` + `body:has(.aw-ui.aw-clean)`, `:focus-visible`, `@media (forced-colors: active)` `Highlight`, `@media (prefers-reduced-motion: reduce)`), discrete `role="status"` `aria-live="polite"` status region, `keydown` `stopPropagation()` passing `Escape`/`KeyH`/`Alt+Shift+I`, and full `destroy()` teardown.
3. **`apps/web/src/rim-scanner/boot.ts` & `apps/web/src/flags/rim-scanner.ts`**:
   - Lazy `?flags=rim-scanner` feature flag (`configure` omitted, `0` bytes on bare `/`, `.then(...).catch(...)` + `obs.error`, `if (stopped)` guards).
   - Collision-free `Alt+Shift+I` (`KeyI` = survey-callouts) guarded against IME (`isComposing`/`keyCode === 229`), Shadow DOM `composedPath()[0]`, editable `activeElement`, `.aw-clean`, and `dialog[open]`/`[aria-modal="true"]` with `try/catch` selector fall-through. Pauses `rAF` while hidden.
4. **`apps/web/src/rim-scanner/scanner.test.ts`**:
   - Unit, hotkey, CSS/SVG/teardown, and `@arcward/perfkit` `measureBudget` tests (`0` raw `performance.now()`).

## Verification

- `npx biome check --write apps/web/src/rim-scanner apps/web/src/flags/rim-scanner.ts`: checked 5 files, clean.
- `pnpm --filter @arcward/web typecheck`: passed with 0 errors.
- `src/rim-scanner/scanner.test.ts`: `6/6` passed — measured `sampleRimProfile(48) = 0.00407 ms/call` (`<= 0.150 ms` real budget, `factor=3.85`).
- `pnpm --filter @arcward/web exec vitest run --project node`: `145 passed (145)` test files, `712 passed (712)` tests in `14.33s` (auto-discovered by `flag-hub`).
- `node tools/check/src/cli.ts`: `repo checks passed: layers, imports, determinism, task files, wgsl, lockfile, decisions, models, perf-now, exports, wasm-budget, no-innerhtml, no-aw-ui-hidden`.
- `pnpm --filter @arcward/web run build`: `✓ built in 1.32s`.
