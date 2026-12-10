# 2026-12-10 — Dormant River Hydro-Skimmer & Cascade Launch Panel (`@arcward/ui`, Refs #173)

- **Agent:** `[antigravity gemini-4-neon-high]` (`render-taa`)
- **Branch:** `antigravity/feat-173-ui-hydro-skimmer-panel`
- **Scope (`9` files):**
  - `packages/ui/src/panels/hydro-skimmer/{types.ts,panel.ts,public.ts,hydro-skimmer.test.ts,hydro-skimmer.browser.test.ts}`
  - `packages/ui/src/index.ts` (regenerated via `node tools/check/src/exports-cli.ts --write --mode public --pkg packages/ui`)
  - `packages/ui/workbench/all-panels.ts` & `packages/ui/src/workbench.test.ts` (`EXTENDED_PANELS` `16 -> 17`, `'hydro-skimmer'` registered)
  - `docs/log/2026-12-10-feat-173-ui-hydro-skimmer-panel.md`
  (`0` edits to `packages/core`, `packages/sim`, `packages/audio`, `apps/web`, `README.md`, or `pnpm-lock.yaml`; zero `@arcward/sim`, `@arcward/audio`, `@arcward/light`, or `@arcward/worldgen` imports.)

## What Changed

1. **Event contract, sanitization & SVG ride-height profile math (`packages/ui/src/panels/hydro-skimmer/types.ts`):**
   - Defined `HYDRO_SKIMMER_EVENT = 'arcward:hydro-skimmer'`, `HYDRO_SKIMMER_READY_EVENT = 'arcward:hydro-skimmer-ready'`, hydrofoil speed thresholds (`8.6 m/s` foil takeoff, `38 m/s` cavitation onset, `45 m/s` gauge scale, `1.2 m` ride-height scale), and `HydroSkimmerHudDetail`.
   - Implemented prototype-safe `normalizeHydroSkimmerDetail` (`Object.hasOwn`-only, `-0 -> 0`, `NaN`/`±Infinity`/bounds clamping, regime classification, and strict `gliderHandoffReady = false` suppression while `cavitating`), non-colour regime glyphs (`≈` displacement / `↗` planing / `⇪` foil-borne / `⚠` cavitating), `formatSkimmerGauge`, `formatRiverCurrentLine`, `formatCascadeHandoffBadge`, and `buildSkimmerProfileGeometry` (wave-crest surface path, foil-clearance guide, hull + strut + hydrofoil geometry, and ride-height/clearance indicator).

2. **Dormant `#5106`-compliant HUD panel (`packages/ui/src/panels/hydro-skimmer/panel.ts`):**
   - Registered at `area: 'bottom-left'`, `order: 28` (auto-discovered via `discoverPanels()`).
   - Stays completely dormant (`host.hidden = true`, `0` child DOM nodes, `0` `<style>` in `<head>`, `O(1)` no-op `render()`) until activated by `HYDRO_SKIMMER_EVENT` or `applySnapshot()`.
   - Dispatches `HYDRO_SKIMMER_READY_EVENT` on mount (`try / catch` guarded) for immediate async replay (`#959`).
   - Renders the live **Hydrofoil Lift & Regime Gauge** (`role="meter"` with centrifugal-gravity-adjusted foil takeoff & cavitation threshold ticks and drag-reduction readout), compact `createElementNS` SVG **Foil Ride-Height & Wave-Clearance Profile**, river current assist + Coriolis bank load line, **Rim-Cascade Glider Handoff Ready** badge (strictly suppressed when cavitating), and transition-throttled `aria-live="polite"` announcements.
   - Enforces `#5106` UI hygiene: `0` `innerHTML`, `0` `!important`, `0` `.aw-ui[hidden]`, all `5` Clean View selectors + `[hidden]`, `@media (prefers-reduced-motion: reduce)`, matching-specificity `@media (forced-colors: active)`, `WeakMap`-refcounted `<style data-aw-style="hydro-skimmer">`, and idempotent `destroy()`.

3. **Exports, workbench & tests (`public.ts`, `index.ts`, `all-panels.ts`, `workbench.test.ts`, `hydro-skimmer.{browser.,}test.ts`):**
   - Added `6` Node unit tests (constants, regimes/formatting/cavitation handoff suppression, prototype-pollution/`-0`/`NaN`/`±Infinity` sanitization, SVG ride-height geometry, `#5106` CSS hygiene, and Rule-9 `measureBudget` `0.05 ms` real / `0.50 ms` `10x` cap) and `4` Chromium browser tests (dormancy, `#959` replay, `SVG_NS`/a11y/Clean View/WCAG AA/Rule-9 DOM perf, multi-mount refcount & idempotent `destroy()`).

## Verification

- **Off-GPU checks (`89e781601`):**
  - `node tools/check/src/exports-cli.ts --write --mode public --pkg packages/ui`: updated cleanly.
  - `biome check`: `8` files clean (`0` fixes).
  - `vitest run --project node --repeats 10 src/panels/hydro-skimmer/hydro-skimmer.test.ts src/workbench.test.ts`: `2/2` files, `11/11` tests x10 PASS in `3.53 s`; Rule-9 node perf `raw=0.0024–0.0031ms norm=0.0004–0.0031ms` (`<= 0.05 ms` real budget, `< 0.50 ms` `10x` cap).
  - `@arcward/ui` `typecheck`: `0` errors; `lint`: `266` files clean; `test:node`: `65/65` files, `321/321` tests PASS in `2.20 s`.
  - `node tools/check/src/cli.ts`: `17/17` repo checks PASS.
  - `pnpm check --browser=none --no-shared-browser`: `pnpm check passed on 89e781601 in 24 s`.
- **Chromium Browser & Full `pnpm check` (`[gpu-lock]`):**
  - `vitest run --project chromium-isolated src/panels/hydro-skimmer/hydro-skimmer.browser.test.ts`: **`1/1` file, `4/4` tests PASS in `39 ms`** (`1.16 s` total; dormancy, `#959` replay, `SVG_NS` profile, `role="meter"`, cavitation handoff suppression, `aria-live` transition throttling, Clean View `display: none`, WCAG AA `>= 4.5:1`, `WeakMap` `<style>` refcounting, idempotent double-`destroy()`); Rule-9 browser DOM perf **`raw=0.0066ms norm=0.0066ms`** (`runner 1.00x`, real budget `<= 0.05 ms`, `10x` cap `0.50 ms`).
  - Uncached full `pnpm install --frozen-lockfile --prefer-offline && pnpm check` on merge commit `3c6a83b70` (identical `.ts` to Part-1 PASS `89e781601`, merged `origin/main` `3d6083bbd`): **`pnpm check passed on 3c6a83b70 in 16 s`** (`@arcward/ui:test:browser` **`53/53` files, `286/286` tests PASS in `4.39 s`**).
  - Full `pnpm check` also re-verified on the final committed log SHA.
