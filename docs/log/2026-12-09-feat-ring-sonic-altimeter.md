# 2026-12-09 — Flycycle & Ship Terrain-Clearance & Rimwall Proximity Altimeter (`?flags=sonic-altimeter`)

- **Tool / Model:** Antigravity (`[antigravity hydrogen-l-tf-high]`)
- **Branch:** `antigravity/feat-ring-sonic-altimeter`
- **Issue Refs:** `Refs #331, #736, #1844`

## What Was Built

1. **`apps/web/src/sonic-altimeter/altimeter.ts`**:
   - Deterministic `sampleSonicAltimeter()` using `@arcward/detmath` (`clamp`, `dexp`) with zero banned globals (`Math.*`, `Date`, `**`), guarding `NaN`/`-0` via `normZero()` and `normalisePos()`.
   - Computes terrain-clearance AGL (`altAglM`), MSL (`altMslM`), vertical velocity (`climbRateMps`), descent time-to-impact (`ttiSec`), Rimwall lateral margin (`±W/2` -> `rimwallDistM`, `rimwallMarginPct`, `rimwallSide`), scale-height air density (`scaleHeightM`, `airDensity`, `airMarginPct`), vertical tape needle normalization, and advisory bands (`CRUISE`, `LOW`, `TERRAIN`, `RIMWALL`).
   - Safe local mute preference persistence (`loadAltimeterMutedPref` / `saveAltimeterMutedPref`) defaulting to `muted: true` inside `try/catch` with `Array.isArray` / `Object.hasOwn` checks.
2. **`apps/web/src/sonic-altimeter/ui.ts`**:
   - Accessible `.aw-ui.aw-sonic-altimeter` HUD with vertical clearance SVG tape (`createElementNS`, zero `innerHTML`), discrete `role="status"` `aria-live="polite"` announcement region, `#5106`-compliant CSS (zero `.aw-ui[hidden]`, zero `!important`, `html.aw-clean` / `body:has(.aw-ui.aw-clean)` screenshot hiding, `:focus-visible`, `@media (forced-colors: active)` `Highlight`, `@media (prefers-reduced-motion: reduce)`), `keydown` `stopPropagation()` passing `Escape` / `KeyH` / `Alt+Shift+V`, and clean `destroy()` DOM + `<style>` teardown.
3. **`apps/web/src/sonic-altimeter/boot.ts` & `apps/web/src/flags/sonic-altimeter.ts`**:
   - Lazy `?flags=sonic-altimeter` entry (`configure` omitted, zero bytes loaded on bare `/`, `.then(...).catch(...)` + `obs.error`, `if (stopped)` guards).
   - Collision-free `Alt+Shift+V` hotkey (`KeyV` = scale-guide, `Shift+V` = gear visor) guarded against IME (`isComposing` / `keyCode === 229`), Shadow DOM `composedPath()[0]`, editable `activeElement`, `.aw-clean`, and `dialog[open]` / `[aria-modal="true"]:not([hidden])` with `try/catch` selector fall-through.
   - Muted-by-default opt-in WebAudio tone cue initialized lazily only when unmuted and visible in a non-`CRUISE` band, closed cleanly on `stop()`; `rAF` pauses while hidden; `?benchShot=1` suppresses initial auto-open.
4. **`apps/web/src/sonic-altimeter/altimeter.test.ts`**:
   - Unit, hotkey, WebAudio lifecycle, CSS/SVG/teardown, and `@arcward/perfkit` `measureBudget` tests (`0` raw `performance.now()`).

## Verification

- `npx biome check --write apps/web/src/sonic-altimeter apps/web/src/flags/sonic-altimeter.ts`: checked 5 files, clean.
- `pnpm --filter @arcward/web typecheck`: passed with 0 errors.
- `pnpm --filter @arcward/web exec vitest run --project node src/sonic-altimeter/altimeter.test.ts`: `7 passed (7)` — measured `sampleSonicAltimeter = 0.00049 ms/call` (`<= 0.050 ms` real budget, `<= 0.50 ms` CI 10x cap, `factor=1.00`).
- `pnpm --filter @arcward/web exec vitest run --project node`: `137 passed (137)` test files, `687 passed (687)` tests in `8.16s` (including auto-discovered `flag-hub`).
- `node tools/check/src/cli.ts`: `repo checks passed: layers, imports, determinism, task files, wgsl, lockfile, decisions, models, perf-now, exports, wasm-budget, no-innerhtml, no-aw-ui-hidden`.
- `pnpm --filter @arcward/web run build`: `✓ built in 801ms`.
