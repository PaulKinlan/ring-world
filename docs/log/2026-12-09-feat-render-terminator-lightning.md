# Terminator Lightning Pass (`?flags=rim-lightning`)

**Agent:** `[antigravity hydrogen-l-tf-high]` (`ui-craft`)  
**Refs:** `#736`  
**Branch:** `antigravity/feat-render-terminator-lightning`  
**Date:** 2026-12-09  

## What Changed
Implemented `TerminatorLightningPass` (`PASS_ORDER.clouds + 42 = 352`, `?flags=rim-lightning`, `Alt+Shift+E`) across 100% new isolated files (`0` edits to existing source, `flag-hub/*`, `index.ts`, `public.ts`, `packages/core`, `pnpm-lock.yaml`, or `.github/workflows`):

- **`packages/render/src/terminator-lightning/`** (`lightning.ts`, `lightning.wgsl`, `pass.ts`, `pass.test.ts`, `pass.browser.test.ts`):
  - Renders distant Terminator storm-front atmospheric electrical arcs (`subIdx 0`) and upper-atmosphere crimson-violet sprite halos (`subIdx 1`) via `deltaPosS` and `cylinderCamRelPos`.
  - Guards all CPU/WGSL normalizations against `len2 <= 1e-8`, skips clear sky (`stormActivity <= 0.02`), vacuum (`density <= 0.005`), dormant, empty, zero-viewport, or out-of-range (`> 260 km`) frames with zero GPU work, reads `depthTex` for reversed-Z occlusion, coalesces into `ctx.sharedColorPass` with nested `try/finally`, protects async init via `#initToken`, enforces **WCAG 2.3.1** slow smooth `<= 0.22 Hz` (`>= 0.42` base envelope, zero rapid flashing/strobing) and renders calm steady horizon storm-sheet glows under `reducedMotion`, and cleans up idempotently on `destroy()`.
- **`apps/web/src/terminator-lightning/`** (`storm.ts`, `render-bridge.ts`, `boot.ts`, `lightning.test.ts`) + **`apps/web/src/flags/rim-lightning.ts`**:
  - Deterministic `@arcward/light` (`lightAtInto`) + `@arcward/detmath` terminator storm builder peaking along dusk/dawn twilight transitions and clearing at bright midday (`sunVisible >= 0.85`) or vacuum.
  - Auto-discovered `attachTerminatorLightningRenderBridge` over dedicated `MessageChannel`, filtering stale `ringKey` packets cleanly.
  - `#5106`-compliant pill HUD with collision-free `Alt+Shift+E`, Clean View (`html.aw-clean` / `body:has(.aw-ui.aw-clean)`), modal (`dialog[open]`), IME, and editable target guards, scoped `onHostKeyDown` (`Space`/`Enter`/WASD/`Arrow*`), and full DOM + `<style>` teardown in `stop()`.

## Verification & Measurements
All checks run cleanly after the final code edit on branch `antigravity/feat-render-terminator-lightning`:

- `pnpm biome check .` in `@arcward/render` (`565` files) and `@arcward/web` (`414` files): **PASS (`0` warnings/errors)**
- `pnpm --filter @arcward/render typecheck` & `pnpm --filter @arcward/web typecheck` (`tsconfig.json` & `tsconfig.node.json`): **PASS**
- `pnpm --filter @arcward/render exec vitest run --project node src/terminator-lightning/pass.test.ts`: **1/1 file (`3/3` tests) PASS (`3ms`, `890ms`)**
- `pnpm --filter @arcward/web exec vitest run --project node src/terminator-lightning/lightning.test.ts`: **1/1 file (`3/3` tests) PASS (`48ms`, `407ms`)**
- `pnpm --filter @arcward/render exec vitest run --project chromium-isolated src/terminator-lightning/pass.browser.test.ts` (**Apple Metal 3 Chromium**): **1/1 file (`1/1` test) PASS (`266ms`, `1.46s`)** — verified dormant `inactive` (`0`), `clear-sky` (`0`), `vacuum` (`0`), active storm + sprite halos (`sumRgb > 200`), `reducedMotion` calm glow, reversed-Z foreground depth occlusion (`0` pixels), `sharedColorPass` coalescing (`lastCoalesced === true`), `measureBudget` (`normalisedMs < 50`), and idempotent `destroy()`.
- `node tools/check/src/cli.ts`: **PASS** (`layers, imports, determinism, task files, wgsl, lockfile, decisions, models, perf-now, exports, wasm-budget, no-innerhtml, no-aw-ui-hidden`)
- `pnpm --filter @arcward/web build`: **PASS (`828ms`)**
