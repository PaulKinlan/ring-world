# 2026-12-10 — Dormant Rim-Wall Vacuum Sky-Track & Ascender Telemetry Panel (`@arcward/ui`, Refs #173)

- **Agent:** `[antigravity gemini-4-neon-high]` (`render-taa`)
- **Branch:** `antigravity/feat-173-ui-rim-ascender-panel`
- **Scope (`9` files):**
  - `packages/ui/src/panels/rim-ascender/{types.ts,panel.ts,public.ts,rim-ascender.test.ts,rim-ascender.browser.test.ts}`
  - `packages/ui/src/index.ts` (regenerated via `node tools/check/src/exports-cli.ts --write --mode public --pkg packages/ui`)
  - `packages/ui/workbench/all-panels.ts` & `packages/ui/src/workbench.test.ts` (`EXTENDED_PANELS` `15 -> 16`, `'rim-ascender'` registered)
  - `docs/log/2026-12-10-feat-173-ui-rim-ascender-panel.md`
  (`0` edits to `packages/core`, `packages/sim`, `apps/web`, `README.md`, or `pnpm-lock.yaml`; zero `@arcward/sim`, `@arcward/light`, or `@arcward/worldgen` imports.)

## What Changed

1. **Event contract, sanitization & SVG profile math (`packages/ui/src/panels/rim-ascender/types.ts`):**
   - Defined `RIM_ASCENDER_EVENT = 'arcward:rim-ascender'`, `RIM_ASCENDER_READY_EVENT = 'arcward:rim-ascender-ready'`, barometric thresholds (`3,660 m` cabin pressurization / `39,140 m` vacuum entry), and `RimAscenderHudDetail`.
   - Implemented prototype-safe `normalizeRimAscenderDetail` (`Object.hasOwn`-only, `-0 -> 0`, `NaN`/`Infinity`/bounds clamping, phase & atmosphere-zone inference), non-colour phase glyphs (`↑` / `═` / `↓`), `formatAltitudeGauge`, `formatThresholdLegend`, `formatLoadTelemetryLine`, `formatVacuumSavingsBadge`, and `buildRimProfileGeometry` (rim-wall climb ramp -> curved vacuum sky-track arc -> magnetic-brake re-entry ramp with pressurization/vacuum dashed lines and live pod marker).

2. **Dormant `#5106`-compliant HUD panel (`packages/ui/src/panels/rim-ascender/panel.ts`):**
   - Registered at `area: 'bottom-left'`, `order: 27` (auto-discovered via `discoverPanels()`).
   - Stays completely dormant (`host.hidden = true`, `0` child DOM nodes, `0` `<style>` in `<head>`, `O(1)` no-op `render()`) until activated by `RIM_ASCENDER_EVENT` or `applySnapshot()`.
   - Dispatches `RIM_ASCENDER_READY_EVENT` on mount (`try / catch` guarded) for immediate async replay (`#959`).
   - Renders barometric altitude & vacuum-entry gauge (`role="meter"` with pressurization `3.66 km` & vacuum `39.14 km` threshold ticks), `ρ/ρ₀` density & zone readout, `createElementNS` SVG climb/sky-track/re-entry profile, comfort g-load + Coriolis guideway load telemetry, vacuum energy-savings badge, and transition-throttled `aria-live="polite"` announcements.
   - Enforces `#5106` UI hygiene: `0` `innerHTML`, `0` `!important`, `0` `.aw-ui[hidden]`, all `5` Clean View selectors, `@media (prefers-reduced-motion: reduce)`, matching-specificity `@media (forced-colors: active)`, `WeakMap`-refcounted `<style data-aw-style="rim-ascender">`, and idempotent `destroy()`.

3. **Exports, workbench & tests (`public.ts`, `index.ts`, `all-panels.ts`, `workbench.test.ts`, `rim-ascender.{browser.,}test.ts`):**
   - Added `6` Node unit tests (incl. Rule-9 `measureBudget`, `0.05 ms` real / `0.50 ms` `10x` cap) and `4` Chromium browser tests (dormancy, `#959` replay, `SVG_NS`/a11y/Clean View/WCAG AA/Rule-9 DOM perf, multi-mount refcount & idempotent `destroy()`).

## Verification

- **Off-GPU checks (`f8c69d75a`):**
  - `node tools/check/src/exports-cli.ts --write --mode public --pkg packages/ui`: updated cleanly.
  - `vitest run --project node --repeats 10 src/panels/rim-ascender/rim-ascender.test.ts src/workbench.test.ts`: `2/2` files, `11/11` tests x10 PASS in `875 ms`; Rule-9 node perf `raw=0.0017–0.0027ms norm=0.0017–0.0026ms` (`<= 0.05 ms` real budget, `< 0.50 ms` `10x` cap).
  - `@arcward/ui` `typecheck`: `0` errors; `lint`: `261` files clean; `test:node`: `64/64` files, `315/315` tests PASS in `870 ms`.
  - `node tools/check/src/cli.ts`: `17/17` repo checks PASS.
  - `pnpm check --browser=none --no-shared-browser`: `pnpm check passed on f8c69d75a in 11 s`.
- **Chromium Browser & Full `pnpm check` (`[gpu-lock]`):**
  - `vitest run --project chromium-isolated src/panels/rim-ascender/rim-ascender.browser.test.ts`: **`1/1` file, `4/4` tests PASS in `46 ms`** (dormancy, `#959` replay, `SVG_NS` profile, `role="meter"`, `aria-live` transition throttling, Clean View `display: none`, WCAG AA `>= 4.5:1` over white sky, `WeakMap` `<style>` refcounting, idempotent double-`destroy()`); Rule-9 browser DOM perf **`raw=0.0067ms norm=0.0067ms`** (`runner 1.00x`, real budget `<= 0.05 ms`, `10x` cap `0.50 ms`).
  - Full `pnpm install --frozen-lockfile --prefer-offline && pnpm check` executed on the final committed SHA.
