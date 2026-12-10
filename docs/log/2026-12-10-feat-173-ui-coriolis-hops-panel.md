# 2026-12-10: Dormant Coriolis Hop & Effective-Gravity Gauge UI Panel (`Refs #173`)

- **Tool / Model:** Antigravity (`@ui-craft`, `[antigravity gemini-4-neon-high]`)
- **Branch:** `antigravity/feat-173-ui-coriolis-hops-panel`
- **Issue:** Refs `#173` (UI panel pairing cleanly with `@arcward/sim` `coriolis-hops` physics)

## Summary of Changes

1. **Event Contract, Sanitization & SVG Arc Geometry (`packages/ui/src/panels/coriolis-hops/types.ts`):**
   - Defined `CORIOLIS_HOPS_EVENT` (`arcward:coriolis-hops`), `CORIOLIS_HOPS_READY_EVENT` (`arcward:coriolis-hops-ready`), `CORIOLIS_GAUGE_MAX_G_RATIO` (`3`), `CORIOLIS_SVG_WIDTH` (`184`), `CORIOLIS_SVG_HEIGHT` (`48`).
   - Added prototype-safe `normalizeCoriolisHopsDetail` (`Object.hasOwn`, stripping `-0`, `NaN`, `Infinity`, and clamping out-of-range values).
   - Added non-colour-dependent regime classification & formatting (`classifyGravityRegime`, `formatGravityRegimeLabel`, `formatGravityReadout` with `↓`/`·`/`↑` glyphs, `formatTangentialSpeedLine` for `v_s` vs `v_spin`, `formatHopComparisonLine` for Anti-Spin vs Spinward apex/range).
   - Added pure arithmetic `buildHopArcGeometry` (quadratic Bézier paths arcing left for anti-spin and right for spinward, scaled to shared maxima) and `computeHopMarkerPoint` for live airborne progress dots.
2. **Dormant `#5106`-Compliant HUD Panel (`packages/ui/src/panels/coriolis-hops/panel.ts`, `public.ts`):**
   - Auto-discovered at `area: 'bottom-left'`, `order: 26` (next to `thermals` at `25`), staying completely hidden (`host.hidden = true`, zero child nodes, zero `<style>` injection) until activated via `CORIOLIS_HOPS_EVENT` or `applySnapshot()`.
   - Renders `role="region"` gauge header, `role="meter"` `g_eff / g_0` bar with `1.00×` nominal reference tick (`33.333%`), `v_s` vs `v_spin` readout, `createElementNS` SVG Ballistic Hop Arc preview (anti-spin dashed left arc, spinward solid right arc, airborne progress marker), and transition-throttled `aria-live="polite"` callouts.
   - Refcounts `<style data-aw-style="coriolis-hops">` in `document.head` via `WeakMap<Document, { style, refs }>`, includes all 5 Clean View hiding selectors, `@media (prefers-reduced-motion: reduce)`, matching-specificity `@media (forced-colors: active)`, zero `innerHTML`, zero `!important`, zero `.aw-ui[hidden]`, and full idempotent `destroy()` cleanup.
3. **Public Exports, Workbench Coverage & Tests:**
   - Regenerated `packages/ui/src/index.ts` via `node tools/check/src/exports-cli.ts --write --mode public --pkg packages/ui`.
   - Added `coriolis-hops` to `packages/ui/workbench/all-panels.ts` and `packages/ui/src/workbench.test.ts` (`EXTENDED_PANELS` `14 -> 15`) so `WORKBENCH_COVERED_PANEL_IDS` stays at 100% panel coverage.
   - Created `coriolis-hops.test.ts` (7 Node unit tests including Rule-9 `measureBudget`) and `coriolis-hops.browser.test.ts` (4 Chromium tests covering dormancy, ready replay, SVG namespace/regimes/aria-live/Clean View/WCAG AA contrast/Rule-9 DOM budget, and multi-mount `<style>` refcounting).

## Off-GPU Verification

- `pnpm --filter @arcward/ui lint` (`biome check .`): PASS (`256` files, `0` fixes)
- `pnpm --filter @arcward/ui typecheck`: PASS (`0` errors)
- `pnpm --filter @arcward/ui exec vitest run --project node --repeats 10 src/panels/coriolis-hops/coriolis-hops.test.ts`: PASS (`1/1` file, `7/7` tests x10 in `159 ms`; `raw=0.0012-0.0015 ms`, `norm=0.0012-0.0015 ms` vs `0.05 ms` real budget / `0.50 ms` Rule-9 10x cap)
- `pnpm --filter @arcward/ui test:node`: PASS (`63/63` files, `307/307` tests in `342 ms`, including `workbench.test.ts` `5/5`)
- `pnpm --filter @arcward/web typecheck` + `bundle-diet.test.ts` (`3/3`): PASS
- `node --experimental-strip-types tools/check/src/cli.ts`: PASS (`17/17` repo checks)

## Verification

- **Merged latest `origin/main` (`89260a4dc`) + uncached `pnpm check` (`6abd7b0e2`, `pnpm install --frozen-lockfile --prefer-offline`):**
  - `pnpm check passed on 6abd7b0e2 in 21 s`
  - `repo checks`: `17/17` passed in `3.1 s`
  - `typecheck, lint, Node tests, and build (affected)`: passed in `10.9 s` (`@arcward/ui:test:node` `63/63` files `309/309` tests, `@arcward/web:test:node` `261/261` files `1496/1496` tests, `@arcward/web:build` PASS)
  - `@arcward/ui:test:browser`: `51/51` files, `278/278` tests passed in `5.5 s`:
    - `[coriolis-hops-ui node] update raw=0.0018ms norm=0.0017ms (runner 1.77x, real budget <= 0.05ms, 10x cap 0.50ms)`
    - `[coriolis-hops-ui browser] DOM update raw=0.0061ms norm=0.0061ms (runner 1.00x, real budget <= 0.05ms, 10x cap 0.50ms)`
    - `mount.browser.test.ts`: `ui panel coriolis-hops: raw=0.0001 ms, norm=0.0001 ms/frame (runner 1.00x)`
