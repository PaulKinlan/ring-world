# 2026-12-09: Worldgen Workbenches & Demos Polish (`Refs #1644`)

- **Tool / Model:** Antigravity (`[antigravity hydrogen-l-tf-high]`, with helper `demos-polish` on `demos/`, killed cleanly after integration)
- **Branch:** `antigravity/feat-sim-worldgen-demos-polish` (from `origin/main` `46dd4bba`)
- **Note:** `packages/sim/workbench/` does not exist on disk in this repository.

## What Was Checked & Fixed

1. **`packages/worldgen/workbench/` (all 13 HTML files)**
   - Eliminated all `innerHTML` usage (`tree.html` swatches, `features.html` feature rows, `terrain.html` legend swatches) using `replaceChildren()` + DOM node construction with `textContent` / `document.createTextNode`.
   - Added missing `<meta name="viewport" content="width=device-width, initial-scale=1" />` across all 11 remaining HTML files (`caves`, `ecology`, `fauna`, `features`, `lore`, `models`, `transit`, `tree`, `tree-of-life`, `water`, `weather`; `index.html` and `terrain.html` already had it).
   - Added `:focus-visible`, `@media (prefers-reduced-motion: reduce)`, and `@media (forced-colors: active)` styles cleanly without `!important` across all 13 HTML files.
   - Added `pagehide` (cancelling `rafId` / setting `disposed = true` on `ecology.html`, `weather.html`, `tree.html`, `tree-of-life.html`) and `pageshow` (`if (ev.persisted) window.location.reload()`) across all 13 HTML files.
   - Guarded WebGL2 context loss / unavailability and shader compilation/linking in `tree.html` and `tree-of-life.html` via `try/catch`, displaying errors via `statsEl.textContent` / `bioStatsEl.textContent` without uncaught exceptions while still rendering CPU tree stats & swatches.

2. **`demos/{proof-of-look,m1-stand-on-the-ring,mobile-first-slice,models}/`**
   - `demos/proof-of-look/index.html`: added `:focus-visible`, `@media (prefers-reduced-motion: reduce)`, `@media (forced-colors: active)`, `type="button"` on `#hide`, `aria-live="polite"` on `#hud` and `#error`, and `body.has-error` error state hiding `#panel`/`#hud`.
   - `demos/proof-of-look/src/{main.js,renderer.js}`: guarded `#view` canvas type, `getContext('webgpu')`, `device.lost`, `resize()`, `frame()`, and `main().catch(...)` error handling via `#error` `textContent` (`0` `innerHTML`); added `pagehide` teardown (`disposed`, `cancelAnimationFrame`, `clearTimeout`, `resizeObserver.disconnect()`, `ac.abort()`, `device.destroy()`) and `pageshow` (`ev.persisted` reload).
   - `demos/{proof-of-look,models,m1-stand-on-the-ring,mobile-first-slice}/README.md`: documented missing-WebGPU / bfcache behavior, updated craft placeholder suppression note (`apps/web/src/models/render-bridge.ts` + `CraftPass.setExternalModelTier`), clarified `packages/core/src/budgets.ts`, and noted `#quality-unsupported` mobile fallback without altering existing measurements or screenshots.

3. **Contract Tests (`packages/worldgen/src/workbench-index.test.ts`)**
   - Added regression check asserting all 13 `packages/worldgen/workbench/*.html` pages include `name="viewport"`, `:focus-visible`, `@media (prefers-reduced-motion: reduce)`, `@media (forced-colors: active)`, `pagehide`, `pageshow`, `persisted`, and zero `innerHTML`/`outerHTML`/`insertAdjacentHTML` across all HTML and TS workbench files (`0` raw `performance.now()`).

## Verification Results

- `npx biome check packages/worldgen/workbench packages/worldgen/src/workbench-index.test.ts`: passed (`16` files, `0` warnings/errors).
- `node --check demos/proof-of-look/src/{main,renderer}.js`: passed.
- `pnpm --filter @arcward/worldgen exec tsc --noEmit`: passed.
- `pnpm --filter @arcward/worldgen exec vitest run --project node`: `65 passed | 1 skipped (66)` files, `376 passed | 1 skipped (377)` tests (`src/overview/picture.test.ts` pre-existing skip).
- `node tools/check/src/cli.ts`: passed.
- `pnpm exec turbo run typecheck lint --affected`: passed (`42/42`).
- `pnpm --filter @arcward/web run build`: passed.
