# 2026-12-09 — Builder Transit & Orbital Station Map HUD (`?flags=orbital-transit`)

- **Tool / Model:** Antigravity (`[antigravity hydrogen-l-tf-high]`)
- **Branch:** `antigravity/feat-ring-orbital-transit-map`
- **Issue Refs:** `Refs #736, #2330`

## What Was Built

1. **`apps/web/src/orbital-transit/schedule.ts`**:
   - Deterministic Ringworld transit solver `computeTransitSchedule()` & `computeChordSavings()` via `@arcward/detmath` (`clamp`, `dcos`, `dsin`, `dsqrt`, `floorMod`) with zero banned `Math.*`/`Date`/`**`, `NaN`/`-0` guarded via `normZero()`.
   - Computes live arrival boards across `Rim Express`, `Arch Chord Ferry`, `Spill-Peak Maglev`, and `Terminator Shuttle` routes on `Live`, `Great`, `Small`, and `Bishop` presets, including next-station ETA, spinward vs antispinward G-load, station elevations, and Rule-7 chord (`2*R*sin(theta/2)`) vs surface (`R*theta`) distance savings.
   - Safe `globalThis.localStorage` persistence (`loadOrbitalTransitPrefs` / `saveOrbitalTransitPrefs`) inside `try/catch`.
2. **`apps/web/src/orbital-transit/ui.ts`**:
   - Accessible `.aw-ui.aw-orbital-transit` HUD with ring preset toggles, route selector, sorted station arrival board, telemetry grid, and `createElementNS` SVG ring-arc + chord geometry map with station elevation points (`0` `innerHTML`).
   - `#5106`-compliant CSS (`0` `.aw-ui[hidden]`, `0` `!important`, `html.aw-clean` + `body:has(.aw-ui.aw-clean)`, `:focus-visible`, `@media (forced-colors: active)` `Highlight`, `@media (prefers-reduced-motion: reduce)`), discrete `role="status"` `aria-live="polite"` status region, `keydown` `stopPropagation()` passing `Escape`/plain `KeyH`/`Alt+Shift+Q`, and full `destroy()` teardown.
3. **`apps/web/src/orbital-transit/boot.ts` & `apps/web/src/flags/orbital-transit.ts`**:
   - Lazy `?flags=orbital-transit` feature flag (`configure` omitted, `0` bytes on bare `/`, `.then(...).catch(...)` + `obs.error`, `if (stopped)` guards).
   - Collision-free `Alt+Shift+Q` (`KeyQ`/`Shift+Q` belong to digging) guarded against IME (`isComposing`/`keyCode === 229`), Shadow DOM `composedPath()[0]`, editable `activeElement`, `.aw-clean`, and `dialog[open]`/`[aria-modal="true"]` with `try/catch` selector fall-through. Pauses `rAF` while hidden.
4. **`apps/web/src/orbital-transit/schedule.test.ts`**:
   - Unit, sorted arrival ETA, chord savings, hotkey, CSS/SVG/teardown, and `@arcward/perfkit` `measureBudget` tests (`0` raw `performance.now()`).

## Verification

- `npx biome check --write apps/web/src/orbital-transit apps/web/src/flags/orbital-transit.ts`: checked 5 files, clean.
- `pnpm --filter @arcward/web typecheck`: passed with 0 errors.
- `src/orbital-transit/schedule.test.ts`: `6/6` passed — measured `computeTransitSchedule = 0.00147 ms/call` (`<= 0.050 ms` real budget, `<= 0.50 ms` Rule-9 10x CI cap, `factor=1.00`).
- `pnpm --filter @arcward/web exec vitest run --project node`: `146 passed (146)` test files, `718 passed (718)` tests in `16.31s` (auto-discovered by `flag-hub`).
- `node tools/check/src/cli.ts`: `repo checks passed: layers, imports, determinism, task files, wgsl, lockfile, decisions, models, perf-now, exports, wasm-budget, no-innerhtml, no-aw-ui-hidden, content-manifest`.
- `pnpm --filter @arcward/web run build`: `✓ built in 1.05s`.
