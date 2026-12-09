# Sky Trails Pass (`?flags=sky-trails`)

**Agent:** `[antigravity hydrogen-l-tf-high]` (`ui-craft`)  
**Refs:** `#736`  
**Branch:** `antigravity/feat-render-sky-trails`  
**Date:** 2026-12-09  

## What Changed
Implemented `SkyTrailsPass` (`PASS_ORDER.clouds + 38 = 348`, `?flags=sky-trails`, `Alt+Shift+L`) across 100% new isolated files (`0` edits to existing source, `flag-hub/*`, `index.ts`, `public.ts`, `packages/core`, `pnpm-lock.yaml`, or `.github/workflows`):

- **`packages/render/src/sky-trails/`** (`trails.ts`, `trails.wgsl`, `pass.ts`, `pass.test.ts`, `pass.browser.test.ts`):
  - Renders curved 8-segment tessellated high-altitude orbital cargo twin-contrails (`4.6–9.8 km`) and Kzinti sky-glider thermal vapor arcs (`1.3–2.7 km`) curving along the Ringworld Arch via `deltaPosS` and `cylinderCamRelPos`.
  - Guards all CPU/WGSL tangent & view normalizations against `len2 <= 1e-8`, skips `NaN` / out-of-range (`> 220 km`) / dormant / zero-viewport frames with zero `writeBuffer` calls and zero render passes, reads `depthTex` for reversed-Z occlusion, coalesces into `ctx.sharedColorPass` with nested `try/finally`, protects async init via `#initToken`, limits shimmer to `0.22 Hz` (`<= 0.30 Hz` WCAG safe) and freezes motion on `reducedMotion`, and cleans up idempotently on `destroy()`.
- **`apps/web/src/sky-trails/`** (`traffic.ts`, `render-bridge.ts`, `boot.ts`, `trails.test.ts`) + **`apps/web/src/flags/sky-trails.ts`**:
  - Deterministic `@arcward/detmath` traffic field generator around the camera with frozen drift on `reducedMotion`.
  - Auto-discovered `attachSkyTrailsRenderBridge` over dedicated `MessageChannel`, filtering stale `ringKey` messages cleanly.
  - `#5106`-compliant pill HUD with collision-free `Alt+Shift+L`, Clean View (`html.aw-clean` / `body:has(.aw-ui.aw-clean)`), modal (`dialog[open]`), IME, and editable target guards, scoped `onHostKeyDown` (`Space`/`Enter`/WASD/`Arrow*`), and full DOM + `<style>` teardown in `stop()`.

## Verification & Measurements
All checks run cleanly after the final code edit on branch `antigravity/feat-render-sky-trails`:

- `pnpm biome check .` in `@arcward/render` (`557` files) and `@arcward/web` (`399` files): **PASS (`0` warnings/errors)**
- `pnpm --filter @arcward/render typecheck` & `pnpm --filter @arcward/web typecheck` (`tsconfig.json` & `tsconfig.node.json`): **PASS**
- `pnpm --filter @arcward/render exec vitest run --project node src/sky-trails/pass.test.ts`: **1/1 file (`3/3` tests) PASS (`10ms`, `1.76s`)**
- `pnpm --filter @arcward/web exec vitest run --project node src/sky-trails/trails.test.ts`: **1/1 file (`3/3` tests) PASS (`755ms`, `2.74s`)**
- `pnpm --filter @arcward/render exec vitest run --project chromium-isolated src/sky-trails/pass.browser.test.ts` (**Apple Metal 3 Chromium**): **1/1 file (`1/1` test) PASS (`358ms`, `3.47s`)** — verified active cargo + glider trails (`sumRgb > 200`), dormant `inactive` skip (`0` pixels), `reducedMotion`, `> 220 km` `out-of-range` skip, reversed-Z foreground depth occlusion (`0` pixels), `sharedColorPass` coalescing (`lastCoalesced === true`), `measureBudget` (`normalisedMs < 50`), and idempotent `destroy()`.
- `node tools/check/src/cli.ts`: **PASS** (`layers, imports, determinism, task files, wgsl, lockfile, decisions, models, perf-now, exports, wasm-budget, no-innerhtml, no-aw-ui-hidden`)
- `pnpm --filter @arcward/web build`: **PASS (`6.24s`)**
