# 2026-12-10 — Promote Compact FPS & Expandable GPU Profiler HUD into Core Options (`#4604`)

- **Tool / Model:** `antigravity hydrogen-l-tf-high (@render-trees)`
- **Branch:** `antigravity/feat-4604-core-options-fps-hud`
- **Issue / Decision:** Closes `#4604`; implements `docs/decisions/2026-12-10-core-options-fps-hud.md`.

## What was done

1. **Core Options toggle & persistence (`packages/ui/src/types.ts`, `packages/ui/src/panels/options/{types,panel}.ts`):**
   - Added optional `setPerfHud?(enabled: boolean): void` to `UiApi` (`packages/ui/src/types.ts`).
   - Added `showPerfHud: boolean` (default `false`) to `OptionsSettings`, `DEFAULT_OPTIONS_SETTINGS`, and `normalizeOptionsSettings` (strict own-property boolean normalization, persisted in `localStorage` under `arcward.options.v1`), and wired `applyOptionsToRuntime` to invoke `api.setPerfHud?.(settings.showPerfHud)`.
   - Added a **`Show FPS / Perf HUD`** (`[data-opt-toggle="showPerfHud"]`) chip toggle in `Options` -> `Graphics & Display`, syncing `aria-pressed` (`'true'`/`'false'`), `'On'`/`'Off'`, status announcements, Reset Defaults (`false`), and clean listener teardown on `destroy()`.
2. **Zero-cost default-off lazy loader & source coordination (`apps/web/src/perf-profiler/toggle.ts`, `apps/web/src/flags/ui-onboarding-and-privacy.ts`, `apps/web/src/flags/perf-profiler.ts`):**
   - Extracted `apps/web/src/perf-profiler/toggle.ts` (holding `shouldIgnorePerfProfilerHotkey`, `setPerfProfilerSource`, `isPerfProfilerMounted`, and `attachPerfProfilerColdHotkey`).
   - When `showPerfHud` is `false` (default), zero dynamic `import('./boot.ts')`, zero DOM/CSS, zero `PerformanceObserver`, and zero profiler UI attach occurs.
   - Only when enabled via Options (`'option'`), `Alt+Shift+O` (`'hotkey'`), or legacy `?flags=perf-profiler` (`'flag'`, `defaultOpen: true`) does `setPerfProfilerSource` dynamically `import('./boot.ts')`. Multiple active sources deduplicate per `App` via `WeakMap`, mid-load toggle-offs cancel cleanly via monotonic epoch checks, and turning `Show FPS / Perf HUD` off tears down DOM, ref-counted `<style>`, rAF loop, `PerformanceObserver`, `@arcward/obs` sink, listeners, and `__arcwardPerfProfiler`.
3. **Compact corner FPS / frame-time readout pill (`apps/web/src/perf-profiler/boot.ts`):**
   - Positioned `.aw-pp-root` cleanly in the bottom-right corner (`right: 12px; bottom: 12px; align-items: flex-end;`), retaining all 5 Clean View selectors, `@media (max-width: 680px)`, `@media (prefers-reduced-motion: reduce)`, and `@media (forced-colors: active)`.
   - Compact pill renders `-- fps · -- ms` initially and live `<fps> fps · <p50> ms` once frames arrive, expanding on click (or `defaultOpen: true` via `?flags=perf-profiler` / `Alt+Shift+O`) into the 300-frame sparkline, percentiles & `>20 ms` hitch count, device readout, top GPU pass bars, and Copy JSON Snapshot.
4. **Tests (`packages/ui/src/panels/options/{panel.test,panel.browser.test}.ts`, `apps/web/src/perf-profiler/perf-profiler.test.ts`):**
   - Added unit + browser tests for `showPerfHud` defaults, normalization, prototype safety, `setPerfHud` runtime callback, persistence, and Reset Defaults.
   - Updated & expanded `perf-profiler.test.ts` covering compact corner pill text, corner CSS & `prefers-reduced-motion`, cold-boot zero-load guards, rapid ON->OFF cancellation, `'option'`/`'flag'`/`'hotkey'` deduplication, `Alt+Shift+O` lazy attach, and clean teardown.

## Checks & measurements

- `biome check --write` on touched files (`0` issues), `tsc --noEmit` (`@arcward/ui`, `@arcward/web`), targeted `vitest run --project node --repeats 10` (`options/panel.test.ts` `5/5`, `perf-profiler.test.ts` + `bundle-diet.test.ts` `9/9`, plus post-`#4658`-merge `--repeats 5` `12/12`), and `pnpm --filter @arcward/web build`: PASS.
- Uncached CI-gate **`pnpm check passed on 489a1040f in 50 s`** (merged latest `origin/main` `717425863` incl. `#4658` perf-profiler v2 & `#4643` core contract):
  - `repo checks`: `17/17` passed in `3.0 s`
  - `typecheck, lint, Node tests, and build (affected)`: `@arcward/ui:test:node` **`62/62` files / `300/300` tests**, `@arcward/web:test:node` **`249/249` files / `1445/1445` tests**, `@arcward/web:build` PASS
  - `browser tests (@arcward/ui, @arcward/web)` (`34.9 s`):
    - `@arcward/ui:test:browser`: **`50/50` files / `273/273` tests** (incl. `options/panel.browser.test.ts`, `mount.browser.test.ts`, `a11y.browser.test.ts`)
    - `@arcward/web:test:browser`: `chromium-isolated` **`91/91` files / `239/239` tests** (incl. `perf-profiler.browser.test.ts`), `chromium` (`vitest.copy.config.ts`) **`22 passed | 1 skipped (23)` files / `71 passed | 2 skipped (73)` tests** (`skeleton-shared.browser.test.ts` pre-existing copy-fallback skip).
- Cached re-run on final log commit: verified via `pnpm check` before pushing (`.git/arcward-check-receipt.json` verified by pre-push hook).
