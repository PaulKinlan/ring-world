# Meteor Shower Pass (`?flags=meteor-shower`)

**Agent:** `[antigravity hydrogen-l-tf-high]` (`ui-craft`)  
**Refs:** `#736`  
**Branch:** `antigravity/feat-render-meteor-shower`  
**Date:** 2026-12-09  

## What Changed
Implemented `MeteorShowerPass` (`PASS_ORDER.clouds + 40 = 350`, `?flags=meteor-shower`, `Alt+Shift+M`) across 100% new isolated files (`0` edits to existing source, `flag-hub/*`, `index.ts`, `public.ts`, `packages/core`, `pnpm-lock.yaml`, or `.github/workflows`):

- **`packages/render/src/meteor-shower/`** (`meteors.ts`, `meteors.wgsl`, `pass.ts`, `pass.test.ts`, `pass.browser.test.ts`):
  - Renders curved 6-segment upper-atmosphere meteoroid ablation streaks and ionized plasma trails (`bolide`, `emerald`, `amber`) curving along Ringworld cylindrical coordinates (`deltaPosS` + `cylinderCamRelPos`).
  - Guards all CPU/WGSL tangent & view normalizations against `len2 <= 1e-8`, emits zero `writeBuffer` calls and zero render passes in bright noon (`daylight > 0.65`), vacuum (`density <= 0.005`), dormant, empty, zero-viewport, or out-of-range (`> 240 km`) frames, reads `depthTex` for reversed-Z occlusion, coalesces into `ctx.sharedColorPass` with nested `try/finally`, protects async init via `#initToken`, limits oscillation to `0.25 Hz` (`<= 0.30 Hz` WCAG safe) and freezes motion on `reducedMotion`, and cleans up idempotently on `destroy()`.
- **`apps/web/src/meteor-shower/`** (`radiant.ts`, `render-bridge.ts`, `boot.ts`, `meteors.test.ts`) + **`apps/web/src/flags/meteor-shower.ts`**:
  - Deterministic `@arcward/light` (`lightAtInto`) + `@arcward/detmath` radiant streak sampler that disables streaks cleanly during bright noon or on vacuum rings.
  - Auto-discovered `attachMeteorShowerRenderBridge` over dedicated `MessageChannel`, filtering stale `ringKey` packets cleanly.
  - `#5106`-compliant pill HUD with collision-free `Alt+Shift+M`, Clean View (`html.aw-clean` / `body:has(.aw-ui.aw-clean)`), modal (`dialog[open]`), IME, and editable target guards, scoped `onHostKeyDown` (`Space`/`Enter`/WASD/`Arrow*`), and full DOM + `<style>` teardown in `stop()`.

## Verification & Measurements
All checks run cleanly after the final code edit on branch `antigravity/feat-render-meteor-shower`:

- `pnpm biome check .` in `@arcward/render` (`564` files) and `@arcward/web` (`414` files): **PASS (`0` warnings/errors)**
- `pnpm --filter @arcward/render typecheck` & `pnpm --filter @arcward/web typecheck` (`tsconfig.json` & `tsconfig.node.json`): **PASS**
- `pnpm --filter @arcward/render exec vitest run --project node src/meteor-shower/pass.test.ts`: **1/1 file (`3/3` tests) PASS (`3ms`, `1.59s`)**
- `pnpm --filter @arcward/web exec vitest run --project node src/meteor-shower/meteors.test.ts`: **1/1 file (`3/3` tests) PASS (`50ms`, `545ms`)**
- `pnpm --filter @arcward/render exec vitest run --project chromium-isolated src/meteor-shower/pass.browser.test.ts` (**Apple Metal 3 Chromium**): **1/1 file (`1/1` test) PASS (`290ms`, `1.44s`)** — verified dormant `inactive` (`0`), `bright-noon` (`0`), `vacuum` (`0`), dusk/umbra rendering (`sumRgb > 200`), `reducedMotion`, reversed-Z foreground depth occlusion (`0` pixels), `sharedColorPass` coalescing (`lastCoalesced === true`), `measureBudget` (`normalisedMs < 50`), and idempotent `destroy()`.
- `node tools/check/src/cli.ts`: **PASS** (`layers, imports, determinism, task files, wgsl, lockfile, decisions, models, perf-now, exports, wasm-budget, no-innerhtml, no-aw-ui-hidden`)
- `pnpm --filter @arcward/web build`: **PASS (`819ms`)**
