# 2026-12-09: Demos & Workbenches Polish (`Refs #1644`)

- **Tool / Model:** Antigravity (`[antigravity hydrogen-l-tf-high]`)
- **Branch:** `antigravity/feat-demos-and-workbenches-polish` (from `origin/main` `461ec01a`)

## What Was Checked & Fixed

1. **`demos/m2-m6-showcase/README.md`**
   - Audited all `?flags=...` showcase deep links against `apps/web/src/flags/*.ts` (all tokens match real registered flags).
   - Reconciled Section 1 `Preset ID (flag-hub)` entries against `FLAG_HUB_PRESETS` in `packages/ui/src/panels/flag-hub/types.ts`: removed non-existent `chord-flight` and `survival-building` IDs and listed all 6 real presets (`m2-models-landmarks`, `living-ring`, `shared-transit`, `survival-visor`, `tonight-showcase`, `system-space`).
   - Updated Section 3 (`/wb/`) workbench inventory to match on-disk HTML pages across `@arcward/render` (26 pages including `index.html`, `craft.html`, `world-markings.html`), `@arcward/worldgen` (13 pages including `index.html`, `models.html`, `water.html`), `@arcward/ui` (`all-panels.html`, `m3-m6.html`, `index.html`), and `@arcward/audio` (`index.html`).

2. **`packages/audio/workbench/index.html` & `main.ts`**
   - Added `<meta name="viewport">`, responsive padding/wrapping on `<pre>`, `aria-live="polite"` on `#stats`, `:focus-visible`, `@media (prefers-reduced-motion: reduce)`, and `@media (forced-colors: active)`.
   - Guarded `AudioContext` instantiation in `launchMode`, `playSting`, and `ensureStandaloneControllers` via `typeof AudioContext !== 'function'` + `try/catch` (`createWorkbenchAudioContext()`), displaying status cleanly via `statsEl.textContent` instead of throwing an unhandled rejection.
   - Registered `pagehide` (`transitionSeq++` + `teardownActive()`) and `pageshow` (`if (ev.persisted) window.location.reload()`).

3. **`packages/ui/workbench/{index.html,main.ts,m3-m6.html,m3-m6.ts,all-panels.html,all-panels.ts}`**
   - Added `:focus-visible`, `@media (prefers-reduced-motion: reduce)`, and `@media (forced-colors: active)` styles to `index.html` and `m3-m6.html`, plus `.aw-wb-btn:focus-visible` inside `forced-colors: active` in `all-panels.html`.
   - Added `mountUi` `try/catch` error reporting via `textContent` (no `innerHTML`), null DOM element guards (`m3-m6.ts` and `main.ts`), `dialog.close?.()` `try/catch` guards (`m3-m6.ts` and `all-panels.ts`), and `pagehide` (`clearInterval` / `ui.destroy()`) + `pageshow` (`ev.persisted` reload) handlers across all three UI workbenches.

4. **Contract & Regression Tests**
   - `packages/audio/src/workbench.test.ts`: verifies viewport/a11y CSS, `AudioContext` guards, `pagehide`/`pageshow` lifecycle, and zero `innerHTML`/`outerHTML`/`insertAdjacentHTML`.
   - `packages/ui/src/workbench.test.ts`: verifies `index.html`/`main.ts`/`all-panels.html`/`all-panels.ts` a11y + lifecycle + zero `innerHTML`, and cross-checks `demos/m2-m6-showcase/README.md` `?flags=...` tokens against `apps/web/src/flags/*.ts`, `FLAG_HUB_PRESETS` IDs, and `/wb/<pkg>/<file>.html` files on disk.
   - `packages/ui/src/workbench-m3-m6.test.ts`: verifies `m3-m6.html`/`m3-m6.ts` a11y CSS, `pagehide`/`pageshow`, and zero `innerHTML`.

## Verification Results

- `npx biome check --write ...`: passed (`0` errors).
- `pnpm --filter @arcward/audio exec tsc --noEmit && pnpm --filter @arcward/ui exec tsc --noEmit`: passed (`0` errors).
- `pnpm --filter @arcward/audio exec vitest run --project node`: `29 passed (29)` files, `197 passed (197)` tests.
- `pnpm --filter @arcward/ui exec vitest run --project node`: `50 passed (50)` files, `176 passed (176)` tests.
- `node tools/check/src/cli.ts`: passed (`layers, imports, determinism, task files, wgsl, lockfile, decisions, models, perf-now, exports, wasm-budget, no-innerhtml`).
- `pnpm --filter @arcward/web run build`: built `dist/` cleanly in `1.42s`.
