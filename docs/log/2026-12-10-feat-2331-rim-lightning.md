# 2026-12-10 — `feat-2331-rim-lightning` (`?flags=rim-lightning`)

- **Tool / Model:** Antigravity (`render-sky`, `hydrogen-l-tf-high`)
- **Issue:** Closes `#2331` (final `1/7` opt-in WebGPU atmospheric delighter pass alongside `landing-beacons`, `thermal-plumes`, `rim-aurora`, `arch-sunbeams`, `sky-trails`, and `meteor-shower`)
- **Branch:** `antigravity/feat-2331-rim-lightning`

## What Changed

1. **`@arcward/render` (`packages/render/src/rim-lightning/`):**
   - [`placement.ts`](../../packages/render/src/rim-lightning/placement.ts): Deterministic rimwall sheet-lightning & storm-front geometry packing (`MAX_LIGHTNING_CELLS = 16`, `LIGHTNING_SEGMENTS_PER_CELL = 10`, zero runtime allocations via `createRimLightningScratch` + `packLightningCellsInto`, `RIM_LIGHTNING_PASS_ORDER = PASS_ORDER.clouds + 33` (`343`), hard `cylinder-shielded` / `wrecked` / `vacuum` / `calm` / `clear-day` guards, strict WCAG 2.3.1 rate cap `RIM_LIGHTNING_WCAG_MAX_HZ = 0.22`).
   - [`shader.wgsl`](../../packages/render/src/rim-lightning/shader.wgsl): Depth-tested (`RL_USE_HW_EARLY_Z`) additive sheet-glow shader with procedural anvil corona, vertical ionized filaments, `clampLightningHdr <= 0.28`, `textureDimensions(depthTex, 0)` non-discarding reversed-Z soft-occlusion fade, conditional `f16` variant (`enable f16;`), and slow calm pulse `<= 0.22 Hz`.
   - [`pass.ts`](../../packages/render/src/rim-lightning/pass.ts): Auto-discovered `RimLightningPass` + `flag = { name: 'rim-lightning', order: 343, ... }` (`0` edits to `packages/render/src/index.ts`). Supports `sharedColorPass` coalescing, depthless fallback, `shader-f16` feature opt-in with `f32` fallback, and idempotent `destroy()`.
   - [`placement.test.ts`](../../packages/render/src/rim-lightning/placement.test.ts), [`pass.test.ts`](../../packages/render/src/rim-lightning/pass.test.ts), [`pass.browser.test.ts`](../../packages/render/src/rim-lightning/pass.browser.test.ts): Node placement/budget tests, pass lifecycle/WGSL tests, and real WebGPU Metal 3 visibility/occlusion/HDR-clamp/sharedColorPass/latency benchmark tests.

2. **`@arcward/web` (`apps/web/src/rim-lightning/`, `apps/web/src/flags/rim-lightning.ts`):**
   - [`render-bridge.ts`](../../apps/web/src/rim-lightning/render-bridge.ts): Auto-discovered `attachRimLightningRenderBridge` (`0` edits to `apps/web/src/workers/render-bridges.ts`), `Object.hasOwn` sanitization, and `pulseHz <= 0.22` enforcement.
   - [`activity.ts`](../../apps/web/src/rim-lightning/activity.ts): Deterministic `@arcward/light` + `@arcward/detmath` rimwall storm-cell generator (overflow-safe `wrapRimLightningAbsS`, extreme `ts0 = 1e308` safe).
   - [`boot.ts`](../../apps/web/src/rim-lightning/boot.ts): Lazy runtime controller, `Alt+Shift+E` toggle with Clean View / modal / IME / editable-target guards, `prefers-reduced-motion` + `forced-colors` CSS, `visibilitychange` rAF pause, and refcounted `<style>` cleanup.
   - [`flags/rim-lightning.ts`](../../apps/web/src/flags/rim-lightning.ts): Auto-discovered `?flags=rim-lightning` feature flag (`0` edits to `skeleton/flags.ts`, `0` static `@arcward/render` imports, `0` GPU cost on bare `/`).
   - [`rim-lightning.test.ts`](../../apps/web/src/rim-lightning/rim-lightning.test.ts): Node unit tests for `activity`, `render-bridge`, `boot`, and `flags/rim-lightning`.

## Verification & Measurements

- **Off-GPU Checks:**
  - `biome check`: `0` issues across all 10 new `.ts` files.
  - `tsc --noEmit`: `0` errors (`@arcward/render`, `@arcward/web`, `@arcward/web` `tsconfig.node.json`).
  - `@arcward/render` Node unit tests (`placement.test.ts` `--repeats 25` + `pass.test.ts`): `2/2` files, `6/6` tests PASS (`packLightningCellsInto(8)=0.00155 ms/call` vs `0.050 ms` budget).
  - `@arcward/web` Node unit tests (`rim-lightning.test.ts` `--repeats 25`, `render-bridges.test.ts`, `bundle-diet.test.ts`, `flags-doc.test.ts` with `README.md` flags table update): ALL PASS.
  - Repo checks (`node tools/check/src/cli.ts`): `17/17` PASS.
  - `@arcward/web` Vite build (`pnpm --filter @arcward/web run build`): `2202` modules transformed, built in `1.27 s`.
- **WebGPU & Full Workspace Verification (Apple Metal 3):**
  - `CI=1 pnpm --filter @arcward/render exec vitest run --project chromium-isolated --no-file-parallelism src/rim-lightning/pass.browser.test.ts`: **`1/1` file, `2/2` tests PASS (`1.77 s`)** (`gpu.rim-lightning 1080p high (f16=true, sw=false, instances=80): p50 = 0.2013 ms, p95 = 0.2040 ms (n=6)`).
  - Full `pnpm check` (`#4566`): run on final merged commit (see recorded `pnpm check passed on <sha>` result).
