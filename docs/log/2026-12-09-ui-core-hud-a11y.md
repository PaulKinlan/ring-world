# 2026-12-09 — `fix(ui/panels): harden final 5 core HUD panels for forced-colors, reduced-motion, focus-visible & ref-counted styles` (`#1955`)

- **Tool / Model:** `antigravity gemini-flash-next` (`ui-craft` worker, `0` Mac GPU held)
- **Branch:** `antigravity/fix-ui-core-hud-a11y` (from `origin/main@46ababa3`)
- **Task:** `#1955` (completing `38/38` `@arcward/ui` panel High Contrast / Reduced Motion / `:focus-visible` / ref-counted `<style>` parity)

## What changed

1. **`packages/ui/src/panels/controls-hint/panel.ts`**:
   - Replaced inline `<style>` child inside `el` with lazy ref-counted document-head `<style id="aw-controls-hint-style">` (`acquireStyle`/`releaseStyle`), active only while hints remain visible so dismissed/empty state maintains `el.childElementCount === 0`.
   - Added `:focus-visible`, `@media (prefers-reduced-motion: reduce)`, and `@media (forced-colors: active)` (`Canvas`, `CanvasText`, `ButtonFace`, `ButtonText`, `Highlight`, `forced-color-adjust: auto`), plus idempotent `destroy()`.
2. **`packages/ui/src/panels/errors/panel.ts`**:
   - Added lazy ref-counted `<style id="aw-errors-style">` acquired only while errors exist (`total > 0`) and cleanly released on `Clear` or `destroy()`, preserving `el.childElementCount === 0` when empty.
   - Added `:focus-visible`, `@media (prefers-reduced-motion: reduce)`, and `@media (forced-colors: active)` (`Canvas`/`CanvasText`/`ButtonFace`/`ButtonText`/`Highlight`).
3. **`packages/ui/src/panels/mode/panel.ts`**:
   - Added ref-counted `<style id="aw-mode-style">` covering Walk/Fly, `/10`/`10x`/speed presets, debug hops, and `.aw-mode-readout` with `:focus-visible`, `@media (prefers-reduced-motion: reduce)`, and `@media (forced-colors: active)` (`ButtonFace`/`ButtonText`, `[aria-pressed="true"]` `Highlight`/`HighlightText`, `forced-color-adjust: auto`), plus idempotent `destroy()`.
4. **`packages/ui/src/panels/perf-hud/panel.ts`**:
   - Added lazy ref-counted `<style id="aw-perf-hud-style">` (acquired on `setVisible(true)` / `render()`, staying zero-overhead while toggled off), covering `.aw-hud`, meters, selected rows, badges, quality toggles, and fallback `copyBox` `<input>` under `:focus-visible`, `@media (prefers-reduced-motion: reduce)`, and `@media (forced-colors: active)`.
   - Added `releaseControlsForOverlay(api, doc)` (`exitPointerLock` + `releaseGameInput`) before focusing/selecting `copyBox` on clipboard refusal, guarded `copyBox` `blur`/`Escape` (`stopPropagation()`), guarded `selectMetric` post-`destroy()`, and made `destroy()` idempotent.
5. **`packages/ui/src/panels/time/panel.ts`**:
   - Added ref-counted `<style id="aw-time-style">` covering `Pause`/`Play`, Speed/Time-of-day range tracks/thumbs, and Spectacle buttons with `:focus-visible`, `@media (prefers-reduced-motion: reduce)`, and `@media (forced-colors: active)` (`ButtonFace`/`ButtonText`/`Highlight`/`HighlightText`/`Canvas`/`CanvasText`), plus idempotent `destroy()`.
6. **Pure-Node tests (`packages/ui/src/panels/{controls-hint,errors,mode,perf-hud,time}/panel.test.ts`)**:
   - Verify `:focus-visible`, `@media (prefers-reduced-motion: reduce)`, `@media (forced-colors: active)` rules, zero style overhead when empty/hidden/dismissed, ref-counted stylesheet sharing & teardown across multiple mounts, `perf-hud` pointer-lock release & `Escape` focus return, and idempotent `destroy()`.

## Checks (`0` Mac GPU held)

- `pnpm biome check --write packages/ui/src/panels/controls-hint packages/ui/src/panels/errors packages/ui/src/panels/mode packages/ui/src/panels/perf-hud packages/ui/src/panels/time`: `Checked 22 files in 50ms. No fixes applied.`
- `pnpm --filter @arcward/ui typecheck`: PASS (`tsc --noEmit -p tsconfig.json`).
- `pnpm --filter @arcward/ui exec vitest run --project node`: **42/42 files (151/151 tests) passed** in `814ms` (all 5 new `panel.test.ts` suites `2/2` PASS).
- `node tools/check/src/cli.ts`: PASS (`layers, imports, determinism, task files, wgsl, lockfile, decisions, models, perf-now, exports`).
- `pnpm --filter @arcward/web typecheck`: PASS.
- `pnpm --filter @arcward/web build`: PASS (`750 modules transformed`, `✓ built in 723ms`).
- Browser tests (`panel.browser.test.ts`) were not run locally to keep the Mac GPU lock free; left to CI (`render-test`) / `@verifier` sweep.
